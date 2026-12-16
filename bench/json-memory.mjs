// Explicitly opt-in. Large runs are restricted to GitHub-hosted Linux x64.
import { spawnSync, execFileSync } from "node:child_process";
import {
    readFileSync,
    writeFileSync,
    mkdirSync,
    existsSync,
    statSync,
} from "node:fs";
import { resolve, relative, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cpus, totalmem, release } from "node:os";
import { diagnosticSource, sampleProcess, sha256 } from "./lib/json-memory.mjs";
import { memoryDiagnosticFields } from "../dist/src/runtime/memory-diagnostics.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const smoke = args.includes("--smoke");
const destination = args.indexOf("--out");
if (destination < 0 || !args[destination + 1])
    throw new Error(
        "Usage: node bench/json-memory.mjs [--smoke] --out work/json-memory-UNIQUE",
    );
if (
    args.some(
        (arg, i) =>
            arg !== "--smoke" && arg !== "--out" && i !== destination + 1,
    )
)
    throw new Error("Unknown argument");
if (
    !smoke &&
    !(
        process.env.GITHUB_ACTIONS === "true" &&
        process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
        process.platform === "linux" &&
        process.arch === "x64"
    )
)
    throw new Error(
        "Full measurements require a GitHub-hosted Linux x64 runner; use --smoke locally",
    );
const out = resolve(root, args[destination + 1]);
const rel = relative(root, out);
if (!rel || rel.startsWith("..") || isAbsolute(rel) || existsSync(out))
    throw new Error("Output must be a fresh directory inside this checkout");
mkdirSync(out, { recursive: true });
const source = readFileSync(join(root, "bench/real/json-big.mjs"), "utf8");
const fixtureHash = sha256(readFileSync(join(root, "bench/real/json-big.mjs")));
const scale = smoke ? "0.0001" : "1";
const runs = smoke ? 1 : 10;
const save = (name, value) =>
    writeFileSync(join(out, name), JSON.stringify(value, null, 2) + "\n");
