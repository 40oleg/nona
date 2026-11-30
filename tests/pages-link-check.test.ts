import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const helper = await import(
    pathToFileURL(resolve("scripts/pages-link-check.mjs")).href
);
const ok = { outcome: "success", exitCode: "0" };
const failed = { outcome: "success", exitCode: "2" };
const skipped = { outcome: "skipped", exitCode: "" };
const save = (path: string, value: unknown) =>
    writeFileSync(path, JSON.stringify(value));

function fixture(t: TestContext) {
    const work = resolve("work");
    mkdirSync(work, { recursive: true });
    const root = mkdtempSync(join(work, "pages-link-fixture-"));
    t.after(() => {
        assert.ok(root.startsWith(join(work, "pages-link-fixture-")));
        rmSync(root, { recursive: true, force: true });
    });
    const html = join(root, "site/.vitepress/dist/index.html");
    mkdirSync(resolve(html, ".."), { recursive: true });
    writeFileSync(html, '<a href="https://example.com/healthy">healthy</a>');
    return { root, html, directory: helper.initialize(root) as string };
}

// v0.24.2 JSON: numeric status.code, separate timeout/error maps, overlapping
// cached counter, and no successful responses in non-detailed success_map.
function report(codes: number[] = [], cached = 0) {
    return {
        total: 1 + codes.length,
        unique: 1 + codes.length,
        successful: 1,
        unknown: 0,
        unsupported: 0,
        timeouts: 0,
        redirects: 0,
        remaps: 0,
        excludes: 0,
        errors: codes.length,
        cached,
        success_map: {},
        error_map: codes.length
            ? {
                  "site/index.html": codes.map((code, i) => ({
                      url: `https://example.com/failure-${i}`,
                      status: { text: `HTTP ${code}`, code },
                  })),
              }
            : {},
        timeout_map: {},
        suggestion_map: {},
        redirect_map: {},
        excluded_map: {},
        duration: { secs: 0, nanos: 1 },
        detailed_stats: false,
    };
}

test("Pages gate accepts initial success without a replay", async (t) => {
    const { root, directory } = fixture(t);
    save(join(directory, "first.json"), report());
    assert.equal(
        await helper.prepareReplay(root, directory, ok, () =>
            assert.fail("unexpected delay"),
        ),
        false,
    );
    assert.match(
        helper.finalVerdict(root, directory, ok, skipped, "success"),
        /^Initial success/,
    );
});

for (const code of [502, 503, 504]) {
    test(`Pages gate recovers HTTP ${code} only after a complete successful replay`, async (t) => {
        const { root, directory } = fixture(t);
        save(join(directory, "first.json"), report([code]));
        const delays: number[] = [];
        assert.equal(
            await helper.prepareReplay(
                root,
                directory,
                failed,
                async (ms: number) => {
                    delays.push(ms);
                },
            ),
            true,
        );
        assert.deepEqual(delays, [30_000]);
        save(join(directory, "retry.json"), {
            ...report([], 1),
            total: 2,
            unique: 2,
            successful: 2,
        });
        assert.match(
            helper.finalVerdict(root, directory, failed, ok, "success"),
            /^Recovered failure/,
        );
    });
}

test("Pages gate fails persistent upstream errors and ordinary 404s, including mixed recovery", async (t) => {
    for (const [initialCodes, replayCodes] of [
        [[503], [503]],
        [[404], null],
        [[503, 404], [404]],
    ] as const) {
        const { root, directory } = fixture(t);
        const initial = report([...initialCodes]);
        save(join(directory, "first.json"), initial);
        const retry = await helper.prepareReplay(
            root,
            directory,
            failed,
            async () => {},
        );
        assert.equal(retry, replayCodes !== null);
        if (replayCodes)
            save(join(directory, "retry.json"), {
                ...report([...replayCodes], 1),
                total: initial.total,
                unique: initial.unique,
                successful: initial.total - replayCodes.length,
            });
        assert.throws(
            () =>
                helper.finalVerdict(
                    root,
                    directory,
                    failed,
                    retry ? failed : skipped,
                    "success",
                ),
            /Unresolved/,
        );
    }
});

