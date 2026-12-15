import { RuntimeBuilder, slot } from "./abi.js";
import {
    GuiControl as C,
    GuiEvent as E,
    guiControlSlots,
    guiTextBytes,
} from "./gui-input-records.js";
import { windowControl } from "./gui-input.js";
import { guiSystemCall } from "./gui-abi.js";
import { renderCall as call } from "./gui-render-api.js";

export const guiTextCalls: [string, string, string][] = [
    ...[
        ["gtk_text_buffer_get_insert", "p"],
        ["gtk_text_buffer_get_selection_bound", "p"],
        ["gtk_text_buffer_get_iter_at_mark", "ppp"],
        ["gtk_text_buffer_get_iter_at_offset", "ppp"],
        ["gtk_text_buffer_get_end_iter", "pp"],
        ["gtk_text_iter_get_offset", "p"],
        ["gtk_text_buffer_delete", "ppp"],
        ["gtk_text_buffer_insert", "pppp"],
        ["gtk_text_buffer_select_range", "ppp"],
        ["gtk_text_buffer_create_mark", "pppp"],
        ["gtk_text_buffer_move_mark", "ppp"],
        ["gtk_text_buffer_delete_mark", "pp"],
        ["gtk_text_view_get_visible_rect", "pp"],
        ["gtk_text_view_get_iter_at_location", "pppp"],
        ["gtk_text_view_get_iter_location", "ppp"],
        ["gtk_text_view_scroll_to_iter", "ppdpdd"],
        ["gtk_scrollable_get_hadjustment", "p"],
        ["gtk_scrollable_get_vadjustment", "p"],
        ["gtk_adjustment_get_value", "p"],
        ["gtk_adjustment_set_value", "pd"],
        ["gtk_widget_get_clipboard", "p"],
        ["gdk_content_provider_new_for_bytes", "pp"],
        ["gdk_content_provider_new_typed", "pp"],
        ["gdk_content_provider_new_union", "pp"],
        ["gdk_clipboard_set_content", "pp"],
    ].map(
        ([name, sig]) =>
            ["libgtk-4.so.1", name!, sig!] as [string, string, string],
    ),
    ["libglib-2.0.so.0", "g_utf8_validate", "ppp"],
    ["libglib-2.0.so.0", "g_idle_add_full", "pppp"],
    ["libglib-2.0.so.0", "g_source_remove", "p"],
    ["libglib-2.0.so.0", "g_bytes_new", "pp"],
    ["libglib-2.0.so.0", "g_bytes_unref", "p"],
];

const guiClipboardUnits = 1048576;
const guiClipboardBytes = guiClipboardUnits * 3;
const at = (base: "r10" | "r11", disp: number) => ({ base, disp });

/** All helpers are leaf with respect to the managed heap. No native allocation,
 * mark, source or clipboard provider retains a borrowed managed pointer. */