function git(...args) {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}
function version(cmd) {
    const result = spawnSync(cmd, ["--version"], {
        encoding: "utf8",
        windowsHide: true,
    });
    return result.status === 0 ? result.stdout.trim() : null;
}
const runtimeVersions = {
    node: process.version,
    bun: version("bun"),
    deno: version("deno"),
};
const runtimes = [
    "node",
    "nona",
    ...["bun", "deno"].filter((name) => runtimeVersions[name]),
];
save("identity.json", {
    date: new Date().toISOString(),
    smoke,
    scale,
    runs,
    commit: git("rev-parse", "HEAD"),
    status: git("status", "--porcelain"),
    fixtureSha256: fixtureHash,
    sources: Object.fromEntries(
        [
            "bench/json-memory.mjs",
            "bench/lib/json-memory.mjs",
            "src/runtime/memory-diagnostics.ts",
            "src/runtime/memory.ts",
            "src/runtime/gc.ts",
            "src/runtime/gc-mark.ts",
            "src/runtime/string-builder.ts",
            "src/runtime/process-memory.ts",
            "src/lib/modules/fs-common.js",
            "package-lock.json",
        ].map((name) => [name, sha256(readFileSync(join(root, name)))]),
    ),
    machine: {
        platform: process.platform,
        arch: process.arch,
        release: release(),
        cpus: cpus(),
        totalmem: totalmem(),
        runner: process.env.RUNNER_NAME,
        environment: process.env.RUNNER_ENVIRONMENT,
    },
    runtimeVersions,
    nonaVersion: JSON.parse(readFileSync(join(root, "package.json"))).version,
});
writeFileSync(join(out, "source.patch"), git("diff", "HEAD"));
writeFileSync(
    join(out, "protocol.md"),
    readFileSync(join(root, "bench/README.md")),
);
const extension = process.platform === "win32" ? ".exe" : "";
function build(input, binary, diagnostic) {
    const result = spawnSync(
        process.execPath,
        [
            join(root, "dist/cli.js"),
            "build",
            input,
            "--module",
            "--target",
            process.platform === "win32" ? "win32-x64" : "linux-x64",
            "-o",
            binary,
        ],
        {
            cwd: root,
            env: {
                ...process.env,
                NONA_MEMORY_DIAGNOSTICS: diagnostic ? "1" : "0",
                NONA_CACHE_DIR: join(out, "cache"),
            },
            encoding: "utf8",
            windowsHide: true,
            timeout: 300000,
        },
    );
    writeFileSync(
        binary + ".build.txt",
        (result.stdout ?? "") + (result.stderr ?? ""),
    );
    if (result.error || result.status !== 0)
        throw result.error ?? new Error("Build failed: " + result.stderr);
}
function command(runtime, input, binary) {
    if (runtime === "nona") return [binary, []];
    return [
        runtime === "node" ? process.execPath : runtime,
        runtime === "deno" ? ["run", "-A", input] : [input],
    ];
}
function metrics(stdout) {
    const row = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
    if (!Number.isFinite(row.check) || !Number.isFinite(row.bytes))
        throw new Error("Missing workload checksum");
    return row;
}
let expected;
const baseline = [];
const summaries = {};
// Fresh processes, no warm-up. Production is measured before instrumented code.
const production = join(out, "json-big" + extension);
build(join(root, "bench/real/json-big.mjs"), production, false);
save("production-binary.json", {
    sha256: sha256(readFileSync(production)),
    bytes: statSync(production).size,
});
for (const runtime of runtimes) {
    for (let i = 0; i < runs; i++) {
        const cwd = join(out, `baseline-${runtime}-${i}`, "cwd");
        mkdirSync(cwd, { recursive: true });
        const [cmd, argv] = command(
            runtime,
            join(root, "bench/real/json-big.mjs"),
            production,
        );
        const rssFile = join(cwd, "peak-rss-kib.txt");
        const start = performance.now();
        const result = spawnSync(
            process.platform === "linux" ? "/usr/bin/time" : cmd,
            process.platform === "linux"
                ? ["-f", "%M", "-o", rssFile, cmd, ...argv]
                : argv,
            {
                cwd,
                env: { ...process.env, SCALE: scale },
                encoding: "utf8",
                windowsHide: true,
                timeout: 600000,
            },
        );
        const wallMs = performance.now() - start;
        writeFileSync(join(cwd, "stdout.txt"), result.stdout ?? "");
        writeFileSync(join(cwd, "stderr.txt"), result.stderr ?? "");
        if (result.error || result.status !== 0)
            throw result.error ?? new Error(result.stderr);
        const data = metrics(result.stdout);
        const hash = sha256(readFileSync(join(cwd, "../build/json-big.json")));
        const identity = JSON.stringify({
            check: data.check,
            bytes: data.bytes,
            hash,
        });
        expected ??= identity;
        if (identity !== expected)
            throw new Error("Baseline checksum/hash mismatch: " + runtime);
        baseline.push({
            runtime,
            run: i,
            wallMs,
            peakRss:
                process.platform === "linux"
                    ? Number(readFileSync(rssFile, "utf8")) * 1024
                    : null,
            data,
            hash,
        });
        save("baseline.json", baseline);
    }
    const peaks = baseline
        .filter((row) => row.runtime === runtime)
        .map((row) => row.peakRss)
        .filter((value) => value !== null)
        .sort((a, b) => a - b);
    summaries[runtime] = {
        runs,
        medianPeakRss: peaks.length
            ? (peaks[Math.floor((peaks.length - 1) / 2)] +
                  peaks[Math.floor(peaks.length / 2)]) /
              2
            : null,
    };
}
save("baseline-summary.json", summaries);
const diagnostics = [];
for (const mode of ["events", "census", "collect", "verify"]) {
    const input = join(out, `json-big-${mode}.mjs`);
    writeFileSync(
        input,
        diagnosticSource(source, mode, memoryDiagnosticFields).source,
    );
    const binary = input + extension + ".bin";
    build(input, binary, true);
    // Node verifies marker-derived output hashes; native accounts storage.
    for (const runtime of mode === "verify" ? ["node", "nona"] : ["nona"]) {
        const cwd = join(out, `${mode}-${runtime}`, "cwd");
        mkdirSync(cwd, { recursive: true });
        const [cmd, argv] = command(runtime, input, binary);
        const result = await sampleProcess(cmd, argv, {
            cwd,
            env: { SCALE: scale },
        });
        const data = metrics(result.stdout);
        const hash = sha256(readFileSync(join(cwd, "../build/json-big.json")));
        if (
            JSON.stringify({ check: data.check, bytes: data.bytes, hash }) !==
            expected
        )
            throw new Error("Diagnostic checksum/hash mismatch");
        if (result.markers.length !== 12)
            throw new Error("Missing phase markers");
        const phases = result.markers
            .filter((marker) => marker.event === "end")
            .map((marker) => {
                const start = result.markers.find(
                    (item) =>
                        item.event === "begin" && item.phase === marker.phase,
                );
                const samples = result.samples.filter(
                    (sample) => sample.at >= start.at && sample.at <= marker.at,
                );
                return {
                    ...marker,
                    sampledPeakRss: samples.length
                        ? Math.max(...samples.map((sample) => sample.rss))
                        : null,
                    sampleCount: samples.length,
                };
            });
        diagnostics.push({ mode, runtime, phases, data, hash });
        save(`${mode}-${runtime}.json`, result);
        save("diagnostics.json", diagnostics);
    }
}
const hashes = diagnostics
    .filter((row) => row.mode === "verify")
    .map((row) => row.phases.map((phase) => phase.outputHash));
if (JSON.stringify(hashes[0]) !== JSON.stringify(hashes[1]))
    throw new Error("Generated/parsed/serialized output hash mismatch");
if (hashes.some((values) => new Set(values.slice(0, 5)).size !== 1))
    throw new Error("Parsed/generated values differ from serialized input");
if (sha256(readFileSync(join(root, "bench/real/json-big.mjs"))) !== fixtureHash)
    throw new Error("Fixture changed during measurement");
const events = diagnostics.find((row) => row.mode === "events").phases;
const dominant = [...events].sort(
    (a, b) => b.before.accountedPeak - a.before.accountedPeak,
)[0];
save("attribution.json", {
    status: smoke
        ? "smoke-only; no scale-1 attribution"
        : "diagnostic accounting; RSS is independently sampled in the same process",
    largestAccountedPhase: dominant.phase,
    peak: dominant.before,
    graphLowerBounds: diagnostics
        .find((row) => row.mode === "census")
        .phases.map((phase) => ({
            phase: phase.phase,
            managedRounded: phase.census.graphManaged,
            nativeOwned: phase.census.graphNative,
            stringsSubset: phase.census.graphStrings,
        })),
    constraints: [
        "Never sum graph measurements from different markers or passes; generated data can die after stringify.",
        "At each marker graphManaged + graphNative is a storage lower bound for that root; strings are a subset.",
        "managedAccounted and nativeRequested are disjoint; mapped and builder/final counters overlap their owners.",
        "Forced-collection results are perturbation evidence, not production peaks or throughput.",
        "Inspect raw same-process RSS samples, allocation peaks, retained strings and collector evidence before choosing a bottleneck.",
    ],
});
console.log(JSON.stringify({ out, smoke, summaries, checksumsVerified: true }));
