// Read only Actions metadata on the default branch. Never load PR artifacts or scripts.
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const elapsed = (start, end) => (Date.parse(end) - Date.parse(start)) / 1000;
export function measure(run, jobs) {
    // Never-started cancellations can carry timestamps spanning their entire queue.
    const executed = jobs.filter(
        (j) =>
            j.started_at &&
            j.completed_at &&
            j.conclusion !== "skipped" &&
            (j.runner_id ||
                j.steps?.some(
                    (s) => s.started_at && s.conclusion !== "skipped",
                )),
    );
    const rows = executed.map((j) => ({
        name: j.name,
        wait: elapsed(j.created_at, j.started_at),
        runtime: elapsed(j.started_at, j.completed_at),
    }));
    const shards = rows
        .filter((j) => /windows \(\d+\/4\)$/.test(j.name))
        .map((j) => j.runtime);
    const failed = jobs.filter(
        (j) =>
            ["failure", "timed_out", "startup_failure"].includes(
                j.conclusion,
            ) && j.completed_at,
    );
    return {
        wall: elapsed(run.created_at, run.updated_at),
        compute: rows.reduce((n, j) => n + j.runtime, 0),
        wait: Math.max(0, ...rows.map((j) => j.wait)),
        first: failed.length
            ? Math.min(
                  ...failed.map((j) => elapsed(run.created_at, j.completed_at)),
              )
            : null,
        failures: failed.map((j) => j.name),
        spread:
            shards.length === 4
                ? Math.max(...shards) - Math.min(...shards)
                : null,
        slowest: rows.sort((a, b) => b.runtime - a.runtime).slice(0, 8),
    };
}

async function api(path) {
    const r = await fetch(
        "https://api.github.com/repos/" +
            process.env.GITHUB_REPOSITORY +
            "/actions/" +
            path,
        { headers: { authorization: "Bearer " + process.env.GITHUB_TOKEN } },
    );
    if (!r.ok) throw Error("Actions API " + r.status);
    return r.json();
}
async function jobsFor(run) {
    const jobs = [];
    for (let page = 1; ; page++) {
        const batch = await api(
            "runs/" +
                run.id +
                "/attempts/" +
                run.run_attempt +
                "/jobs?per_page=100&page=" +
                page,
        );
        jobs.push(...batch.jobs);
        if (jobs.length >= batch.total_count) return jobs;
        if (!batch.jobs.length) throw Error("Incomplete jobs list");
    }
}

const minutes = (seconds) =>
    seconds === null ? "—" : (seconds / 60).toFixed(1);
const safe = (name) => name.replace(/[^a-zA-Z0-9 .,/()_-]/g, " ");
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const run = JSON.parse(
        readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
    ).workflow_run;
    const recent = (
        await api(
            "workflows/" +
                run.workflow_id +
                "/runs?status=completed&event=" +
                run.event +
                "&per_page=20",
        )
    ).workflow_runs;
    const history = [run, ...recent.filter((r) => r.id !== run.id)].slice(0, 5);
    const lines = [
        "## Hosted CI (" + run.event + ")",
        "",
        recent.filter((r) => r.conclusion === "cancelled").length +
            " of the latest " +
            recent.length +
            " completed runs cancelled.",
        "",
        "Run | Result | Elapsed min | Longest job wait min | Runner min | First failure min | Windows spread min",
        "---|---|---:|---:|---:|---:|---:",
    ];
    const failures = new Map();
    let current;
    for (const r of history) {
        const m = measure(r, await jobsFor(r));
        current ??= m;
        lines.push(
            [
                "[" + r.id + "](" + r.html_url + ")",
                r.conclusion,
                ...[m.wall, m.wait, m.compute, m.first, m.spread].map(minutes),
            ].join(" | "),
        );
        for (const name of new Set(m.failures))
            failures.set(name, (failures.get(name) ?? 0) + 1);
    }
    lines.push(
        "",
        "Elapsed and first failure start at workflow creation. Job times cover the indicated run’s latest attempt. Wait starts at job creation and includes scheduling constraints.",
        "",
        "Longest jobs | Runner min | Wait min",
        "---|---:|---:",
    );
    for (const j of current.slowest)
        lines.push(
            [safe(j.name), minutes(j.runtime), minutes(j.wait)].join(" | "),
        );
    lines.push("", "Repeated failures in this sample");
    for (const [name, count] of failures)
        if (count > 1) lines.push("- " + safe(name) + " (" + count + ")");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}
