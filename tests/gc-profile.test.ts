import { test } from "node:test";
import assert from "node:assert/strict";
import {
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    existsSync,
    writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { compile, hostTarget } from "../src/compiler.js";
import {
    createAssembler,
    type Assembler,
} from "../src/backend/machine/context.js";
import type { NativeProgram } from "../src/backend/machine/model.js";
import { RuntimeBuilder } from "../src/runtime/abi.js";
import { emitRuntime } from "../src/runtime/index.js";
import { gcProfileCapacity } from "../src/runtime/gc-profile.js";
import { linkHost } from "./helpers/program.js";
import { replaceImport, runNative } from "./helpers/native.js";
import { baseImages } from "../src/backend/x64/base-image.js";
import { fileBaseImageCache } from "../src/cache.js";
import { supportedNativeTargets } from "../src/target.js";

const reportScript = resolve("scripts/gc-profile-report.mjs");
// Import the source script also when this test is running from dist/.
const { parseGcProfile } = await import(pathToFileURL(reportScript).href);
function fixture(body: (directory: string, path: string) => void): void {
    const root = resolve("work");
    mkdirSync(root, { recursive: true });
    const directory = mkdtempSync(join(root, "gc-profile-"));
    try {
        body(directory, join(directory, "profile.bin"));
    } finally {
        assert.equal(dirname(resolve(directory)), root);
        rmSync(directory, { recursive: true, force: true });
    }
}

// Native composition follows gc.test.ts: initialized heap, two precise globals,
// a handwritten entry and host linker. No JS startup allocations affect bytes.
function native(
    path: string,
    body: (a: Assembler) => void,
    options: {
        eager?: boolean;
        clockFailure?: boolean;
        frequencyFailure?: boolean;
        status?: number;
        outputFailure?: "short" | "failed";
    } = {},
) {
    const runtime = emitRuntime({ operations: new Set(), gcProfile: path });
    const b = new RuntimeBuilder();
    b.data("test.roots", new Uint8Array(32), ".data");
    b.data("test.ticks", new Uint8Array(8), ".data");
    b.data("test.frequencyCalls", new Uint8Array(8), ".data");
    b.fn("test.clock", 40, (a) => {
        a.load("rax", { rip: "test.ticks" });
        a.add("rax", 10);
        a.store({ rip: "test.ticks" }, "rax");
        a.store({ base: "rcx" }, "rax");
        a.mov("rax", options.clockFailure ? 0 : 1);
    });
    b.fn("test.frequency", 40, (a) => {
        a.incrementMemory({ rip: "test.frequencyCalls" });
        a.mov("rax", 1000);
        a.store({ base: "rcx" }, "rax");
        a.mov("rax", options.frequencyFailure ? 0 : 1);
    });
    if (options.outputFailure)
        b.fn("test.write", 40, (a) => {
            a.mov("rax", 0);
            a.store({ base: "r9" }, "rax", 32);
            a.mov("rax", options.outputFailure === "short" ? 1 : 0);
        });
    const a = createAssembler("entry");
    a.initializeStack();
    a.sub("rsp", 104);
    const prologSize = a.offset;
    a.call("rt.init");
    a.lea("rax", { rip: "test.roots" });
    a.store({ rip: "rt.gcGlobals" }, "rax");
    a.mov("rax", 2);
    a.store({ rip: "rt.gcGlobalCount" }, "rax");
    if (options.eager) {
        a.mov("rax", 1);
        a.store({ rip: "rt.gcPoison" }, "rax");
    }
    body(a);
    a.load("rax", { rip: "test.frequencyCalls" });
    a.cmp("rax", 1);
    a.jcc("ne", "test.fail");
    a.call("rt.runExitHook");
    a.call("rt.runExitHook"); // writer is idempotent
    a.call("rt.dispose");
    a.mov("rcx", 0);
    a.callImport("ExitProcess");
    a.label("test.fail");
    a.mov("rcx", 42);
    a.callImport("ExitProcess");
    a.label("entry.end");
    runtime.fragments.push(...b.bundle.fragments, {
        ...a.finish(),
        name: "entry",
        section: ".text",
    });
    runtime.functions.push(...b.bundle.functions, {
        begin: "entry",
        end: "entry.end",
        prologSize,
        stackAllocation: 104,
        savedRegisters: [],
    });
    const program: NativeProgram = { ...runtime, entry: "entry" };
    replaceImport(program, "QueryPerformanceCounter", "test.clock");
    replaceImport(program, "QueryPerformanceFrequency", "test.frequency");
    if (options.outputFailure)
        replaceImport(program, "WriteFile", "test.write");
    const run = runNative(linkHost(program));
    assert.equal(run.error, undefined);
    assert.equal(run.status, options.status ?? 0, run.stderr.toString());
    assert.equal(run.stdout.toString(), "");
    return readFileSync(path);
}

test("GC profile: zero collections, cached frequency and reporter CLI", () =>
    fixture((_directory, path) => {
        const bytes = native(path, () => {});
        const report = parseGcProfile(bytes);
        assert.equal(report.collectionCount, 0);
        assert.deepEqual(report.collections, []);
        assert.deepEqual(report.pauseStatisticsNs, {
            p50: null,
            p95: null,
            p99: null,
            max: null,
        });
        assert.equal(report.outputComplete, true);
        const cli = spawnSync(process.execPath, [reportScript, path], {
            encoding: "utf8",
            windowsHide: true,
        });
        assert.equal(cli.status, 0, cli.stderr);
        assert.deepEqual(JSON.parse(cli.stdout), report);
    }));

test("GC profile: one collection has deterministic disjoint phase timings and comparable bytes", () =>
    fixture((_directory, path) => {
        const bytes = native(path, (a) => {
            for (const size of [64, 200, 70000]) {
                a.mov("rcx", size);
                a.call("rt.alloc");
                if (size === 64) {
                    a.store({ rip: "test.roots", addend: 8 }, "rax");
                    a.mov("rax", 4);
                    a.store({ rip: "test.roots" }, "rax");
                }
            }
            a.call("rt.collect");
            a.load("rax", { rip: "rt.blocks" });
            a.cmp("rax", 1);
            a.jcc("ne", "test.fail");
            a.load("rcx", { rip: "test.roots", addend: 8 });
            a.call("rt.blockOf");
            a.test("rax", "rax");
            a.jcc("e", "test.fail");
        });
        const report = parseGcProfile(bytes);
        assert.equal(report.collectionCount, 1);
        assert.equal(report.delayedSweepCount, 0);
        const event = report.collections[0];
        assert.equal(event.beforeBytes, 112 + 240 + 70048);
        assert.equal(event.afterBytes, 112);
        assert.equal(event.reclaimedBytes, 240 + 70048);
        for (const key of [
            "rootMarkNs",
            "weakProcessingNs",
            "largeBlockNs",
            "sweepPreparationNs",
            "finishNs",
        ])
            assert.equal(event[key], 10_000_000);
        assert.equal(event.durationNs, 50_000_000);
        assert.deepEqual(report.pauseStatisticsNs, {
            p50: 50_000_000,
            p95: 50_000_000,
            p99: 50_000_000,
            max: 50_000_000,
        });
    }));

test("GC profile: multiple epochs separate delayed sweep from eager collection work", () =>
    fixture((_directory, path) => {
        for (const eager of [false, true]) {
            const bytes = native(
                path,
                (a) => {
                    a.mov("rcx", 64);
                    a.call("rt.alloc");
                    a.call("rt.collect");
                    a.mov("rcx", 64);
                    a.call("rt.alloc"); // consumes the first collection's unswept chunk
                    a.call("rt.collect");
                },
                { eager },
            );
            const report = parseGcProfile(bytes);
            assert.equal(report.collectionCount, 2);
            assert.deepEqual(
                report.collections.map(
                    (e: {
                        beforeBytes: number;
                        afterBytes: number;
                        epoch: string;
                    }) => [e.epoch, e.beforeBytes, e.afterBytes],
                ),
                [
                    ["2", 112, 0],
                    ["3", 112, 0],
                ],
            );
            assert.equal(report.delayedSweepCount, eager ? 0 : 1);
            if (!eager) {
                assert.equal(report.delayedSweeps[0].epoch, "2");
                assert.equal(report.delayedSweeps[0].durationNs, 10_000_000);
            }
            assert.ok(
                report.collections.every(
                    (e: { durationNs: number }) => e.durationNs === 50_000_000,
                ),
            );
        }
    }));

test("GC profile: a subsequent collection excludes previously dead unswept cells", () =>
    fixture((_directory, path) => {
        const report = parseGcProfile(
            native(path, (a) => {
                a.mov("rcx", 64);
                a.call("rt.alloc");
                a.call("rt.collect");
                a.mov("rcx", 200);
                a.call("rt.alloc"); // a different class leaves the old dead chunk unswept
                a.call("rt.collect");
            }),
        );
        assert.equal(report.delayedSweepCount, 0);
        assert.deepEqual(
            report.collections.map(
                (e: { beforeBytes: number }) => e.beforeBytes,
            ),
            [112, 240],
        );
    }));

test("GC profile: reporter uses nearest rank for unequal pauses and rejects inconsistent records", () => {
    const bytes = Buffer.alloc(80 + 100 * 80 + 8);
    bytes.write("NONAGCP1");
    for (const [offset, value] of [
        [8, 1e9],
        [16, 100],
        [32, 100],
        [56, 4096],
        [64, 80],
    ])
        bytes.writeBigUInt64LE(BigInt(value!), offset!);
    for (let i = 0; i < 100; i++) {
        const base = 80 + 80 * i;
        bytes.writeBigUInt64LE(1n, base);
        bytes.writeBigUInt64LE(BigInt(i + 2), base + 8);
        for (let j = 0; j < 6; j++)
            bytes.writeBigUInt64LE(
                BigInt(1000 * (i + 1) + j * (i + 1)),
                base + 32 + j * 8,
            );
    }
    bytes.write("GCPEND01", bytes.length - 8);
    assert.deepEqual(parseGcProfile(bytes).pauseStatisticsNs, {
        p50: 250,
        p95: 475,
        p99: 495,
        max: 500,
    });
    const wrong = Buffer.from(bytes);
    wrong.writeBigUInt64LE(99n, 16);
    assert.throws(() => parseGcProfile(wrong), /counts/);
    const invalidClock = Buffer.from(bytes);
    invalidClock.writeBigUInt64LE(0n, 8);
    assert.equal(parseGcProfile(invalidClock).pauseStatisticsNs.max, null);
    assert.equal(
        parseGcProfile(invalidClock).percentileAccuracy,
        "invalid-clock",
    );
    const zeroStart = Buffer.from(bytes);
    for (let j = 0; j < 6; j++)
        zeroStart.writeBigUInt64LE(BigInt(j), 80 + 32 + j * 8);
    assert.equal(parseGcProfile(zeroStart).collections[0].durationNs, 5);
    const reversed = Buffer.from(bytes);
    reversed.writeBigUInt64LE(1n, 80 + 72);
    assert.equal(parseGcProfile(reversed).invalidTimings, 1);
    const unknownKind = Buffer.from(bytes);
    unknownKind.writeBigUInt64LE(3n, 80);
    assert.throws(() => parseGcProfile(unknownKind), /kind/);
    const corruptMagic = Buffer.from(bytes);
    corruptMagic[0] = corruptMagic[0]! | 0x80;
    assert.throws(() => parseGcProfile(corruptMagic), /version/);
});

test("GC profile: bounded overflow preserves total count and labels percentile limits", () =>
    fixture((_directory, path) => {
        const bytes = native(path, (a) => {
            a.mov("rax", gcProfileCapacity + 3);
            a.store({ base: "rsp", disp: 96 }, "rax");
            const loop = a.unique("collect");
            a.label(loop);
            a.call("rt.collect");
            a.load("rax", { base: "rsp", disp: 96 });
            a.sub("rax", 1);
            a.store({ base: "rsp", disp: 96 }, "rax");
            a.jcc("ne", loop);
        });
        const report = parseGcProfile(bytes);
        assert.equal(report.collectionCount, gcProfileCapacity + 3);
        assert.equal(report.collections.length, gcProfileCapacity);
        assert.equal(report.droppedSamples, 3);
        assert.equal(report.overflow, true);
        assert.equal(report.percentileAccuracy, "retained-prefix-only");
        assert.equal(report.outputComplete, true);
    }));

test("GC profile: clock failures, truncation and invalid formats are explicit", () =>
    fixture((_directory, path) => {
        const bytes = native(path, (a) => a.call("rt.collect"), {
            clockFailure: true,
        });
        const report = parseGcProfile(bytes);
        assert.equal(report.clockFailures, 6);
        assert.equal(report.invalidTimings, 1);
        assert.equal(report.collections[0].durationNs, null);
        assert.equal(report.percentileAccuracy, "invalid-clock");
        assert.equal(
            parseGcProfile(bytes.subarray(0, -1)).outputComplete,
            false,
        );
        assert.equal(
            parseGcProfile(bytes.subarray(0, 80)).collections.length,
            0,
        );
        assert.throws(
            () => parseGcProfile(bytes.subarray(0, 79)),
            /Incomplete/,
        );
        const wrong = Buffer.from(bytes);
        wrong[7] = 50;
        assert.throws(() => parseGcProfile(wrong), /version/);
        writeFileSync(path, bytes.subarray(0, -8));
        const cli = spawnSync(process.execPath, [reportScript, path], {
            encoding: "utf8",
            windowsHide: true,
        });
        assert.equal(cli.status, 1);
        assert.equal(JSON.parse(cli.stdout).outputComplete, false);
    }));

test("GC profile: failed and short native writes never change exit status", () =>
    fixture((_directory, path) => {
        for (const outputFailure of ["short", "failed"] as const) {
            const bytes = native(path, (a) => a.call("rt.collect"), {
                outputFailure,
            });
            assert.equal(bytes.length, 0);
            assert.throws(() => parseGcProfile(bytes), /Incomplete/);
        }
    }));

test("GC profile: native fatal exit and interrupted collection remain observable", () =>
    fixture((_directory, path) => {
        const bytes = native(
            path,
            (a) => {
                a.call("rt.gcProfileBegin");
                a.call("rt.fail");
            },
            { status: 1 },
        );
        const report = parseGcProfile(bytes);
        assert.equal(report.outputComplete, true);
        assert.equal(report.interruptedCollection, true);
        assert.equal(report.collectionCount, 0);
        assert.equal(report.percentileAccuracy, "interrupted-collection");
        const failedFrequency = parseGcProfile(
            native(path, (a) => a.call("rt.collect"), {
                frequencyFailure: true,
            }),
        );
        assert.equal(failedFrequency.frequencyHz, "0");
        assert.equal(failedFrequency.clockFailures, 1);
        assert.equal(failedFrequency.collections[0].durationNs, null);
    }));

function compiled(source: string, options: Parameters<typeof compile>[1]) {
    const result = compile(source, options);
    assert.ok(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
    return runNative(result.image);
}

test("GC profile: enabling collection timing preserves rooted objects, weak entries and generators under GC stress", () =>
    fixture((_directory, path) => {
        const source =
            'const key={n:3};const map=new WeakMap([[key,{n:4}]]);let values=[];for(let i=0;i<12;i++)values.push({text:""+i});function* f(){yield values[0].text;yield map.get(key).n;}console.log(values[11].text,[...f()].join(","),values.length);';
        const options = {
            fileName: "stress-profile.js",
            target: hostTarget,
            gcStress: true,
        };
        const plain = compiled(source, options);
        const profiled = compiled(source, { ...options, gcProfile: path });
        assert.equal(plain.status, 0, plain.stderr.toString());
        assert.equal(profiled.status, 0, profiled.stderr.toString());
        assert.deepEqual(profiled.stdout, plain.stdout);
        assert.equal(profiled.stdout.toString(), "11 0,4 12\n");
        const report = parseGcProfile(readFileSync(path));
        assert.equal(report.outputComplete, true);
        // CI can explicitly turn stress off; the local/hosted stress build must collect.
        if (process.env.NONA_GC_STRESS !== "off")
            assert.ok(report.collectionCount > 1);
        assert.equal(report.clockFailures, 0);
    }));

test("GC profile: stdout and normal, explicit and error status survive output failures with coverage and call stats", () =>
    fixture((directory, path) => {
        for (const source of [
            'console.log("ok");',
            'console.log("ok");process.exit(7);',
            'console.log("ok");throw new Error("expected");',
            'console.log("ok");process.exitCode=9;',
        ]) {
            const options = { fileName: "profile.js", target: hostTarget };
            const plain = compiled(source, options);
            for (const failure of [false, true]) {
                const coverage = mkdtempSync(join(directory, "coverage-"));
                const output = failure
                    ? join(directory, "missing", "profile.bin")
                    : path;
                const run = compiled(source, {
                    ...options,
                    gcProfile: output,
                    callStats: true,
                    coverage: {
                        directory: coverage,
                        url: "file:///profile.js",
                    },
                });
                assert.equal(run.error, undefined);
                assert.equal(run.status, plain.status, run.stderr.toString());
                assert.deepEqual(run.stdout, plain.stdout);
                assert.match(run.stderr.toString(), /rt\./);
                if (failure)
                    assert.match(
                        run.stderr.toString(),
                        /GC profile output incomplete/,
                    );
                else
                    assert.equal(
                        parseGcProfile(readFileSync(path)).outputComplete,
                        true,
                    );
                const files = readdirSync(coverage).filter((name) =>
                    name.endsWith(".json"),
                );
                assert.equal(files.length, 1);
                assert.ok(
                    JSON.parse(readFileSync(join(coverage, files[0]!), "utf8"))
                        .result.length > 0,
                );
            }
        }
    }));

test("GC profile: disabled emission is empty and runtime/image caches isolate both orders and paths", () =>
    fixture((directory, path) => {
        const normal = emitRuntime();
        assert.ok(!normal.fragments.some((f) => /gcProfile/.test(f.name)));
        assert.ok(
            !normal.fragments.some((f) =>
                f.fixups.some((fixup) => /gcProfile/.test(fixup.target)),
            ),
        );
        const options = {
            fileName: "cache-profile.js",
            target: hostTarget,
            baseCache: fileBaseImageCache(join(directory, "cache")),
        };
        for (const order of [
            [undefined, path],
            [path, undefined],
        ]) {
            baseImages.clear();
            for (const gcProfile of order) {
                const output = compile('console.log("cached");', {
                    ...options,
                    gcProfile,
                });
                assert.ok(
                    output.ok,
                    output.ok ? "" : JSON.stringify(output.diagnostics),
                );
                const run = runNative(output.image);
                assert.equal(run.status, 0, run.stderr.toString());
                assert.equal(run.stdout.toString(), "cached\n");
                const contains = Buffer.from(output.image).includes(
                    Buffer.from("NONAGCP1"),
                );
                assert.equal(contains, gcProfile !== undefined);
                if (gcProfile)
                    assert.equal(
                        parseGcProfile(readFileSync(path)).outputComplete,
                        true,
                    );
            }
        }
        const secondPath = join(directory, "other профиль.bin");
        compiled("", { ...options, gcProfile: secondPath });
        assert.ok(existsSync(secondPath));
        assert.equal(
            parseGcProfile(readFileSync(secondPath)).outputComplete,
            true,
        );
    }));

test("GC profile: CLI accepts a profile path and rejects missing, duplicate and invalid API paths", () =>
    fixture((directory, path) => {
        const source = join(directory, "input.js");
        writeFileSync(source, 'console.log("cli");');
        const cli = resolve("dist/cli.js");
        const executable = join(directory, "cli.exe");
        const args = [cli, "build", source, "-o", executable];
        const run = (extra: string[]) =>
            spawnSync(process.execPath, [...args, ...extra], {
                encoding: "utf8",
                windowsHide: true,
                env: { ...process.env, NONA_CACHE: "0" },
            });
        const success = run(["--gc-profile", path]);
        assert.equal(success.status, 0, success.stderr);
        const nativeRun = runNative(readFileSync(executable));
        assert.equal(nativeRun.status, 0, nativeRun.stderr.toString());
        assert.equal(nativeRun.stdout.toString(), "cli\n");
        assert.equal(parseGcProfile(readFileSync(path)).collectionCount, 0);
        assert.match(run(["--gc-profile"]).stderr, /Missing value/);
        assert.match(
            run(["--gc-profile", path, "--gc-profile", path]).stderr,
            /Duplicate option/,
        );
        for (const gcProfile of ["", "bad\0path"]) {
            const result = compile("", {
                fileName: "bad.js",
                target: hostTarget,
                gcProfile,
            });
            assert.equal(result.ok, false);
            if (!result.ok)
                assert.equal(result.diagnostics[0]?.code, "E_OPTION");
        }
    }));

test("GC profile: all native targets link the clock, writer and explicit exit adapter", () => {
    for (const target of supportedNativeTargets) {
        baseImages.clear();
        const result = compile("process.exit(7);", {
            fileName: "profile-platform.js",
            target,
            gcProfile: "profile.bin",
        });
        assert.ok(
            result.ok,
            `${target}: ${result.ok ? "" : JSON.stringify(result.diagnostics)}`,
        );
    }
    baseImages.clear();
});
