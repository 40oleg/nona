// Lychee v0.24.2 is authoritative; only classify reports needed for one replay.
import {
    appendFileSync,
    globSync,
    lstatSync,
    mkdtempSync,
    readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const check = (condition, message) => {
    if (!condition) throw new Error(message);
};
const object = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);

export function initialize(
    root = process.cwd(),
    temp = process.env.RUNNER_TEMP ?? tmpdir(),
) {
    check(
        !lstatSync(join(root, ".lycheecache"), { throwIfNoEntry: false }),
        "Refusing pre-existing Lychee cache",
    );
    check(
        globSync("site/.vitepress/dist/**/*.html", { cwd: root }).length > 0,
        "No built HTML input",
    );
    return mkdtempSync(join(temp, "pages-link-check-"));
}

// Failure maps are per-source sets, so their size may be below the counters.
// Completeness comes from the action checking the full site with unchanged flags.
export function verifyReport(path, exitCode, replay = false) {
    check(
        exitCode === "0" || exitCode === "2",
        "Missing or unexpected Lychee exit code",
    );
    const report = JSON.parse(readFileSync(path, "utf8"));
    check(object(report), "Invalid Lychee report");
    for (const key of ["total", "errors", "timeouts"])
        check(
            Number.isSafeInteger(report[key]) && report[key] >= 0,
            `Invalid report counter: ${key}`,
        );
    check(
        report.total > 0 && report.errors + report.timeouts <= report.total,
        "Empty or inconsistent report totals",
    );
    const failures = [];
    for (const [map, count] of [
        ["error_map", "errors"],
        ["timeout_map", "timeouts"],
    ]) {
        check(object(report[map]), `Missing or invalid ${map}`);
        const groups = Object.values(report[map]);
        check(
            groups.every(
                (entries) => Array.isArray(entries) && entries.length > 0,
            ),
            `Invalid ${map} entries`,
        );
        const entries = groups.flat();
        check(
            entries.length <= report[count] &&
                entries.length > 0 === report[count] > 0,
            `Inconsistent ${map}`,
        );
        failures.push(...entries);
    }
    check(
        (exitCode === "0") === (failures.length === 0),
        "Report disagrees with Lychee exit code",
    );
    if (exitCode === "0") return false;
    check(
        !replay &&
            failures.every(
                (entry) =>
                    [502, 503, 504].includes(entry?.status?.code) &&
                    typeof entry?.url === "string" &&
                    URL.canParse(entry.url) &&
                    /^https?:/.test(entry.url),
            ),
        "Unresolved link failures",
    );
    return true;
}

async function main() {
    const command = process.argv[2];
    if (command === "init") {
        appendFileSync(
            process.env.GITHUB_OUTPUT,
            `directory=${initialize()}\n`,
        );
        return;
    }
    check(
        command === "first" || command === "retry",
        "Expected init, first or retry",
    );
    let message;
    try {
        const replay = command === "retry";
        const retry = verifyReport(
            join(
                process.env.LINK_REPORT_DIR,
                replay ? "retry.json" : "first.json",
            ),
            process.env.LYCHEE_EXIT_CODE,
            replay,
        );
        if (process.env.GITHUB_OUTPUT)
            appendFileSync(process.env.GITHUB_OUTPUT, `retry=${retry}\n`);
        message = retry
            ? "Temporary upstream HTTP failures: retrying once after 30 seconds."
            : replay
              ? "Recovered failure: complete Lychee replay passed."
              : "Initial success: complete Lychee pass; no replay needed.";
    } catch (error) {
        message = `Unresolved failure: ${error.message}. See retained reports and action logs.`;
        process.exitCode = 1;
    }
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
