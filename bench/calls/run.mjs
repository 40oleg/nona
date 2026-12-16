import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    appendFileSync,
    mkdirSync,
    readFileSync,
    writeFileSync,
} from "node:fs";
import { resolve, relative, dirname } from "node:path";
import { cases, sourceFor } from "./matrix.mjs";
import { textSize } from "./image-size.mjs";
import {
    measure,
    machine,
    versions,
    root,
    target,
    exe,
} from "../lib/measure.mjs";
import { summarize, lastJson } from "../lib/stats.mjs";

const args = process.argv.slice(2);
const option = (key, fallback) => {
    const at = args.indexOf(key);
    if (at < 0) return fallback;
    if (!args[at + 1] || args[at + 1].startsWith("--"))
        throw new Error(`missing ${key}`);
    const value = args[at + 1];
    args.splice(at, 2);
    return value;
};
const flag = (key) => {
    const at = args.indexOf(key);
    if (at < 0) return false;
    args.splice(at, 1);
    return true;
};
const smoke = flag("--smoke"),
    nodeOnly = flag("--node-only");
const out = resolve(option("--out", "work/calls"));
const runs = Number(option("--runs", smoke ? "1" : "10"));
const builds = Number(option("--builds", smoke ? "1" : "5"));
const iterations = Number(option("--iterations", smoke ? "30" : "1000000"));
const scale = option("--scale", smoke ? "0.00003" : "0.1");
const only = option("--only", "").split(",").filter(Boolean);
if (
    args.length ||
    [runs, builds, iterations].some((n) => !Number.isSafeInteger(n) || n < 1) ||
    !(Number(scale) > 0)
)
    throw new Error("invalid options; see bench/README.md");
const workloads = [
    ...cases,
    ...["14_calls", "15_classes"].map((id) => ({ id, acceptance: true })),
].filter((entry) => !only.length || only.includes(entry.id));
if (only.some((id) => !workloads.some((entry) => entry.id === id)))
    throw new Error("unknown case in --only");
// Refuse reused directories: a stale cache would make the preseed build unclear.
mkdirSync(dirname(out), { recursive: true });
mkdirSync(out);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const json = (name, value) =>
    writeFileSync(resolve(out, name), JSON.stringify(value, null, 2) + "\n");
const sourceFiles = git(
    "ls-files",
    "src",
    "package-lock.json",
    "bench/lib",
    "bench/14_calls.js",
    "bench/15_classes.js",
).split("\n");
json("environment.json", {
    date: new Date().toISOString(),
    machine: machine(),
    versions: versions(),
    sourceCommit: git("rev-parse", "HEAD"),
    status: git("status", "--porcelain"),
    sourceChecksums: Object.fromEntries(
        sourceFiles.map((file) => [
            file,
            hash(readFileSync(resolve(root, file))),
        ]),
    ),
    toolChecksums: Object.fromEntries(
        [
            "bench/calls/matrix.mjs",
            "bench/calls/run.mjs",
            "bench/calls/image-size.mjs",
            "dist/src/compiler.js",
        ].map((file) => [file, hash(readFileSync(resolve(root, file)))]),
    ),
    compiler: {
        options: ["--target", target],
        inlining: true,
        callStats: false,
        coverage: false,
        gcStress: false,
    },
    protocol: {
        smoke,
        runs,
        builds,
        iterations,
        acceptanceScale: scale,
        order: "Node/Nona alternating by sample; first pair discarded",
        compileCache:
            "fresh Node process per build; disabled cache and per-case preseeded disk cache measured separately; OS file cache uncontrolled",
    },
    hosted: process.env.GITHUB_ACTIONS === "true",
    run: process.env.GITHUB_RUN_ID ?? null,
});
writeFileSync(
    resolve(out, "source.diff"),
    execFileSync(
        "git",
        [
            "diff",
            "HEAD",
            "--",
            "src",
            "bench",
            ".github/workflows/call-benchmark.yml",
        ],
        { cwd: root },
    ),
);
const samplesFile = resolve(out, "samples.jsonl");
writeFileSync(samplesFile, "");
const record = (value) =>
    appendFileSync(samplesFile, JSON.stringify(value) + "\n");
