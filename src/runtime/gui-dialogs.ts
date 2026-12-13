import { fileFilters } from "./gui-file-filters.js";
import { RuntimeBuilder, slot } from "./abi.js";
import type { Assembler } from "../backend/machine/context.js";
import { renderCall as call } from "./gui-render-api.js";
import {
    GuiChooser,
    GuiControl as C,
    guiControlSlots,
} from "./gui-input-records.js";

export { GuiChooser } from "./gui-input-records.js";

const mem = (name: string) => ({ rip: "gui.input." + name });
const f = (offset: number) => ({ base: "r10" as const, disp: offset });
const narrow = (a: Assembler) => {
    a.shl("rax", 32);
    a.shr("rax", 32);
};
export const guiDialogCalls: [string, string, string][] = [
    ["libgtk-4.so.1", "gtk_file_dialog_new", ""],
    ["libgtk-4.so.1", "gtk_file_dialog_open", "ppppp"],
    ["libgtk-4.so.1", "gtk_file_dialog_open_finish", "ppp"],
    ["libgtk-4.so.1", "gtk_file_dialog_set_modal", "pp"],
    ["libgtk-4.so.1", "gtk_file_dialog_set_filters", "pp"],
    ["libgtk-4.so.1", "gtk_file_dialog_set_default_filter", "pp"],
    ["libgtk-4.so.1", "gtk_file_filter_get_type", ""],
    ["libgtk-4.so.1", "gtk_file_filter_new", ""],
    ["libgtk-4.so.1", "gtk_file_filter_set_name", "pp"],
    ["libgtk-4.so.1", "gtk_file_filter_add_pattern", "pp"],
    ["libgtk-4.so.1", "gtk_file_filter_add_mime_type", "pp"],
    ["libgio-2.0.so.0", "g_list_store_new", "p"],
    ["libgio-2.0.so.0", "g_list_store_append", "pp"],
    ["libglib-2.0.so.0", "g_memdup2", "pp"],
    ["libgtk-4.so.1", "gtk_file_dialog_set_title", "pp"],
    ["libgtk-4.so.1", "gtk_file_dialog_set_initial_folder", "pp"],
    ["libgtk-4.so.1", "gtk_file_dialog_select_folder", "ppppp"],
    ["libgtk-4.so.1", "gtk_file_dialog_select_folder_finish", "ppp"],
    ["libgtk-4.so.1", "gtk_alert_dialog_new", "p"],
    ["libgtk-4.so.1", "gtk_alert_dialog_set_message", "pp"],
    ["libgtk-4.so.1", "gtk_alert_dialog_set_detail", "pp"],
    ["libgtk-4.so.1", "gtk_alert_dialog_set_buttons", "pp"],
    ["libgtk-4.so.1", "gtk_alert_dialog_set_default_button", "pp"],
    ["libgtk-4.so.1", "gtk_alert_dialog_set_cancel_button", "pp"],
    ["libgtk-4.so.1", "gtk_alert_dialog_set_modal", "pp"],
    ["libgtk-4.so.1", "gtk_alert_dialog_choose", "ppppp"],
    ["libgtk-4.so.1", "gtk_alert_dialog_choose_finish", "ppp"],
    ["libgtk-4.so.1", "gtk_window_get_focus", "p"],
    ["libgtk-4.so.1", "gtk_window_set_focus", "pp"],
    ["libgtk-4.so.1", "gtk_widget_is_sensitive", "p"],
    ["libgtk-4.so.1", "gtk_dialog_error_quark", ""],
    ["libglib-2.0.so.0", "g_error_free", "p"],
    ["libglib-2.0.so.0", "g_error_matches", "ppp"],
    ["libgio-2.0.so.0", "g_io_error_quark", ""],
    ["libgio-2.0.so.0", "g_cancellable_new", ""],
    ["libgio-2.0.so.0", "g_cancellable_cancel", "p"],
    ["libgio-2.0.so.0", "g_file_new_for_path", "p"],
    ["libgio-2.0.so.0", "g_file_get_path", "p"],
];
// R11 is a window record. RAX/RCX are scratch; other registers survive.
// A pointer remains installed through asynchronous completion and buffered take.
export function dialogGuard(a: Assembler, blocked: string) {
    a.lea("rcx", { rip: "gui.records" });
    a.mov("rax", "r11");
    a.sub("rax", "rcx");
    a.shr("rax", 4);
    a.lea("rcx", { rip: "gui.dialog.modal" });
    a.add("rcx", "rax");
    a.load("rax", { base: "rcx" });
    a.test("rax", "rax");
    a.jcc("ne", blocked);
}
export function guiDialogs(b: RuntimeBuilder) {
    b.data("gui.dialog.modal", new Uint8Array(32 * 8), ".data");
    folderChooser(b);
    folderChooser(b, true);
    fileFilters(b);
    confirmation(b);
}

