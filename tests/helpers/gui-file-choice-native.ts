import { RuntimeBuilder, slot, failIf } from "../../src/runtime/abi.js";
import type { Assembler } from "../../src/backend/machine/context.js";
import { prependFunctionBuiltin } from "../../src/runtime/function-builtin.js";
import { guiConfirmationProbe } from "./gui-confirmation-native.js";
import { GuiChooser as Q } from "../../src/runtime/gui-dialogs.js";

// Observe real Nona->GTK arguments and ownership, with deterministic asynchronous
// completion. Physical filtering and filter switching have a separate driver.
export function guiFileChoiceProbe(source: string, stress: boolean) {
    const program = guiConfirmationProbe(source, stress),
        b = new RuntimeBuilder();
    b.bundle = program;
    b.data("gui.test.file", new Uint8Array(4096), ".data");
    b.data("gui.test.relativePath", new TextEncoder().encode("relative\0"));
    const longPath = new Uint8Array(4097).fill(120);
    longPath[0] = 47;
    longPath[4096] = 0;
    b.data("gui.test.longPath", longPath);
    b.data("gui.test.invalidUtf8Path", new Uint8Array([47, 255, 0]));
    const word = (off: number) => ({ rip: "gui.test.file", addend: off });
    function replace(name: string, body: (a: Assembler) => void, frame = 40) {
        const symbol = "gui.test." + name;
        program.fragments = program.fragments.filter((f) => f.name !== symbol);
        program.functions = program.functions.filter((f) => f.begin !== symbol);
        b.fn(symbol, frame, body);
    }
    const bump = (a: Assembler, off: number) => {
        a.load("rax", word(off));
        a.add("rax", 1);
        a.store(word(off), "rax");
    };
    replace("gtk_file_dialog_open", (a) => {
        a.load("rax", { base: "r8", disp: Q.request });
        a.cmp("rax", 128);
        failIf(a, "ae");
        a.shl("rax", 3);
        a.lea("r10", word(1024));
        a.add("r10", "rax");
        a.store({ base: "r10" }, "r8");
        a.load("rax", { base: "r8", disp: Q.packet });
        a.store(word(112), "rax");
        bump(a, 0);
    });
    replace("gtk_file_dialog_open_finish", (a) => {
        // The managed command buffer is deliberately overwritten after start.
        // Completion must still see the retained native request, not its alias.
        a.load("r10", word(112));
        a.load("rax", { base: "r10" }, 32);
        a.cmp("rax", 21);
        failIf(a, "ne");
        a.load("rax", { base: "r10", disp: 64 }, 8);
        a.cmp("rax", 83); // default title: Select file
        failIf(a, "ne");
        a.load("rax", word(8));
        const done = a.unique("done");
        a.cmp("rax", 2);
        a.jcc("ne", done);
        a.lea("r10", { rip: "gui.test.folderError" });
        a.store({ base: "rdx" }, "r10");
        a.mov("rax", 0);
        a.label(done);
    });
    replace("g_utf8_validate", (a) => {
        // GLib performs real UTF-8 validation on the hosted GTK backend. This
        // double distinguishes its invalid-path sentinel from valid strings.
        a.mov("rax", 1);
        a.load("r10", { base: "rdi" }, 8);
        const invalid = a.unique("invalid"),
            done = a.unique("done");
        a.cmp("r10", 255);
        a.jcc("e", invalid);
        a.lea("r10", { rip: "gui.test.invalidUtf8Path" });
        a.cmp("rdi", "r10");
        a.jcc("ne", done);
        a.label(invalid);
        a.mov("rax", 0);
        a.label(done);
    });
    replace("g_file_get_path", (a) => {
        a.load("rax", word(8));
        const done = a.unique("done");
        for (const [status, symbol] of [
            [4, "relativePath"],
            [5, "longPath"],
            [6, "invalidUtf8Path"],
        ] as const) {
            const next = a.unique("next");
            a.cmp("rax", status);
            a.jcc("ne", next);
            a.lea("rax", { rip: "gui.test." + symbol });
            a.jmp(done);
            a.label(next);
        }
        a.cmp("rax", 3);
        const nonlocal = a.unique("nonlocal");
        a.jcc("e", nonlocal);
        a.lea("rax", { rip: "gui.test.path" });
        a.jmp(done);
        a.label(nonlocal);
        a.mov("rax", 0);
        a.label(done);
    });
    // A GtkFileDialog takes a GListModel, never a GtkFileFilter or a strv.
    replace("g_list_store_new", (a) => {
        bump(a, 16);
        a.lea("rax", word(128));
    });
    replace("g_list_store_append", (a) => {
        a.lea("rax", word(128));
        a.cmp("rdi", "rax");
        failIf(a, "ne");
        bump(a, 24);
    });
    replace("gtk_file_dialog_set_filters", (a) => {
        a.lea("rax", word(128));
        a.cmp("rsi", "rax");
        failIf(a, "ne");
        bump(a, 32);
    });
    replace("gtk_file_dialog_set_default_filter", (a) => bump(a, 40));
    // Copy the actual strings passed by the emitter into an observation buffer.
    // The fixture inspects their byte sum, including Unicode and MIME separators.
    for (const name of [
        "gtk_file_filter_set_name",
        "gtk_file_filter_add_pattern",
        "gtk_file_filter_add_mime_type",
    ])
        replace(name, (a) => {
            const loop = a.unique("loop"),
                done = a.unique("done");
            a.label(loop);
            a.load("r10", { base: "rsi" }, 8);
            a.test("r10", "r10");
            a.jcc("e", done);
            a.load("rax", word(48));
            a.add("rax", "r10");
            a.store(word(48), "rax");
            a.add("rsi", 1);
            a.jmp(loop);
            a.label(done);
        });
    replace("g_object_unref", (a) => {
        const done = a.unique("done");
        a.lea("rax", word(128));
        a.cmp("rdi", "rax");
        a.jcc("ne", done);
        bump(a, 56);
        a.label(done);
    });
    replace("g_free", (a) => {
        const done = a.unique("done");
        a.lea("rax", { rip: "gui.test.filePacket" });
        a.cmp("rdi", "rax");
        a.jcc("b", done);
        a.add("rax", 32 * 16384);
        a.cmp("rdi", "rax");
        a.jcc("ae", done);
        bump(a, 64);
        a.label(done);
    });
    prependFunctionBuiltin(
        b,
        "gui.file.complete",
        "guiFileComplete",
        2,
        "rt.globalObject",
    );
    b.fn("gui.file.complete.code", 72, (a) => {
        a.store(slot(48), "rcx");
        a.movsd("xmm0", { base: "r8", disp: 24 });
        a.cvttsd2si("rax", "xmm0");
        a.store(word(8), "rax");
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.shl("rax", 3);
        a.lea("r10", word(1024));
        a.add("r10", "rax");
        a.load("rdx", { base: "r10" });
        a.mov("rdi", 0);
        a.mov("rsi", 0);
        a.call("gui.file.callback");
        a.load("rcx", slot(48));
        a.mov("rax", 2);
        a.store({ base: "rcx" }, "rax");
    });
    prependFunctionBuiltin(
        b,
        "gui.file.stat",
        "guiFileStat",
        1,
        "rt.globalObject",
    );
    b.fn("gui.file.stat.code", 8, (a) => {
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.lea("r10", word(0));
        a.add("r10", "rax");
        a.load("rax", { base: "r10" });
        a.cvtsi2sd("xmm0", "rax");
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    return program;
}