test("Pages gate rejects missing, malformed, zero-link and inconsistent first reports", async (t) => {
    const invalid: unknown[] = [
        null,
        [],
        {},
        { ...report(), total: 0, unique: 0, successful: 0 },
        { ...report(), total: 2 },
        { ...report(), unique: 2 },
        { ...report(), total: "1" },
        { ...report(), cached: 2 },
        { ...report(), error_map: [] },
        { ...report(), timeout_map: undefined },
        { ...report([503]), error_map: {} },
        {
            ...report([503]),
            error_map: {
                source: [
                    {
                        url: "https://example.com",
                        status: { text: "503", code: "503" },
                    },
                ],
            },
        },
        { ...report(), duration: null },
        { ...report(), detailed_stats: undefined },
    ];
    for (const value of invalid) {
        const { root, directory } = fixture(t);
        save(join(directory, "first.json"), value);
        await assert.rejects(
            helper.prepareReplay(root, directory, ok),
            /report|counter|total|metadata|map/i,
        );
    }
    for (const content of [undefined, "{broken", ""]) {
        const { root, directory } = fixture(t);
        if (content !== undefined)
            writeFileSync(join(directory, "first.json"), content);
        await assert.rejects(helper.prepareReplay(root, directory, failed));
    }
    assert.throws(() => helper.validateReport(report([503]), ok), /disagrees/);
    assert.throws(() => helper.validateReport(report(), failed), /disagrees/);
});

test("Pages gate rejects incomplete, malformed, missing or unsuccessful replay evidence", async (t) => {
    for (const value of [
        undefined,
        "broken",
        {},
        { ...report(), total: 2, unique: 2, successful: 2, excludes: 1 },
        report(),
        report([502]),
    ]) {
        const { root, directory } = fixture(t);
        save(join(directory, "first.json"), report([502]));
        await helper.prepareReplay(root, directory, failed, async () => {});
        if (value !== undefined) {
            if (typeof value === "string")
                writeFileSync(join(directory, "retry.json"), value);
            else save(join(directory, "retry.json"), value);
        }
        assert.throws(() =>
            helper.finalVerdict(root, directory, failed, ok, "success"),
        );
    }
});

test("Pages gate rejects checker/process/setup errors, missing outputs and failed preparation", async (t) => {
    for (const result of [
        { ...ok, outcome: "failure" },
        { ...ok, outcome: "skipped" },
        ...[undefined, "", "1", "3", "127", "137", "00"].map((exitCode) => ({
            outcome: "success",
            exitCode,
        })),
    ]) {
        assert.throws(
            () => helper.validateReport(report(), result),
            /failed|exit code/,
        );
        const { root, directory } = fixture(t);
        save(join(directory, "first.json"), report([503]));
        await helper.prepareReplay(root, directory, failed, async () => {});
        save(join(directory, "retry.json"), {
            ...report(),
            total: 2,
            unique: 2,
            successful: 2,
        });
        assert.throws(
            () =>
                helper.finalVerdict(root, directory, failed, result, "success"),
            /failed|exit code/,
        );
    }
    const { root, directory } = fixture(t);
    assert.throws(
        () => helper.finalVerdict(root, directory, ok, skipped, "failure"),
        /preparation failed/,
    );
});

test("Pages evidence cannot inherit cache successes, stale reports or changed HTML", async (t) => {
    const { root, html, directory } = fixture(t);
    assert.equal(existsSync(join(root, ".lycheecache")), false);
    const fresh = helper.initialize(root);
    assert.notEqual(fresh, directory);
    assert.equal(existsSync(join(fresh, "first.json")), false);
    writeFileSync(
        join(root, ".lycheecache"),
        "https://example.com/healthy,200,9999999999\n",
    );
    assert.throws(() => helper.initialize(root), /inherited cache/);
    save(join(directory, "first.json"), report([503]));
    save(join(directory, "retry.json"), report());
    await assert.rejects(
        helper.prepareReplay(root, directory, failed),
        /stale evidence/,
    );
    writeFileSync(html, "changed");
    await assert.rejects(
        helper.prepareReplay(root, fresh, failed),
        /input changed/,
    );
});