function folderChooser(b: RuntimeBuilder, file = false) {
    const Q = GuiChooser,
        kind = file ? "file" : "folder",
        pool = file ? "files" : "choosers";
    b.data("gui.input." + pool, new Uint8Array(32 * Q.size), ".data");
    if (!file)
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
    b.fn("gui." + kind + ".start", 104, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        const busy = a.unique("busy");
        a.mov("r11", "rcx");
        dialogGuard(a, busy);
        if (file) {
            a.lea("r10", mem("choosers"));
            a.mov("r9", 32);
            const scan = a.unique("scan"),
                next = a.unique("next");
            a.label(scan);
            a.load("rax", f(Q.state));
            a.test("rax", "rax");
            a.jcc("e", next);
            a.load("rax", f(Q.owner));
            a.cmp("rax", "r11");
            a.jcc("ne", next);
            a.load("rax", f(Q.generation));
            a.load("rcx", { base: "r11", disp: 16 });
            a.cmp("rax", "rcx");
            a.jcc("e", busy);
            a.label(next);
            a.add("r10", Q.size);
            a.sub("r9", 1);
            a.jcc("ne", scan);
        }
        a.load("rdx", slot(56));
        a.lea("r10", mem(pool));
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
            Q.invoker,
            Q.epoch,
            Q.filters,
            Q.packet,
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
        if (file) {
            a.mov("rcx", "r10");
            a.call("gui.confirm.captureFocus");
            a.load("r10", slot(64));
            a.load("r11", slot(48));
            modalWord(a);
            a.store({ base: "rcx" }, "r10");
            a.load("rcx", slot(48));
            a.call("gui.input.purge");
            a.load("rcx", slot(56));
            a.load("rax", { base: "rcx", disp: 40 }, 32);
            a.mov("rdx", 1168);
            a.imul("rax", "rdx");
            a.add("rax", 4800);
            call(a, "g_memdup2", ["rcx", "rax"]);
            a.load("r10", slot(64));
            a.store(f(Q.packet), "rax");
            a.test("rax", "rax");
            a.jcc("e", failed);
            a.store(slot(56), "rax");
        }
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
        if (file) {
            a.load("rcx", slot(64));
            a.load("rdx", slot(56));
            a.call("gui.file.filters");
            a.test("rax", "rax");
            a.jcc("e", failed);
            a.load("r10", slot(64));
            a.load("rcx", f(Q.dialog));
            call(a, "gtk_file_dialog_set_modal", ["rcx", 1]);
        }
        a.load("r10", slot(64));
        a.load("rcx", f(Q.dialog));
        a.load("r8", f(Q.cancellable));
        a.load("r11", slot(48));
        a.load("rdx", { base: "r11" });
        a.lea("r9", { rip: "gui." + kind + ".callback" });
        a.load("rax", slot(64));
        a.store(slot(32), "rax");
        a.call(
            file
                ? "gui.abi.gtk_file_dialog_open"
                : "gui.abi.gtk_file_dialog_select_folder",
        );
        a.mov("rax", 0);
        a.jmp(done);
        a.label(failed);
        for (const offset of [
            Q.dialog,
            Q.cancellable,
            ...(file ? [Q.filters, Q.packet] : []),
        ]) {
            a.load("r10", slot(64));
            a.load("rcx", f(offset));
            const skip = a.unique("skip");
            a.test("rcx", "rcx");
            a.jcc("e", skip);
            call(a, offset === Q.packet ? "g_free" : "g_object_unref", ["rcx"]);
            a.label(skip);
        }
        a.load("r10", slot(64));
        a.mov("rax", 0);
        a.store(f(Q.state), "rax");
        if (file) {
            a.load("rcx", slot(64));
            a.call("gui.confirm.releaseModal");
            a.load("rcx", slot(64));
            a.call("gui.confirm.restoreFocus");
        }
        a.mov("rax", -6);
        a.jmp(done);
        a.label(busy);
        a.mov("rax", -7);
        a.label(done);
    });
    b.fn("gui." + kind + ".callback", 104, (a) => {
        // GAsyncReadyCallback(source, result, data): SysV RDI, RSI, RDX.
        a.store(slot(48), "rdx");
        a.store(slot(56), "rsi");
        a.mov("rax", 0);
        a.store(slot(64), "rax");
        a.mov("r10", "rdx");
        const done = a.unique("done");
        a.load("rax", f(Q.state));
        a.cmp("rax", 1);
        a.jcc("ne", done);
        a.load("rcx", f(Q.dialog));
        a.lea("r8", slot(64));
        call(
            a,
            file
                ? "gtk_file_dialog_open_finish"
                : "gtk_file_dialog_select_folder_finish",
            ["rcx", slot(56), "r8"],
        );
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
        a.jcc("e", invalidPath);
        if (file) {
            a.load("r10", slot(48));
            a.load("rcx", f(Q.path));
            call(a, "g_utf8_validate", ["rcx", -1, 0]);
            narrow(a);
            a.test("rax", "rax");
            a.jcc("e", invalidPath);
        }
        a.jmp(local);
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
        a.label(done);
    });
    // RCX=window or NULL, RDX=request (when window is NULL). Retain dialog,
    // cancellable and record until completion, including disposal before finish.
    for (const name of ["cancelWindow", "cancelRequest"])
        b.fn("gui." + kind + "." + name, 88, (a) => {
            a.store(slot(48), "rcx");
            a.store(slot(56), "rdx");
            a.lea("rax", mem(pool));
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
            if (file && name === "cancelWindow") {
                a.mov("rcx", "r10");
                a.call("gui.confirm.releaseModal");
                a.load("r10", slot(64));
            }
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
    b.fn("gui." + kind + ".take", 88, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        a.lea("r10", mem(pool));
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
        a.mov("rax", file ? 28 : 20);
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
        a.load("rax", { base: "r11", disp: 24 });
        a.test("rax", "rax");
        a.jcc("ne", noPath);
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
        if (file) {
            a.load("rcx", slot(64));
            a.call("gui.confirm.releaseModal");
            a.load("rcx", slot(64));
            a.call("gui.confirm.restoreFocus");
        }
        for (const [offset, name] of [
            ...(file
                ? ([
                      [Q.filters, "g_object_unref"],
                      [Q.packet, "g_free"],
                  ] as const)
                : []),
            [Q.path, "g_free"],
            [Q.dialog, "g_object_unref"],
            [Q.cancellable, "g_object_unref"],
        ] as const) {
            a.load("r10", slot(64));
            a.load("rcx", f(offset));
            const skip = a.unique("skip");
            a.test("rcx", "rcx");
            a.jcc("e", skip);
            call(a, name, ["rcx"]);
            a.label(skip);
        }
        a.load("r10", slot(64));
        a.mov("rax", 0);
        a.store(f(Q.state), "rax");
        a.mov("rax", 1);
        a.label(done);
    });
}

