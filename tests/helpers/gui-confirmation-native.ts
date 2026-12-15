// CPU probes call production dialog ownership and callbacks through the real ABI.
// Native desktop fixtures separately verify GTK modality and physical input.
import { RuntimeBuilder, slot, failIf } from "../../src/runtime/abi.js";
import type { Assembler } from "../../src/backend/machine/context.js";
import { prependFunctionBuiltin } from "../../src/runtime/function-builtin.js";
import { guiControlProbe } from "./gui-controls-native.js";
import {
    GuiChooser as Q,
    GuiControl as C,
    guiControlSlots,
} from "../../src/runtime/gui-input-records.js";

export function guiConfirmationProbe(
    source: string,
    stress: boolean,
    options: Parameters<typeof guiControlProbe>[2] = {},
) {
    const program = guiControlProbe(source, stress, options),
        b = new RuntimeBuilder();
    b.bundle = program;
    b.data("gui.test.confirm", new Uint8Array(1024), ".data");
    const word = (off: number) => ({ rip: "gui.test.confirm", addend: off });
    function replace(name: string, body: (a: Assembler) => void, frame = 40) {
        const symbol = "gui.test." + name;
        program.fragments = program.fragments.filter((f) => f.name !== symbol);
        program.functions = program.functions.filter((f) => f.begin !== symbol);
        b.fn(symbol, frame, body);
    }
    function bump(a: Assembler, off: number) {
        a.load("rax", word(off));
        a.add("rax", 1);
        a.store(word(off), "rax");
    }
    replace("gtk_alert_dialog_new", (a) => {
        bump(a, 0);
        a.shl("rax", 4);
        a.lea("r10", word(512));
        a.add("rax", "r10");
    });
    for (const name of ["default_button", "cancel_button", "modal"])
        replace("gtk_alert_dialog_set_" + name, (a) => {
            a.cmp("rsi", name === "modal" ? 1 : 0);
            failIf(a, "ne");
            bump(a, 8);
        });
    replace("gtk_alert_dialog_set_buttons", (a) => {
        a.load("rax", { base: "rsi" });
        a.load("rax", { base: "rax" }, 8);
        a.cmp("rax", 67);
        failIf(a, "ne");
        a.load("rax", { base: "rsi", disp: 8 });
        a.load("rax", { base: "rax" }, 8);
        a.cmp("rax", 65);
        failIf(a, "ne");
        a.load("rax", { base: "rsi", disp: 16 });
        a.test("rax", "rax");
        failIf(a, "ne");
    });
    replace("gtk_alert_dialog_choose", (a) => {
        // SysV fifth argument is R8. Retain every callback record separately,
        // including records whose owner has closed and reopened.
        a.load("rax", word(16));
        a.shl("rax", 3);
        a.lea("r10", word(128));
        a.add("r10", "rax");
        a.store({ base: "r10" }, "r8");
        bump(a, 16);
    });
    replace("gtk_alert_dialog_choose_finish", (a) => {
        bump(a, 24);
        a.load("rax", word(32));
        const done = a.unique("done");
        a.cmp("rax", 2);
        a.jcc("ne", done);
        a.lea("r10", { rip: "gui.test.folderError" });
        a.store({ base: "rdx" }, "r10");
        a.mov("rax", 1);
        a.label(done);
    });
    replace("gtk_widget_grab_focus", (a) => {
        a.store(word(40), "rdi");
        bump(a, 48);
        a.mov("rax", 1);
    });
    replace("gtk_window_get_focus", (a) => {
        a.load("rax", word(40));
        a.load("r10", word(64));
        a.add("rax", "r10");
        a.mov("r10", 0);
        a.store(word(64), "r10");
    });
    replace("gtk_window_set_focus", (a) => {
        a.store(word(40), "rsi");
        bump(a, 56);
    });
    replace("gtk_widget_is_sensitive", (a) => {
        // GTK reports effective sensitivity inherited from the clipping
        // wrapper, whose flag is set by production input reconciliation.
        const search = a.unique("control"),
            found = a.unique("found"),
            done = a.unique("sensitivity");
        a.lea("r10", { rip: "gui.input.controls" });
        a.mov("r11", 32 * guiControlSlots);
        a.label(search);
        a.load("rax", { base: "r10", disp: C.widget });
        a.cmp("rax", "rdi");
        a.jcc("e", found);
        a.add("r10", C.size);
        a.sub("r11", 1);
        a.jcc("ne", search);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(found);
        a.load("rax", { base: "r10", disp: C.wrapper });
        a.load("rax", { base: "rax" });
        a.label(done);
    });
    replace("gtk_widget_set_sensitive", (a) => a.store({ base: "rdi" }, "rsi"));
    replace("gtk_widget_get_mapped", (a) => a.mov("rax", 1));
    replace("gtk_widget_is_ancestor", (a) => {
        const done = a.unique("done");
        a.add("rsi", 1);
        a.cmp("rdi", "rsi");
        a.mov("rax", 0);
        a.jcc("ne", done);
        a.mov("rax", 1);
        a.label(done);
    });
    prependFunctionBuiltin(
        b,
        "gui.confirm.childFocus",
        "guiConfirmChildFocus",
        0,
        "rt.globalObject",
    );
    b.fn("gui.confirm.childFocus.code", 8, (a) => {
        a.mov("rax", 1);
        a.store(word(64), "rax");
        a.store({ base: "rcx" }, "rax");
    });
    prependFunctionBuiltin(
        b,
        "gui.confirm.complete",
        "guiConfirmComplete",
        2,
        "rt.globalObject",
    );
    b.fn("gui.confirm.complete.code", 72, (a) => {
        a.store(slot(48), "rcx");
        a.movsd("xmm0", { base: "r8", disp: 24 });
        a.cvttsd2si("rax", "xmm0");
        a.store(word(32), "rax");
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.shl("rax", 3);
        a.lea("r10", word(128));
        a.add("r10", "rax");
        a.load("rdx", { base: "r10" });
        a.mov("rdi", 0);
        a.mov("rsi", 0);
        a.call("gui.confirm.callback");
        a.load("rcx", slot(48));
        a.mov("rax", 2);
        a.store({ base: "rcx" }, "rax");
        a.mov("rax", 1);
        a.store({ base: "rcx", disp: 8 }, "rax");
    });
    prependFunctionBuiltin(
        b,
        "gui.confirm.stat",
        "guiConfirmStat",
        1,
        "rt.globalObject",
    );
    b.fn("gui.confirm.stat.code", 8, (a) => {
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
    prependFunctionBuiltin(
        b,
        "gui.confirm.capture",
        "guiConfirmCapture",
        1,
        "rt.globalObject",
    );
    b.fn("gui.confirm.capture.code", 72, (a) => {
        a.store(slot(48), "rcx");
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.shl("rax", 7);
        a.lea("rdx", { rip: "gui.records" });
        a.add("rdx", "rax");
        a.call("gui.input.modalCaptureCallback");
        a.cvtsi2sd("xmm0", "rax");
        a.load("rcx", slot(48));
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    prependFunctionBuiltin(
        b,
        "gui.folder.completeAll",
        "guiFoldersComplete",
        0,
        "rt.globalObject",
    );
    b.fn("gui.folder.completeAll.code", 88, (a) => {
        a.store(slot(48), "rcx");
        a.lea("rax", { rip: "gui.input.choosers" });
        a.store(slot(56), "rax");
        a.mov("rax", 32);
        a.store(slot(64), "rax");
        const loop = a.unique("loop"),
            next = a.unique("next");
        a.label(loop);
        a.load("rdx", slot(56));
        a.load("rax", { base: "rdx", disp: Q.state });
        a.cmp("rax", 1);
        a.jcc("ne", next);
        a.mov("rdi", 0);
        a.mov("rsi", 0);
        a.call("gui.folder.callback");
        a.label(next);
        a.load("rax", slot(56));
        a.add("rax", Q.size);
        a.store(slot(56), "rax");
        a.load("rax", slot(64));
        a.sub("rax", 1);
        a.store(slot(64), "rax");
        a.jcc("ne", loop);
        a.load("rcx", slot(48));
        a.mov("rax", 1);
        a.store({ base: "rcx" }, "rax");
    });
    return program;
}
