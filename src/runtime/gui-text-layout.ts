import { RuntimeBuilder, slot } from "./abi.js";
import type { Assembler } from "../backend/machine/context.js";
import { renderCall as call } from "./gui-render-api.js";

const number = (i: number) => ({ base: "r10" as const, disp: 8 + i * 8 });
const unit = { rip: "gui.render.constants", addend: 48 };
const zero = { rip: "gui.render.constants" };
const one = { rip: "gui.render.constants", addend: 56 };
const double = (offset: number) => ({ double: slot(offset) });
function signed(a: Assembler) {
    a.shl("rax", 32);
    a.sar("rax", 32);
}

/** Checked synchronous text packets share font ownership and Pango construction
 * with plain drawing. No display, GTK window, scene commit or managed allocation
 * is required. All native owners are call-local or recording-local. */
export function guiTextLayout(b: RuntimeBuilder) {
    textPacketValidation(b);
    b.fn("gui.measureText", 200, (a) => {
        // packet, byte length; header outputs are published only on success.
        a.store(slot(64), "rcx");
        a.store(slot(72), "rdx");
        const invalid = a.unique("invalid"),
            done = a.unique("done"),
            cleanup = a.unique("cleanup");
        a.cmp("rdx", 768);
        a.jcc("b", invalid);
        a.cmp("rdx", 1048576);
        a.jcc("a", invalid);
        a.load("rax", { base: "rcx", disp: 44 }, 32);
        a.cmp("rax", "rdx");
        a.jcc("ne", invalid);
        a.mov("r8", "rdx");
        a.mov("rdx", "rcx");
        a.add("rcx", 640);
        a.mov("r9", 768);
        a.call("gui.checkText");
        a.test("rax", "rax");
        a.jcc("ne", invalid);
        a.mov("rax", 0);
        a.store(slot(80), "rax");
        a.load("rdx", slot(64));
        a.add("rdx", 640);
        a.mov("rcx", 0);
        a.load("r8", slot(64));
        a.lea("r9", slot(80));
        // Fifth Win64 argument: private output storage, never the packet yet.
        a.lea("rax", slot(96));
        a.store(slot(32), "rax");
        a.call("gui.layoutText");
        a.store(slot(88), "rax");
        a.test("rax", "rax");
        a.jcc("ne", cleanup);
        a.load("r10", slot(64));
        for (let i = 0; i < 10; i++) {
            a.load("rax", slot(96 + i * 8));
            a.store({ base: "r10", disp: 64 + i * 8 }, "rax");
        }
        a.label(cleanup);
        a.load("rcx", slot(80));
        a.call("gui.textFontsFree");
        a.load("rax", slot(88));
        a.jmp(done);
        a.label(invalid);
        a.mov("rax", -6);
        a.label(done);
    });
    layoutRenderer(b);
    drawStyledRuns(b);
}