// Confirmation records have their own 32 slots: folder capacity stays at 32.
// States: 0 free, 1 awaiting GTK callback, 2 completed awaiting managed take.
function modalWord(a: Assembler) {
    a.lea("rcx", { rip: "gui.records" });
    a.mov("rax", "r11");
    a.sub("rax", "rcx");
    a.shr("rax", 4);
    a.lea("rcx", { rip: "gui.dialog.modal" });
    a.add("rcx", "rax");
}
function confirmation(b: RuntimeBuilder) {
    const Q = GuiChooser;
    b.data("gui.dialog.confirmations", new Uint8Array(32 * Q.size), ".data");
    b.data("gui.dialog.cancel", new TextEncoder().encode("Cancel\0"));
    b.data("gui.dialog.accept", new TextEncoder().encode("Accept\0"));
    b.fn("gui.confirm.start", 120, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        const busy = a.unique("busy"),
            done = a.unique("done");
        a.mov("r11", "rcx");
        dialogGuard(a, busy);
        // A chooser, including cancellation awaiting its callback/take, wins
        // arbitration. Never display a confirmation behind another owner dialog.
        a.lea("r10", mem("choosers"));
        a.mov("r9", 32);
        const scan = a.unique("scan"),
            next = a.unique("next");
        a.label(scan);
        a.load("rax", f(Q.state));
        a.test("rax", "rax");
        a.jcc("e", next);
        a.load("rax", f(Q.owner));
        a.cmp("rax", "r11");
        a.jcc("ne", next);
        a.load("rax", f(Q.generation));
        a.load("rcx", { base: "r11", disp: 16 });
        a.cmp("rax", "rcx");
        a.jcc("e", busy);
        a.label(next);
        a.add("r10", Q.size);
        a.sub("r9", 1);
        a.jcc("ne", scan);
        a.lea("r10", { rip: "gui.dialog.confirmations" });
        a.mov("r9", 32);
        const allocate = a.unique("allocate"),
            found = a.unique("found");
        a.label(allocate);
        a.load("rax", f(Q.state));
        a.test("rax", "rax");
        a.jcc("e", found);
        a.add("r10", Q.size);
        a.sub("r9", 1);
        a.jcc("ne", allocate);
        a.mov("rax", -2);
        a.jmp(done);
        a.label(found);
        a.store(slot(64), "r10");
        a.mov("rax", 0);
        for (const off of [
            Q.dialog,
            Q.cancellable,
            Q.cancelled,
            Q.invoker,
            Q.epoch,
            Q.result,
        ])
            a.store(f(off), "rax");
        a.load("rax", slot(48));
        a.store(f(Q.owner), "rax");
        a.load("r11", slot(48));
        a.load("rax", { base: "r11", disp: 16 });
        a.store(f(Q.generation), "rax");
        a.load("rdx", slot(56));
        a.load("rax", { base: "rdx", disp: 60 }, 32);
        a.store(f(Q.request), "rax");
        a.mov("rax", 1);
        a.store(f(Q.state), "rax");
        modalWord(a);
        a.store({ base: "rcx" }, "r10");
        // Native ownership starts synchronously. Retire owner input queued
        // before the request; managed ownership retires copied batch entries.
        a.load("rcx", slot(48));
        a.call("gui.input.purge");
        a.load("rcx", slot(64));
        a.call("gui.confirm.captureFocus");
        a.lea("rcx", mem("empty"));
        call(a, "gtk_alert_dialog_new", ["rcx"]);
        a.load("r10", slot(64));
        a.store(f(Q.dialog), "rax");
        const failed = a.unique("failed");
        a.test("rax", "rax");
        a.jcc("e", failed);
        call(a, "g_cancellable_new", []);
        a.load("r10", slot(64));
        a.store(f(Q.cancellable), "rax");
        a.test("rax", "rax");
        a.jcc("e", failed);
        for (const [name, offset] of [
            ["message", 64],
            ["detail", 640],
        ] as const) {
            a.load("r10", slot(64));
            a.load("rcx", f(Q.dialog));
            a.load("rdx", slot(56));
            a.add("rdx", offset);
            call(a, "gtk_alert_dialog_set_" + name, ["rcx", "rdx"]);
        }
        a.lea("rax", { rip: "gui.dialog.cancel" });
        a.store(slot(72), "rax");
        a.lea("rax", { rip: "gui.dialog.accept" });
        a.store(slot(80), "rax");
        a.mov("rax", 0);
        a.store(slot(88), "rax");
        a.load("r10", slot(64));
        a.load("rcx", f(Q.dialog));
        a.lea("rdx", slot(72));
        call(a, "gtk_alert_dialog_set_buttons", ["rcx", "rdx"]);
        // Cancel (index zero) is BOTH the Return default and Escape/close action.
        for (const [name, value] of [
            ["default_button", 0],
            ["cancel_button", 0],
            ["modal", 1],
        ] as const) {
            a.load("r10", slot(64));
            a.load("rcx", f(Q.dialog));
            call(a, "gtk_alert_dialog_set_" + name, ["rcx", value]);
        }
        a.load("r10", slot(64));
        a.load("rcx", f(Q.dialog));
        a.load("r8", f(Q.cancellable));
        a.load("r11", slot(48));
        a.load("rdx", { base: "r11" });
        a.lea("r9", { rip: "gui.confirm.callback" });
        a.load("rax", slot(64));
        a.store(slot(32), "rax");
        a.call("gui.abi.gtk_alert_dialog_choose");
        a.mov("rax", 0);
        a.jmp(done);
        a.label(failed);
        for (const off of [Q.dialog, Q.cancellable]) {
            const skip = a.unique("skip");
            a.load("r10", slot(64));
            a.load("rcx", f(off));
            a.test("rcx", "rcx");
            a.jcc("e", skip);
            call(a, "g_object_unref", ["rcx"]);
            a.label(skip);
        }
        a.load("rcx", slot(64));
        a.call("gui.confirm.releaseModal");
        a.load("rcx", slot(64));
        a.call("gui.confirm.restoreFocus");
        a.load("r10", slot(64));
        a.mov("rax", 0);
        a.store(f(Q.state), "rax");
        a.mov("rax", -6);
        a.jmp(done);
        a.label(busy);
        a.mov("rax", -7);
        a.label(done);
    });
    b.fn("gui.confirm.callback", 88, (a) => {
        // SysV source/result/data. No JS, no managed references or safepoints.
        a.store(slot(48), "rdx");
        a.store(slot(56), "rsi");
        a.mov("r10", "rdx");
        const done = a.unique("done"),
            cancel = a.unique("cancel");
        a.load("rax", f(Q.state));
        a.cmp("rax", 1);
        a.jcc("ne", done);
        a.mov("rax", 0);
        a.store(slot(64), "rax");
        a.load("rcx", f(Q.dialog));
        a.lea("r8", slot(64));
        call(a, "gtk_alert_dialog_choose_finish", ["rcx", slot(56), "r8"]);
        narrow(a);
        a.store(slot(72), "rax");
        a.load("rcx", slot(64));
        a.test("rcx", "rcx");
        a.jcc("e", cancel);
        call(a, "g_error_free", ["rcx"]);
        a.mov("rax", 0);
        a.store(slot(72), "rax");
        a.label(cancel);
        a.load("r10", slot(48));
        a.load("rax", slot(72));
        // Only an exact explicit Accept index succeeds. Every error fails safe.
        const safe = a.unique("safe"),
            finish = a.unique("finish");
        a.cmp("rax", 1);
        a.jcc("ne", safe);
        a.mov("rax", 1);
        a.jmp(finish);
        a.label(safe);
        a.mov("rax", 0);
        a.label(finish);
        a.store(f(Q.result), "rax");
        a.mov("rax", 2);
        a.store(f(Q.state), "rax");
        a.label(done);
    });
    // Clear only this request's lock: a late completion cannot unlock a reopened
    // owner whose slot/generation now belongs to another confirmation.
    b.fn("gui.confirm.releaseModal", 8, (a) => {
        a.mov("r10", "rcx");
        a.load("r11", f(Q.owner));
        modalWord(a);
        a.load("rax", { base: "rcx" });
        a.cmp("rax", "r10");
        const done = a.unique("done");
        a.jcc("ne", done);
        a.mov("rax", 0);
        a.store({ base: "rcx" }, "rax");
        a.label(done);
    });
    confirmationFocus(b);
    for (const name of ["cancelWindow", "cancelRequest"] as const)
        b.fn("gui.confirm." + name, 88, (a) => {
            a.store(slot(48), name === "cancelWindow" ? "rcx" : "rdx");
            a.lea("rax", { rip: "gui.dialog.confirmations" });
            a.store(slot(56), "rax");
            a.mov("rax", 32);
            a.store(slot(64), "rax");
            const loop = a.unique("loop"),
                next = a.unique("next");
            a.label(loop);
            a.load("r10", slot(56));
            a.load("rax", f(Q.state));
            a.test("rax", "rax");
            a.jcc("e", next);
            a.load("rax", f(name === "cancelWindow" ? Q.owner : Q.request));
            a.load("r11", slot(48));
            a.cmp("rax", "r11");
            a.jcc("ne", next);
            a.mov("rax", 1);
            a.store(f(Q.cancelled), "rax");
            if (name === "cancelWindow") {
                a.mov("rcx", "r10");
                a.call("gui.confirm.releaseModal");
            }
            a.load("r10", slot(56));
            a.load("rcx", f(Q.cancellable));
            call(a, "g_cancellable_cancel", ["rcx"]);
            a.label(next);
            a.load("rax", slot(56));
            a.add("rax", Q.size);
            a.store(slot(56), "rax");
            a.load("rax", slot(64));
            a.sub("rax", 1);
            a.store(slot(64), "rax");
            a.jcc("ne", loop);
        });
    b.fn("gui.confirm.take", 88, (a) => {
        a.store(slot(48), "rcx");
        a.lea("r10", { rip: "gui.dialog.confirmations" });
        a.mov("r9", 32);
        const loop = a.unique("loop"),
            found = a.unique("found"),
            done = a.unique("done"),
            safe = a.unique("safe");
        a.label(loop);
        a.load("rax", f(Q.state));
        a.cmp("rax", 2);
        a.jcc("e", found);
        a.add("r10", Q.size);
        a.sub("r9", 1);
        a.jcc("ne", loop);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(found);
        a.store(slot(56), "r10");
        a.load("rcx", slot(48));
        a.mov("rax", 27);
        a.store({ base: "rcx", disp: 24 }, "rax", 32);
        a.load("rax", f(Q.request));
        a.store({ base: "rcx", disp: 60 }, "rax", 32);
        a.mov("rax", 0);
        a.store({ base: "rcx", disp: 48 }, "rax", 32);
        a.store({ base: "rcx", disp: 56 }, "rax", 32);
        a.load("rax", f(Q.cancelled));
        a.test("rax", "rax");
        a.jcc("ne", safe);
        a.load("r11", f(Q.owner));
        a.load("rax", f(Q.generation));
        a.load("rdx", { base: "r11", disp: 16 });
        a.cmp("rax", "rdx");
        a.jcc("ne", safe);
        a.load("rax", { base: "r11" });
        a.test("rax", "rax");
        a.jcc("e", safe);
        a.load("rax", { base: "r11", disp: 24 });
        a.test("rax", "rax");
        a.jcc("ne", safe);
        a.load("rax", f(Q.result));
        a.store({ base: "rcx", disp: 48 }, "rax", 32);
        a.label(safe);
        a.load("rcx", slot(56));
        a.call("gui.confirm.releaseModal");
        a.load("rcx", slot(56));
        a.call("gui.confirm.restoreFocus");
        for (const off of [Q.dialog, Q.cancellable]) {
            a.load("r10", slot(56));
            a.load("rcx", f(off));
            call(a, "g_object_unref", ["rcx"]);
        }
        a.load("r10", slot(56));
        a.mov("rax", 0);
        a.store(f(Q.state), "rax");
        a.mov("rax", 1);
        a.label(done);
    });
}
// Resolve the captured identity against CURRENT native records. An entry may
// have had an internal GtkText focused; no borrowed widget pointer is retained.
function confirmationFocus(b: RuntimeBuilder) {
    const Q = GuiChooser;
    b.fn("gui.confirm.captureFocus", 104, (a) => {
        a.store(slot(64), "rcx");
        a.load("rax", { base: "rcx", disp: Q.owner });
        a.store(slot(48), "rax");
        a.load("rcx", slot(48));
        a.load("rcx", { base: "rcx" });
        call(a, "gtk_window_get_focus", ["rcx"]);
        a.store(slot(72), "rax");
        a.load("r11", slot(48));
        a.load("rax", { base: "r11", disp: 112 });
        a.store(slot(80), "rax");
        a.mov("rax", guiControlSlots);
        a.store(slot(88), "rax");
        const focus = a.unique("focus"),
            focusNext = a.unique("focusNext"),
            captured = a.unique("captured");
        a.load("rax", slot(72));
        a.test("rax", "rax");
        a.jcc("e", captured);
        a.label(focus);
        a.load("r10", slot(80));
        a.load("rax", f(C.widget));
        a.test("rax", "rax");
        a.jcc("e", focusNext);
        a.load("rax", f(C.attached));
        a.test("rax", "rax");
        a.jcc("e", focusNext);
        a.load("rdx", f(C.widget));
        a.load("rax", slot(72));
        a.cmp("rax", "rdx");
        const match = a.unique("match");
        a.jcc("e", match);
        call(a, "gtk_widget_is_ancestor", [slot(72), "rdx"]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("e", focusNext);
        a.label(match);
        a.load("r11", slot(64));
        a.load("r10", slot(80));
        a.load("rax", f(C.id));
        a.store({ base: "r11", disp: Q.invoker }, "rax");
        a.load("rax", f(C.epoch));
        a.store({ base: "r11", disp: Q.epoch }, "rax");
        a.jmp(captured);
        a.label(focusNext);
        a.load("rax", slot(80));
        a.add("rax", C.size);
        a.store(slot(80), "rax");
        a.load("rax", slot(88));
        a.sub("rax", 1);
        a.store(slot(88), "rax");
        a.jcc("ne", focus);
        a.label(captured);
    });
    // GTK defers moving focus away from a removed widget until a frame
    // phase. Clear the live modal invoker first so that deferred traversal
    // cannot pick a different action after the dialog restores focus.
    b.fn("gui.dialog.beforeDetach", 72, (a) => {
        a.mov("r10", "rcx");
        const done = a.unique("done"),
            modal = a.unique("modal"),
            clear = a.unique("clear");
        a.load("rax", f(C.attached));
        a.test("rax", "rax");
        a.jcc("e", done);
        a.load("r11", f(C.owner));
        dialogGuard(a, modal);
        a.jmp(done);
        a.label(modal);
        a.mov("rdx", "rax");
        for (const [control, request] of [
            [C.id, Q.invoker],
            [C.epoch, Q.epoch],
            [C.generation, Q.generation],
        ] as const) {
            a.load("rax", f(control));
            a.load("rcx", { base: "rdx", disp: request });
            a.cmp("rax", "rcx");
            a.jcc("ne", done);
        }
        a.load("rcx", { base: "r11" });
        a.test("rcx", "rcx");
        a.jcc("e", done);
        a.store(slot(48), "rcx");
        a.load("rax", f(C.widget));
        a.store(slot(56), "rax");
        call(a, "gtk_window_get_focus", ["rcx"]);
        a.test("rax", "rax");
        a.jcc("e", done);
        a.load("r10", slot(56));
        a.cmp("rax", "r10");
        a.jcc("e", clear);
        call(a, "gtk_widget_is_ancestor", ["rax", slot(56)]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("e", done);
        a.label(clear);
        call(a, "gtk_window_set_focus", [slot(48), 0]);
        a.label(done);
    });
    b.fn("gui.confirm.restoreFocus", 104, (a) => {
        a.store(slot(48), "rcx");
        a.mov("r10", "rcx");
        a.load("r11", f(Q.owner));
        a.store(slot(56), "r11");
        const done = a.unique("done"),
            fallback = a.unique("fallback"),
            loop = a.unique("loop"),
            next = a.unique("next");
        a.load("rax", f(Q.generation));
        a.load("rdx", { base: "r11", disp: 16 });
        a.cmp("rax", "rdx");
        a.jcc("ne", done);
        a.load("rax", { base: "r11" });
        a.test("rax", "rax");
        a.jcc("e", done);
        a.load("rax", { base: "r11", disp: 24 });
        a.test("rax", "rax");
        a.jcc("ne", done);
        // Never move focus in front of a newer request on this owner.
        dialogGuard(a, done);
        a.load("rax", { base: "r11", disp: 112 });
        a.store(slot(64), "rax");
        a.mov("rax", guiControlSlots);
        a.store(slot(72), "rax");
        a.label(loop);
        a.load("r10", slot(64));
        a.load("r11", slot(48));
        for (const [c, q] of [
            [C.id, Q.invoker],
            [C.epoch, Q.epoch],
        ] as const) {
            a.load("rax", f(c));
            a.load("rdx", { base: "r11", disp: q });
            a.cmp("rax", "rdx");
            a.jcc("ne", next);
        }
        a.load("rax", f(C.attached));
        a.test("rax", "rax");
        a.jcc("e", fallback);
        a.load("rax", f(C.widget));
        a.test("rax", "rax");
        a.jcc("e", fallback);
        a.store(slot(80), "rax");
        call(a, "gtk_widget_is_sensitive", [slot(80)]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("e", fallback);
        call(a, "gtk_widget_get_mapped", [slot(80)]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("e", fallback);
        // Choice focus uses the same selection-preserving path as Element.focus.
        a.load("r10", slot(64));
        a.load("rax", f(C.kind));
        const ordinaryFocus = a.unique("ordinaryFocus");
        a.cmp("rax", 16);
        a.jcc("b", ordinaryFocus);
        a.cmp("rax", 17);
        a.jcc("a", ordinaryFocus);
        a.mov("rcx", "r10");
        a.call("gui.selection.focus");
        a.jmp(done);
        a.label(ordinaryFocus);
        call(a, "gtk_widget_grab_focus", [slot(80)]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("ne", done);
        a.jmp(fallback);
        a.label(next);
        a.load("rax", slot(64));
        a.add("rax", C.size);
        a.store(slot(64), "rax");
        a.load("rax", slot(72));
        a.sub("rax", 1);
        a.store(slot(72), "rax");
        a.jcc("ne", loop);
        // Deterministic fallback: clear owner focus rather than focusing a new
        // action or a replacement control which happens to reuse a native slot.
        a.label(fallback);
        a.load("rcx", slot(56));
        a.load("rcx", { base: "rcx" });
        call(a, "gtk_window_set_focus", ["rcx", 0]);
        a.label(done);
    });
}
