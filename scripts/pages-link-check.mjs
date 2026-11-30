// Pages uses Lychee v0.24.2. Its disk cache drops failures on both store and
// load: https://github.com/lycheeverse/lychee/blob/lychee-v0.24.2/lychee-bin/src/cache.rs
import { createHash } from "node:crypto";
import {
    appendFileSync,
    globSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export const retryDelay = 30_000;
const counters = [
    "total",
    "unique",
    "successful",
    "unknown",
    "unsupported",
    "timeouts",
    "redirects",
    "remaps",
    "excludes",
    "errors",
    "cached",
];
const maps = [
    "success_map",
    "error_map",
    "timeout_map",
    "suggestion_map",
    "redirect_map",
    "excluded_map",
];
const object = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);
const check = (condition, message) => {
    if (!condition) throw new Error(message);
};
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) =>
    writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const digest = (path) =>
    createHash("sha256").update(readFileSync(path)).digest("hex");

function absent(path) {
    try {
        lstatSync(path);
    } catch (error) {
        if (error.code === "ENOENT") return;
        throw error;
    }
    throw new Error(`Refusing inherited cache or stale evidence: ${path}`);
}

function fingerprint(root) {
    const base = join(root, "site/.vitepress/dist");
    const files = [...globSync("**/*.html", { cwd: base })].sort();
    check(files.length > 0, "No built HTML input");
    return files.map((file) => [file, digest(join(base, file))]);
}

export function initialize(root = process.cwd()) {
    // Never restore this cache, even on a rerun of the same commit/job.
    absent(join(root, ".lycheecache"));
    const input = fingerprint(root);
    mkdirSync(join(root, "work"), { recursive: true });
    const directory = mkdtempSync(join(root, "work/pages-link-check-"));
    writeJson(join(directory, "input.json"), input);
    return directory;
}

function unchanged(root, directory) {
    check(
        JSON.stringify(fingerprint(root)) ===
            JSON.stringify(readJson(join(directory, "input.json"))),
        "Built HTML input changed during link verification",
    );
}

// v0.24.2: formatters/stats/{response,json}.rs. `cached` overlaps the outcome
// counters; redirects/remaps are annotations. Maps contain per-source HashSets,
// so duplicate responses can make their cardinality smaller than the counters.
export function validateReport(report, result) {
    check(result.outcome === "success", "Lychee action/process failed");
    check(
        result.exitCode === "0" || result.exitCode === "2",
        "Missing or unexpected Lychee exit code",
    );
    check(object(report), "Invalid Lychee JSON report");
    for (const key of counters)
        check(
            Number.isSafeInteger(report[key]) && report[key] >= 0,
            `Invalid report counter: ${key}`,
        );
    check(
        report.total > 0 && report.unique > 0 && report.unique <= report.total,
        "Empty or inconsistent link total",
    );
    const sum = [
        "successful",
        "unknown",
        "unsupported",
        "timeouts",
        "excludes",
        "errors",
    ].reduce((n, key) => n + report[key], 0);
    check(sum === report.total, "Inconsistent report outcome totals");
    for (const key of ["cached", "redirects", "remaps"])
        check(
            report[key] <= report.total,
            `Inconsistent report counter: ${key}`,
        );
    check(
        typeof report.detailed_stats === "boolean" &&
            object(report.duration) &&
            Number.isSafeInteger(report.duration.secs) &&
            report.duration.secs >= 0 &&
            Number.isSafeInteger(report.duration.nanos) &&
            report.duration.nanos >= 0 &&
            report.duration.nanos < 1e9,
        "Invalid report metadata",
    );
    for (const key of maps) {
        check(object(report[key]), `Missing or invalid report map: ${key}`);
        for (const [source, entries] of Object.entries(report[key]))
            check(
                source.length > 0 &&
                    Array.isArray(entries) &&
                    entries.length > 0,
                `Invalid report entries: ${key}`,
            );
    }
    for (const entry of Object.values(report.suggestion_map).flat())
        check(
            object(entry) &&
                typeof entry.original === "string" &&
                typeof entry.suggestion === "string",
            "Invalid report suggestion",
        );
    for (const entry of Object.values(report.redirect_map).flat())
        check(
            object(entry) &&
                typeof entry.origin === "string" &&
                Array.isArray(entry.redirects) &&
                entry.redirects.every(
                    (redirect) =>
                        object(redirect) &&
                        typeof redirect.url === "string" &&
                        Number.isInteger(redirect.code) &&
                        redirect.code >= 300 &&
                        redirect.code < 400,
                ),
            "Invalid report redirects",
        );
    let transient = false;
    for (const [key, count] of [
        ["error_map", "errors"],
        ["timeout_map", "timeouts"],
        ["success_map", "successful"],
        ["excluded_map", "excludes"],
    ]) {
        const entries = Object.values(report[key]).flat();
        check(
            entries.length <= report[count] &&
                (entries.length > 0 === report[count] > 0 ||
                    (key === "success_map" && !report.detailed_stats)),
            `Inconsistent ${key}`,
        );
        for (const entry of entries) {
            check(
                object(entry) &&
                    typeof entry.url === "string" &&
                    entry.url.length > 0 &&
                    object(entry.status) &&
                    typeof entry.status.text === "string" &&
                    entry.status.text.length > 0,
                `Invalid response in ${key}`,
            );
            const status = entry.status;
            check(
                Object.hasOwn(status, "code")
                    ? Number.isInteger(status.code) &&
                          status.code >= 100 &&
                          status.code <= 599
                    : typeof status.details === "string",
                `Invalid status in ${key}`,
            );
            if (key === "success_map")
                check(
                    report.detailed_stats &&
                        ((status.code >= 200 && status.code <= 299) ||
                            status.code === 429),
                    "Inconsistent successful response",
                );
            if (
                (key === "error_map" || key === "timeout_map") &&
                [502, 503, 504].includes(status.code)
            ) {
                let url;
                try {
                    url = new URL(entry.url);
                } catch {
                    /* rejected below */
                }
                check(
                    url && ["http:", "https:"].includes(url.protocol),
                    "Transient failure has invalid HTTP URL",
                );
                transient = true;
            }
        }
    }
    const failures = report.errors + report.timeouts;
    check(
        (result.exitCode === "0") === (failures === 0),
        "Report disagrees with checker exit code",
    );
    return { failures, transient };
}