function textPacketValidation(b: RuntimeBuilder) {
    b.fn("gui.checkText", 104, (a) => {
        // record, packet, packet bytes, first payload byte. Validate before
        // forming any borrowed string/table pointer, even on private packets.
        a.mov("r10", "rcx");
        a.store(slot(32), "rdx");
        a.store(slot(40), "r8");
        a.store(slot(48), "r9");
        const fail = a.unique("fail"),
            done = a.unique("done");
        a.load("rax", { base: "r10" }, 32);
        a.cmp("rax", 6);
        a.jcc("ne", fail);
        for (let i = 0; i < 14; i++) {
            a.load("rax", number(i));
            a.shl("rax", 1);
            a.shr("rax", 1);
            a.mov("r11", 0x41d0000000000000n);
            a.cmp("rax", "r11");
            a.jcc("a", fail);
        }
        a.mov("rax", -1);
        a.cvtsi2sd("xmm1", "rax");
        a.movsd("xmm0", number(2));
        a.ucomisd("xmm0", "xmm1");
        a.jcc("b", fail);
        a.mov("rax", 1048576);
        a.cvtsi2sd("xmm1", "rax");
        for (const i of [2, 4, 5]) {
            a.movsd("xmm0", number(i));
            a.ucomisd("xmm0", "xmm1");
            a.jcc("a", fail);
            if (i !== 2) {
                a.ucomisd("xmm0", zero);
                a.jcc("be", fail);
            }
        }
        for (const i of [11, 12, 13]) {
            a.movsd("xmm0", number(i));
            a.cvttsd2si("rax", "xmm0");
            a.cvtsi2sd("xmm1", "rax");
            a.ucomisd("xmm0", "xmm1");
            a.jcc("ne", fail);
            a.cmp("rax", 0);
            a.jcc("l", fail);
            a.store(slot(56 + (i - 11) * 8), "rax");
        }
        // A legacy plain-text command has no extension fields.
        const extended = a.unique("extended");
        a.load("rax", slot(56));
        a.test("rax", "rax");
        a.jcc("ne", extended);
        for (const at of [64, 72]) {
            a.load("rax", slot(at));
            a.test("rax", "rax");
            a.jcc("ne", fail);
        }
        a.label(extended);
        a.load("rax", slot(56));
        a.cmp("rax", 95);
        a.jcc("a", fail);
        const plain = a.unique("plain");
        a.test("rax", "rax");
        a.jcc("e", plain);
        a.mov("r11", "rax");
        a.and("r11", 1);
        a.test("r11", "r11");
        a.jcc("e", fail);
        a.mov("r11", "rax");
        a.and("r11", 6);
        const noWrap = a.unique("noWrap");
        a.test("r11", "r11");
        a.jcc("e", noWrap);
        a.and("rax", 24);
        a.test("rax", "rax");
        a.jcc("ne", fail);
        a.label(noWrap);
        a.label(plain);
        a.load("rax", slot(48));
        a.store(slot(80), "rax");
        for (const field of [4, 120, 124]) {
            a.load("rax", { base: "r10", disp: field }, 32);
            const empty = a.unique("empty"),
                scan = a.unique("scan"),
                end = a.unique("end"),
                maximum = a.unique("maximum");
            a.test("rax", "rax");
            a.jcc("e", empty);
            a.load("r11", slot(48));
            a.cmp("rax", "r11");
            a.jcc("b", fail);
            a.store(slot(88), "rax");
            a.label(scan);
            a.load("r11", slot(40));
            a.cmp("rax", "r11");
            a.jcc("ae", fail);
            a.load("rdx", slot(32));
            a.add("rdx", "rax");
            a.load("r11", { base: "rdx" }, 8);
            a.test("r11", "r11");
            a.jcc("e", end);
            a.add("rax", 1);
            a.jmp(scan);
            a.label(end);
            if (field === 4) {
                a.mov("r11", "rax");
                a.load("rdx", slot(88));
                a.sub("r11", "rdx");
                a.store(slot(96), "r11");
            }
            a.add("rax", 1);
            a.load("r11", slot(80));
            a.cmp("rax", "r11");
            a.jcc("be", maximum);
            a.store(slot(80), "rax");
            a.label(maximum);
            a.label(empty);
            if (field === 4) {
                // Text must have explicit storage, including an empty string.
                a.load("rax", { base: "r10", disp: 4 }, 32);
                a.test("rax", "rax");
                a.jcc("e", fail);
            }
        }
        a.load("rax", slot(72));
        a.cmp("rax", 4096);
        a.jcc("a", fail);
        const noSpans = a.unique("noSpans"),
            loop = a.unique("span");
        a.test("rax", "rax");
        a.jcc("e", noSpans);
        a.load("rdx", slot(64));
        a.mov("r11", "rdx");
        a.and("r11", 3);
        a.test("r11", "r11");
        a.jcc("ne", fail);
        a.load("r11", slot(80));
        a.cmp("rdx", "r11");
        a.jcc("b", fail);
        a.shl("rax", 4);
        a.add("rax", "rdx");
        a.load("r11", slot(40));
        a.cmp("rax", "r11");
        a.jcc("a", fail);
        a.load("r11", slot(32));
        a.add("rdx", "r11");
        a.label(loop);
        a.load("rax", { base: "rdx" }, 32);
        a.load("r8", { base: "rdx", disp: 4 }, 32);
        a.cmp("rax", "r8");
        a.jcc("ae", fail);
        a.load("r11", slot(96));
        a.cmp("r8", "r11");
        a.jcc("a", fail);
        a.load("r11", { base: "rdx", disp: 12 }, 32);
        a.test("r11", "r11");
        a.jcc("ne", fail);
        a.load("r9", { base: "r10", disp: 4 }, 32);
        a.load("r11", slot(32));
        a.add("r9", "r11");
        for (const reg of ["rax", "r8"] as const) {
            a.mov("r11", "r9");
            a.add("r11", reg);
            a.load("r11", { base: "r11" }, 8);
            a.and("r11", 0xc0);
            a.cmp("r11", 0x80);
            a.jcc("e", fail);
        }
        a.add("rdx", 16);
        a.load("rax", slot(72));
        a.sub("rax", 1);
        a.store(slot(72), "rax");
        a.jcc("ne", loop);
        a.label(noSpans);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(fail);
        a.mov("rax", -6);
        a.label(done);
    });
}

