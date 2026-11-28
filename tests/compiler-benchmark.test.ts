import { test } from "node:test";
import assert from "node:assert/strict";
import {
    mkdtempSync,
    rmSync,
    readFileSync,
    writeFileSync,
    existsSync,
    mkdirSync,
    chmodSync,
} from "node:fs";
import { resolve, join, matchesGlob } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const moduleAt = (name: string) =>
    import(pathToFileURL(resolve("bench/compiler", name)).href);
function scratch(t: { after: (fn: () => void) => void }): string {
    mkdirSync(resolve("work"), { recursive: true });
    const dir = mkdtempSync(resolve("work/compiler-test-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test("pg fixture preserves the supplied #672 source and lock bytes without installing packages", async (t) => {
    const { copyPgFixture, verifyPgFixture, pgFixtureProvenance } =
        await moduleAt("fixture.mjs");
    const dir = join(scratch(t), "pg-load");
    copyPgFixture(dir);
    verifyPgFixture(dir);
    assert.equal(
        pgFixtureProvenance.sourceRevision,
        "1565680f4c628ab54c974e06fe559683f721234f",
    );
    const lock = JSON.parse(
        readFileSync(join(dir, "package-lock.json"), "utf8"),
    );
    assert.equal(lock.packages["node_modules/pg"].version, "8.16.3");
    assert.equal(
        lock.packages["node_modules/pg-copy-streams"].version,
        "7.0.0",
    );
    for (const name of Object.keys(pgFixtureProvenance.files))
        assert.deepEqual(
            readFileSync(join(dir, name)),
            readFileSync(resolve("bench/compiler/fixtures/pg-load", name)),
        );
    assert.equal(existsSync(join(dir, "node_modules")), false);
    assert.throws(() => copyPgFixture(dir), /fresh/);
    writeFileSync(join(dir, "package-lock.json"), JSON.stringify(lock));
    assert.throws(() => verifyPgFixture(dir), /bytes changed: package-lock/);
});

test("pg plans are separate and bounded while the original 96-attempt synthetic plan stays strict", async (t) => {
    const { prepare } = await moduleAt("prepare.mjs");
    const { planAttempts, validateObservationPlan } = await moduleAt("run.mjs");
    const dir = scratch(t);
    mkdirSync(join(dir, "release-source/dist"), { recursive: true });
    mkdirSync(join(dir, "release-tools"));
    mkdirSync(join(dir, "diagnostic-source"));
    writeFileSync(
        join(dir, "release-source/dist/cli.js"),
        "// identity stub\n",
    );
    writeFileSync(join(dir, "release-tools/nona"), "identity stub");
    writeFileSync(
        join(dir, "diagnostic-source/diagnostic-patch.json"),
        JSON.stringify({
            before: { sha256: "before" },
            after: { sha256: "after" },
        }),
    );
    const synthetic = prepare(dir, { long: true, diagnostics: true });
    const count = (c: any) =>
        planAttempts(
            c.compilers.map((x: any) => x.name),
            c.cases.map((x: any) => x.name),
            c.budgets,
            c.repetitions,
        ).length;
    assert.equal(count(synthetic), 96);
    assert.equal(synthetic.observation, undefined);
    assert.deepEqual(
        synthetic.cases.map((c: any) => c.expectedStdout),
        ["graph 8 95\n", "graph 256 34691\n"],
    );
    const originalPlan = readFileSync(join(dir, "config.json"));
    const pg = prepare(dir, { pgLoad: true, diagnostics: true });
    assert.equal(count(pg), 48);
    assert.deepEqual(readFileSync(join(dir, "config.json")), originalPlan);
    assert.deepEqual(pg.budgets, [90, 300]);
    assert.equal(pg.repetitions, 2);
    assert.equal(pg.cases.length, 1);
    assert.equal(pg.cases[0].entry, join(dir, "inputs/pg-load/load.cjs"));
    assert.deepEqual(pg.cases[0].oracle, [process.execPath, pg.cases[0].entry]);
    assert.deepEqual(pg.cases[0].flags, ["--target", "linux-x64"]);
    assert.equal(
        pg.cases[0].expectedStdout,
        "PASS load dns pg.Client pg-copy-streams.from\n",
    );
    assert.deepEqual(pg.compilers, synthetic.compilers);
    assert.equal(count({ ...pg, compilers: pg.compilers.slice(0, 2) }), 16);
    validateObservationPlan(pg);
    assert.throws(
        () =>
            validateObservationPlan({
                ...synthetic,
                observation: pg.observation,
            }),
        /pinned pg\/release plan/,
    );
    for (const patch of [
        { entry: join(dir, "inputs/pg-load/node_modules/pg/lib/index.js") },
        { oracle: [process.execPath, "-e", "console.log('PASS')"] },
        { flags: ["--target", "linux-x64", "--no-runtime-cache"] },
        { executionArgs: ["adapted-entry"] },
    ])
        assert.throws(
            () =>
                validateObservationPlan({
                    ...pg,
                    cases: [{ ...pg.cases[0], ...patch }],
                }),
            /pinned pg\/release plan/,
        );
    assert.throws(
        () =>
            validateObservationPlan({
                ...pg,
                compilers: pg.compilers.map((c: any) => ({
                    ...c,
                    revision: "current-development",
                })),
            }),
        /pinned pg\/release plan/,
    );
});

test("compiler workflow excludes Markdown last without excluding mixed code changes", () => {
    const workflow = readFileSync(
        resolve(".github/workflows/compiler-benchmark.yml"),
        "utf8",
    );
    const section = workflow.match(
        /        paths:\r?\n([\s\S]*?)    workflow_dispatch:/,
    );
    assert.ok(section);
    const paths = section[1]!
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line.trim().slice(2))) as string[];
    assert.equal(paths.at(-1), "!**/*.md");
    const included = (file: string) =>
        paths.reduce(
            (match, pattern) =>
                matchesGlob(file, pattern.replace(/^!/, ""))
                    ? !pattern.startsWith("!")
                    : match,
            false,
        );
    const pr = (files: string[]) => files.some(included);
    assert.equal(
        pr(["bench/compiler/baselines/2026-11-28-commonjs.md"]),
        false,
    );
    assert.equal(pr(["bench/compiler/fixtures/pg-load/README.md"]), false);
    assert.equal(pr(["docs/compiler-performance.md"]), false);
    assert.equal(
        pr(["bench/compiler/prepare.mjs", "bench/compiler/README.md"]),
        true,
    );
    assert.equal(
        pr(["bench/compiler/fixtures/pg-load/package-lock.json"]),
        true,
    );
    assert.equal(pr([".github/workflows/compiler-benchmark.yml"]), true);
});

