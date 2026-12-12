import { test } from "node:test";
import assert from "node:assert/strict";
import { measure } from "../scripts/ci-metrics.mjs";
import { median, profile } from "../scripts/ci-weights.mjs";
import {
    assignShards,
    loadTimings,
    windowsWeights,
} from "../scripts/run-shard.mjs";
import { testNames } from "../scripts/run-suite.mjs";

test("profile medians ignore missing files and isolated Agent reserves three slots", () => {
    assert.equal(median([1, 5, 7, 2]), 3.5);
    assert.deepEqual(
        profile(
            [1, 3, 300].map((n) => ({ seconds: new Map([["a", n]]) })),
            ["a", "b"],
        ),
        { a: 3 },
    );
    const all = loadTimings(".", "all"),
        marked = loadTimings(".", "marked");
    assert.notEqual(all["http-agent"], marked["http-agent"]);
    assert.equal(windowsWeights(all)["http-agent"], 3 * all["http-agent"]);
    const names = testNames().filter((n) => !n.startsWith("program-corpus"));
    for (const source of [all, marked]) {
        const split = assignShards(names, windowsWeights(source), 4);
        assert.deepEqual(split.flat().sort(), names);
        assert.equal(
            split.filter((batch) => batch.includes("http-agent")).length,
            1,
        );
    }
});

test("timings distinguish a cancelled queue entry, job wait and first failure", () => {
    const time = (n) => new Date(n * 1000).toISOString();
    const run = { created_at: time(0), updated_at: time(200) };
    const jobs = [1, 2, 3, 4].map((n) => ({
        runner_id: 1,
        name: "PR / windows (" + n + "/4)",
        created_at: time(10),
        started_at: time(100),
        completed_at: time(100 + n),
        conclusion: n === 2 ? "failure" : "success",
    }));
    const m = measure(run, [
        ...jobs,
        {
            created_at: time(0),
            started_at: time(0),
            completed_at: time(200),
            conclusion: "cancelled",
            steps: [],
        },
    ]);
    assert.deepEqual(
        [m.wall, m.wait, m.compute, m.first, m.spread],
        [200, 90, 10, 102, 3],
    );
});
