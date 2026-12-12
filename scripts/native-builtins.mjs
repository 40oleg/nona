import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { assignShards, loadTimings, parseShard } from "./run-shard.mjs";
import {
    loadSuites,
    suiteTests,
    testConcurrencyArgs,
    testNames,
} from "./run-suite.mjs";

export function builtinShards() {
    // Use the same deduplicated file inventory as run-suite. Full-stress
    // Windows times are a deterministic starting estimate for the two ARM VMs.
    const names = suiteTests(loadSuites(), "builtins", testNames());
    return assignShards(names, loadTimings(undefined, "all"), 2);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { index, count } = parseShard(process.argv[2]);
    if (count !== 2) throw Error("Expected two builtin shards");
    const files = builtinShards()[index - 1].map(
        (n) => "dist/tests/" + n + ".test.js",
    );
    if (!files.length) throw Error("Empty builtin shard");
    console.log(process.argv[2], files);
    const child = spawnSync(
        process.execPath,
        ["--test", ...testConcurrencyArgs(), ...files],
        { stdio: "inherit" },
    );
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
}
