import { test } from "node:test";
import assert from "node:assert/strict";
import { RuntimeBuilder, slot, failIf } from "../src/runtime/abi.js";
import { HeapLayout as H } from "../src/runtime/heap-layout.js";
import { prependFunctionBuiltin } from "../src/runtime/function-builtin.js";
import { guiControlProbe } from "./helpers/gui-controls-native.js";
import { canRunGuiProbe, runGuiProbe } from "./helpers/gui-native.js";
import { countServiceCosts, serviceCost } from "./helpers/gui-service-cost.js";

test(
    "GUI diagnostic costs count successful small/raw/large/recycled allocations across ordinary collection",
    {
        skip: !canRunGuiProbe,
    },
    () => {
        const program = guiControlProbe(
            "console.log('cost-calibration',globalThis.calibrateServiceCosts());",
            false,
        );
        const b = new RuntimeBuilder();
        b.bundle = program;
        prependFunctionBuiltin(
            b,
            "gui.test.costCalibration",
            "calibrateServiceCosts",
            0,
            "rt.globalObject",
        );
        b.fn("gui.test.costCalibration.code", 120, (a) => {
            a.store(slot(40), "rcx");
            for (const [offset, target] of [
                [48, serviceCost.allocations],
                [56, serviceCost.bytes],
                [64, "rt.gcEpoch"],
                [72, serviceCost.collectionTicks],
                [80, serviceCost.sweeps],
                [88, serviceCost.sweepTicks],
            ] as const) {
                a.load("rax", { rip: target });
                a.store(slot(offset), "rax");
            }
            for (const [allocator, bytes] of [
                ["rt.alloc", 32],
                ["rt.allocRaw", 128],
                ["rt.allocRaw", 65536],
            ] as const) {
                a.mov("rcx", bytes);
                a.call(allocator);
                a.test("rax", "rax");
                failIf(a, "e");
            }
            a.call("rt.collect");
            a.mov("rcx", 128);
            a.call("rt.allocRaw");
            // Force a known free-list reuse, without relying on machine/heap state.
            a.mov("rcx", "rax");
            a.sub("rcx", H.size);
            a.mov("rdx", (128 + H.size + 15) & ~15);
            a.call("rt.freeCell");
            a.mov("rcx", 128);
            a.call("rt.allocRaw");
            for (const [target, offset, expected] of [
                [serviceCost.allocations, 48, 5],
                [serviceCost.bytes, 56, 66192],
                ["rt.gcEpoch", 64, 1],
            ] as const) {
                a.load("rax", { rip: target });
                a.subMemory("rax", slot(offset));
                a.cmp("rax", expected);
                failIf(a, "ne");
            }
            for (const [target, offset] of [
                [serviceCost.collectionTicks, 72],
                [serviceCost.sweeps, 80],
                [serviceCost.sweepTicks, 88],
            ] as const) {
                a.load("rax", { rip: target });
                a.subMemory("rax", slot(offset));
                a.cmp("rax", 0);
                failIf(a, "le");
            }
            for (const target of ["rt.markedBlocks", "rt.markedBytes"]) {
                a.load("rax", { rip: target });
                a.cmp("rax", 0);
                failIf(a, "le");
            }
            a.load("rcx", slot(40));
            a.mov("rax", 2);
            a.store({ base: "rcx" }, "rax");
            a.mov("rax", 1);
            a.store({ base: "rcx", disp: 8 }, "rax");
        });
        countServiceCosts(program);
        const allocationWrappers = program.fragments.filter((f) =>
            [
                "service.cost.wrap.rt.alloc",
                "service.cost.wrap.rt.allocRaw",
            ].includes(f.name),
        );
        assert.equal(allocationWrappers.length, 2);
        for (const wrapper of allocationWrappers)
            assert.deepEqual(
                wrapper.fixups
                    .map((f) => f.target)
                    .filter(
                        (name) =>
                            !Object.values(serviceCost).includes(name as any),
                    ),
                [wrapper.name.slice("service.cost.wrap.".length)],
                "allocation measurement must not call clock, trace, GTK or JS",
            );
        const result = runGuiProbe(program);
        assert.equal(result.error, undefined);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        assert.equal(result.stdout, "cost-calibration true\n");
    },
);
