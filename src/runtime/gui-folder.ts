import { RuntimeBuilder, slot } from "./abi.js";
import type { Assembler } from "../backend/machine/context.js";
import { renderCall as call } from "./gui-render-api.js";

export const guiFolderCalls: [string, string, string][] = [
    ["libgtk-4.so.1", "gtk_file_dialog_new", ""],
    ["libgtk-4.so.1", "gtk_file_dialog_set_title", "pp"],
    ["libgtk-4.so.1", "gtk_file_dialog_set_initial_folder", "pp"],
    ["libgtk-4.so.1", "gtk_file_dialog_select_folder", "ppppp"],
    ["libgtk-4.so.1", "gtk_file_dialog_select_folder_finish", "ppp"],
    ["libglib-2.0.so.0", "g_error_free", "p"],
    ["libglib-2.0.so.0", "g_error_matches", "ppp"],
    ["libgtk-4.so.1", "gtk_dialog_error_quark", ""],
    ["libgio-2.0.so.0", "g_io_error_quark", ""],
    ["libgio-2.0.so.0", "g_cancellable_new", ""],
    ["libgio-2.0.so.0", "g_cancellable_cancel", "p"],
    ["libgio-2.0.so.0", "g_file_new_for_path", "p"],
    ["libgio-2.0.so.0", "g_file_get_path", "p"],
];

const mem = (name: string, addend = 0) => ({
    rip: "gui.input." + name,
    addend,
});
const f = (offset: number) => ({ base: "r10" as const, disp: offset });
const narrow = (a: Assembler) => {
    a.shl("rax", 32);
    a.shr("rax", 32);
};