const cleanEnv = {
    NONA_NO_INLINE: "",
    NONA_ELF_MAP: "",
    NONA_FN_NAMES: "",
    CALL_TARGET: "",
    NODE_OPTIONS: "",
    SCALE: scale,
};
const report = [];
try {
    for (const entry of workloads) {
        const dir = resolve(out, entry.id);
        mkdirSync(dir, { recursive: true });
        const script = entry.acceptance
            ? resolve(root, "bench", entry.id + ".js")
            : resolve(dir, "input.js");
        const source = entry.acceptance
            ? readFileSync(script)
            : sourceFor(entry, iterations);
        writeFileSync(
            resolve(dir, entry.acceptance ? "acceptance-input.js" : "input.js"),
            source,
        );
        const binary = resolve(dir, "program" + exe);
        const buildArgs = [
            resolve(root, "dist/cli.js"),
            "build",
            script,
            "-o",
            binary,
            "--target",
            target,
        ];
        const compilation = { disabled: [], warm: [] };
        if (!nodeOnly)
            for (const mode of ["disabled", "warm"]) {
                for (let i = 0; i <= builds; i++) {
                    const result = measure(process.execPath, buildArgs, {
                        cwd: root,
                        timeout: 120000,
                        env: {
                            ...cleanEnv,
                            NONA_CACHE: mode === "disabled" ? "0" : "1",
                            NONA_CACHE_DIR: resolve(dir, "cache"),
                        },
                    });
                    record({
                        kind: "compile",
                        case: entry.id,
                        cache: mode,
                        sample: i,
                        warmup: i === 0,
                        command: [process.execPath, ...buildArgs],
                        ...result,
                    });
                    if (result.rc !== 0)
                        throw new Error(
                            `${entry.id} compile failed: ${result.stderr}`,
                        );
                    if (i) compilation[mode].push(result.wall * 1000);
                }
            }
        let oracle;
        const timings = { node: [], nona: [] };
        for (let i = 0; i <= runs; i++) {
            for (const runtime of nodeOnly
                ? ["node"]
                : i % 2
                  ? ["nona", "node"]
                  : ["node", "nona"]) {
                const command =
                    runtime === "node"
                        ? [process.execPath, [script]]
                        : [binary, []];
                const result = measure(...command, {
                    cwd: root,
                    timeout: 60000,
                    env: cleanEnv,
                });
                const metrics = lastJson(result.stdout);
                record({
                    kind: "run",
                    case: entry.id,
                    runtime,
                    sample: i,
                    warmup: i === 0,
                    command,
                    metrics,
                    ...result,
                });
                if (
                    result.rc !== 0 ||
                    !metrics ||
                    !Number.isFinite(metrics.check)
                )
                    throw new Error(
                        `${entry.id}/${runtime}: invalid result: ${result.stderr}`,
                    );
                if (oracle === undefined) {
                    if (runtime !== "node")
                        throw new Error("Node must establish the oracle first");
                    oracle = metrics.check;
                }
                if (
                    metrics.check !== oracle ||
                    (!entry.acceptance &&
                        metrics.check !== entry.expected(iterations)) ||
                    (entry.getter && metrics.reads !== iterations)
                )
                    throw new Error(
                        `${entry.id}/${runtime}: checksum or getter read mismatch`,
                    );
                for (const [key, value] of Object.entries(metrics)) {
                    if (
                        key !== "check" &&
                        key !== "reads" &&
                        key !== "iterations" &&
                        (!Number.isFinite(value) || value < 0)
                    )
                        throw new Error(
                            `${entry.id}/${runtime}: invalid timing ${key}`,
                        );
                }
                if (i)
                    timings[runtime].push({
                        wallMs: result.wall * 1000,
                        ...metrics,
                    });
            }
        }
        const summary = {};
        for (const [runtime, records] of Object.entries(timings)) {
            summary[runtime] = Object.fromEntries(
                Object.keys(records[0] ?? {})
                    .filter(
                        (key) =>
                            key !== "check" &&
                            key !== "reads" &&
                            key !== "iterations",
                    )
                    .map((key) => [
                        key,
                        summarize(records.map((record) => record[key])),
                    ]),
            );
        }
        const image = nodeOnly ? null : readFileSync(binary);
        report.push({
            id: entry.id,
            input: relative(root, script),
            sourceSha256: hash(source),
            check: oracle,
            compileMs: Object.fromEntries(
                Object.entries(compilation).map(([mode, values]) => [
                    mode,
                    summarize(values),
                ]),
            ),
            executable: image && {
                bytes: image.length,
                sha256: hash(image),
                text: textSize(image),
            },
            summary,
        });
        json("summary.json", { complete: false, cases: report });
        console.log(`${entry.id}: checks agree`);
    }
    json("summary.json", { complete: true, cases: report });
} catch (error) {
    json("summary.json", {
        complete: false,
        error: String(error),
        cases: report,
    });
    throw error;
}
