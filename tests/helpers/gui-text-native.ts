// Execute production native text operations; replace only GTK/GDK/GLib calls.
// This deterministic buffer/layout double does not claim desktop acceptance.
import { RuntimeBuilder, slot, failIf } from "../../src/runtime/abi.js";
import type { Assembler } from "../../src/backend/machine/context.js";
import { GuiControl as C } from "../../src/runtime/gui-input.js";
import { prependFunctionBuiltin } from "../../src/runtime/function-builtin.js";
import { guiControlProbe } from "./gui-controls-native.js";

export function guiTextProbe(
    source: string,
    stress: boolean,
    options: { failViewport?: boolean; clipboardExpected?: string[] } = {},
) {
    const program = guiControlProbe(source, stress, {
        copyBytes: 196608,
        copySlots: 64,
    });
    const b = new RuntimeBuilder();
    b.bundle = program;
    const m = (n: number) => ({ rip: "gui.test.textModel", addend: n });
    b.data("gui.test.textModel", new Uint8Array(160), ".data");
    b.data("gui.test.textBuffer", new Uint8Array(196608), ".data");
    // Only the clipboard double grows; textview and GLib-copy arenas retain
    // their original control-sized bounds.
    b.data("gui.test.clipboard", new Uint8Array(3145729), ".data");
    function replace(name: string, body: (a: Assembler) => void, frame = 72) {
        const symbol = "gui.test." + name;
        program.fragments = program.fragments.filter((f) => f.name !== symbol);
        program.functions = program.functions.filter((f) => f.begin !== symbol);
        b.fn(symbol, frame, body);
    }
    function bump(a: Assembler, n: number) {
        a.load("rax", m(n));
        a.add("rax", 1);
        a.store(m(n), "rax");
    }
    function copy(a: Assembler) {
        const loop = a.unique("copy");
        a.label(loop);
        a.load("rax", { base: "rsi" }, 8);
        a.store({ base: "rdi" }, "rax", 8);
        a.add("rsi", 1);
        a.add("rdi", 1);
        a.test("rax", "rax");
        a.jcc("ne", loop);
    }
    // Preserve the existing font-allocation double, adding an independent
    // zeroed viewport owner inside the same native (non-string) arena.
    const malloc = program.fragments.find(
        (f) => f.name === "gui.test.g_try_malloc0",
    )!;
    malloc.name = "gui.test.fontMalloc";
    const rename = (name: string) =>
        name.replace("gui.test.g_try_malloc0", "gui.test.fontMalloc");
    malloc.symbols = Object.fromEntries(
        Object.entries(malloc.symbols).map(([name, offset]) => [
            rename(name),
            offset,
        ]),
    );
    for (const fixup of malloc.fixups) fixup.target = rename(fixup.target);
    const mallocFunction = program.functions.find(
        (f) => f.begin === "gui.test.g_try_malloc0",
    )!;
    mallocFunction.begin = "gui.test.fontMalloc";
    mallocFunction.end = rename(mallocFunction.end);
    replace("g_try_malloc0", (a) => {
        const viewport = a.unique("viewport"),
            done = a.unique("done");
        a.cmp("rdi", 48);
        a.jcc("e", viewport);
        a.call("gui.test.fontMalloc");
        a.jmp(done);
        a.label(viewport);
        if (options.failViewport) {
            a.mov("rax", 0);
            a.jmp(done);
        }
        a.lea("r10", { rip: "gui.test.fontOwners", addend: 32768 });
        a.mov("rax", 0);
        for (let n = 0; n < 48; n += 8)
            a.store({ base: "r10", disp: n }, "rax");
        a.mov("rax", "r10");
        a.label(done);
    });
    // RAX=character index -> RAX=byte offset. This GTK double scans continuation
    // bytes independently of production's UTF-16 conversion.
    b.fn("gui.test.charByte", 8, (a) => {
        a.mov("r9", "rax");
        a.lea("r10", { rip: "gui.test.textBuffer" });
        a.mov("rax", 0);
        const loop = a.unique("loop"),
            advance = a.unique("advance"),
            done = a.unique("done");
        a.test("r9", "r9");
        a.jcc("e", done);
        a.label(loop);
        a.load("r11", { base: "r10" }, 8);
        a.test("r11", "r11");
        failIf(a, "e");
        a.add("r10", 1);
        a.add("rax", 1);
        a.load("r11", { base: "r10" }, 8);
        a.and("r11", 0xc0);
        a.cmp("r11", 0x80);
        a.jcc("e", loop);
        a.label(advance);
        a.sub("r9", 1);
        a.jcc("ne", loop);
        a.label(done);
    });
    b.fn("gui.test.changed", 40, (a) => {
        a.load("rsi", m(144));
        a.load("rdi", { base: "rsi", disp: C.buffer });
        a.call("gui.input.textChangedCallback");
    });
    replace("gtk_text_view_get_buffer", (a) => {
        // Production stores buffer immediately after this call.
        a.mov("rax", "rdi");
    });
    replace("gtk_text_buffer_set_text", (a) => {
        a.store(slot(48), "rdi");
        bump(a, 32);
        a.lea("rdi", { rip: "gui.test.textBuffer" });
        copy(a);
        a.mov("rax", 0);
        a.store(m(0), "rax");
        a.store(m(8), "rax");
        // Locate the control once, including its off-tree initial commit.
        a.lea("r10", { rip: "gui.input.controls" });
        a.mov("r9", 32 * 256);
        const scan = a.unique("scan"),
            found = a.unique("found");
        a.label(scan);
        a.load("rax", { base: "r10", disp: C.buffer });
        a.load("r11", slot(48));
        a.cmp("rax", "r11");
        a.jcc("e", found);
        a.add("r10", C.size);
        a.sub("r9", 1);
        a.jcc("ne", scan);
        failIf(a, "e");
        a.label(found);
        a.store(m(144), "r10");
        a.call("gui.test.changed");
    });
    replace("gtk_text_buffer_get_text", (a) => {
        a.lea("rdi", { rip: "gui.test.textBuffer" });
        a.call("gui.test.g_strdup");
    });
    for (const [name, offset] of [
        ["gtk_text_buffer_get_insert", 8],
        ["gtk_text_buffer_get_selection_bound", 0],
    ] as const)
        replace(name, (a) => a.lea("rax", m(offset)));
    replace("gtk_text_buffer_get_iter_at_mark", (a) => {
        a.load("rax", { base: "rdx" });
        a.store({ base: "rsi" }, "rax");
    });
    replace("gtk_text_iter_get_offset", (a) => {
        a.load("rax", { base: "rdi" });
        a.mov("r11", 0xfeedbeef00000000n);
        a.add("rax", "r11");
    });
    replace("gtk_text_buffer_get_iter_at_offset", (a) =>
        a.store({ base: "rsi" }, "rdx"),
    );
    replace("gtk_text_buffer_get_end_iter", (a) => {
        a.mov("rax", 0);
        a.lea("r10", { rip: "gui.test.textBuffer" });
        const loop = a.unique("loop"),
            next = a.unique("next"),
            done = a.unique("done");
        a.label(loop);
        a.load("r11", { base: "r10" }, 8);
        a.test("r11", "r11");
        a.jcc("e", done);
        a.and("r11", 0xc0);
        a.cmp("r11", 0x80);
        a.jcc("e", next);
        a.add("rax", 1);
        a.label(next);
        a.add("r10", 1);
        a.jmp(loop);
        a.label(done);
        a.store({ base: "rsi" }, "rax");
    });
    replace("gtk_text_buffer_select_range", (a) => {
        a.load("rax", { base: "rsi" });
        a.store(m(8), "rax");
        a.load("rax", { base: "rdx" });
        a.store(m(0), "rax");
    });
    replace("gtk_text_buffer_create_mark", (a) => {
        a.cmp("rcx", 1);
        failIf(a, "ne");
        a.load("rax", { base: "rdx" });
        a.store(m(120), "rax");
        a.lea("rax", m(120));
    });
    replace("gtk_text_buffer_move_mark", (a) => {
        a.load("rax", { base: "rdx" });
        a.store({ base: "rsi" }, "rax");
    });
    replace("gtk_text_buffer_delete_mark", (a) => {
        bump(a, 152);
    });
    replace("gtk_text_buffer_delete", (a) => {
        bump(a, 40);
        a.load("rax", { base: "rsi" });
        a.cmp("rax", 0);
        failIf(a, "ne");
        a.load("rax", { base: "rdx" });
        a.store(slot(48), "rax");
        a.call("gui.test.charByte");
        a.lea("rdi", { rip: "gui.test.textBuffer" });
        a.mov("rsi", "rdi");
        a.add("rsi", "rax");
        copy(a);
        for (const offset of [0, 8, 120]) {
            a.load("rax", m(offset));
            a.load("r11", slot(48));
            a.sub("rax", "r11");
            const keep = a.unique("keep");
            a.jcc("ns", keep);
            a.mov("rax", 0);
            a.label(keep);
            a.store(m(offset), "rax");
        }
        a.call("gui.test.changed");
    });
    replace("gtk_text_buffer_insert", (a) => {
        a.store(slot(48), "rdx");
        bump(a, 48);
        a.load("rax", { base: "rsi" });
        a.call("gui.test.charByte");
        a.lea("rdi", { rip: "gui.test.textBuffer" });
        a.add("rdi", "rax");
        a.load("rax", { base: "rdi" }, 8);
        a.test("rax", "rax");
        failIf(a, "ne");
        a.load("rsi", slot(48));
        copy(a);
        a.call("gui.test.changed");
    });
    // Fixed 10-pixel rows, with configurable wrapping in Unicode characters.
    // RAX=character offset -> RAX=row's y. Newlines and wrap boundaries both
    // advance rows, independently of the append/selection implementation.
    b.fn("gui.test.charY", 8, (a) => {
        a.mov("r9", "rax");
        a.lea("r10", { rip: "gui.test.textBuffer" });
        a.mov("rax", 0);
        a.mov("r8", 0);
        const loop = a.unique("loop"),
            next = a.unique("next"),
            newline = a.unique("newline"),
            done = a.unique("done");
        a.label(loop);
        a.test("r9", "r9");
        a.jcc("e", done);
        a.load("r11", { base: "r10" }, 8);
        a.add("r10", 1);
        a.cmp("r11", 10);
        a.jcc("e", newline);
        a.and("r11", 0xc0);
        a.cmp("r11", 0x80);
        a.jcc("e", loop);
        a.add("r8", 1);
        a.load("r11", m(24));
        a.test("r11", "r11");
        a.jcc("e", next);
        a.cmp("r8", "r11");
        a.jcc("b", next);
        a.label(newline);
        a.add("rax", 10);
        a.mov("r8", 0);
        a.label(next);
        a.sub("r9", 1);
        a.jmp(loop);
        a.label(done);
    });
    replace("gtk_text_view_get_visible_rect", (a) => {
        a.load("rax", m(16));
        a.store({ base: "rsi", disp: 4 }, "rax", 32);
        a.mov("rax", 0);
        a.store({ base: "rsi" }, "rax", 32);
        a.mov("rax", 40);
        a.store({ base: "rsi", disp: 8 }, "rax", 32);
        a.mov("rax", 30);
        a.store({ base: "rsi", disp: 12 }, "rax", 32);
    });
    replace("gtk_text_view_get_iter_at_location", (a) => {
        a.store(slot(48), "rsi");
        a.shl("rcx", 32);
        a.sar("rcx", 32);
        a.store(slot(56), "rcx");
        a.mov("rax", 0);
        a.store(slot(64), "rax");
        const loop = a.unique("loop"),
            found = a.unique("found");
        a.label(loop);
        a.load("rax", slot(64));
        a.call("gui.test.charY");
        a.add("rax", 10);
        a.load("r11", slot(56));
        a.cmp("rax", "r11");
        a.jcc("a", found);
        a.load("rax", slot(64));
        a.add("rax", 1);
        a.store(slot(64), "rax");
        a.jmp(loop);
        a.label(found);
        a.load("r10", slot(48));
        a.load("rax", slot(64));
        a.store({ base: "r10" }, "rax");
    });
    replace("gtk_text_view_get_iter_location", (a) => {
        a.store(slot(48), "rdx");
        a.load("rax", { base: "rsi" });
        a.call("gui.test.charY");
        a.load("r10", slot(48));
        a.store({ base: "r10", disp: 4 }, "rax", 32);
        a.mov("rax", 0);
        a.store({ base: "r10" }, "rax", 32);
    });
    replace("gtk_text_view_scroll_to_iter", (a) => {
        a.load("rax", { base: "rsi" });
        a.call("gui.test.charY");
        a.sub("rax", 20);
        const positive = a.unique("positive");
        a.cmp("rax", 0);
        a.jcc("ge", positive);
        a.mov("rax", 0);
        a.label(positive);
        a.store(m(16), "rax");
    });
    for (const [axis, offset] of [
        ["h", 128],
        ["v", 136],
    ] as const)
        replace(`gtk_scrollable_get_${axis}adjustment`, (a) =>
            a.lea("rax", m(offset)),
        );
    replace("gtk_adjustment_get_value", (a) => {
        a.lea("r10", m(128));
        a.cmp("rdi", "r10");
        const vertical = a.unique("vertical"),
            done = a.unique("done");
        a.jcc("ne", vertical);
        a.movsd("xmm0", m(112));
        a.jmp(done);
        a.label(vertical);
        a.load("rax", m(16));
        a.cvtsi2sd("xmm0", "rax");
        a.label(done);
    });
    replace("gtk_adjustment_set_value", (a) => {
        a.lea("r10", m(128));
        a.cmp("rdi", "r10");
        const vertical = a.unique("vertical"),
            done = a.unique("done");
        a.jcc("ne", vertical);
        a.storesd(m(112), "xmm0");
        a.jmp(done);
        a.label(vertical);
        a.cvttsd2si("rax", "xmm0");
        const positive = a.unique("positive");
        a.cmp("rax", 0);
        a.jcc("ge", positive);
        a.mov("rax", 0);
        a.label(positive);
        a.store(m(16), "rax");
        a.label(done);
    });
    replace("g_utf8_validate", (a) => {
        // Independent strict decoder for the GLib boundary double. Production
        // imports GLib's validator, including for raw/truncated UTF-8 packets.
        a.mov("rax", 0);
        const loop = a.unique("loop"),
            done = a.unique("done"),
            bad = a.unique("bad");
        a.label(loop);
        a.test("rsi", "rsi");
        a.jcc("e", done);
        a.load("r10", { base: "rdi" }, 8);
        a.test("r10", "r10");
        a.jcc("e", bad);
        const ascii = a.unique("ascii");
        a.cmp("r10", 0x80);
        a.jcc("b", ascii);
        for (const [lo, hi, count, secondLo, secondHi] of [
            [0xc2, 0xdf, 1, 0x80, 0xbf],
            [0xe0, 0xe0, 2, 0xa0, 0xbf],
            [0xe1, 0xec, 2, 0x80, 0xbf],
            [0xed, 0xed, 2, 0x80, 0x9f],
            [0xee, 0xef, 2, 0x80, 0xbf],
            [0xf0, 0xf0, 3, 0x90, 0xbf],
            [0xf1, 0xf3, 3, 0x80, 0xbf],
            [0xf4, 0xf4, 3, 0x80, 0x8f],
        ] as const) {
            const next = a.unique("next");
            a.cmp("r10", lo);
            a.jcc("b", next);
            a.cmp("r10", hi);
            a.jcc("a", next);
            a.cmp("rsi", count + 1);
            a.jcc("b", bad);
            for (let i = 1; i <= count; i++) {
                a.load("r11", { base: "rdi", disp: i }, 8);
                a.cmp("r11", i === 1 ? secondLo : 0x80);
                a.jcc("b", bad);
                a.cmp("r11", i === 1 ? secondHi : 0xbf);
                a.jcc("a", bad);
            }
            a.add("rdi", count + 1);
            a.sub("rsi", count + 1);
            a.jmp(loop);
            a.label(next);
        }
        a.jmp(bad);
        a.label(ascii);
        a.add("rdi", 1);
        a.sub("rsi", 1);
        a.jmp(loop);
        a.label(done);
        a.mov("rax", 0xfeedbeef00000001n);
        a.label(bad);
    });
    replace("g_idle_add_full", (a) => {
        a.cmp("rdi", 300);
        failIf(a, "ne");
        a.store(m(96), "rsi");
        a.store(m(104), "rdx");
        bump(a, 72);
        a.mov("rax", 1);
        a.store(m(56), "rax");
    });
    replace("g_source_remove", (a) => {
        bump(a, 80);
        a.mov("rax", 0);
        a.store(m(56), "rax");
    });
    replace("gtk_widget_get_clipboard", (a) =>
        a.lea("rax", { rip: "gui.test.clipboard" }),
    );
    replace("g_bytes_new", (a) => {
        a.mov("rdx", "rdi");
        a.add("rdx", "rsi");
        a.mov("rsi", "rdi");
        a.lea("rdi", { rip: "gui.test.clipboard" });
        copy(a);
        a.sub("rsi", 1);
        a.cmp("rsi", "rdx");
        failIf(a, "ne");
        a.mov("rax", 1);
    });
    replace("gdk_content_provider_new_for_bytes", (a) => {
        a.lea("r10", { rip: "gui.clipboard.utf8" });
        a.cmp("rdi", "r10");
        failIf(a, "ne");
        a.cmp("rsi", 1);
        failIf(a, "ne");
        a.mov("rax", 2);
    });
    replace("g_bytes_unref", (a) => {
        a.cmp("rdi", 1);
        failIf(a, "ne");
    });
    replace("gdk_content_provider_new_typed", (a) => {
        a.cmp("rdi", 64);
        failIf(a, "ne");
        a.mov("rax", 3);
    });
    replace("gdk_content_provider_new_union", (a) => {
        a.cmp("rsi", 2);
        failIf(a, "ne");
        a.load("rax", { base: "rdi" });
        a.cmp("rax", 2);
        failIf(a, "ne");
        a.load("rax", { base: "rdi", disp: 8 });
        a.cmp("rax", 3);
        failIf(a, "ne");
        a.mov("rax", 4);
    });
    replace("gdk_clipboard_set_content", (a) => {
        a.cmp("rsi", 4);
        failIf(a, "ne");
        bump(a, 64);
        a.mov("rax", 0xfeedbeef00000001n);
    });
    function builtin(
        name: string,
        length: number,
        body: (a: Assembler) => void,
    ) {
        const symbol = "gui.test." + name;
        prependFunctionBuiltin(b, symbol, name, length, "rt.globalObject");
        b.fn(symbol + ".code", 104, (a) => {
            a.store(slot(80), "rcx");
            body(a);
            a.load("rcx", slot(80));
            a.mov("rax", 0);
            a.store({ base: "rcx" }, "rax");
        });
    }
    builtin("guiTextState", 4, (a) => {
        for (const [i, offset] of [
            [0, 0],
            [1, 8],
            [2, 16],
            [3, 24],
        ] as const) {
            a.movsd("xmm0", { base: "r8", disp: i * 16 + 8 });
            a.cvttsd2si("rax", "xmm0");
            a.store(m(offset), "rax");
        }
    });
    builtin("guiTextFlush", 0, (a) => {
        a.load("rax", m(56));
        const done = a.unique("done");
        a.test("rax", "rax");
        a.jcc("e", done);
        a.mov("rax", 0);
        a.store(m(56), "rax");
        a.load("rdi", m(104));
        a.call("gui.text.restoreViewport");
        a.label(done);
    });
    builtin("guiTextEmit", 0, (a) => a.call("gui.test.changed"));
    builtin("guiTextHorizontal", 1, (a) => {
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.storesd(m(112), "xmm0");
    });
    const clipboardExpected = options.clipboardExpected ?? [
        "https://example.invalid/Ж/🐈\n",
    ];
    for (const [index, text] of clipboardExpected.entries())
        b.data(
            "gui.test.expectedClipboard" + index,
            new TextEncoder().encode(text + "\0"),
        );
    builtin("guiTextClipboardCheck", 1, (a) => {
        // The copied GDK text must survive later scratch writes and window close.
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        const found = a.unique("found");
        for (let i = 0; i < clipboardExpected.length; i++) {
            const next = a.unique("next");
            a.cmp("rax", i);
            a.jcc("ne", next);
            a.lea("rsi", { rip: "gui.test.expectedClipboard" + i });
            a.jmp(found);
            a.label(next);
        }
        a.cmp("rax", clipboardExpected.length);
        failIf(a, "ae");
        a.label(found);
        a.lea("rdi", { rip: "gui.test.clipboard" });
        const loop = a.unique("loop");
        a.label(loop);
        a.load("rax", { base: "rdi" }, 8);
        a.load("r10", { base: "rsi" }, 8);
        a.cmp("rax", "r10");
        failIf(a, "ne");
        a.add("rdi", 1);
        a.add("rsi", 1);
        a.test("rax", "rax");
        a.jcc("ne", loop);
    });
    prependFunctionBuiltin(
        b,
        "gui.test.guiTextStat",
        "guiTextStat",
        1,
        "rt.globalObject",
    );
    b.fn("gui.test.guiTextStat.code", 8, (a) => {
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        const integer = a.unique("integer"),
            value = a.unique("value");
        a.cmp("rax", 112);
        a.jcc("ne", integer);
        a.movsd("xmm0", m(112));
        a.jmp(value);
        a.label(integer);
        a.lea("r10", m(0));
        a.add("r10", "rax");
        a.load("rax", { base: "r10" });
        a.cvtsi2sd("xmm0", "rax");
        a.label(value);
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    return program;
}
