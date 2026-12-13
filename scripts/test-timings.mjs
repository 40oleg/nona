// Print one shard's timing reports. Refresh both profiles with ci-weights.mjs.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const files = process.argv.slice(2);
if (files.includes("--write"))
    throw Error("Use scripts/ci-weights.mjs with complete successful runs");
const merged = {};
for (const file of files.filter((file) => existsSync(file)))
    Object.assign(merged, JSON.parse(readFileSync(file, "utf8")).seconds);
const sorted = Object.entries(merged).sort((a, b) => b[1] - a[1]);
const total = sorted.reduce((sum, [, seconds]) => sum + seconds, 0);
console.log(
    `${sorted.length} files, ${(total / 60).toFixed(1)} min in total; slowest:`,
);
for (const [name, seconds] of sorted.slice(0, 20))
    console.log(`${seconds.toFixed(1).padStart(8)} s  ${name}`);
if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
        "### Slow Windows test files",
        ...sorted
            .slice(0, 10)
            .map(([name, t]) => "- " + name + " (" + t.toFixed(1) + " s)"),
    ];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}