test("historical pg error agreement stays distinct from Node equivalence and synthetic acceptance", async () => {
    const {
        compareResults,
        acceptableAttempt,
        sameObservedResult,
        summarizePgObservation,
        renderPgObservation,
    } = await moduleAt("report.mjs");
    const execution = {
        status: 1,
        signal: null,
        timedOut: false,
        cleanupComplete: true,
        stdout: "",
        stderr: "Error: Cannot find module 'dns'\nRequire stack:\n- /input/load.cjs\n",
    };
    const base = {
        status: 0,
        signal: null,
        timedOut: false,
        cleanupComplete: true,
        caseName: "pg-load",
        timeoutSeconds: 90,
        repetition: 1,
        cacheState: "empty",
        outputExists: true,
        validated: false,
        execution,
    };
    const native = { ...base, compiler: "release-native", elapsedSeconds: 60 };
    const source = { ...base, compiler: "release-source", elapsedSeconds: 6 };
    const pairs = [["release-native", "release-source"]];
    const summarize = (a: any = native, b: any = source) =>
        summarizePgObservation([a, b], pairs);
    assert.equal(compareResults(execution, execution), false);
    assert.equal(acceptableAttempt(native), false);
    assert.equal(sameObservedResult(execution, execution), true);
    const result = summarize();
    assert.equal(result.evidenceOk, true);
    assert.equal(result.nodeEquivalent, false);
    assert.equal(result.pairs[0].outputsAgree, true);
    assert.equal(result.pairs[0].nativeOverSourceBuildElapsed, 10);
    assert.match(result.pairs[0].classification, /both diverge from Node/);
    const md = renderPgObservation(
        [native, source],
        {
            "pg-load": {
                ...execution,
                status: 0,
                stdout: "PASS load dns pg.Client pg-copy-streams.from\n",
                stderr: "",
            },
        },
        result,
    );
    assert.match(md, /Node equivalence: false/);
    assert.match(md, /"status": 1/);
    assert.ok(md.includes(JSON.stringify(execution.stderr)));
    assert.match(md, /Node oracle pg-load/);
    const withFrames = {
        ...execution,
        stderr: execution.stderr + "    at require (/input/load.cjs:2:13)\n",
    };
    assert.equal(
        summarize(
            { ...native, execution: withFrames },
            { ...source, execution: withFrames },
        ).evidenceOk,
        true,
    );
    // No path rewriting, byte normalization, success override or broad error allowlist.
    for (const patch of [
        { stderr: execution.stderr.replace("/input/", "/different/") },
        { stderr: execution.stderr + "Error: unrelated failure\n" },
        { stderrSha256: "different raw bytes" },
        { status: 2 },
        { stdout: "unexpected" },
        { signal: "SIGKILL" },
        { timedOut: true },
        { cleanupComplete: false },
        { interrupted: [15] },
        { error: "supervisor failed" },
    ])
        assert.equal(
            summarize(native, {
                ...source,
                execution: { ...execution, ...patch },
            }).evidenceOk,
            false,
        );
    const other = { ...execution, stderr: "Error: unrelated failure\n" };
    assert.equal(
        summarize(
            { ...native, execution: other },
            { ...source, execution: other },
        ).evidenceOk,
        false,
    );
    assert.equal(summarizePgObservation([native], pairs).evidenceOk, false);
    const timeout = {
        ...source,
        timedOut: true,
        status: null,
        outputExists: false,
        execution: undefined,
    };
    const censored = summarize(native, timeout);
    assert.equal(censored.evidenceOk, true);
    assert.equal(censored.nodeEquivalent, false);
    assert.equal(censored.pairs[0].outputsAgree, false);
    assert.equal(censored.pairs[0].nativeOverSourceBuildElapsed, null);
    assert.equal(
        summarize(native, { ...timeout, cleanupComplete: false }).evidenceOk,
        false,
    );
    const good = {
        ...execution,
        status: 0,
        stdout: "PASS load dns pg.Client pg-copy-streams.from\n",
        stderr: "",
    };
    const equivalent = summarize(
        { ...native, validated: true, execution: good },
        { ...source, validated: true, execution: good },
    );
    assert.equal(equivalent.evidenceOk, true);
    assert.equal(equivalent.nodeEquivalent, true);
});

