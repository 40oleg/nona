import { RuntimeBuilder } from "../../src/runtime/abi.js";
import type { NativeProgram } from "../../src/backend/machine/model.js";

export const guiAllocationCounter = "gui.test.allocatedBlocks";

// CPU test executable only. rt.blocks is a live count reset by collection;
// count completed allocator calls instead, without changing the allocator/GC.
export function countGuiAllocations(program: NativeProgram): void {
    const b = new RuntimeBuilder();
    b.bundle = program;
    b.data(guiAllocationCounter, new Uint8Array(8), ".data");
    for (const name of ["rt.alloc", "rt.allocRaw"]) {
        let calls = 0;
        for (const fragment of program.fragments)
            for (const fixup of fragment.fixups)
                if (fixup.target === name) {
                    // allocRaw's slow fallback completes the SAME allocation.
                    // Its outer wrapper counts it once after the return.
                    if (fragment.name === "rt.allocRawSlow") continue;
                    fixup.target = "gui.test.count." + name;
                    calls++;
                }
        if (!calls) throw new Error("Missing allocator calls: " + name);
        b.fn("gui.test.count." + name, 40, (a) => {
            a.call(name);
            // Preserve RAX, the allocated pointer. No safepoint, allocation,
            // managed Value, callback or native service is introduced here.
            a.load("r10", { rip: guiAllocationCounter });
            a.add("r10", 1);
            a.store({ rip: guiAllocationCounter }, "r10");
        });
    }
}