test("Pages gate preserves first-pass evidence and permits only one replay", async (t) => {
    const { root, html, directory } = fixture(t);
    save(join(directory, "first.json"), report([503]));
    await helper.prepareReplay(root, directory, failed, async () => {});
    await assert.rejects(
        helper.prepareReplay(root, directory, failed),
        /stale evidence/,
    );
    save(join(directory, "first.json"), report([504]));
    assert.throws(
        () => helper.finalVerdict(root, directory, failed, ok, "success"),
        /evidence changed/,
    );
    writeFileSync(html, "different built input");
    assert.throws(
        () => helper.finalVerdict(root, directory, failed, ok, "success"),
        /input changed/,
    );
});

test("Pages CLI retains an unresolved summary and actual checker result on invalid evidence", async (t) => {
    const { root, directory } = fixture(t);
    const summary = join(directory, "summary.md");
    await assert.rejects(
        promisify(execFile)(
            process.execPath,
            [resolve("scripts/pages-link-check.mjs"), "final"],
            {
                cwd: root,
                env: {
                    ...process.env,
                    LINK_REPORT_DIR: directory,
                    GITHUB_STEP_SUMMARY: summary,
                    FIRST_OUTCOME: "failure",
                    FIRST_EXIT_CODE: "127",
                    DECISION_OUTCOME: "failure",
                    RETRY_OUTCOME: "skipped",
                },
            },
        ),
    );
    const result = JSON.parse(
        readFileSync(join(directory, "result.json"), "utf8"),
    );
    assert.equal(result.success, false);
    assert.equal(result.first.exitCode, "127");
    assert.match(readFileSync(summary, "utf8"), /Unresolved failure/);
});

const verificationArgs = [
    "--no-progress",
    "--accept",
    "200..=299,429",
    "--max-retries",
    "5",
    "--retry-wait-time",
    "10",
    "--host-concurrency",
    "2",
    "--cache",
    "--base-url",
    "https://40oleg.github.io/",
    "--exclude",
    "^https://github\\.com/40oleg/nona/(blob|tree|edit)/",
    "--exclude",
    "^https?://localhost",
    "--exclude",
    "^https://40oleg\\.github\\.io/",
    "--exclude",
    "^https://nodejs\\.org/(api|docs)/",
    "--exclude",
    "^https://blog\\.platformatic\\.dev/",
    "--exclude",
    "^https://deno\\.com/blog/aws-lambda-coldstart-benchmarks$",
    "site/.vitepress/dist/**/*.html",
];