function layoutRenderer(b: RuntimeBuilder) {
    // cr (zero for measure), record, packet, font owners*, result* (optional).
    b.fn("gui.layoutText", 456, (a) => {
        for (const [offset, reg] of [
            [64, "rcx"],
            [72, "rdx"],
            [80, "r8"],
            [88, "r9"],
        ] as const)
            a.store(slot(offset), reg);
        a.load("rax", slot(496));
        a.store(slot(96), "rax");
        a.mov("rax", 0);
        for (const at of [
            104, 112, 120, 128, 136, 144, 152, 160, 168, 176, 184, 192, 200,
            208, 216, 224, 232,
        ])
            a.store(slot(at), "rax");
        const fail = a.unique("fail"),
            cleanup = a.unique("cleanup"),
            loop = a.unique("line"),
            success = a.unique("success");
        a.call("gui.textCreate");
        a.store(slot(104), "rax");
        a.test("rax", "rax");
        a.jcc("e", fail);
        a.load("r10", slot(72));
        a.movsd("xmm0", number(11));
        a.cvttsd2si("rax", "xmm0");
        a.store(slot(136), "rax");
        // Pango has no no-wrap mode: leave width unset for unellipsized
        // paragraphs and apply their alignment to each visual line ourselves.
        a.and("rax", 30);
        const unbounded = a.unique("unbounded"),
            configured = a.unique("configured");
        a.test("rax", "rax");
        a.jcc("e", unbounded);
        a.movsd("xmm0", number(2));
        a.ucomisd("xmm0", zero);
        a.jcc("be", unbounded);
        a.mulsd("xmm0", unit);
        a.cvttsd2si("rdx", "xmm0");
        call(a, "pango_layout_set_width", [slot(104), "rdx"]);
        a.load("rax", slot(136));
        a.shr("rax", 1);
        a.and("rax", 3);
        a.sub("rax", 1);
        // none is irrelevant while ellipsizing; use word-char as its wrap mode.
        const wrapping = a.unique("wrapping");
        a.cmp("rax", 0);
        a.jcc("ge", wrapping);
        a.mov("rax", 2);
        a.label(wrapping);
        call(a, "pango_layout_set_wrap", [slot(104), "rax"]);
        a.load("rax", slot(136));
        a.shr("rax", 3);
        a.and("rax", 3);
        call(a, "pango_layout_set_ellipsize", [slot(104), "rax"]);
        a.load("rax", slot(136));
        a.shr("rax", 5);
        call(a, "pango_layout_set_alignment", [slot(104), "rax"]);
        a.jmp(configured);
        a.label(unbounded);
        a.label(configured);
        call(a, "pango_layout_set_auto_dir", [slot(104), 0]);
        textAttributes(a, fail);
        call(a, "pango_layout_get_iter", [slot(104)]);
        a.store(slot(112), "rax");
        a.test("rax", "rax");
        a.jcc("e", fail);
        a.label(loop);
        a.lea("rdx", slot(240));
        a.lea("r8", slot(256));
        call(a, "pango_layout_iter_get_line_extents", [slot(112), "rdx", "r8"]);
        call(a, "pango_layout_iter_get_baseline", [slot(112)]);
        signed(a);
        a.store(slot(272), "rax");
        // Normalize each line's logical top to index * explicit lineHeight.
        a.load("r10", slot(72));
        a.movsd("xmm0", slot(144));
        a.mulsd("xmm0", number(5));
        a.storesd(slot(280), "xmm0");
        for (const [source, dest] of [
            [256, 288],
            [264, 296],
            [240, 304],
            [244, 312],
            [248, 320],
            [252, 328],
            [260, 336],
            [272, 344],
        ] as const) {
            a.load("rax", slot(source), 32);
            signed(a);
            a.cvtsi2sd("xmm0", "rax");
            a.divsd("xmm0", unit);
            a.storesd(slot(dest), "xmm0");
        }
        // For an unconstrained paragraph, logical x is zero. Align using its
        // actual shaped width, including spaces, rather than glyph ink width.
        a.load("rax", slot(136));
        a.and("rax", 30);
        const aligned = a.unique("aligned");
        a.test("rax", "rax");
        a.jcc("ne", aligned);
        a.load("r10", slot(72));
        a.movsd("xmm0", number(2));
        a.ucomisd("xmm0", zero);
        a.jcc("b", aligned);
        a.subsd("xmm0", slot(296));
        a.load("rax", slot(136));
        a.shr("rax", 5);
        a.test("rax", "rax");
        a.jcc("e", aligned);
        const endAlign = a.unique("endAlign");
        a.cmp("rax", 2);
        a.jcc("e", endAlign);
        a.mulsd("xmm0", { rip: "gui.render.constants", addend: 8 });
        a.label(endAlign);
        a.storesd(slot(288), "xmm0");
        // Ink x from Pango includes its old alignment, which was zero here.
        a.addsd("xmm0", slot(304));
        a.storesd(slot(304), "xmm0");
        a.label(aligned);
        for (const dest of [312, 344]) {
            a.movsd("xmm0", slot(dest));
            a.subsd("xmm0", slot(336));
            a.addsd("xmm0", slot(280));
            a.storesd(slot(dest), "xmm0");
        }
        a.movsd("xmm0", slot(144));
        a.ucomisd("xmm0", zero);
        const later = a.unique("later");
        a.jcc("ne", later);
        a.movsd("xmm0", slot(344));
        a.storesd(slot(224), "xmm0");
        a.movsd("xmm0", slot(288));
        a.storesd(slot(160), "xmm0");
        a.addsd("xmm0", slot(296));
        a.storesd(slot(176), "xmm0");
        a.label(later);
        updateEdge(a, 160, 288, false); // logical left
        a.movsd("xmm0", slot(288));
        a.addsd("xmm0", slot(296));
        a.storesd(slot(352), "xmm0");
        updateEdge(a, 176, 352, true); // logical right
        a.load("r10", slot(72));
        a.movsd("xmm0", number(2));
        a.ucomisd("xmm0", zero);
        const noInk = a.unique("noInk");
        a.jcc("e", noInk);
        a.movsd("xmm0", slot(320));
        a.ucomisd("xmm0", zero);
        a.jcc("be", noInk);
        a.movsd("xmm0", slot(328));
        a.ucomisd("xmm0", zero);
        a.jcc("be", noInk);
        a.load("rax", slot(152));
        a.test("rax", "rax");
        const hadInk = a.unique("hadInk");
        a.jcc("ne", hadInk);
        for (const [to, from] of [
            [192, 304],
            [200, 312],
            [208, 304],
            [216, 312],
        ] as const) {
            a.movsd("xmm0", slot(from));
            a.storesd(slot(to), "xmm0");
        }
        a.mov("rax", 1);
        a.store(slot(152), "rax");
        a.label(hadInk);
        updateEdge(a, 192, 304, false);
        updateEdge(a, 200, 312, false);
        a.movsd("xmm0", slot(304));
        a.addsd("xmm0", slot(320));
        a.storesd(slot(352), "xmm0");
        updateEdge(a, 208, 352, true);
        a.movsd("xmm0", slot(312));
        a.addsd("xmm0", slot(328));
        a.storesd(slot(352), "xmm0");
        updateEdge(a, 216, 352, true);
        a.label(noInk);
        const measured = a.unique("measured");
        a.load("rax", slot(64));
        a.test("rax", "rax");
        a.jcc("e", measured);
        a.load("r10", slot(72));
        a.movsd("xmm0", number(2));
        a.ucomisd("xmm0", zero);
        a.jcc("e", measured);
        a.movsd("xmm0", number(0));
        a.addsd("xmm0", slot(288));
        a.storesd(slot(360), "xmm0");
        a.movsd("xmm0", number(1));
        a.addsd("xmm0", slot(344));
        a.storesd(slot(368), "xmm0");
        const opaque = a.unique("opaqueLine"),
            styled = a.unique("styledLine");
        a.load("rax", slot(120));
        a.test("rax", "rax");
        a.jcc("ne", styled);
        a.movsd("xmm0", number(10));
        a.ucomisd("xmm0", one);
        a.jcc("e", opaque);
        a.label(styled);
        // Anchor the run coordinates to the original Pango line, then use
        // the same aligned origin and explicit baseline as the ordinary draw.
        a.load("rax", slot(256), 32);
        signed(a);
        a.store(slot(376), "rax");
        a.load("rax", slot(272));
        a.store(slot(384), "rax");
        a.load("rcx", slot(64));
        a.load("rdx", slot(112));
        a.load("r8", slot(72));
        a.lea("r9", slot(360));
        a.call("gui.drawStyledRuns");
        a.jmp(measured);
        a.label(opaque);
        call(a, "cairo_move_to", [slot(64), double(360), double(368)]);
        a.load("r10", slot(72));
        call(a, "cairo_set_source_rgba", [
            slot(64),
            ...[7, 8, 9, 10].map((i) => ({ double: number(i) })),
        ]);
        call(a, "pango_layout_iter_get_line_readonly", [slot(112)]);
        call(a, "pango_cairo_show_layout_line", [slot(64), "rax"]);
        a.label(measured);
        a.movsd("xmm0", slot(144));
        a.addsd("xmm0", { rip: "gui.render.constants", addend: 56 });
        a.storesd(slot(144), "xmm0");
        call(a, "pango_layout_iter_next_line", [slot(112)]);
        a.shl("rax", 32);
        a.shr("rax", 32);
        a.test("rax", "rax");
        a.jcc("ne", loop);
        a.load("r10", slot(72));
        a.movsd("xmm0", slot(144));
        a.mulsd("xmm0", number(5));
        a.storesd(slot(184), "xmm0");
        a.movsd("xmm0", slot(176));
        a.subsd("xmm0", slot(160));
        a.storesd(slot(176), "xmm0");
        for (const [right, left] of [
            [208, 192],
            [216, 200],
        ] as const) {
            a.movsd("xmm0", slot(right));
            a.subsd("xmm0", slot(left));
            a.storesd(slot(right), "xmm0");
        }
        a.movsd("xmm0", number(2));
        a.ucomisd("xmm0", zero);
        const nonzero = a.unique("nonzero");
        a.jcc("ne", nonzero);
        a.mov("rax", 0);
        for (const at of [160, 176]) a.store(slot(at), "rax");
        a.label(nonzero);
        a.load("r10", slot(96));
        a.test("r10", "r10");
        a.jcc("e", success);
        for (const [i, at] of [
            160, 168, 176, 184, 192, 200, 208, 216, 224, 144,
        ].entries()) {
            a.load("rax", slot(at));
            a.store({ base: "r10", disp: i * 8 }, "rax");
        }
        a.label(success);
        a.mov("rax", 0);
        a.store(slot(232), "rax");
        a.jmp(cleanup);
        a.label(fail);
        a.mov("rax", -6);
        a.store(slot(232), "rax");
        a.label(cleanup);
        for (const [at, name] of [
            [112, "pango_layout_iter_free"],
            [120, "pango_attr_list_unref"],
            [104, "g_object_unref"],
        ] as const) {
            a.load("rcx", slot(at));
            a.test("rcx", "rcx");
            const skip = a.unique("skip");
            a.jcc("e", skip);
            call(a, name, ["rcx"]);
            a.label(skip);
        }
        a.load("rax", slot(232));
    });
}