export async function prepareReplay(root, directory, first, wait = setTimeout) {
    unchanged(root, directory);
    absent(join(directory, "retry.json"));
    absent(join(directory, "decision.json"));
    const report = readJson(join(directory, "first.json"));
    const verdict = validateReport(report, first);
    const retry = verdict.failures > 0 && verdict.transient;
    writeJson(join(directory, "decision.json"), {
        first,
        firstHash: digest(join(directory, "first.json")),
        retry,
    });
    if (retry) {
        await wait(retryDelay);
        unchanged(root, directory);
        absent(join(directory, "retry.json"));
    }
    return retry;
}

export function finalVerdict(root, directory, first, replay, decisionOutcome) {
    unchanged(root, directory);
    check(
        decisionOutcome === "success",
        "First-pass validation/retry preparation failed",
    );
    const decision = readJson(join(directory, "decision.json"));
    check(
        JSON.stringify(first) === JSON.stringify(decision.first) &&
            digest(join(directory, "first.json")) === decision.firstHash,
        "First-pass evidence changed",
    );
    const report = readJson(join(directory, "first.json"));
    const initial = validateReport(report, first);
    if (!decision.retry) {
        check(
            replay.outcome === "skipped" && !initial.failures,
            "Unresolved initial link failure or unexpected replay",
        );
        absent(join(directory, "retry.json"));
        return `Initial success: ${report.total} links; no replay needed.`;
    }
    check(initial.transient, "Replay requires a transient upstream failure");
    const retried = readJson(join(directory, "retry.json"));
    const final = validateReport(retried, replay);
    for (const key of ["total", "unique", "excludes", "unknown", "unsupported"])
        check(
            retried[key] === report[key],
            `Incomplete replay: ${key} changed`,
        );
    check(!final.failures, "Unresolved link failures after replay");
    return `Recovered failure: ${initial.failures} initial failures; complete replay passed (${retried.total} links, including this job's cached successes) after a 30-second delay.`;
}

async function main() {
    const command = process.argv[2];
    const root = process.cwd();
    if (command === "init") {
        const directory = initialize(root);
        appendFileSync(process.env.GITHUB_OUTPUT, `directory=${directory}\n`);
        return;
    }
    const directory = process.env.LINK_REPORT_DIR;
    check(
        directory &&
            dirname(resolve(directory)) === resolve(root, "work") &&
            basename(directory).startsWith("pages-link-check-"),
        "Invalid report directory",
    );
    const first = {
        outcome: process.env.FIRST_OUTCOME,
        exitCode: process.env.FIRST_EXIT_CODE,
    };
    if (command === "retry") {
        const retry = await prepareReplay(root, directory, first);
        appendFileSync(process.env.GITHUB_OUTPUT, `retry=${retry}\n`);
        return;
    }
    check(command === "final", "Expected init, retry or final");
    const replay = {
        outcome: process.env.RETRY_OUTCOME,
        exitCode: process.env.RETRY_EXIT_CODE,
    };
    let message;
    try {
        message = finalVerdict(
            root,
            directory,
            first,
            replay,
            process.env.DECISION_OUTCOME,
        );
    } catch (error) {
        message = `Unresolved failure: ${error.message}. See retained JSON reports and action logs.`;
        process.exitCode = 1;
    }
    writeJson(join(directory, "result.json"), {
        message,
        first,
        replay,
        success: !process.exitCode,
    });
    console.log(message);
    if (process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(
            process.env.GITHUB_STEP_SUMMARY,
            `### Pages external links\n\n${message}\n`,
        );
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
    await main();