test("Pages action pins both scans and shares unchanged static verification arguments", () => {
    const yaml = readFileSync(".github/workflows/pages.yml", "utf8");
    assert.equal(yaml.match(/uses: lycheeverse\/lychee-action@v2/g)?.length, 2);
    assert.equal(yaml.match(/lycheeVersion: v0\.24\.2/g)?.length, 2);
    const args = yaml.match(
        /args: &pages-link-args >-\n([\s\S]*?)\n            - name:/,
    )?.[1];
    assert.ok(args);
    const tokens = args
        .match(/'[^']*'|\S+/g)
        ?.map((token) => token.replace(/^'|'$/g, ""));
    assert.deepEqual(tokens, verificationArgs);
    assert.match(yaml, /args: \*pages-link-args/);
    assert.match(yaml, /PAGES_LINK_CHECK_LYCHEE: lychee/);
    assert.match(yaml, /path: work\/pages-link-check-\*\//);
    assert.ok(
        yaml.indexOf("Require complete external-link verdict") <
            yaml.indexOf("uses: actions/upload-pages-artifact"),
    );
});

const binary = process.env.PAGES_LINK_CHECK_LYCHEE;
test(
    "real Lychee v0.24.2 rechecks failed URLs and reuses only private healthy successes",
    { skip: !binary, timeout: 120_000 },
    async (t) => {
        const version = await promisify(execFile)(binary!, ["--version"]);
        assert.match(version.stdout.trim(), /^lychee 0\.24\.2$/);
        for (const mode of ["recovered", "persistent", "mixed"] as const) {
            await t.test(mode, async (t) => {
                const { root, html, directory } = fixture(t);
                const hits: Record<string, number> = {};
                let replay = false;
                const server = createServer((req, res) => {
                    const path = req.url!;
                    hits[path] = (hits[path] ?? 0) + 1;
                    const code = Number(path.slice(1));
                    res.statusCode =
                        path === "/healthy"
                            ? 200
                            : code === 404
                              ? 404
                              : replay && mode !== "persistent"
                                ? 200
                                : code;
                    res.end("loopback link check");
                });
                await new Promise<void>((resolve) =>
                    server.listen(0, "127.0.0.1", resolve),
                );
                try {
                    const address = server.address();
                    assert.ok(address && typeof address === "object");
                    const paths = [
                        "healthy",
                        "502",
                        "503",
                        "504",
                        ...(mode === "mixed" ? ["404"] : []),
                    ];
                    writeFileSync(
                        html,
                        paths
                            .map(
                                (path) =>
                                    `<a href="http://127.0.0.1:${address.port}/${path}">${path}</a>`,
                            )
                            .join("\n") +
                            '<a href="https://40oleg.github.io/excluded">excluded</a>',
                    );
                    // Reinitialize after constructing the immutable complete input.
                    const evidence = helper.initialize(root) as string;
                    async function run(name: string) {
                        const child = spawn(
                            binary!,
                            [
                                "--format",
                                "json",
                                "--output",
                                join(evidence, name + ".json"),
                                ...verificationArgs,
                            ],
                            { cwd: root, shell: false, timeout: 45_000 },
                        );
                        let stdout = "",
                            stderr = "";
                        child.stdout.on("data", (data) => {
                            stdout += data;
                        });
                        child.stderr.on("data", (data) => {
                            stderr += data;
                        });
                        const code = await new Promise<number | null>(
                            (resolve, reject) => {
                                child.on("error", reject);
                                child.on("close", (code, signal) =>
                                    signal
                                        ? reject(
                                              new Error(
                                                  `Lychee killed: ${signal}`,
                                              ),
                                          )
                                        : resolve(code),
                                );
                            },
                        );
                        writeFileSync(
                            join(evidence, name + ".stdout.log"),
                            stdout,
                        );
                        writeFileSync(
                            join(evidence, name + ".stderr.log"),
                            stderr,
                        );
                        assert.ok(code === 0 || code === 2, stderr);
                        return { outcome: "success", exitCode: String(code) };
                    }
                    const first = await run("first");
                    assert.deepEqual(first, failed);
                    const firstReport = JSON.parse(
                        readFileSync(join(evidence, "first.json"), "utf8"),
                    );
                    assert.equal(firstReport.errors, paths.length - 1);
                    assert.equal(firstReport.total, paths.length + 1);
                    assert.equal(firstReport.excludes, 1);
                    const cache = readFileSync(
                        join(root, ".lycheecache"),
                        "utf8",
                    );
                    assert.match(cache, /\/healthy/);
                    assert.doesNotMatch(cache, /\/(502|503|504|404)/);
                    const before = { ...hits };
                    assert.equal(
                        await helper.prepareReplay(
                            root,
                            evidence,
                            first,
                            async (delay: number) => {
                                assert.equal(delay, 30_000);
                                replay = true;
                            },
                        ),
                        true,
                    );
                    const second = await run("retry");
                    const retryReport = JSON.parse(
                        readFileSync(join(evidence, "retry.json"), "utf8"),
                    );
                    assert.equal(retryReport.total, firstReport.total);
                    assert.equal(retryReport.cached, 1);
                    assert.equal(hits["/healthy"], before["/healthy"]);
                    for (const path of paths.slice(1))
                        assert.equal(hits["/" + path], before["/" + path]! + 1);
                    if (mode === "recovered") {
                        assert.deepEqual(second, ok);
                        assert.match(
                            helper.finalVerdict(
                                root,
                                evidence,
                                first,
                                second,
                                "success",
                            ),
                            /^Recovered failure/,
                        );
                    } else {
                        assert.deepEqual(second, failed);
                        assert.throws(
                            () =>
                                helper.finalVerdict(
                                    root,
                                    evidence,
                                    first,
                                    second,
                                    "success",
                                ),
                            /Unresolved/,
                        );
                    }
                    t.diagnostic(
                        JSON.stringify({
                            mode,
                            first: first.exitCode,
                            retry: second.exitCode,
                            total: retryReport.total,
                            cached: retryReport.cached,
                            hits,
                        }),
                    );
                    assert.equal(
                        existsSync(join(directory, "first.json")),
                        false,
                    );
                } finally {
                    server.closeAllConnections();
                    await new Promise<void>((resolve, reject) =>
                        server.close((error) =>
                            error ? reject(error) : resolve(),
                        ),
                    );
                }
            });
        }
    },
);