function drawStyledRuns(b: RuntimeBuilder) {
    const channelScale = { rip: "gui.text.channelScale" };
    b.data(channelScale.rip, new Uint8Array(new Float64Array([65535]).buffer));
    // Pango owns the runs, fonts and effective attributes. Draw the original
    // glyphs at the iterator's coordinates and apply opacity to the resulting
    // Cairo group, so intrinsic-color glyphs honor it too.
    b.fn("gui.drawStyledRuns", 184, (a) => {
        const context = slot(48),
            iterator = slot(56),
            record = slot(64),
            origin = slot(72),
            glyphs = slot(80),
            font = slot(88),
            rgba = 96,
            runBounds = slot(128),
            x = slot(144),
            y = slot(152);
        a.store(context, "rcx");
        a.store(iterator, "rdx");
        a.store(record, "r8");
        a.store(origin, "r9");
        const run = a.unique("run"),
            attributes = a.unique("attributes"),
            nextAttribute = a.unique("nextAttribute"),
            foreground = a.unique("foreground"),
            draw = a.unique("draw"),
            ungrouped = a.unique("ungrouped"),
            advance = a.unique("advance"),
            done = a.unique("done");
        a.label(run);
        call(a, "pango_layout_iter_get_run_readonly", [iterator]);
        a.test("rax", "rax");
        a.jcc("e", done); // Pango's virtual run at the end of this line
        a.load("rdx", { base: "rax", disp: 8 }); // PangoGlyphItem.glyphs
        a.store(glyphs, "rdx");
        a.load("rax", { base: "rax" }); // PangoGlyphItem.item
        a.load("rdx", { base: "rax", disp: 32 }); // PangoItem.analysis.font
        a.store(font, "rdx");
        a.load("r8", { base: "rax", disp: 56 }); // analysis.extra_attrs
        a.load("r10", record);
        for (let i = 0; i < 4; i++) {
            a.movsd("xmm0", number(7 + i));
            a.storesd(slot(rgba + i * 8), "xmm0");
        }
        a.label(attributes);
        a.test("r8", "r8");
        a.jcc("e", draw);
        a.load("r10", { base: "r8" }); // GSList.data points to PangoAttribute
        a.load("rax", { base: "r10" }); // PangoAttribute.klass
        a.load("rax", { base: "rax" }, 32);
        a.cmp("rax", 9); // PANGO_ATTR_FOREGROUND
        a.jcc("e", foreground);
        a.cmp("rax", 24); // PANGO_ATTR_FOREGROUND_ALPHA
        a.jcc("ne", nextAttribute);
        a.load("rax", { base: "r10", disp: 16 }, 32); // PangoAttrInt.value
        a.cvtsi2sd("xmm0", "rax");
        a.divsd("xmm0", channelScale);
        a.storesd(slot(rgba + 24), "xmm0");
        a.jmp(nextAttribute);
        a.label(foreground);
        for (let i = 0; i < 3; i++) {
            a.load("rax", { base: "r10", disp: 16 + i * 2 }, 16);
            a.cvtsi2sd("xmm0", "rax");
            a.divsd("xmm0", channelScale);
            a.storesd(slot(rgba + i * 8), "xmm0");
        }
        a.label(nextAttribute);
        a.load("r8", { base: "r8", disp: 8 }); // GSList.next
        a.jmp(attributes);
        a.label(draw);
        a.movsd("xmm0", slot(rgba + 24));
        a.ucomisd("xmm0", zero);
        a.jcc("be", advance);
        a.lea("r8", runBounds);
        call(a, "pango_layout_iter_get_run_extents", [iterator, 0, "r8"]);
        a.load("rax", runBounds, 32);
        signed(a);
        a.load("r10", origin);
        a.load("rdx", { base: "r10", disp: 16 });
        a.sub("rax", "rdx");
        a.cvtsi2sd("xmm0", "rax");
        a.divsd("xmm0", unit);
        a.addsd("xmm0", { base: "r10" });
        a.storesd(x, "xmm0");
        call(a, "pango_layout_iter_get_run_baseline", [iterator]);
        signed(a);
        a.load("r10", origin);
        a.load("rdx", { base: "r10", disp: 24 });
        a.sub("rax", "rdx");
        a.cvtsi2sd("xmm0", "rax");
        a.divsd("xmm0", unit);
        a.addsd("xmm0", { base: "r10", disp: 8 });
        a.storesd(y, "xmm0");
        a.movsd("xmm0", slot(rgba + 24));
        a.ucomisd("xmm0", one);
        a.jcc("ae", ungrouped);
        call(a, "cairo_push_group", [context]);
        a.label(ungrouped);
        call(a, "cairo_move_to", [context, { double: x }, { double: y }]);
        call(a, "cairo_set_source_rgba", [
            context,
            double(rgba),
            double(rgba + 8),
            double(rgba + 16),
            { double: one },
        ]);
        call(a, "pango_cairo_show_glyph_string", [context, font, glyphs]);
        a.movsd("xmm0", slot(rgba + 24));
        a.ucomisd("xmm0", one);
        a.jcc("ae", advance);
        call(a, "cairo_pop_group_to_source", [context]);
        call(a, "cairo_paint_with_alpha", [context, double(rgba + 24)]);
        a.label(advance);
        call(a, "pango_layout_iter_next_run", [iterator]);
        a.shl("rax", 32);
        a.shr("rax", 32);
        a.test("rax", "rax");
        a.jcc("ne", run);
        a.label(done);
    });
}