export const GuiChooser = {
    size: 128,
    state: 0,
    request: 8,
    owner: 16,
    generation: 24,
    dialog: 32,
    cancellable: 40,
    path: 48,
    cancelled: 56,
    error: 64,
} as const;
export function folderChooser(b: RuntimeBuilder) {
    const Q = GuiChooser;
    b.data("gui.input.choosers", new Uint8Array(32 * Q.size), ".data");
    b.fn("gui.folder.pathValid", 8, (a) => {
        const no = a.unique("no"),
            loop = a.unique("loop"),
            yes = a.unique("yes"),
            done = a.unique("done");
        a.load("rax", { base: "rcx" }, 8);
        a.cmp("rax", 47);
        a.jcc("ne", no);
        a.mov("r10", 0);
        a.label(loop);
        a.mov("r11", "rcx");
        a.add("r11", "r10");
        a.load("rax", { base: "r11" }, 8);
        a.test("rax", "rax");
        a.jcc("e", yes);
        a.add("r10", 1);
        a.cmp("r10", 4096);
        a.jcc("b", loop);
        a.label(no);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(yes);
        a.mov("rax", 1);
        a.label(done);
    });
    b.fn("gui.folder.start", 104, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        a.lea("r10", mem("choosers"));
        a.mov("r11", 32);
        const loop = a.unique("loop"),
            found = a.unique("found"),
            failed = a.unique("failed"),
            done = a.unique("done");
        a.label(loop);
        a.load("rax", f(Q.state));
        a.test("rax", "rax");
        a.jcc("e", found);
        a.add("r10", Q.size);
        a.sub("r11", 1);
        a.jcc("ne", loop);
        a.mov("rax", -2);
        a.jmp(done);
        a.label(found);
        a.store(slot(64), "r10");
        a.mov("rax", 0);
        for (const offset of [
            Q.dialog,
            Q.cancellable,
            Q.path,
            Q.cancelled,
            Q.error,
        ])
            a.store(f(offset), "rax");
        a.load("rax", { base: "rdx", disp: 60 }, 32);
        a.store(f(Q.request), "rax");
        a.load("rcx", slot(48));
        a.store(f(Q.owner), "rcx");
        a.load("rax", { base: "rcx", disp: 16 });
        a.store(f(Q.generation), "rax");
        a.mov("rax", 1);
        a.store(f(Q.state), "rax");
        call(a, "gtk_file_dialog_new", []);
        a.load("r10", slot(64));
        a.store(f(Q.dialog), "rax");
        a.test("rax", "rax");
        a.jcc("e", failed);
        call(a, "g_cancellable_new", []);
        a.load("r10", slot(64));
        a.store(f(Q.cancellable), "rax");
        a.test("rax", "rax");
        a.jcc("e", failed);
        a.load("rdx", slot(56));
        a.add("rdx", 64);
        a.load("rcx", f(Q.dialog));
        call(a, "gtk_file_dialog_set_title", ["rcx", "rdx"]);
        a.load("rdx", slot(56));
        a.add("rdx", 640);
        a.load("rax", { base: "rdx" }, 8);
        a.test("rax", "rax");
        const noInitial = a.unique("noInitial");
        a.jcc("e", noInitial);
        call(a, "g_file_new_for_path", ["rdx"]);
        a.store(slot(72), "rax");
        a.load("r10", slot(64));
        a.load("rcx", f(Q.dialog));
        call(a, "gtk_file_dialog_set_initial_folder", ["rcx", slot(72)]);
        call(a, "g_object_unref", [slot(72)]);
        a.label(noInitial);
        a.load("r10", slot(64));
        a.load("rcx", f(Q.dialog));
        a.load("r8", f(Q.cancellable));
        a.load("r11", slot(48));
        a.load("rdx", { base: "r11" });
        a.lea("r9", { rip: "gui.folder.callback" });
        a.load("rax", slot(64));
        a.store(slot(32), "rax");
        a.call("gui.abi.gtk_file_dialog_select_folder");
        a.mov("rax", 0);
        a.jmp(done);
        a.label(failed);
        for (const offset of [Q.dialog, Q.cancellable]) {
            a.load("r10", slot(64));
            a.load("rcx", f(offset));
            const skip = a.unique("skip");
            a.test("rcx", "rcx");
            a.jcc("e", skip);
            call(a, "g_object_unref", ["rcx"]);
            a.label(skip);
        }
        a.load("r10", slot(64));
        a.mov("rax", 0);
        a.store(f(Q.state), "rax");
        a.mov("rax", -6);
        a.label(done);
    });
    b.fn("gui.folder.callback", 104, (a) => {
        // GAsyncReadyCallback(source, result, data): SysV RDI, RSI, RDX.
        a.store(slot(48), "rdx");
        a.store(slot(56), "rsi");
        a.mov("rax", 0);
        a.store(slot(64), "rax");
        a.mov("r10", "rdx");
        a.load("rcx", f(Q.dialog));
        a.lea("r8", slot(64));
        call(a, "gtk_file_dialog_select_folder_finish", [
            "rcx",
            slot(56),
            "r8",
        ]);
        const noFile = a.unique("noFile"),
            noError = a.unique("noError");
        a.test("rax", "rax");
        a.jcc("e", noFile);
        a.store(slot(72), "rax");
        call(a, "g_file_get_path", ["rax"]);
        a.load("r10", slot(48));
        a.store(f(Q.path), "rax");
        const local = a.unique("local"),
            invalidPath = a.unique("invalidPath");
        a.test("rax", "rax");
        a.jcc("e", invalidPath);
        a.mov("rcx", "rax");
        a.call("gui.folder.pathValid");
        a.test("rax", "rax");
        a.jcc("ne", local);
        a.label(invalidPath);
        a.load("r10", slot(48));
        a.mov("rax", 2);
        a.store(f(Q.error), "rax");
        a.label(local);
        call(a, "g_object_unref", [slot(72)]);
        a.label(noFile);
        a.load("rcx", slot(64));
        a.test("rcx", "rcx");
        a.jcc("e", noError);
        // Error codes are meaningful only within their domain. In particular,
        // G_IO_ERROR_NOT_FOUND (2) is not GTK_DIALOG_ERROR_DISMISSED (2).
        const dismissed = a.unique("dismissed");
        call(a, "gtk_dialog_error_quark", []);
        narrow(a);
        a.store(slot(80), "rax");
        for (const code of [1, 2]) {
            call(a, "g_error_matches", [slot(64), slot(80), code]);
            narrow(a);
            a.test("rax", "rax");
            a.jcc("ne", dismissed);
        }
        call(a, "g_io_error_quark", []);
        narrow(a);
        a.store(slot(80), "rax");
        call(a, "g_error_matches", [slot(64), slot(80), 19]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("ne", dismissed);
        a.load("r10", slot(48));
        a.mov("rax", 1);
        a.store(f(Q.error), "rax");
        a.label(dismissed);
        call(a, "g_error_free", [slot(64)]);
        a.label(noError);
        a.load("r10", slot(48));
        a.mov("rax", 2);
        a.store(f(Q.state), "rax");
    });
    // RCX=window or NULL, RDX=request (when window is NULL). Retain dialog,
    // cancellable and record until completion, including disposal before finish.
    for (const name of ["cancelWindow", "cancelRequest"])
        b.fn("gui.folder." + name, 88, (a) => {
            a.store(slot(48), "rcx");
            a.store(slot(56), "rdx");
            a.lea("rax", mem("choosers"));
            a.store(slot(64), "rax");
            a.mov("rax", 32);
            a.store(slot(72), "rax");
            const loop = a.unique("loop"),
                next = a.unique("next");
            a.label(loop);
            a.load("r10", slot(64));
            a.load("rax", f(Q.state));
            a.test("rax", "rax");
            a.jcc("e", next);
            a.load("rax", f(name === "cancelWindow" ? Q.owner : Q.request));
            a.load("r11", slot(name === "cancelWindow" ? 48 : 56));
            a.cmp("rax", "r11");
            a.jcc("ne", next);
            a.mov("rax", 1);
            a.store(f(Q.cancelled), "rax");
            a.load("rcx", f(Q.cancellable));
            call(a, "g_cancellable_cancel", ["rcx"]);
            a.label(next);
            a.load("rax", slot(64));
            a.add("rax", Q.size);
            a.store(slot(64), "rax");
            a.load("rax", slot(72));
            a.sub("rax", 1);
            a.store(slot(72), "rax");
            a.jcc("ne", loop);
        });
    b.fn("gui.folder.take", 88, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        a.lea("r10", mem("choosers"));
        a.mov("r11", 32);
        const loop = a.unique("loop"),
            found = a.unique("found"),
            done = a.unique("done");
        a.label(loop);
        a.load("rax", f(Q.state));
        a.cmp("rax", 2);
        a.jcc("e", found);
        a.add("r10", Q.size);
        a.sub("r11", 1);
        a.jcc("ne", loop);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(found);
        a.store(slot(64), "r10");
        a.mov("rax", 20);
        a.store({ base: "rcx", disp: 24 }, "rax", 32);
        a.load("rax", f(Q.request));
        a.store({ base: "rcx", disp: 60 }, "rax", 32);
        a.mov("rax", 0);
        a.store({ base: "rcx", disp: 56 }, "rax", 32);
        a.store({ base: "rcx", disp: 48 }, "rax", 32);
        a.load("rax", f(Q.cancelled));
        a.test("rax", "rax");
        const noPath = a.unique("noPath");
        a.jcc("ne", noPath);
        a.load("r11", f(Q.owner));
        a.load("rax", f(Q.generation));
        a.load("rdx", { base: "r11", disp: 16 });
        a.cmp("rax", "rdx");
        a.jcc("ne", noPath);
        a.load("rax", { base: "r11" });
        a.test("rax", "rax");
        a.jcc("e", noPath);
        a.load("rax", f(Q.error));
        a.store({ base: "rcx", disp: 48 }, "rax", 32);
        a.test("rax", "rax");
        a.jcc("ne", noPath);
        a.load("rdx", f(Q.path));
        a.test("rdx", "rdx");
        a.jcc("e", noPath);
        a.load("r8", slot(56));
        a.call("gui.input.copyText");
        a.label(noPath);
        for (const [offset, name] of [
            [Q.path, "g_free"],
            [Q.dialog, "g_object_unref"],
            [Q.cancellable, "g_object_unref"],
        ] as const) {
            a.load("r10", slot(64));
            a.load("rcx", f(offset));
            call(a, name, ["rcx"]);
        }
        a.load("r10", slot(64));
        a.mov("rax", 0);
        a.store(f(Q.state), "rax");
        a.mov("rax", 1);
        a.label(done);
    });
}