export function guiText(b: RuntimeBuilder) {
    for (const [lib, name, sig] of guiTextCalls)
        guiSystemCall(b, lib, name, sig);
    textBuffers(b);
    // Copies a complete bounded UTF-8 payload plus NUL. An undersized caller
    // gets -2 and no partial text, so take() can retain the FIFO record.
    b.fn("gui.input.copyText", 8, (a) => {
        const scan = a.unique("scan"),
            copy = a.unique("copy"),
            loop = a.unique("loop"),
            done = a.unique("done"),
            short = a.unique("short");
        a.mov("rax", 0);
        a.label(scan);
        a.cmp("rax", guiTextBytes + 1);
        a.jcc("ae", short);
        a.mov("r10", "rdx");
        a.add("r10", "rax");
        a.load("r11", { base: "r10" }, 8);
        a.test("r11", "r11");
        a.jcc("e", copy);
        a.add("rax", 1);
        a.jmp(scan);
        a.label(copy);
        a.mov("r10", "rax");
        a.add("r10", 65);
        a.cmp("r10", "r8");
        a.jcc("a", short);
        a.store({ base: "rcx", disp: 56 }, "rax", 32);
        a.add("rcx", 64);
        a.add("rax", 1);
        a.label(loop);
        a.load("r11", { base: "rdx" }, 8);
        a.store({ base: "rcx" }, "r11", 8);
        a.add("rcx", 1);
        a.add("rdx", 1);
        a.sub("rax", 1);
        a.jcc("ne", loop);
        a.mov("rax", 1);
        a.jmp(done);
        a.label(short);
        a.mov("rax", -2);
        a.label(done);
    });
    // GtkTextIter is an opaque 80-byte public ABI struct on the x64 baseline.
    // Both iterators and the returned GLib allocation are native call-local.
    b.fn("gui.input.bufferText", 232, (a) => {
        a.store(slot(48), "rcx");
        a.lea("rdx", slot(64));
        a.lea("r8", slot(144));
        call(a, "gtk_text_buffer_get_bounds", [slot(48), "rdx", "r8"]);
        a.lea("rdx", slot(64));
        a.lea("r8", slot(144));
        call(a, "gtk_text_buffer_get_text", [slot(48), "rdx", "r8", 1]);
    });
    // RCX=valid GTK UTF-8, RDX=byte length or -1 for NUL termination.
    // Count UTF-16 units, not GTK character offsets. The clipboard has a separate
    // byte bound; control callbacks keep their original textUnits entry point.
    // Reject overlong spans and embedded NUL without scanning past explicit lengths.
    for (const [name, maxBytes] of [
        ["textUnits", guiTextBytes],
        ["clipboardUnits", guiClipboardBytes],
    ] as const) {
        b.fn("gui.input." + name, 8, (a) => {
            a.mov("rax", 0);
            a.mov("r9", 0);
            const loop = a.unique("loop"),
                next = a.unique("next"),
                done = a.unique("done"),
                bad = a.unique("bad");
            a.label(loop);
            a.cmp("r9", "rdx");
            a.jcc("e", done);
            a.cmp("r9", maxBytes);
            a.jcc("a", bad);
            a.mov("r10", "rcx");
            a.add("r10", "r9");
            a.load("r11", { base: "r10" }, 8);
            a.test("r11", "r11");
            const nonzero = a.unique("nonzero");
            a.jcc("ne", nonzero);
            a.cmp("rdx", -1);
            a.jcc("e", done);
            a.jmp(bad);
            a.label(nonzero);
            a.cmp("r11", 0x80);
            a.jcc("b", next);
            a.cmp("r11", 0xc0);
            const advance = a.unique("advance");
            a.jcc("b", advance);
            a.cmp("r11", 0xf0);
            a.jcc("b", next);
            a.add("rax", 1); // supplementary scalar = two UTF-16 units
            a.label(next);
            a.add("rax", 1);
            a.label(advance);
            a.add("r9", 1);
            a.jmp(loop);
            a.label(bad);
            a.mov("rax", -1);
            a.label(done);
        });
    }
    // RCX=valid UTF-8; RDX=position; R8=0: characters -> UTF-16,
    // R8=1: UTF-16 -> characters. Also return byte offset in RDX.
    b.fn("gui.text.position", 8, (a) => {
        a.mov("r9", 0); // characters
        a.mov("r10", 0); // units
        a.mov("r11", 0); // bytes
        const loop = a.unique("loop"),
            units = a.unique("units"),
            check = a.unique("check"),
            bad = a.unique("bad"),
            done = a.unique("done"),
            found = a.unique("found");
        a.label(loop);
        a.mov("rax", "r9");
        a.test("r8", "r8");
        a.jcc("e", check);
        a.mov("rax", "r10");
        a.label(check);
        a.cmp("rax", "rdx");
        a.jcc("e", found);
        a.jcc("a", bad);
        a.load("rax", { base: "rcx" }, 8);
        a.test("rax", "rax");
        a.jcc("e", bad);
        a.add("r9", 1);
        a.add("r10", 1);
        for (const [limit, bytes] of [
            [0x80, 1],
            [0xe0, 2],
            [0xf0, 3],
        ] as const) {
            const next = a.unique("next");
            a.cmp("rax", limit);
            a.jcc("ae", next);
            a.add("rcx", bytes);
            a.add("r11", bytes);
            a.jmp(loop);
            a.label(next);
        }
        a.add("r10", 1);
        a.add("rcx", 4);
        a.add("r11", 4);
        a.jmp(loop);
        a.label(found);
        a.test("r8", "r8");
        a.jcc("e", units);
        a.mov("rax", "r9");
        a.jmp(done);
        a.label(units);
        a.mov("rax", "r10");
        a.jmp(done);
        a.label(bad);
        a.mov("rax", -1);
        a.label(done);
        a.mov("rdx", "r11");
    });

    // RCX=packet, RDX=capacity. Validate the entire explicit UTF-8 payload
    // (including its terminator) before any native mutation. Returns units/-2.
    for (const [name, maxBytes, maxUnits, counter] of [
        ["payload", guiTextBytes, 65535, "textUnits"],
        [
            "clipboardPayload",
            guiClipboardBytes,
            guiClipboardUnits,
            "clipboardUnits",
        ],
    ] as const) {
        b.fn("gui.text." + name, 72, (a) => {
            a.store(slot(48), "rcx");
            const bad = a.unique("bad"),
                done = a.unique("done");
            a.load("rax", { base: "rcx", disp: 56 }, 32);
            a.cmp("rax", maxBytes);
            a.jcc("a", bad);
            a.add("rax", 65);
            a.cmp("rax", "rdx");
            a.jcc("a", bad);
            a.add("rax", "rcx");
            a.load("rax", { base: "rax", disp: -1 }, 8);
            a.test("rax", "rax");
            a.jcc("ne", bad);
            a.load("rdx", { base: "rcx", disp: 56 }, 32);
            a.add("rcx", 64);
            call(a, "g_utf8_validate", ["rcx", "rdx", 0]);
            a.shl("rax", 32);
            a.shr("rax", 32);
            a.test("rax", "rax");
            a.jcc("e", bad);
            a.load("rcx", slot(48));
            a.load("rdx", { base: "rcx", disp: 56 }, 32);
            a.add("rcx", 64);
            a.call("gui.input." + counter);
            a.cmp("rax", maxUnits);
            a.jcc("be", done);
            a.label(bad);
            a.mov("rax", -2);
            a.label(done);
        });
    }

    // RCX=window, RDX=packet. Resolve a live textview by identity, never by a
    // caller-supplied pointer. Returns a native control or zero.
    b.fn("gui.text.find", 8, (a) => {
        a.load("r10", { base: "rcx", disp: 112 });
        a.mov("r9", guiControlSlots);
        const loop = a.unique("loop"),
            next = a.unique("next"),
            bad = a.unique("bad"),
            done = a.unique("done");
        a.test("r10", "r10");
        a.jcc("e", bad);
        a.label(loop);
        for (const [field, word] of [
            [C.id, 10],
            [C.epoch, 11],
        ] as const) {
            a.load("rax", at("r10", field));
            a.load("r11", { base: "rdx", disp: word * 4 }, 32);
            a.cmp("rax", "r11");
            a.jcc("ne", next);
        }
        a.load("rax", at("r10", C.owner));
        a.cmp("rax", "rcx");
        a.jcc("ne", bad);
        a.load("rax", at("r10", C.generation));
        a.load("r11", { base: "rcx", disp: 16 });
        a.cmp("rax", "r11");
        a.jcc("ne", bad);
        a.load("rax", at("r10", C.kind));
        a.cmp("rax", 13);
        a.jcc("ne", bad);
        for (const field of [C.widget, C.buffer, C.attached]) {
            a.load("rax", at("r10", field));
            a.test("rax", "rax");
            a.jcc("e", bad);
        }
        a.mov("rax", "r10");
        a.jmp(done);
        a.label(next);
        a.add("r10", C.size);
        a.sub("r9", 1);
        a.jcc("ne", loop);
        a.label(bad);
        a.mov("rax", 0);
        a.label(done);
    });

    // RCX=control, RDX=packet, R8=capacity. Copy one synchronous native
    // snapshot: full text plus independently converted selection mark offsets.
    b.fn("gui.text.snapshot", 184, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        a.store(slot(64), "r8");
        a.load("rcx", { base: "rcx", disp: C.buffer });
        a.call("gui.input.bufferText");
        a.store(slot(72), "rax");
        const bad = a.unique("bad"),
            free = a.unique("free"),
            done = a.unique("done");
        a.test("rax", "rax");
        a.jcc("e", bad);
        for (const [getter, word] of [
            ["gtk_text_buffer_get_selection_bound", 7],
            ["gtk_text_buffer_get_insert", 8],
        ] as const) {
            a.load("r10", slot(48));
            call(a, getter, [at("r10", C.buffer)]);
            a.store(slot(80), "rax");
            a.load("r10", slot(48));
            a.lea("rdx", slot(96));
            call(a, "gtk_text_buffer_get_iter_at_mark", [
                at("r10", C.buffer),
                "rdx",
                slot(80),
            ]);
            a.lea("rcx", slot(96));
            call(a, "gtk_text_iter_get_offset", ["rcx"]);
            a.shl("rax", 32);
            a.shr("rax", 32);
            a.mov("rdx", "rax");
            a.load("rcx", slot(72));
            a.mov("r8", 0);
            a.call("gui.text.position");
            a.load("r10", slot(56));
            a.store(at("r10", word * 4), "rax", 32);
        }
        a.load("rcx", slot(56));
        a.load("rdx", slot(72));
        a.load("r8", slot(64));
        a.call("gui.input.copyText");
        a.store(slot(80), "rax");
        a.jmp(free);
        a.label(bad);
        a.mov("rax", -2);
        a.store(slot(80), "rax");
        a.label(free);
        call(a, "g_free", [slot(72)]);
        a.load("rax", slot(80));
        a.label(done);
    });
    viewport(b);
    append(b);
    b.fn("gui.text.replace", 168, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        a.call("gui.text.cancel");
        a.load("r10", slot(48));
        call(a, "gtk_text_buffer_set_text", [
            at("r10", C.buffer),
            slot(56),
            -1,
        ]);
        a.load("r10", slot(48));
        a.lea("rdx", slot(80));
        call(a, "gtk_text_buffer_get_iter_at_offset", [
            at("r10", C.buffer),
            "rdx",
            0,
        ]);
        a.load("r10", slot(48));
        a.lea("rdx", slot(80));
        a.mov("r8", "rdx");
        call(a, "gtk_text_buffer_select_range", [
            at("r10", C.buffer),
            "rdx",
            "r8",
        ]);
        a.mov("rax", 0);
        a.store(slot(64), "rax");
        for (const axis of ["h", "v"]) {
            a.load("r10", slot(48));
            call(a, `gtk_scrollable_get_${axis}adjustment`, [
                at("r10", C.widget),
            ]);
            call(a, "gtk_adjustment_set_value", ["rax", { double: slot(64) }]);
        }
    });
    b.data(
        "gui.clipboard.utf8",
        new TextEncoder().encode("text/plain;charset=utf-8\0"),
    );
    b.fn("gui.text.clipboard", 104, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        a.mov("rcx", "rdx");
        a.mov("rdx", "r8");
        a.call("gui.text.clipboardPayload");
        const done = a.unique("done"),
            bad = a.unique("bad");
        a.test("rax", "rax");
        a.jcc("s", done);
        a.load("r10", slot(48));
        call(a, "gtk_widget_get_clipboard", [at("r10", 0)]);
        a.test("rax", "rax");
        a.jcc("e", bad);
        a.store(slot(64), "rax");
        // Publish the already validated UTF-8 directly. GTK 4.14's string
        // serializer otherwise wraps the X11 selection stream in a converter
        // whose blocking writes can stall a large transfer. The string
        // provider still serves local and legacy text format requests.
        a.load("r10", slot(56));
        a.load("rdx", at("r10", 56), 32);
        a.lea("rcx", at("r10", 64));
        call(a, "g_bytes_new", ["rcx", "rdx"]);
        a.store(slot(88), "rax");
        a.lea("rcx", { rip: "gui.clipboard.utf8" });
        call(a, "gdk_content_provider_new_for_bytes", ["rcx", slot(88)]);
        a.store(slot(72), "rax");
        call(a, "g_bytes_unref", [slot(88)]);
        a.load("rdx", slot(56));
        a.add("rdx", 64);
        call(a, "gdk_content_provider_new_typed", [64, "rdx"]); // G_TYPE_STRING
        a.store(slot(80), "rax");
        // The union copies the array and owns both child references.
        a.lea("rcx", slot(72));
        call(a, "gdk_content_provider_new_union", ["rcx", 2]);
        a.store(slot(72), "rax");
        call(a, "gdk_clipboard_set_content", [slot(64), slot(72)]);
        a.store(slot(88), "rax", 32);
        call(a, "g_object_unref", [slot(72)]);
        a.load("rax", slot(88), 32);
        a.test("rax", "rax");
        a.jcc("e", bad);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(bad);
        a.mov("rax", -2);
        a.label(done);
    });
}

