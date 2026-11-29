// Diagnostic composition only. Values are native scalars, never managed Values.
import type { Assembler } from "../../src/backend/machine/context.js";
import { slot } from "../../src/runtime/abi.js";
import { GuiControl as C, GuiEvent as E } from "../../src/runtime/gui-input.js";

export function traceInput(
    a: Assembler,
    kind: string | undefined,
    edge: "enter" | "exit",
    record: (name: string) => void,
) {
    // service wrappers save RCX/RDX in 48/56, result in 80. The recorder
    // clobbers volatile registers, so reload the subject before every pair.
    const pair = (
        name: string,
        local: number,
        x: number,
        y: number,
        width: 32 | 64 = 64,
    ) => {
        a.load("r10", slot(local));
        a.load("rdx", { base: "r10", disp: x }, width);
        a.load("r8", { base: "r10", disp: y }, width);
        record(name);
    };
    const queue = () => {
        a.load("rdx", { rip: "gui.input.indices" });
        a.load("r8", { rip: "gui.input.indices", addend: 16 });
        record("input.queue.read-count");
    };
    if (kind === "reserve" && edge === "enter") {
        a.load("rdx", slot(56));
        a.load("r8", slot(48));
        record("input.reserve.code-control");
        pair("input.control.widget-owner", 48, C.widget, C.owner);
        pair("input.control.id-epoch", 48, C.id, C.epoch);
        pair("input.control.generation-revision", 48, C.generation, C.revision);
        pair("input.control.muted-kind", 48, C.muted, C.kind);
        a.load("r10", slot(48));
        a.load("r10", { base: "r10", disp: C.owner });
        const noOwner = a.unique("inputTraceNoOwner");
        a.test("r10", "r10");
        a.jcc("e", noOwner);
        a.load("rdx", { base: "r10", disp: 16 });
        a.load("r8", { base: "r10", disp: 24 });
        record("input.owner.generation-closing");
        a.label(noOwner);
        queue();
    } else if (kind === "reserve" && edge === "exit") {
        a.load("rdx", slot(80));
        a.load("r8", { rip: "gui.input.indices", addend: 16 });
        record("input.reserve.result-count");
    } else if (kind === "take") {
        const done = a.unique("inputTraceDone");
        if (edge === "enter") {
            a.load("rax", { rip: "gui.input.indices", addend: 16 });
            a.test("rax", "rax");
            a.jcc("e", done);
            queue();
            a.load("rax", { rip: "gui.input.indices" });
            a.shl("rax", 7);
            a.lea("r10", { rip: "gui.input.queue" });
            a.add("rax", "r10");
            a.store(slot(104), "rax");
            pair("input.head.owner-generation", 104, E.owner, E.generation);
            pair("input.head.id-epoch", 104, E.id, E.epoch);
            pair("input.head.code-revision", 104, E.code, E.revision);
            pair("input.head.text-value", 104, E.text, E.value);
        } else {
            a.load("rax", slot(80));
            a.cmp("rax", 1);
            a.jcc("ne", done); // Never interpret a stale packet after an empty take.
            pair("input.packet.slot-generation", 48, 4, 8, 32);
            pair("input.packet.id-epoch", 48, 40, 44, 32);
            pair("input.packet.code-revision", 48, 24, 36, 32);
            pair("input.packet.bytes-value", 48, 56, 48, 32);
            queue();
        }
        a.label(done);
    } else if (kind === "set-text" && edge === "enter") {
        a.load("rdx", slot(48)); // widget identity
        a.load("r10", slot(56)); // GTK setter always receives a NUL-terminated string
        a.load("r8", { base: "r10" }, 8);
        record("input.setter.widget-first-byte");
    }
}
