// Separate diagnostic executables only; no production allocator/GC changes.
import type { NativeProgram } from "../../src/backend/machine/model.js";
import { RuntimeBuilder, slot } from "../../src/runtime/abi.js";
import { HeapLayout as H } from "../../src/runtime/heap-layout.js";

export const serviceCost = {
    allocations: "service.cost.allocations",
    bytes: "service.cost.bytes",
    collectionTicks: "service.cost.collectionTicks",
    sweeps: "service.cost.sweeps",
    sweepTicks: "service.cost.sweepTicks",
} as const;

export const serviceCostSchema = {
    scope: "cumulative process counters; subtract matching phase edges; nested spans overlap",
    time: "CLOCK_MONOTONIC nanoseconds on Linux; collection and lazy sweep time are inclusive",
    allocations: {
        arg: "completed allocator calls",
        detail: "charged bytes including 16-byte aligned headers",
    },
    collections: {
        arg: "GC epoch",
        detail: "completed collection nanoseconds",
    },
    survivors: {
        arg: "blocks marked by last completed collection",
        detail: "bytes marked by last completed collection; not a boundary heap census",
    },
    sweeps: {
        arg: "completed lazy class sweep calls",
        detail: "lazy class sweep nanoseconds",
    },
} as const;

/** Scalar counters only. No allocation, JS entry, GTK service, per-allocation
 * timestamp or trace record. QPC is CLOCK_MONOTONIC nanoseconds on Linux. */
export function countServiceCosts(program: NativeProgram): void {
    const b = new RuntimeBuilder();
    b.bundle = program;
    for (const symbol of Object.values(serviceCost))
        b.data(symbol, new Uint8Array(8), ".data");
    function redirect(target: string, wrapper: string, exclude = "") {
        let calls = 0;
        for (const fragment of program.fragments) {
            if (fragment.name === exclude || fragment.name.endsWith(".maps"))
                continue;
            for (const fixup of fragment.fixups)
                if (fixup.target === target) {
                    fixup.target = wrapper;
                    calls++;
                }
        }
        if (!calls)
            throw new Error("Missing diagnostic cost target: " + target);
    }
    for (const allocator of ["rt.alloc", "rt.allocRaw"]) {
        const wrapper = "service.cost.wrap." + allocator;
        // allocRawSlow calls alloc to complete the SAME allocation. Its outer
        // allocRaw wrapper counts that return exactly once, including recycling.
        redirect(allocator, wrapper, "rt.allocRawSlow");
        b.fn(wrapper, 40, (a) => {
            a.call(allocator);
            a.load("r10", { rip: serviceCost.allocations });
            a.add("r10", 1);
            a.store({ rip: serviceCost.allocations }, "r10");
            a.load("r10", { base: "rax", disp: H.bytes - H.size });
            // Match the collector's charged bytes, including aligned headers.
            a.add("r10", H.size + 15);
            a.and("r10", -16);
            a.addMemory("r10", { rip: serviceCost.bytes });
            a.store({ rip: serviceCost.bytes }, "r10");
        });
    }
    for (const [target, elapsed, count] of [
        ["rt.collect", serviceCost.collectionTicks, null],
        ["rt.sweepClass", serviceCost.sweepTicks, serviceCost.sweeps],
    ] as const) {
        const wrapper = "service.cost.wrap." + target;
        redirect(target, wrapper);
        b.fn(wrapper, 104, (a) => {
            a.store(slot(40), "rcx");
            a.store(slot(48), "rdx");
            a.store(slot(56), "r8");
            a.store(slot(64), "r9");
            a.lea("rcx", slot(72));
            a.callImport("QueryPerformanceCounter");
            a.load("rcx", slot(40));
            a.load("rdx", slot(48));
            a.load("r8", slot(56));
            a.load("r9", slot(64));
            a.call(target);
            a.store(slot(40), "rax");
            a.storesd(slot(48), "xmm0");
            a.lea("rcx", slot(80));
            a.callImport("QueryPerformanceCounter");
            a.load("r10", slot(80));
            a.subMemory("r10", slot(72));
            a.addMemory("r10", { rip: elapsed });
            a.store({ rip: elapsed }, "r10");
            if (count) {
                a.load("r10", { rip: count });
                a.add("r10", 1);
                a.store({ rip: count }, "r10");
            }
            a.load("rax", slot(40));
            a.movsd("xmm0", slot(48));
        });
    }
}
