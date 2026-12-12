// Refresh both Windows profiles from one directory per successful check run.
// gh run download <id> -p 'windows-test-timings-*' -D work/timing-inputs/<id>
// node scripts/ci-weights.mjs work/timing-inputs
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { testNames } from "./run-suite.mjs";
import { assignShards, windowsWeights } from "./run-shard.mjs";

export function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    if (!sorted.length) throw Error("Missing observations");
    const mid = Math.floor(sorted.length / 2);
    return (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
}

export function readRun(dir) {
    const reports = readdirSync(dir, { recursive: true }).filter((p) =>
        p.endsWith(".json"),
    );
    const shards = new Set(),
        seconds = new Map();
    for (const path of reports) {
        const match =
            /^test-timings-([1-4])(-stress)?(-http-agent)?\.json$/.exec(
                basename(path),
            );
        if (!match) throw Error("Unexpected timing report " + path);
        shards.add(match[1]);
        for (const [name, value] of Object.entries(
            JSON.parse(readFileSync(join(dir, path), "utf8")).seconds,
        )) {
            if (!Number.isFinite(value) || value < 0 || seconds.has(name))
                throw Error("Invalid or duplicate timing for " + name);
            seconds.set(name, value);
        }
    }
    if (shards.size !== 4 || !seconds.has("http-agent"))
        throw Error("Incomplete run " + dir);
    return {
        id: basename(dir),
        scope: reports.some((p) => p.includes("-stress")) ? "marked" : "all",
        seconds,
    };
}

export function profile(runs, names) {
    if (!runs.length) throw Error("No timing inputs for profile");
    return Object.fromEntries(
        names.flatMap((name) => {
            const sample = runs.flatMap((r) =>
                r.seconds.has(name) ? [r.seconds.get(name)] : [],
            );
            return sample.length
                ? [[name, Math.round(10 * median(sample)) / 10]]
                : [];
        }),
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const dir = process.argv[2];
    const runs = readdirSync(dir)
        .sort()
        .map((id) => {
            if (!/^\d+$/.test(id)) throw Error("Expected numeric run ID");
            return readRun(join(dir, id));
        });
    const names = testNames().filter((n) => !n.startsWith("program-corpus"));
    const data = {
        $comment:
            "Median hosted Windows seconds. Refresh with scripts/ci-weights.mjs from complete successful runs.",
        runs: {},
    };
    for (const scope of ["all", "marked"]) {
        const selected = runs.filter((r) => r.scope === scope);
        data.runs[scope] = selected.map((r) => r.id);
        const timings = profile(selected, names);
        data[scope === "all" ? "seconds" : scope] = timings;
        const weights = windowsWeights(timings);
        console.log(
            scope,
            data.runs[scope],
            assignShards(names, weights, 4).map((shard) => ({
                files: shard.length,
                estimatedMinutes: Math.round(
                    shard.reduce((n, k) => n + (weights[k] ?? 0), 0) / 180,
                ),
            })),
        );
    }
    const { format, resolveConfig } = await import("prettier");
    const filepath = "tests/timings.json";
    writeFileSync(
        filepath,
        await format(JSON.stringify(data), {
            ...(await resolveConfig(filepath)),
            filepath,
        }),
    );
}
