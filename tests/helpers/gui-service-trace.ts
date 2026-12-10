// Fixture-only instrumentation. Ordinary compile()/CLI images never include it.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileModuleToIR } from "../../src/compiler.js";
import { collectSourceUsage } from "../../src/frontend/lexer.js";
import { generate } from "../../src/backend/x64/codegen.js";
import {
    linkedPreludes,
    lowerRuntimePrelude,
} from "../../src/backend/x64/preludes.js";
import { runtimeRegExpLink, withSyntaxParts } from "../../src/link.js";
import { withNativeTarget } from "../../src/backend/machine/context.js";
import { RuntimeBuilder, slot } from "../../src/runtime/abi.js";
import { linkLinux } from "../../src/backend/linux/index.js";
import { guiModuleSource } from "../../src/frontend/gui-module.js";
import { childProcessModuleSource } from "../../src/frontend/child-process-module.js";
import { modulesStringDecoder } from "../../src/lib/sources.generated.js";
import { TypedArrayLayout as T } from "../../src/runtime/typed-array.js";
import { ArrayBufferLayout as AB } from "../../src/runtime/array-buffer.js";
import { guiSystemCall } from "../../src/runtime/gui-abi.js";
import { traceInput } from "./gui-input-trace.js";
import {
    countServiceCosts,
    serviceCost,
    serviceCostSchema,
} from "./gui-service-cost.js";

export const serviceTraceCapacity = 262144;
export const serviceTraceBytes = 64 + serviceTraceCapacity * 32;