function updateEdge(
    a: Assembler,
    target: number,
    source: number,
    maximum: boolean,
) {
    a.movsd("xmm0", slot(source));
    a.ucomisd("xmm0", slot(target));
    const keep = a.unique("keep");
    a.jcc(maximum ? "be" : "ae", keep);
    a.storesd(slot(target), "xmm0");
    a.label(keep);
}

function textAttributes(a: Assembler, fail: string) {
    a.load("r10", slot(72));
    a.movsd("xmm0", number(13));
    a.cvttsd2si("rax", "xmm0");
    a.store(slot(128), "rax");
    const done = a.unique("attributesDone"),
        loop = a.unique("attribute");
    a.test("rax", "rax");
    a.jcc("e", done);
    a.movsd("xmm0", number(12));
    a.cvttsd2si("rax", "xmm0");
    a.load("r11", slot(80));
    a.add("rax", "r11");
    a.store(slot(376), "rax");
    call(a, "pango_attr_list_new", []);
    a.store(slot(120), "rax");
    a.test("rax", "rax");
    a.jcc("e", fail);
    a.label(loop);
    for (const alpha of [false, true]) {
        a.load("r10", slot(376));
        a.load("rax", { base: "r10", disp: 8 }, 32);
        for (const [i, reg] of (alpha
            ? ["rcx"]
            : ["rcx", "rdx", "r8"]
        ).entries()) {
            a.mov(reg as "rcx" | "rdx" | "r8", "rax");
            if (!alpha) a.shr(reg as "rcx" | "rdx" | "r8", 24 - i * 8);
            a.and(reg as "rcx" | "rdx" | "r8", 255);
            a.mov("r11", 257);
            a.imul(reg as "rcx" | "rdx" | "r8", "r11");
        }
        // Arguments already in Win64 registers. The typed thunk owns conversion.
        a.call(
            "gui.abi." +
                (alpha
                    ? "pango_attr_foreground_alpha_new"
                    : "pango_attr_foreground_new"),
        );
        a.test("rax", "rax");
        a.jcc("e", fail);
        a.load("r10", slot(376));
        a.load("r11", { base: "r10" }, 32);
        a.store({ base: "rax", disp: 8 }, "r11", 32);
        a.load("r11", { base: "r10", disp: 4 }, 32);
        a.store({ base: "rax", disp: 12 }, "r11", 32);
        call(a, "pango_attr_list_change", [slot(120), "rax"]);
    }
    a.load("rax", slot(376));
    a.add("rax", 16);
    a.store(slot(376), "rax");
    a.load("rax", slot(128));
    a.sub("rax", 1);
    a.store(slot(128), "rax");
    a.jcc("ne", loop);
    call(a, "pango_layout_set_attributes", [slot(104), slot(120)]);
    a.label(done);
}
