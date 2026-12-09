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
    options: { failViewport?: boolean } = {},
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
    b.data("gui.test.clipboard", new Uint8Array(196608), ".data");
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
        // Fixtures at this boundary are encoded by the real managed encoder.
        // Reject NUL inside the explicit span; malformed raw packets tested below.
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
        a.cmp("r10", 0xff);
        a.jcc("e", bad);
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
    replace("gdk_clipboard_set_text", (a) => {
        bump(a, 64);
        copy(a);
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
    builtin("guiTextClipboardCheck", 0, (a) => {
        // The copied GDK text must survive later scratch writes and window close.
        a.lea("rdi", { rip: "gui.test.clipboard" });
        a.lea("rsi", { rip: "gui.test.expectedClipboard" });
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
    b.data(
        "gui.test.expectedClipboard",
        new TextEncoder().encode("https://example.invalid/Ж/🐈\n\0"),
    );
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
