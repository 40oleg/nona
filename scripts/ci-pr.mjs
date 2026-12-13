import { readFileSync, appendFileSync } from "node:fs";
import { matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";
import { changedFiles, needsTest262 } from "./ci-changes.mjs";
import filters from "./ci-pr-paths.json" with { type: "json" };

export function select(files, fullCi) {
    const routes = {
        test262: needsTest262({ event: "pull_request", fullCi, files }).run,
    };
    for (const [name, patterns] of Object.entries(filters)) {
        routes[name] =
            files === null ||
            files.some((file) => {
                if (file === "scripts/ci-pr-paths.json") return true;
                let selected = false;
                for (const pattern of patterns)
                    if (matchesGlob(file, pattern.replace(/^!/, "")))
                        selected = !pattern.startsWith("!");
                return selected;
            });
    }
    return routes;
}

export function sameRevision(pr, live) {
    const flag = (p, name) => p.labels.some((l) => l.name === name);
    return (
        live.state === "open" &&
        pr.head.sha === live.head.sha &&
        pr.base.ref === live.base.ref &&
        pr.base.sha === live.base.sha &&
        ["full-ci", "gc-stress"].every(
            (name) => flag(pr, name) === flag(live, name),
        )
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { pull_request: pr } = JSON.parse(
        readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
    );
    const verify = process.argv[2] === "verify";
    let files = null;
    if (!verify) files = await changedFiles().catch(() => null);
    const response = await fetch(
        "https://api.github.com/repos/" +
            process.env.GITHUB_REPOSITORY +
            "/pulls/" +
            pr.number,
        { headers: { authorization: "Bearer " + process.env.GITHUB_TOKEN } },
    );
    if (!response.ok || !sameRevision(pr, await response.json()))
        throw Error(
            "Stale or unavailable PR revision. Refresh the branch before validation.",
        );
    if (verify) {
        if (pr.base.ref !== "main")
            throw Error(
                "Dependent PR: validation deferred until retargeted to main and refreshed.",
            );
    } else {
        const routes = select(
            files,
            pr.labels.some((l) => l.name === "full-ci"),
        );
        appendFileSync(
            process.env.GITHUB_OUTPUT,
            "routes=" + JSON.stringify(routes) + "\n",
        );
        console.log("Selected hosted suites", routes);
    }
}