test("CommonJS graph is location-independent, deterministic, and checks shared modules and cycles", async (t) => {
    const { generateFixture } = await moduleAt("fixture.mjs");
    const dir = scratch(t);
    const a = generateFixture(join(dir, "a"), 4);
    const b = generateFixture(join(dir, "b"), 4);
    assert.equal(a.sha256, b.sha256);
    assert.equal(a.packages, 4);
    const run = spawnSync(process.execPath, [a.entry], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    // Four packages contribute 1+2+3+4, shared value 7 each, cycle value 3.
    assert.equal(run.stdout, "graph 4 41\n");
    writeFileSync(join(dir, "a", "obsolete.js"), "stale");
    assert.throws(() => generateFixture(join(dir, "a"), 4), /empty|exists/);
    assert.throws(() => generateFixture(join(dir, "invalid"), 0), /size/);
});

test("small compiler graph executable agrees with the Node oracle", async (t) => {
    const { generateFixture } = await moduleAt("fixture.mjs");
    const { compile } = await import(
        pathToFileURL(resolve("dist/src/compiler.js")).href
    );
    const dir = scratch(t);
    const fixture = generateFixture(join(dir, "input"), 4);
    const target = `${process.platform === "win32" ? "win32" : "linux"}-x64`;
    if (
        !["win32", "linux"].includes(process.platform) ||
        process.arch !== "x64"
    )
        return t.skip("x64 reference smoke");
    const result = compile(readFileSync(fixture.entry, "utf8"), {
        fileName: fixture.entry,
        target,
    });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const output = join(
        dir,
        process.platform === "win32" ? "program.exe" : "program",
    );
    writeFileSync(output, result.image);
    chmodSync(output, 0o755);
    const native = spawnSync(output, [], { encoding: "utf8", timeout: 10000 });
    assert.equal(native.status, 0, native.stderr);
    assert.equal(native.stdout, "graph 4 41\n");
});

test("cache plans retain only one compiler/case/budget's repeated cache and isolate cold attempts", async () => {
    const { planAttempts, controlledEnvironment } = await moduleAt("run.mjs");
    const attempts = planAttempts(
        ["native", "source"],
        ["a", "b"],
        [90, 300],
        2,
    );
    assert.equal(attempts.length, 32);
    assert.throws(() => planAttempts([], ["a"], [90], 1), /plan/);
    assert.throws(() => planAttempts(["native"], [], [90], 1), /plan/);
    assert.throws(() => planAttempts(["native"], ["a"], [90, 90], 1), /plan/);
    const cold = attempts.filter((a: any) => a.cacheState === "empty");
    assert.equal(new Set(cold.map((a: any) => a.cacheKey)).size, 16);
    for (const a of attempts.filter((a: any) => a.cacheState === "retained")) {
        const seed = cold.find((b: any) => b.cacheKey === a.cacheKey);
        assert.ok(seed);
        assert.equal(seed.compiler, a.compiler);
        assert.equal(seed.caseName, a.caseName);
        assert.equal(seed.timeoutSeconds, a.timeoutSeconds);
    }
    const env = controlledEnvironment("cache", "home", {
        PATH: "tools",
        NONA_CACHE: "0",
        NODE_OPTIONS: "--inspect",
        NONA_PROFILE: "leak",
    });
    assert.equal(env.NONA_CACHE_DIR, "cache");
    assert.equal(env.NONA_CACHE, undefined);
    assert.equal(env.NODE_OPTIONS, undefined);
    assert.equal(env.NONA_PROFILE, undefined);
    assert.equal(env.PATH, "tools");
});

test("reports keep failures/timeouts/mismatches out of successful timing and overhead ratios", async () => {
    const { successful, compareResults, overhead } =
        await moduleAt("report.mjs");
    const good = {
        status: 0,
        signal: null,
        timedOut: false,
        stdout: "ok\n",
        stderr: "",
    };
    assert.equal(successful(good), true);
    for (const patch of [
        { status: 1 },
        { signal: "SIGKILL" },
        { timedOut: true },
        { error: "spawn failed" },
        { cleanupComplete: false },
    ]) {
        assert.equal(successful({ ...good, ...patch }), false);
        assert.equal(compareResults({ ...good, ...patch }, good), false);
    }
    assert.equal(compareResults(good, good), true);
    assert.equal(compareResults({ ...good, stdout: "ok" }, good), false);
    assert.equal(
        compareResults(
            { ...good, stdoutSha256: "invalid-byte-1" },
            { ...good, stdoutSha256: "invalid-byte-2" },
        ),
        false,
    );
    assert.equal(overhead(100, 125), 1.25);
    assert.equal(overhead(0, 125), null);
});

test("a censored final timeout cannot hide incomplete cleanup or interruption", async () => {
    const { acceptableAttempt } = await moduleAt("report.mjs");
    const timeout = {
        timedOut: true,
        status: null,
        signal: "SIGTERM",
        error: null,
        cleanupComplete: true,
        interrupted: [],
        validated: false,
    };
    assert.equal(acceptableAttempt(timeout), true);
    for (const patch of [
        { cleanupComplete: false },
        { error: "cleanup failed" },
        { interrupted: [15] },
        { execution: { interrupted: [15] } },
        { execution: { cleanupComplete: false } },
    ])
        assert.equal(acceptableAttempt({ ...timeout, ...patch }), false);
    assert.equal(acceptableAttempt({ status: 0, validated: true }), true);
    assert.equal(acceptableAttempt({ status: 7, validated: true }), false);
});

test("trace accounting subtracts nested intervals, retains open phases and flags truncated tails", async () => {
    const { summarizeTrace } = await moduleAt("report.mjs");
    const result = summarizeTrace(
        [
            { event: "begin", id: 1, parent: 0, phase: "graph", ms: 0 },
            { event: "begin", id: 2, parent: 1, phase: "parse", ms: 2 },
            { event: "end", id: 2, ms: 5 },
            { event: "end", id: 1, ms: 10 },
            { event: "begin", id: 3, parent: 0, phase: "link", ms: 11 },
        ]
            .map((e) => JSON.stringify(e))
            .join("\n") + '\n{"event":',
    );
    assert.deepEqual(result.phases.graph, {
        calls: 1,
        inclusiveMs: 10,
        exclusiveMs: 7,
    });
    assert.deepEqual(result.phases.parse, {
        calls: 1,
        inclusiveMs: 3,
        exclusiveMs: 3,
    });
    assert.equal(result.open[0].phase, "link");
    assert.equal(result.truncatedTail, true);
    assert.throws(() => summarizeTrace("{bad}\n{}\n"), /trace/);
});

test("diagnostic instrumentation preserves returns and thrown errors, and is opt-in", async (t) => {
    const { instrumentSource } = await moduleAt("instrument.mjs");
    const dir = scratch(t);
    const runtime = pathToFileURL(
        resolve("bench/compiler/profile-runtime.mjs"),
    ).href;
    const original =
        'export function parse(x) { if(x < 0) throw new Error("negative"); return x+1; }';
    const patched = instrumentSource(
        original,
        "sample.js",
        { parse: "parsing" },
        runtime,
    );
    assert.equal(patched.hooks, 1);
    assert.throws(
        () =>
            instrumentSource(
                original,
                "sample.js",
                { missing: "parse" },
                runtime,
            ),
        /missing/,
    );
    writeFileSync(join(dir, "sample.mjs"), patched.source);
    const trace = join(dir, "trace.jsonl");
    const entry = join(dir, "entry.mjs");
    writeFileSync(
        entry,
        'import {parse} from "./sample.mjs"; console.log(parse(4)); try {parse(-1)} catch(e) {console.log(e.message)}',
    );
    for (const enabled of [false, true]) {
        const run = spawnSync(process.execPath, [entry], {
            encoding: "utf8",
            env: { ...process.env, NONA_PROFILE: enabled ? trace : "" },
        });
        assert.equal(run.status, 0, run.stderr);
        assert.equal(run.stdout, "5\nnegative\n");
        assert.equal(existsSync(trace), enabled);
    }
    const events = readFileSync(trace, "utf8")
        .trim()
        .split("\n")
        .map((s) => JSON.parse(s));
    assert.deepEqual(
        events.map((e) => e.event),
        ["begin", "end", "begin", "end"],
    );
});

test("instrumented cache fingerprint remains replaceable by the native bootstrap", async (t) => {
    const { instrumentSource } = await moduleAt("instrument.mjs");
    const dir = scratch(t);
    const runtime = pathToFileURL(
        resolve("bench/compiler/profile-runtime.mjs"),
    ).href;
    const original =
        'function compilerFingerprint() {\n    return "source-files";\n}\nconsole.log(compilerFingerprint());';
    const patched = instrumentSource(
        original,
        "cache.js",
        { compilerFingerprint: "cache-fingerprint" },
        runtime,
    );
    // Consumer contract: the matching release bootstrap uses this exact
    // unindented closing-brace boundary when embedding its native fingerprint.
    const prepared = patched.source.replace(
        /function compilerFingerprint\(\) \{[\s\S]*?\r?\n\}/,
        'function compilerFingerprint(){return "embedded";}',
    );
    const path = join(dir, "prepared.mjs");
    writeFileSync(path, prepared);
    const run = spawnSync(process.execPath, [path], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, "embedded\n");
});

test(
    "Linux supervisor preserves success, failure, timeout output and reaps a descendant",
    { skip: process.platform !== "linux" },
    async (t) => {
        const { measureAttempt } = await moduleAt("run.mjs");
        const dir = scratch(t);
        for (const [name, script, timeout, status, timedOut] of [
            ["ok", 'console.log("ok")', 5, 0, false],
            ["fail", 'console.error("failure");process.exit(7)', 5, 7, false],
            ["signal", 'process.kill(process.pid,"SIGTERM")', 5, null, false],
            [
                "timeout",
                'console.log("partial");setInterval(()=>{},1000)',
                0.2,
                null,
                true,
            ],
        ] as const) {
            const r = await measureAttempt({
                directory: join(dir, name),
                command: [process.execPath, "-e", script],
                cwd: dir,
                env: process.env,
                timeoutSeconds: timeout,
            });
            assert.equal(r.status, status);
            assert.equal(r.timedOut, timedOut);
            assert.equal(r.cleanupComplete, true);
            assert.ok(r.peakRssKiB > 0);
            assert.ok(r.elapsedSeconds > 0);
            assert.equal(existsSync(join(dir, name, "started.json")), true);
            if (timedOut) assert.equal(r.stdout, "partial\n");
            if (name === "signal") assert.equal(r.signal, "SIGTERM");
        }
        const missing = await measureAttempt({
            directory: join(dir, "missing-command"),
            command: [join(dir, "does-not-exist")],
            cwd: dir,
            env: process.env,
            timeoutSeconds: 1,
        });
        assert.equal(missing.status, null);
        assert.match(missing.error, /FileNotFoundError/);
        assert.equal(missing.timedOut, false);
        const pidFile = join(dir, "child.pid");
        const script = `import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs'; const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},1000);`;
        const r = await measureAttempt({
            directory: join(dir, "tree"),
            command: [process.execPath, "--input-type=module", "-e", script],
            cwd: dir,
            env: process.env,
            timeoutSeconds: 0.5,
        });
        assert.equal(r.timedOut, true);
        const pid = Number(readFileSync(pidFile, "utf8"));
        assert.throws(() => process.kill(pid, 0), /ESRCH/);
        // setsid descendants cannot escape cleanup by leaving the leader's group.
        const detached = script.replace(
            "{stdio:'inherit'}",
            "{stdio:'inherit',detached:true}",
        );
        const detachedRun = await measureAttempt({
            directory: join(dir, "detached"),
            command: [process.execPath, "--input-type=module", "-e", detached],
            cwd: dir,
            env: process.env,
            timeoutSeconds: 0.5,
        });
        assert.equal(detachedRun.timedOut, true);
        assert.equal(detachedRun.cleanupComplete, true);
        const detachedPid = Number(readFileSync(pidFile, "utf8"));
        assert.throws(() => process.kill(detachedPid, 0), /ESRCH/);
    },
);

test(
    "Linux suite isolates real caches and never executes stale output after failure or timeout",
    { skip: process.platform !== "linux" },
    async (t) => {
        const { runSuite } = await moduleAt("run.mjs");
        const dir = scratch(t);
        const compiler = join(dir, "compiler");
        const input = join(dir, "input");
        mkdirSync(compiler);
        mkdirSync(input);
        const entry = join(input, "main.cjs");
        writeFileSync(entry, 'console.log("oracle");\n');
        const script = join(compiler, "cli.mjs");
        writeFileSync(
            script,
            `import {existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';import {join} from 'node:path';
const args=process.argv.slice(2),cache=process.env.NONA_CACHE_DIR,marker=join(cache,'marker');
if(existsSync(marker)){if(args[0]==='timeout')setInterval(()=>{},1000);else process.exit(7)}
else {mkdirSync(cache,{recursive:true});writeFileSync(marker,'warm');const out=args[args.indexOf('-o')+1];writeFileSync(out,'#!/usr/bin/env node\\n'+readFileSync(args[args.indexOf('build')+1],'utf8'),{mode:0o755})}`,
        );
        const result = await runSuite(
            {
                compilers: ["failure", "timeout"].map((name) => ({
                    name,
                    command: [process.execPath, script, name],
                    hashRoot: compiler,
                    kind: "test-control",
                })),
                cases: [
                    {
                        name: "input",
                        root: input,
                        cwd: input,
                        entry,
                        oracle: [process.execPath, entry],
                    },
                ],
                budgets: [0.3],
                repetitions: 1,
            },
            join(dir, "results"),
        );
        assert.equal(result.complete, true);
        assert.equal(result.ok, false);
        assert.equal(result.attempts.length, 4);
        const cold = result.attempts.filter(
            (a: any) => a.cacheState === "empty",
        );
        assert.equal(
            cold.every(
                (a: any) =>
                    a.validated &&
                    a.cacheBefore.files.length === 0 &&
                    a.cacheAfter.files.length === 1,
            ),
            true,
        );
        const warm = result.attempts.filter(
            (a: any) => a.cacheState === "retained",
        );
        assert.equal(
            warm.every(
                (a: any) =>
                    !a.validated &&
                    !a.outputExists &&
                    !a.execution &&
                    a.cacheBefore.files.length === 1,
            ),
            true,
        );
        assert.equal(warm.find((a: any) => a.compiler === "failure").status, 7);
        assert.equal(
            warm.find((a: any) => a.compiler === "timeout").timedOut,
            true,
        );
        await assert.rejects(() => runSuite({}, join(dir, "results")), /fresh/);
    },
);

test(
    "Linux suite stops when executable validation is interrupted",
    { skip: process.platform !== "linux" },
    async (t) => {
        const { runSuite } = await moduleAt("run.mjs");
        const dir = scratch(t);
        const compiler = join(dir, "compiler"),
            input = join(dir, "input");
        mkdirSync(compiler);
        mkdirSync(input);
        const entry = join(input, "main.cjs");
        writeFileSync(entry, 'console.log("oracle");\n');
        const script = join(compiler, "cli.mjs");
        writeFileSync(
            script,
            `import {writeFileSync} from 'node:fs';const a=process.argv.slice(2);writeFileSync(a[a.indexOf('-o')+1],'#!/usr/bin/env node\\nprocess.kill(process.ppid,"SIGTERM");setInterval(()=>{},1000)',{mode:0o755});`,
        );
        const result = await runSuite(
            {
                compilers: [
                    {
                        name: "control",
                        command: [process.execPath, script],
                        hashRoot: compiler,
                    },
                ],
                cases: [
                    {
                        name: "input",
                        root: input,
                        cwd: input,
                        entry,
                        oracle: [process.execPath, entry],
                    },
                ],
                budgets: [3],
                repetitions: 1,
            },
            join(dir, "results"),
        );
        assert.equal(result.complete, false);
        assert.equal(result.attempts.length, 1);
        assert.equal(result.attempts[0].execution.interrupted.length, 1);
    },
);