// Pending viewport storage: control, mark, source ID, x/y pixel offsets, follow.
// GTK validates wrapping in higher-priority idles. Restore afterwards; a mark
// tracks the same text through multiple appends before that idle runs.
function viewport(b: RuntimeBuilder) {
    b.fn("gui.text.cancel", 72, (a) => {
        a.store(slot(48), "rcx");
        a.load("rax", { base: "rcx", disp: C.viewport });
        a.store(slot(56), "rax");
        const done = a.unique("done"),
            noSource = a.unique("noSource");
        a.test("rax", "rax");
        a.jcc("e", done);
        a.mov("r10", "rax");
        a.load("rcx", at("r10", 16));
        a.test("rcx", "rcx");
        a.jcc("e", noSource);
        call(a, "g_source_remove", ["rcx"]);
        a.label(noSource);
        a.load("r10", slot(48));
        a.load("r11", slot(56));
        call(a, "gtk_text_buffer_delete_mark", [
            at("r10", C.buffer),
            at("r11", 8),
        ]);
        a.load("r10", slot(48));
        a.mov("rax", 0);
        a.store(at("r10", C.viewport), "rax");
        call(a, "g_free", [slot(56)]);
        a.label(done);
    });
    b.fn("gui.text.captureViewport", 264, (a) => {
        a.store(slot(48), "rcx");
        a.load("rax", { base: "rcx", disp: C.viewport });
        const done = a.unique("done"),
            failed = a.unique("failed");
        a.test("rax", "rax");
        a.jcc("ne", done);
        call(a, "g_try_malloc0", [48]);
        a.test("rax", "rax");
        a.jcc("e", done);
        a.store(slot(56), "rax");
        a.mov("r10", "rax");
        a.load("rax", slot(48));
        a.store(at("r10", 0), "rax");
        a.mov("r10", "rax");
        a.lea("rdx", slot(80));
        call(a, "gtk_text_view_get_visible_rect", [at("r10", C.widget), "rdx"]);
        a.load("r10", slot(48));
        a.lea("rdx", slot(112));
        call(a, "gtk_text_view_get_iter_at_location", [
            at("r10", C.widget),
            "rdx",
            slot(80),
            slot(84),
        ]);
        a.load("r10", slot(48));
        a.lea("rdx", slot(112));
        a.lea("r8", slot(96));
        call(a, "gtk_text_view_get_iter_location", [
            at("r10", C.widget),
            "rdx",
            "r8",
        ]);
        a.load("r10", slot(48));
        a.lea("r8", slot(112));
        call(a, "gtk_text_buffer_create_mark", [
            at("r10", C.buffer),
            0,
            "r8",
            1,
        ]);
        a.test("rax", "rax");
        a.jcc("e", failed);
        a.load("r10", slot(56));
        a.store(at("r10", 8), "rax");
        for (const [axis, rect, dest] of [
            ["h", 96, 24],
            ["v", 100, 32],
        ] as const) {
            a.load("r10", slot(48));
            call(a, `gtk_scrollable_get_${axis}adjustment`, [
                at("r10", C.widget),
            ]);
            call(a, "gtk_adjustment_get_value", ["rax"]);
            a.load("rax", slot(rect), 32);
            a.shl("rax", 32);
            a.sar("rax", 32);
            a.cvtsi2sd("xmm1", "rax");
            a.subsd("xmm0", "xmm1");
            a.load("r10", slot(56));
            a.storesd(at("r10", dest), "xmm0");
        }
        a.load("r10", slot(48));
        a.load("rax", slot(56));
        a.store(at("r10", C.viewport), "rax");
        a.jmp(done);
        a.label(failed);
        call(a, "g_free", [slot(56)]);
        a.mov("rax", 0);
        a.label(done);
    });
    b.fn("gui.text.restoreViewport", 216, (a) => {
        // GLib SysV callback: RDI=owned state. No managed call/GC/JS.
        a.store(slot(48), "rdi");
        a.load("r10", { base: "rdi" });
        a.store(slot(56), "r10");
        a.mov("rax", 0);
        a.store({ base: "rdi", disp: 16 }, "rax");
        a.lea("rdx", slot(112));
        call(a, "gtk_text_buffer_get_iter_at_mark", [
            at("r10", C.buffer),
            "rdx",
            { base: "rdi", disp: 8 },
        ]);
        a.load("r10", slot(56));
        a.lea("rdx", slot(112));
        a.lea("r8", slot(80));
        call(a, "gtk_text_view_get_iter_location", [
            at("r10", C.widget),
            "rdx",
            "r8",
        ]);
        a.load("r10", slot(48));
        a.load("rax", at("r10", 40));
        const preserveViewport = a.unique("preserveViewport"),
            restored = a.unique("restored");
        a.test("rax", "rax");
        a.jcc("e", preserveViewport);
        a.mov("rax", 0);
        a.store(slot(96), "rax");
        a.mov("rax", 0x3ff0000000000000n);
        a.store(slot(104), "rax");
        a.load("r10", slot(56));
        a.lea("rdx", slot(112));
        call(a, "gtk_text_view_scroll_to_iter", [
            at("r10", C.widget),
            "rdx",
            { double: slot(96) },
            1,
            { double: slot(104) },
            { double: slot(104) },
        ]);
        a.jmp(restored);
        a.label(preserveViewport);
        for (const [axis, rect, offset] of [
            ["h", 80, 24],
            ["v", 84, 32],
        ] as const) {
            a.load("r10", slot(56));
            call(a, `gtk_scrollable_get_${axis}adjustment`, [
                at("r10", C.widget),
            ]);
            a.store(slot(64), "rax");
            a.load("rax", slot(rect), 32);
            a.shl("rax", 32);
            a.sar("rax", 32);
            a.cvtsi2sd("xmm0", "rax");
            a.load("r10", slot(48));
            a.addsd("xmm0", at("r10", offset));
            a.storesd(slot(104), "xmm0");
            call(a, "gtk_adjustment_set_value", [
                slot(64),
                { double: slot(104) },
            ]);
        }
        a.label(restored);
        a.load("rcx", slot(56));
        a.call("gui.text.cancel");
        a.mov("rax", 0); // G_SOURCE_REMOVE
    });
}

