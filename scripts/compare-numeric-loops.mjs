// Hosted only: paired #720 measurements, serial processes, unchanged workloads.
// Build both checkouts first, then:
// node scripts/compare-numeric-loops.mjs work/base work/issue-720/paired
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, platform, arch, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

assert.equal(platform() + "-" + arch(), "linux-x64");
const base = resolve(process.argv[2]);
const out = resolve(process.argv[3] ?? "work/issue-720/paired");
mkdirSync(out, { recursive: true });
const roots = { base, head: process.cwd() };
const compilers = {};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const median = (xs) => {
    const sorted = [...xs].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2
        ? sorted[middle]
        : (sorted[middle - 1] + sorted[middle]) / 2;
};
const summary = {
    date: new Date().toISOString(),
    machine: {
        platform: platform(),
        arch: arch(),
        cpus: cpus(),
        totalmem: totalmem(),
    },
    node: process.version,
    scale: "0.1",
    warmups: 2,
    runs: 10,
    compileRuns: 5,
    revisions: {},
    cases: [],
    regressions: [],
};
const save = () =>
    writeFileSync(
        join(out, "summary.json"),
        JSON.stringify(summary, null, 2) + "\n",
    );
for (const [name, root] of Object.entries(roots)) {
    summary.revisions[name] = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
    }).trim();
    compilers[name] = await import(
        pathToFileURL(join(root, "dist/src/compiler.js"))
    );
}
assert.equal(
    summary.revisions.base,
    "f7839e01ce0512689c2cb5dd7b576f01d5ac5e7c",
);
save();
const files = [
    "bench/08_numeric.js",
    "bench/13_typed.js",
    "bench/17_typed_arrays.js",
    "programs/008-matrix-multiply.js",
];
for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.equal(
        sha(source),
        sha(readFileSync(join(base, file))),
        `Workload changed: ${file}`,
    );
    const name = file.replaceAll("/", "_");
    const entry = {
        file,
        sha256: sha(source),
        compilation: { base: [], head: [] },
        raw: [],
        medians: {},
        deltas: {},
    };
    summary.cases.push(entry);
    const binaries = {};
    // Alternate order in each pair to limit order/warm-up bias.
    for (let sample = 0; sample < summary.compileRuns; sample++) {
        for (const revision of sample % 2
            ? ["head", "base"]
            : ["base", "head"]) {
            const start = performance.now();
            const result = compilers[revision].compile(source, {
                fileName: file,
                target: "linux-x64",
                printAsm: true,
            });
            const ms = performance.now() - start;
            assert.ok(result.ok, JSON.stringify(result.diagnostics));
            entry.compilation[revision].push({
                ms,
                bytes: result.image.length,
                sha256: sha(result.image),
            });
            binaries[revision] = join(out, `${name}.${revision}.bin`);
            writeFileSync(binaries[revision], result.image, { mode: 0o755 });
            writeFileSync(
                join(out, `${name}.${revision}.asm`),
                result.assembly,
            );
        }
        save();
    }
    const execute = (revision, sample, warmup) => {
        const command =
            revision === "node" ? process.execPath : binaries[revision];
        const args = revision === "node" ? [file] : [];
        const started = performance.now();
        const r = spawnSync(command, args, {
            env: { ...process.env, SCALE: summary.scale },
            encoding: "utf8",
            timeout: 180_000,
        });
        const raw = {
            revision,
            sample,
            warmup,
            wallMs: performance.now() - started,
            status: r.status,
            signal: r.signal,
            error: r.error?.message,
            stdout: r.stdout,
            stderr: r.stderr,
        };
        entry.raw.push(raw);
        save(); // Preserve failed/truncated output before asserting.
        assert.equal(r.error, undefined);
        assert.equal(r.signal, null);
        assert.equal(r.status, 0, r.stderr);
        const value = file.startsWith("bench/")
            ? JSON.parse(r.stdout)
            : r.stdout;
        if (typeof value !== "string") {
            assert.ok(
                Object.hasOwn(value, "check"),
                `Missing checksum: ${file}`,
            );
            for (const metric of Object.values(value))
                assert.ok(
                    typeof metric === "number" && Number.isFinite(metric),
                );
        }
        return { raw, value };
    };
    const reference = execute("node", -1, true).value;
    for (let sample = -summary.warmups; sample < summary.runs; sample++) {
        for (const revision of sample % 2
            ? ["head", "base", "node"]
            : ["node", "base", "head"]) {
            const { raw, value } = execute(revision, sample, sample < 0);
            assert.deepEqual(
                typeof value === "string" ? value : value.check,
                typeof reference === "string" ? reference : reference.check,
                `Output mismatch: ${file}/${revision}`,
            );
            raw.metrics =
                typeof value === "string"
                    ? { wallMs: raw.wallMs }
                    : Object.fromEntries(
                          Object.entries(value).filter(
                              ([key]) => key !== "check",
                          ),
                      );
        }
    }
    for (const revision of ["base", "head", "node"]) {
        const runs = entry.raw.filter(
            (r) => !r.warmup && r.revision === revision,
        );
        entry.medians[revision] = Object.fromEntries(
            Object.keys(runs[0].metrics).map((key) => [
                key,
                median(runs.map((r) => r.metrics[key])),
            ]),
        );
    }
    for (const key of Object.keys(entry.medians.base)) {
        const b = entry.medians.base[key],
            h = entry.medians.head[key];
        entry.deltas[key] = { baseMs: b, headMs: h, ratio: h / b };
        if (h > b * 1.1 && h - b > 0.2)
            summary.regressions.push({
                file,
                metric: key,
                baseMs: b,
                headMs: h,
                ratio: h / b,
            });
    }
    entry.deltas.compileMs = {
        base: median(entry.compilation.base.map((r) => r.ms)),
        head: median(entry.compilation.head.map((r) => r.ms)),
    };
    entry.deltas.bytes =
        entry.compilation.head[0].bytes - entry.compilation.base[0].bytes;
    save();
}
console.log(
    JSON.stringify(
        {
            revisions: summary.revisions,
            cases: summary.cases.map(({ file, deltas }) => ({ file, deltas })),
            regressions: summary.regressions,
        },
        null,
        2,
    ),
);
if (summary.regressions.length)
    throw new Error(
        "Paired medians regressed by >10% and >0.2ms; inspect retained samples before acceptance",
    );