export function guiServiceProbe(
    gcStress: boolean,
    traceFile: string,
    fixture: "controls" | "desktop" = "controls",
) {
    return withNativeTarget("linux-x64", () => {
        const file = resolve(
            fixture === "controls"
                ? "tests/fixtures/gui/controls.mjs"
                : "site/samples/gui.linux.mjs",
        );
        const fixtureSource = readFileSync(file, "utf8");
        const { result: ir, usage } = collectSourceUsage(() =>
            compileModuleToIR(fixtureSource, file, undefined, "", "linux-x64"),
        );
        const link = withSyntaxParts(usage, ir),
            linked = linkedPreludes(link);
        const prelude = lowerRuntimePrelude(
            "throw",
            runtimeRegExpLink(link, linked),
            linked,
        );
        const program = generate(ir, { gcStress, link: usage });
        countServiceCosts(program);
        const targets: { target: string; name: string; kind?: string }[] = [];
        function select(target: string, name: string, kind?: string) {
            targets.push({ target, name, kind });
        }
        for (const [script, source, names] of [
            [
                "nona:gui",
                guiModuleSource("linux-x64"),
                ["service", "poll", "run"],
            ],
            [
                "node:child_process",
                childProcessModuleSource("linux-x64"),
                ["poll", "run"],
            ],
        ] as const) {
            for (const name of names) {
                const matches = ir.functions.filter(
                    (f) =>
                        f.origin?.script === script &&
                        source
                            .slice(f.origin.start)
                            .startsWith(
                                name + (name === "poll" ? "(timeout" : "("),
                            ),
                );
                if (matches.length !== 1)
                    throw new Error(
                        "Ambiguous service phase " + script + "." + name,
                    );
                select(matches[0]!.id, script + "." + name);
            }
        }
        for (const name of ["pollNetwork", "runReady", "immediatePhase"]) {
            const matches = prelude.functions.filter((f) => f.name === name);
            if (matches.length !== 1)
                throw new Error("Ambiguous timer phase " + name);
            select(
                matches[0]!.id.replace(/^js\./, "js.regexpVm."),
                "timers." + name,
            );
        }
        for (const name of ["acceptControlState", "deliverElementEvent"]) {
            const matches = ir.functions.filter(
                (f) =>
                    f.origin?.script === "nona:internal/gui-elements" &&
                    f.name === name,
            );
            if (matches.length !== 1)
                throw new Error("Ambiguous input phase " + name);
            select(matches[0]!.id, "managed." + name);
        }
        function managedPhase(
            script: string,
            source: string,
            start: string,
            name: string,
        ) {
            const matches = ir.functions.filter(
                (f) =>
                    f.origin?.script === script &&
                    source.slice(f.origin.start).startsWith(start),
            );
            if (matches.length !== 1)
                throw new Error("Ambiguous managed cost phase " + name);
            select(matches[0]!.id, name);
        }
        const guiSource = guiModuleSource("linux-x64"),
            childSource = childProcessModuleSource("linux-x64");
        for (const [start, name] of [
            ["_render(", "managed.render"],
            ["_renderText(", "managed.renderText"],
            ["function captureEvent(", "managed.captureEvent"],
            ["function deliverEvent(", "managed.deliverEvent"],
        ])
            managedPhase("nona:gui", guiSource, start!, name!);
        for (const [script, file, start, name] of [
            [
                "nona:internal/gui-elements",
                "gui-elements",
                "function properties(",
                "managed.properties",
            ],
            [
                "nona:internal/gui-scene",
                "gui-scene",
                "function textScenePacket(",
                "managed.textScenePacket",
            ],
        ])
            managedPhase(
                script!,
                readFileSync("src/lib/modules/" + file + ".js", "utf8"),
                start!,
                name!,
            );
        for (const [start, name] of [
            ["poll(targets,", "child.sys-poll"],
            ["read(handle,", "child.sys-read"],
            [
                "function normalizeSpawnArguments(",
                "child.normalizeSpawnArguments",
            ],
            ["function argumentMemory(", "child.argumentMemory"],
        ])
            managedPhase("node:child_process", childSource, start!, name!);
        const pipeReady = ir.functions.filter(
            (f) =>
                f.origin?.script === "node:child_process" &&
                f.origin.start >
                    childSource.indexOf("function pipeReadable(") &&
                f.origin.start <
                    childSource.indexOf("function pipeWritable(") &&
                childSource.slice(f.origin.start).startsWith("_ready("),
        );
        if (pipeReady.length !== 1)
            throw new Error("Ambiguous pipe readiness phase");
        select(pipeReady[0]!.id, "child.pipe-ready");
        for (const [name, phase] of [
            ["queueReadable", "stream.queueReadable"],
            ["flowReadable", "stream.flowReadable"],
            ["scheduleReadableWork", "stream.scheduleReadableWork"],
            ["flush", "jobs.flush"],
            ["from", "buffer.from"],
            ["build", "process.build"],
        ]) {
            const matches = prelude.functions.filter((f) => f.name === name);
            if (matches.length !== 1)
                throw new Error("Ambiguous stream/job phase " + name);
            select(matches[0]!.id.replace(/^js\./, "js.regexpVm."), phase!);
        }
        select("rt.arrayMap.fn.code", "builtin.array-map");
        select("rt.arraySort.fn.code", "builtin.array-sort");
        // run(timer) is the declaration immediately preceding immediatePhase.
        const timerRun =
            prelude.functions[
                prelude.functions.findIndex(
                    (f) => f.name === "immediatePhase",
                ) - 1
            ]!;
        if (timerRun.name !== "run")
            throw new Error("Timer phase layout changed");
        select(timerRun.id.replace(/^js\./, "js.regexpVm."), "timers.callback");
        if (fixture === "controls") {
            const background = ir.functions.filter(
                (f) => f.name === "background",
            );
            if (background.length !== 1)
                throw new Error("Missing fixture background phase");
            select(background[0]!.id, "fixture.background");
        } else {
            for (const [script, source, start, name] of [
                [
                    file,
                    fixtureSource,
                    "function appendLog(",
                    "fixture.appendLog",
                ],
                [file, fixtureSource, "(chunk) =>", "fixture.stdout"],
                [
                    "node:string_decoder",
                    modulesStringDecoder,
                    "write(",
                    "managed.decode",
                ],
            ]) {
                const matches = ir.functions.filter(
                    (f) =>
                        f.origin &&
                        (f.origin.script === script ||
                            (script === file &&
                                f.origin.script.endsWith(
                                    "/site/samples/gui.linux.mjs",
                                ))) &&
                        source!.slice(f.origin.start).startsWith(start!),
                );
                if (matches.length !== 1)
                    throw new Error("Ambiguous desktop phase " + name);
                select(matches[0]!.id, name!);
            }
            for (const name of [
                "scene",
                "scenePacket",
                "copySceneRange",
                "repeatSceneRecords",
            ]) {
                const matches = ir.functions.filter((f) => f.name === name);
                if (matches.length !== 1)
                    throw new Error("Ambiguous desktop phase " + name);
                select(matches[0]!.id, "managed." + name);
            }
            // Diagnostic image only: distinguish the scan-to-copy preparation
            // interval from native allocation/view construction and bulk moves.
            // Wrappers timestamp native boundaries without calling managed JS.
            for (const [target, name] of [
                ["rt.Uint32Array.construct", "packet-allocate"],
                ["rt.Uint8Array.construct", "byte-view"],
                ["rt.Float64Array.construct", "scalar-view"],
                ["rt.DataView.construct", "data-view"],
                ["rt.typedArrayCopyWithin.fn.code", "template-move"],
                ["rt.arrayBufferCopy.fn.code", "range-copy"],
            ])
                select(target!, "native." + name);
            select("gui.scene", "native.scene");
            select("gui.drawText", "native.drawText");
        }
        select("gui.code", "native.gui", "gui");
        select(
            "gui.abi.g_main_context_iteration",
            "native.iteration",
            "iteration",
        );
        select("gui.abi.g_usleep", "native.sleep", "sleep");
        select("gui.input.reserve", "native.reserve", "reserve");
        select("gui.input.take", "native.take", "take");
        select("gui.abi.gtk_editable_set_text", "native.set-text", "set-text");

        const b = new RuntimeBuilder();
        b.bundle = program;
        guiSystemCall(b, "libglib-2.0.so.0", "g_main_context_pending");
        const mem = (offset: number) => ({
            rip: "service.state",
            addend: offset,
        });
        b.data("service.state", new Uint8Array(16), ".data"); // mapping, init attempted
        b.data("service.path", new TextEncoder().encode(traceFile + "\0"));
        // No managed allocation, JS entry, helper thread, GTK call or formatting.
        // Only scalar event IDs/operation codes/budgets/results are recorded.
        b.fn("service.record", 88, (a) => {
            a.store(slot(32), "rcx");
            a.store(slot(40), "rdx");
            a.store(slot(48), "r8");
            const initialized = a.unique("initialized"),
                done = a.unique("done"),
                full = a.unique("full");
            a.load("rax", mem(8));
            a.test("rax", "rax");
            a.jcc("ne", initialized);
            a.mov("rax", 1);
            a.store(mem(8), "rax");
            a.store(slot(56), "rdi");
            a.store(slot(64), "rsi");
            a.lea("rdi", { rip: "service.path" });
            a.mov("rsi", 2); // driver precreates/preallocates the private file
            a.mov("rdx", 0);
            a.syscall(2); // open
            a.cmp("rax", 0);
            const opened = a.unique("opened"),
                restored = a.unique("restored");
            a.jcc("ge", opened);
            a.jmp(restored);
            a.label(opened);
            a.store(slot(72), "rax");
            a.mov("r8", "rax");
            a.mov("rdi", 0);
            a.mov("rsi", serviceTraceBytes);
            a.mov("rdx", 3); // PROT_READ | PROT_WRITE
            a.mov("r10", 1); // MAP_SHARED: survives SIGKILL; no exit flush
            a.mov("r9", 0);
            a.syscall(9);
            a.cmp("rax", 0);
            const close = a.unique("close");
            a.jcc("le", close);
            a.store(mem(0), "rax");
            a.label(close);
            a.load("rdi", slot(72));
            a.syscall(3);
            a.label(restored);
            a.load("rdi", slot(56));
            a.load("rsi", slot(64));
            a.label(initialized);
            a.load("r10", mem(0));
            a.test("r10", "r10");
            a.jcc("e", done);
            a.load("rax", { base: "r10" });
            a.cmp("rax", serviceTraceCapacity);
            a.jcc("ae", full);
            a.shl("rax", 5);
            a.add("rax", 64);
            a.add("rax", "r10");
            a.store(slot(56), "rax");
            a.store(slot(64), "rdi");
            a.store(slot(72), "rsi");
            a.mov("rdi", 1); // CLOCK_MONOTONIC, same origin as GLib/Python
            a.lea("rsi", slot(0));
            a.syscall(228);
            a.load("rdi", slot(64));
            a.load("rsi", slot(72));
            a.load("rax", slot(0));
            a.mov("r11", 1000000000);
            a.imul("rax", "r11");
            a.load("r11", slot(8));
            a.add("rax", "r11");
            a.load("r10", slot(56));
            a.store({ base: "r10" }, "rax");
            for (const [offset, saved] of [
                [8, 32],
                [16, 40],
                [24, 48],
            ]) {
                a.load("rax", slot(saved!));
                a.store({ base: "r10", disp: offset }, "rax");
            }
            // Publish only complete records (single owning thread, x64 stores).
            a.load("r10", mem(0));
            a.load("rax", { base: "r10" });
            a.add("rax", 1);
            a.store({ base: "r10" }, "rax");
            a.jmp(done);
            a.label(full);
            a.load("rax", { base: "r10", disp: 8 });
            a.add("rax", 1);
            a.store({ base: "r10", disp: 8 }, "rax");
            a.label(done);
        });
        const phases: Record<number, string> = {};
        const inputPhases = new Map<string, number>();
        let nextCostPhase = 2000;
        // Retarget preexisting call sites and function pointers, including direct
        // entries. The wrappers preserve the original ABI and code identity guards.
        // Stack-map offsets describe return addresses in the original body, so
        // their code-base relocations must never point at a wrapper.
        const original = program.fragments.filter(
            (f) => !f.name.endsWith(".maps"),
        );
        targets.forEach(({ target, name, kind }, index) => {
            for (const suffix of ["", ".direct"]) {
                const symbol = target + suffix;
                const fixups = original.flatMap((f) =>
                    f.fixups.filter((x) => x.target === symbol),
                );
                if (fixups.length === 0) continue;
                const wrapper = "service.wrap." + index + suffix;
                for (const fixup of fixups) fixup.target = wrapper;
                phases[index * 2] = name + ".enter";
                phases[index * 2 + 1] = name + ".exit";
                // Only managed phase boundaries get cost snapshots; native GTK
                // iteration/input markers retain their existing record volume.
                const cost = !name.startsWith("native.");
                const costPhases = new Map<string, number>();
                if (cost)
                    for (const edge of ["enter", "exit"])
                        for (const metric of [
                            "allocations",
                            "collections",
                            "survivors",
                            "sweeps",
                        ]) {
                            const key = edge + "." + metric,
                                phase = nextCostPhase++;
                            costPhases.set(key, phase);
                            phases[phase] = name + ".cost." + key;
                        }
                b.fn(wrapper, 136, (a) => {
                    for (const [i, reg] of ["rcx", "rdx", "r8", "r9"].entries())
                        a.store(slot(48 + i * 8), reg as "rcx");
                    // Forward the two stack arguments (this/new.target for JS,
                    // fifth/sixth scalar for private native thunks).
                    for (const offset of [32, 40]) {
                        a.load("rax", slot(136 + 8 + offset));
                        a.store(slot(offset), "rax");
                    }
                    const inputRecord = (name: string) => {
                        let phase = inputPhases.get(name);
                        if (phase === undefined) {
                            phase = 1000 + inputPhases.size;
                            inputPhases.set(name, phase);
                            phases[phase] = name;
                        }
                        a.mov("rcx", phase);
                        a.call("service.record");
                    };
                    const snapshot = (edge: string) => {
                        if (!cost) return;
                        for (const [metric, first, second] of [
                            [
                                "allocations",
                                serviceCost.allocations,
                                serviceCost.bytes,
                            ],
                            [
                                "collections",
                                "rt.gcEpoch",
                                serviceCost.collectionTicks,
                            ],
                            ["survivors", "rt.markedBlocks", "rt.markedBytes"],
                            [
                                "sweeps",
                                serviceCost.sweeps,
                                serviceCost.sweepTicks,
                            ],
                        ]) {
                            a.mov("rcx", costPhases.get(edge + "." + metric)!);
                            a.load("rdx", { rip: first! });
                            a.load("r8", { rip: second! });
                            a.call("service.record");
                        }
                    };
                    snapshot("enter");
                    traceInput(a, kind, "enter", inputRecord);
                    // Arguments/results of managed code and GTK text setters
                    // can contain application input. The default phase records
                    // carry no payload; traceInput uses identity/state only.
                    a.mov("rdx", 0);
                    a.mov("r8", 0);
                    if (kind === "gui") {
                        a.load("r10", slot(64)); // argv[0] typed array Value
                        a.load("r10", { base: "r10", disp: 8 });
                        a.load("rax", { base: "r10", disp: T.byteOffset });
                        a.load("r10", { base: "r10", disp: T.buffer });
                        a.load("r10", { base: "r10", disp: AB.bytes });
                        a.add("r10", "rax");
                        a.load("rdx", { base: "r10" }, 32); // operation
                        a.load("r8", { base: "r10", disp: 20 }, 32); // requested ms
                    } else if (kind === "sleep") {
                        a.mov("rcx", 0);
                        a.call("gui.abi.g_main_context_pending");
                        a.mov("r8", "rax");
                        a.shl("r8", 32);
                        a.shr("r8", 32);
                        a.load("rdx", slot(48));
                    }
                    a.mov("rcx", index * 2);
                    a.call("service.record");
                    for (const [i, reg] of ["rcx", "rdx", "r8", "r9"].entries())
                        a.load(reg as "rcx", slot(48 + i * 8));
                    a.call(symbol);
                    a.store(slot(80), "rax");
                    a.storesd(slot(88), "xmm0");
                    traceInput(a, kind, "exit", inputRecord);
                    a.mov("r8", 0);
                    a.mov("rcx", index * 2 + 1);
                    a.mov("rdx", 0);
                    if (kind === "iteration") {
                        a.mov("rdx", "rax");
                        a.shl("rdx", 32);
                        a.shr("rdx", 32);
                    }
                    a.call("service.record");
                    snapshot("exit");
                    a.load("rax", slot(80));
                    a.movsd("xmm0", slot(88));
                });
            }
        });
        return {
            image: linkLinux(program),
            program, // Retain relocations for display-free stack-map checks.
            phases,
            costs: serviceCostSchema,
            bytes: serviceTraceBytes,
            capacity: serviceTraceCapacity,
        };
    });
}