function append(b: RuntimeBuilder) {
    // RCX=control, RDX=packet, R8=capacity. All fallible validation/allocation
    // precedes buffer mutations; GTK's synchronous signals are muted throughout.
    b.fn("gui.text.append", 344, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        a.mov("rcx", "rdx");
        a.mov("rdx", "r8");
        a.call("gui.text.payload");
        const bad = a.unique("bad"),
            done = a.unique("done"),
            free = a.unique("free"),
            invalidText = a.unique("invalidText");
        a.test("rax", "rax");
        a.jcc("s", done);
        a.store(slot(64), "rax"); // append units
        a.load("r10", slot(56));
        a.load("rax", at("r10", 16), 32);
        a.cmp("rax", 1);
        a.jcc("a", bad);
        a.load("rax", at("r10", 36), 32);
        a.load("r11", slot(48));
        a.load("rdx", at("r11", C.revision));
        a.add("rdx", 1);
        a.cmp("rax", "rdx");
        a.jcc("ne", bad);
        a.cmp("rax", 0x7fffffff);
        a.jcc("a", bad);
        a.load("rcx", at("r11", C.buffer));
        a.call("gui.input.bufferText");
        a.test("rax", "rax");
        a.jcc("e", bad);
        a.store(slot(72), "rax");
        a.mov("rcx", "rax");
        a.mov("rdx", -1);
        a.call("gui.input.textUnits");
        a.cmp("rax", 65535);
        a.jcc("a", invalidText);
        a.store(slot(80), "rax");
        a.load("r10", slot(56));
        a.load("rdx", at("r10", 12), 32);
        a.cmp("rdx", "rax");
        a.jcc("a", invalidText);
        a.sub("rax", "rdx");
        a.load("r11", slot(64));
        a.add("rax", "r11");
        a.cmp("rax", 65535);
        a.jcc("a", invalidText);
        a.load("rcx", slot(72));
        a.mov("r8", 1);
        a.call("gui.text.position");
        a.test("rax", "rax");
        a.jcc("s", invalidText);
        a.store(slot(88), "rax"); // trimmed GTK characters
        // Preserve the two marks independently, including backward direction.
        for (const [getter, dest] of [
            ["gtk_text_buffer_get_insert", 96],
            ["gtk_text_buffer_get_selection_bound", 104],
        ] as const) {
            a.load("r10", slot(48));
            call(a, getter, [at("r10", C.buffer)]);
            a.store(slot(112), "rax");
            a.load("r10", slot(48));
            a.lea("rdx", slot(144));
            call(a, "gtk_text_buffer_get_iter_at_mark", [
                at("r10", C.buffer),
                "rdx",
                slot(112),
            ]);
            a.lea("rcx", slot(144));
            call(a, "gtk_text_iter_get_offset", ["rcx"]);
            a.shl("rax", 32);
            a.shr("rax", 32);
            a.load("r11", slot(88));
            a.sub("rax", "r11");
            const kept = a.unique("kept");
            a.jcc("ns", kept);
            a.mov("rax", 0);
            a.label(kept);
            a.store(slot(dest), "rax");
        }
        a.load("rcx", slot(48));
        a.call("gui.text.captureViewport");
        a.test("rax", "rax");
        a.jcc("e", invalidText);
        a.store(slot(120), "rax");
        // If the visible anchor itself is removed, clamp it to the new start.
        a.load("r10", slot(48));
        a.lea("rdx", slot(144));
        a.load("r11", slot(120));
        call(a, "gtk_text_buffer_get_iter_at_mark", [
            at("r10", C.buffer),
            "rdx",
            at("r11", 8),
        ]);
        a.lea("rcx", slot(144));
        call(a, "gtk_text_iter_get_offset", ["rcx"]);
        a.shl("rax", 32);
        a.shr("rax", 32);
        a.load("r11", slot(88));
        a.cmp("rax", "r11");
        const anchorKept = a.unique("anchorKept");
        a.jcc("ae", anchorKept);
        a.load("r10", slot(120));
        a.mov("rax", 0);
        a.store(at("r10", 24), "rax");
        a.store(at("r10", 32), "rax");
        a.label(anchorKept);
        a.load("r10", slot(48));
        a.mov("rax", 1);
        a.store(at("r10", C.muted), "rax");
        a.load("rax", slot(88));
        const noTrim = a.unique("noTrim");
        a.test("rax", "rax");
        a.jcc("e", noTrim);
        for (const [iter, offset] of [
            [144, 0],
            [224, slot(88)],
        ] as const) {
            a.load("r10", slot(48));
            a.lea("rdx", slot(iter));
            call(a, "gtk_text_buffer_get_iter_at_offset", [
                at("r10", C.buffer),
                "rdx",
                offset,
            ]);
        }
        a.load("r10", slot(48));
        a.lea("rdx", slot(144));
        a.lea("r8", slot(224));
        call(a, "gtk_text_buffer_delete", [at("r10", C.buffer), "rdx", "r8"]);
        a.label(noTrim);
        a.load("r10", slot(56));
        a.load("rax", at("r10", 56), 32);
        const noInsert = a.unique("noInsert");
        a.test("rax", "rax");
        a.jcc("e", noInsert);
        a.load("r10", slot(48));
        a.lea("rdx", slot(144));
        call(a, "gtk_text_buffer_get_end_iter", [at("r10", C.buffer), "rdx"]);
        a.load("r10", slot(48));
        a.lea("rdx", slot(144));
        a.load("r8", slot(56));
        a.add("r8", 64);
        a.load("r11", slot(56));
        call(a, "gtk_text_buffer_insert", [
            at("r10", C.buffer),
            "rdx",
            "r8",
            -1,
        ]);
        a.label(noInsert);
        for (const [iter, offset] of [
            [144, 96],
            [224, 104],
        ] as const) {
            a.load("r10", slot(48));
            a.lea("rdx", slot(iter));
            call(a, "gtk_text_buffer_get_iter_at_offset", [
                at("r10", C.buffer),
                "rdx",
                slot(offset),
            ]);
        }
        a.load("r10", slot(48));
        a.lea("rdx", slot(144));
        a.lea("r8", slot(224));
        call(a, "gtk_text_buffer_select_range", [
            at("r10", C.buffer),
            "rdx",
            "r8",
        ]);
        a.load("r10", slot(48));
        a.load("r11", slot(56));
        a.load("rax", at("r11", 36), 32);
        a.store(at("r10", C.revision), "rax");
        a.mov("rax", 0);
        a.store(at("r10", C.muted), "rax");
        a.load("r10", slot(120));
        a.load("rax", at("r11", 16), 32);
        a.test("rax", "rax");
        const noFollow = a.unique("noFollow");
        a.jcc("e", noFollow);
        // A pending follow target is already bottom-aligned. A subsequent
        // default append preserves that target/alignment until the idle runs;
        // the original viewport's pixel offsets no longer describe this mark.
        a.store(at("r10", 40), "rax");
        a.load("r10", slot(48));
        a.lea("rdx", slot(144));
        call(a, "gtk_text_buffer_get_end_iter", [at("r10", C.buffer), "rdx"]);
        a.load("r10", slot(48));
        a.load("r11", slot(120));
        a.lea("r8", slot(144));
        call(a, "gtk_text_buffer_move_mark", [
            at("r10", C.buffer),
            at("r11", 8),
            "r8",
        ]);
        a.label(noFollow);
        a.load("r10", slot(120));
        a.load("rax", at("r10", 16));
        const scheduled = a.unique("scheduled");
        a.test("rax", "rax");
        a.jcc("ne", scheduled);
        a.lea("rdx", { rip: "gui.text.restoreViewport" });
        call(a, "g_idle_add_full", [300, "rdx", slot(120), 0]);
        a.shl("rax", 32);
        a.shr("rax", 32);
        a.load("r10", slot(120));
        a.store(at("r10", 16), "rax");
        a.label(scheduled);
        a.mov("rax", 0);
        a.store(slot(128), "rax");
        a.jmp(free);
        a.label(invalidText);
        a.mov("rax", -2);
        a.store(slot(128), "rax");
        a.label(free);
        call(a, "g_free", [slot(72)]);
        a.load("rax", slot(128));
        a.jmp(done);
        a.label(bad);
        a.mov("rax", -2);
        a.label(done);
    });
}

