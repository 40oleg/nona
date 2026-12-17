import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { measure } from "../scripts/ci-metrics.mjs";
import { median, profile } from "../scripts/ci-weights.mjs";
import {
    assignShards,
    loadTimings,
    windowsWeights,
} from "../scripts/run-shard.mjs";
import { sameRevision, select } from "../scripts/ci-pr.mjs";
import { builtinShards } from "../scripts/native-builtins.mjs";
import { loadSuites, suiteTests, testNames } from "../scripts/run-suite.mjs";
import { partition, combine } from "../scripts/ci-test262.mjs";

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
test("domain selectors preserve eligibility and fail open on incomplete inventories", () => {
    const source = select(["src/runtime/gui-pointer.ts"], false);
    assert.equal(source["gui-text-layout"], false);
    assert.equal(source["gui-physical-scroll"], false);
    assert.equal(source["gui-selection"], false);
    const selection = select(["tests/fixtures/gui/selection.py"], false);
    assert.equal(selection["gui-selection"], true);
    assert.equal(selection["gui-desktop"], true);
    const scroll = select(["tests/fixtures/gui/scroll_desktop.py"], false);
    assert.equal(scroll["gui-physical-scroll"], true);
    assert.equal(scroll["gui-desktop"], true);
    const pango = select(["tests/fixtures/gui/text-layout-driver.mjs"], false);
    assert.equal(pango["gui-text-layout"], true);
    assert.equal(pango["gui-desktop"], true);
    assert.equal(select(["src/runtime/gui.ts"], false)["gui-scene"], false);
    assert.ok(
        Object.entries(source)
            .filter(
                ([name]) =>
                    ![
                        "gui-text-layout",
                        "gui-physical-scroll",
                        "gui-selection",
                    ].includes(name),
            )
            .every(([, selected]) => selected),
    );
    assert.ok(Object.values(select(null, false)).every(Boolean));
    assert.ok(
        !Object.values(
            select(["docs/gui.md", "tests/fixtures/gui/data.md"], false),
        ).some(Boolean),
    );
    const ordinary = select(["tests/run-shard.test.ts"], true);
    assert.equal(ordinary.test262, true);
    assert.equal(ordinary["gui-desktop"], false);
    assert.equal(
        select(["tests/fixtures/gui/a.py"], false)["gui-desktop"],
        true,
    );
    assert.equal(
        select(["tests/helpers/host.ts"], false)["http-agent-retained-control"],
        true,
    );
    assert.equal(
        select(["scripts/verify-selfhost.mjs"], false)["self-hosting"],
        true,
    );
});
test("stale bases, heads, closed PRs and changed CI labels cannot reuse admission", () => {
    const pr = {
        state: "open",
        head: { sha: "a" },
        base: { ref: "main", sha: "b" },
        labels: [{ name: "full-ci" }],
    };
    assert.ok(
        sameRevision(pr, {
            ...pr,
            labels: [...pr.labels, { name: "enhancement" }],
        }),
    );
    for (const patch of [
        { state: "closed" },
        { head: { sha: "c" } },
        { base: { ref: "main", sha: "c" } },
        { base: { ref: "new", sha: "b" } },
        { labels: [] },
        { labels: [...pr.labels, { name: "gc-stress" }] },
    ])
        assert.equal(sameRevision(pr, { ...pr, ...patch }), false);
});
test("ARM shards are nonempty and contain the entire portable suite exactly once", () => {
    const shards = builtinShards();
    assert.equal(shards.length, 2);
    assert.ok(shards.every((batch) => batch.length));
    assert.deepEqual(
        shards.flat().sort(),
        suiteTests(loadSuites(), "builtins", testNames()).sort(),
    );
});
test("TypedArray reassembly preserves order, outcomes, metadata and exact post-filter membership", () => {
    const group = "built-ins/TypedArray";
    const paths = Array.from({ length: 17 }, (_, i) => group + "/" + i + ".js");
    const reports = [1, 2, 3].map((n) => {
        const p = partition(paths, n);
        const outcome = ["pass", "fail", "skip"][n - 1];
        return {
            group,
            revision: "pin",
            runtimeTimeout: 600000,
            shard: p.shard,
            results: p.paths.map((path) => ({ path, outcome })),
            counts: { pass: 0, fail: 0, skip: 0, [outcome]: p.paths.length },
        };
    });
    const merged = combine([...reports].reverse());
    assert.deepEqual(
        merged.results.map((r) => r.path),
        paths,
    );
    assert.deepEqual(merged.counts, { pass: 6, fail: 6, skip: 5 });
    assert.equal(merged.runtimeTimeout, 600000);
    assert.throws(() => partition(paths, 4));
    assert.throws(() => combine(reports.slice(0, 2)));
    assert.throws(() => combine([reports[0], reports[0], reports[2]]));
    for (const corrupt of [
        (r) => (r.revision = "other"),
        (r) => (r.runtimeTimeout = 1),
        (r) => r.results.pop(),
        (r) => (r.results[0].path = paths[0]),
        (r) => (r.results[0].path = group + "/extra.js"),
        (r) => (r.counts.fail = 0),
    ]) {
        const bad = structuredClone(reports);
        corrupt(bad[1]);
        assert.throws(() => combine(bad));
    }
});

test("heavy CI concurrency groups are scoped to each pull request", () => {
    const suites = readFileSync(
        new URL("../.github/workflows/pr-suites.yml", import.meta.url),
        "utf8",
    );
    const caller = readFileSync(
        new URL("../.github/workflows/pr.yml", import.meta.url),
        "utf8",
    );
    assert.ok(
        suites.includes(
            "    group: nona-hosted-pr-suites-${{ github.event.pull_request.number || github.run_id }}",
        ),
        "unrelated pull requests must not share a heavy CI group",
    );
    assert.match(suites, /^    queue: max\r?$/m);
    assert.match(caller, /^    cancel-in-progress: true\r?$/m);
});
