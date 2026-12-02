// Hosted negative controls only. The normal compiler and acceptance binary do
// not include these wrappers. Compile the SAME full production application,
// then change an actual GTK child after production reconciliation, preserving
// its wrapper and viewport. Geometry observations still use production queries.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileModuleToIR } from "../../src/compiler.js";
import { collectSourceUsage } from "../../src/frontend/lexer.js";
import { generate } from "../../src/backend/x64/codegen.js";
import { withNativeTarget } from "../../src/backend/machine/context.js";
import { RuntimeBuilder, slot } from "../../src/runtime/abi.js";
import { guiSystemCall } from "../../src/runtime/gui-abi.js";
import { renderCall } from "../../src/runtime/gui-render-api.js";
import {
    GuiControl as C,
    guiControlSlots,
} from "../../src/runtime/gui-input.js";
import { linkLinux } from "../../src/backend/linux/index.js";

export const allocationFaults = [
    "input-move",
    "input-shrink",
    "run-move",
    "run-shrink",
] as const;
export type AllocationFault = (typeof allocationFaults)[number];

export function guiAllocationFault(gcStress: boolean, fault: AllocationFault) {
    return withNativeTarget("linux-x64", () => {
        const file = resolve("site/samples/gui.linux.mjs");
        const { result: ir, usage } = collectSourceUsage(() =>
            compileModuleToIR(
                readFileSync(file, "utf8"),
                file,
                undefined,
                "",
                "linux-x64",
            ),
        );
        const program = generate(ir, { gcStress, link: usage });
        let redirected = 0;
        for (const fragment of program.fragments)
            for (const fixup of fragment.fixups)
                if (fixup.target === "gui.input.commit") {
                    fixup.target = "gui.test.allocationCommit";
                    redirected++;
                }
        if (!redirected) throw new Error("Missing production control commit");
        const b = new RuntimeBuilder();
        b.bundle = program;
        guiSystemCall(b, "libgtk-4.so.1", "gtk_button_get_label", "p");
        guiSystemCall(b, "libgtk-4.so.1", "gtk_widget_get_size_request", "ppp");
        b.data(
            "gui.test.allocationOne",
            new Uint8Array(new Float64Array([1]).buffer),
        );
        b.fn("gui.test.allocationCommit", 104, (a) => {
            a.store(slot(48), "rcx");
            a.call("gui.input.commit");
            a.store(slot(56), "rax");
            a.load("r10", slot(48));
            a.load("rax", { base: "r10", disp: 112 });
            a.store(slot(64), "rax");
            a.mov("rax", guiControlSlots);
            a.store(slot(96), "rax");
            const loop = a.unique("loop"),
                next = a.unique("next"),
                done = a.unique("done");
            a.label(loop);
            a.load("r10", slot(64));
            a.load("rax", { base: "r10", disp: C.widget });
            a.test("rax", "rax");
            a.jcc("e", next);
            a.store(slot(72), "rax");
            a.load("rax", { base: "r10", disp: C.kind });
            a.cmp("rax", fault.startsWith("input-") ? 11 : 10);
            a.jcc("ne", next);
            if (fault.startsWith("run-")) {
                // Identify the actual native Run service button by its GTK
                // label, without assuming an application element ID/slot.
                renderCall(a, "gtk_button_get_label", [slot(72)]);
                a.test("rax", "rax");
                a.jcc("e", next);
                for (const [index, byte] of new TextEncoder()
                    .encode("Run service\0")
                    .entries()) {
                    a.load("r8", { base: "rax", disp: index }, 8);
                    a.cmp("r8", byte);
                    a.jcc("ne", next);
                }
            }
            if (fault.endsWith("-move")) {
                a.load("r10", slot(64));
                a.load("rcx", { base: "r10", disp: C.layout });
                // These fixture controls start at (0,0) inside their viewport.
                // Inject +1 only into the actual child's native placement.
                renderCall(a, "gtk_fixed_move", [
                    "rcx",
                    slot(72),
                    { double: { rip: "gui.test.allocationOne" } },
                    { double: { rip: "gui.input.zero" } },
                ]);
            } else {
                a.lea("rdx", slot(80));
                a.lea("r8", slot(84));
                renderCall(a, "gtk_widget_get_size_request", [
                    slot(72),
                    "rdx",
                    "r8",
                ]);
                a.load("rdx", slot(80), 32);
                a.sub("rdx", 1);
                a.load("r8", slot(84), 32);
                renderCall(a, "gtk_widget_set_size_request", [
                    slot(72),
                    "rdx",
                    "r8",
                ]);
            }
            a.jmp(done);
            a.label(next);
            a.load("rax", slot(64));
            a.add("rax", C.size);
            a.store(slot(64), "rax");
            a.load("rax", slot(96));
            a.sub("rax", 1);
            a.store(slot(96), "rax");
            a.jcc("ne", loop);
            a.label(done);
            a.load("rax", slot(56));
        });
        return linkLinux(program);
    });
}