function textBuffers(b: RuntimeBuilder) {
    const f = (offset: number) => at("r10", offset);
    b.fn("gui.input.textChangedCallback", 88, (a) => {
        a.store(slot(48), "rdi");
        a.mov("rcx", "rsi");
        a.store(slot(56), "rsi");
        a.mov("rdx", 5);
        a.call("gui.input.reserve");
        const done = a.unique("done"),
            failed = a.unique("failed");
        a.test("rax", "rax");
        a.jcc("e", done);
        a.store(slot(64), "rax");
        a.load("rcx", slot(48));
        a.call("gui.input.bufferText");
        a.test("rax", "rax");
        a.jcc("e", failed);
        a.load("r10", slot(64));
        a.store(f(E.text), "rax"); // transfer GLib ownership to the FIFO
        a.jmp(done);
        a.label(failed);
        // Allocation failure must never masquerade as an empty edit.
        a.load("r10", slot(64));
        a.mov("rax", 0);
        a.store(f(E.owner), "rax");
        a.load("r10", slot(56));
        a.load("r10", f(C.owner));
        a.load("rax", f(96));
        a.add("rax", 1);
        a.store(f(96), "rax");
        a.label(done);
    });
    b.fn("gui.input.insertTextCallback", 104, (a) => {
        // SysV: buffer, location, text, length, control. Run before GTK's
        // default insertion; an oversized paste is rejected as a whole.
        a.store(slot(48), "rdi");
        a.store(slot(56), "rdx");
        a.store(slot(64), "rcx");
        a.store(slot(72), "r8");
        a.mov("r10", "r8");
        a.load("rax", f(C.muted));
        const done = a.unique("done"),
            reject = a.unique("reject");
        a.test("rax", "rax");
        a.jcc("ne", done);
        a.load("rcx", slot(56));
        a.load("rdx", slot(64));
        a.call("gui.input.textUnits");
        a.cmp("rax", 65535);
        a.jcc("a", reject);
        a.store(slot(80), "rax");
        a.load("rcx", slot(48));
        a.call("gui.input.bufferText");
        a.test("rax", "rax");
        a.jcc("e", reject);
        a.store(slot(88), "rax");
        a.mov("rcx", "rax");
        a.mov("rdx", -1);
        a.call("gui.input.textUnits");
        a.load("r11", slot(80));
        a.add("rax", "r11");
        a.store(slot(80), "rax");
        call(a, "g_free", [slot(88)]);
        a.load("rax", slot(80));
        a.cmp("rax", 65535);
        a.jcc("be", done);
        a.label(reject);
        a.lea("rdx", { rip: "gui.input.insert-text" });
        call(a, "g_signal_stop_emission_by_name", [slot(48), "rdx"]);
        a.label(done);
    });
    b.fn("gui.input.preeditCallback", 8, (a) => {
        a.load("rax", { base: "rsi" }, 8);
        a.mov("r10", "rdx");
        a.store(f(C.preedit), "rax");
    });
    b.fn("gui.input.shortcutReleaseCallback", 8, (a) => {
        a.mov("r10", "r8");
        windowControl(a);
        a.load("rax", f(C.shortcutHeld));
        a.cmp("rax", "rsi");
        const done = a.unique("done");
        a.jcc("ne", done);
        a.mov("rax", 0);
        a.store(f(C.shortcutHeld), "rax");
        a.label(done);
    });
    // Window capture must defer to the focused textview's active input method.
    b.fn("gui.input.composing", 88, (a) => {
        a.store(slot(48), "rcx");
        a.load("rcx", { base: "rcx" });
        call(a, "gtk_window_get_focus", ["rcx"]);
        a.store(slot(56), "rax");
        a.load("r10", slot(48));
        a.load("r10", f(112));
        a.store(slot(64), "r10");
        a.mov("rax", guiControlSlots);
        a.store(slot(72), "rax");
        const loop = a.unique("loop"),
            next = a.unique("next"),
            done = a.unique("done");
        a.label(loop);
        a.load("r10", slot(64));
        a.load("rax", f(C.kind));
        a.cmp("rax", 13);
        a.jcc("ne", next);
        a.load("rax", f(C.widget));
        a.test("rax", "rax");
        a.jcc("e", next);
        a.load("rdx", f(C.preedit));
        a.test("rdx", "rdx");
        a.jcc("e", next);
        a.load("rcx", slot(56));
        a.cmp("rcx", "rax");
        const composing = a.unique("composing");
        a.jcc("e", composing);
        a.test("rcx", "rcx");
        a.jcc("e", next);
        call(a, "gtk_widget_is_ancestor", ["rcx", "rax"]);
        a.shl("rax", 32);
        a.shr("rax", 32);
        a.test("rax", "rax");
        a.jcc("e", next);
        a.label(composing);
        a.mov("rax", 1);
        a.jmp(done);
        a.label(next);
        a.load("rax", slot(64));
        a.add("rax", C.size);
        a.store(slot(64), "rax");
        a.load("rax", slot(72));
        a.sub("rax", 1);
        a.store(slot(72), "rax");
        a.jcc("ne", loop);
        a.mov("rax", 0);
        a.label(done);
    });
}
