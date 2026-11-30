import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const helper = await import(
    pathToFileURL(resolve("scripts/pages-link-check.mjs")).href
);
const exec = promisify(execFile);
const unresolved = (error: { code: number; stdout: string }) => {
    assert.equal(error.code, 1);
    assert.match(error.stdout, /Unresolved/);
    return true;
};
const save = (path: string, value: unknown) =>
    writeFileSync(path, JSON.stringify(value));

function fixture(t: TestContext) {
    const root = mkdtempSync(join(tmpdir(), "nona-pages-fixture-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const html = join(root, "site/.vitepress/dist/index.html");
    mkdirSync(resolve(html, ".."), { recursive: true });
    writeFileSync(html, '<a href="https://example.com/healthy">healthy</a>');
    const directory = helper.initialize(root, root) as string;
    const first = join(directory, "first.json");
    const retry = join(directory, "retry.json");
    return { root, html, directory, first, retry };
}

// Only the counters and failure maps used by the helper.
function report(codes: number[] = [], cached = 0) {
    return {
        total: 1 + codes.length,
        timeouts: 0,
        errors: codes.length,
        cached,
        error_map: codes.length
            ? {
                  "site/index.html": codes.map((code, i) => ({
                      url: `https://example.com/failure-${i}`,
                      status: { code },
                  })),
              }
            : {},
        timeout_map: {},
    };
}

test("Pages accepts a fresh successful first pass without replay", (t) => {
    const { first } = fixture(t);
    // Lychee may count successes cached earlier within this same first scan.
    save(first, report([], 1));
    assert.equal(helper.verifyReport(first, "0"), false);
});

test("Pages permits one replay for HTTP 502/503/504 and requires its success", (t) => {
    const { first, retry } = fixture(t);
    save(first, report([502, 503, 504]));
    assert.equal(helper.verifyReport(first, "2"), true);
    save(retry, { ...report([], 1), total: 4 });
    assert.equal(helper.verifyReport(retry, "0", true), false);
    save(retry, report([503], 1));
    assert.throws(() => helper.verifyReport(retry, "2", true), /Unresolved/);
});

test("Pages stops immediately on permanent or mixed hard failures", (t) => {
    const { first } = fixture(t);
    for (const codes of [[404], [500], [503, 404]]) {
        save(first, report(codes));
        assert.throws(() => helper.verifyReport(first, "2"), /Unresolved/);
    }
    for (const failure of [
        { url: "file:///missing", status: { code: 503 } },
        { url: "invalid", status: { code: 502 } },
        { url: "https://example.com", status: { code: "503" } },
        { url: "https://example.com", status: { details: "timeout" } },
    ]) {
        save(first, { ...report([503]), error_map: { source: [failure] } });
        assert.throws(() => helper.verifyReport(first, "2"), /Unresolved/);
    }
    save(first, {
        ...report([503]),
        errors: 0,
        timeouts: 1,
        error_map: {},
        timeout_map: {
            source: [
                { url: "https://example.com", status: { details: "timeout" } },
            ],
        },
    });
    assert.throws(() => helper.verifyReport(first, "2"), /Unresolved/);
});

test("Pages rejects missing, malformed, empty and contradictory required reports in either pass", (t) => {
    const { first, retry } = fixture(t);
    for (const [path, replay] of [
        [first, false],
        [retry, true],
    ] as const) {
        assert.throws(() => helper.verifyReport(path, "0", replay));
        for (const text of ["", "{broken"]) {
            writeFileSync(path, text);
            assert.throws(() => helper.verifyReport(path, "0", replay));
        }
        for (const value of [
            null,
            [],
            {},
            { ...report(), total: 0 },
            { ...report([503, 504]), total: 1 },
            { ...report(), errors: undefined },
            { ...report(), errors: "1" },
            { ...report(), error_map: [] },
            { ...report(), timeout_map: undefined },
            { ...report([503]), error_map: {} },
            { ...report([503]), error_map: { source: [] } },
            { ...report(), error_map: { source: [{}] } },
        ]) {
            save(path, value);
            assert.throws(() => helper.verifyReport(path, "0", replay));
        }
    }
});

test("Pages rejects checker crashes, missing output and exit/report contradictions", (t) => {
    const { first } = fixture(t);
    save(first, report());
    for (const code of [undefined, "", "1", "3", "127", "137", "00"])
        assert.throws(() => helper.verifyReport(first, code), /exit code/);
    assert.throws(() => helper.verifyReport(first, "2"), /disagrees/);
    save(first, report([503]));
    assert.throws(() => helper.verifyReport(first, "0"), /disagrees/);
});

test("Pages uses fresh report directories and refuses pre-existing cache", (t) => {
    const { root, directory } = fixture(t);
    const next = helper.initialize(root, root);
    assert.notEqual(next, directory);
    assert.equal(existsSync(join(next, "first.json")), false);
    for (const cache of ["", "https://example.com/healthy,200,9999999999\n"]) {
        writeFileSync(join(root, ".lycheecache"), cache);
        assert.throws(() => helper.initialize(root, root), /pre-existing/);
    }
});

const yaml = readFileSync(".github/workflows/pages.yml", "utf8");
const tokens = (text: string) =>
    text.match(/'[^']*'|\S+/g)!.map((token) => token.replace(/^'|'$/g, ""));
const verificationArgs = tokens(
    yaml.match(
        /args: &pages-link-args >-\n([\s\S]*?)\n            - name:/,
    )![1]!,
);

test("Pages keeps the pinned checker, production flags and normal step failure propagation", () => {
    assert.deepEqual(
        verificationArgs,
        tokens(String.raw`
        --no-progress --accept 200..=299,429 --max-retries 5 --retry-wait-time 10
        --host-concurrency 2 --cache --base-url https://40oleg.github.io/
        --exclude '^https://github\.com/40oleg/nona/(blob|tree|edit)/'
        --exclude '^https?://localhost' --exclude '^https://40oleg\.github\.io/'
        --exclude '^https://nodejs\.org/(api|docs)/' --exclude '^https://blog\.platformatic\.dev/'
        --exclude '^https://deno\.com/blog/aws-lambda-coldstart-benchmarks$'
        'site/.vitepress/dist/**/*.html'`),
    );
    assert.equal(yaml.match(/uses: lycheeverse\/lychee-action@v2/g)?.length, 2);
    assert.equal(yaml.match(/lycheeVersion: v0\.24\.2/g)?.length, 2);
    assert.equal(yaml.match(/fail: false/g)?.length, 1);
    assert.match(yaml, /args: \*pages-link-args/);
    assert.equal(yaml.match(/run: sleep 30/g)?.length, 1);
    assert.doesNotMatch(
        yaml,
        /continue-on-error|!cancelled\(\)|actions\/cache/,
    );
    assert.equal(
        yaml.match(/if: steps.links-retry.outputs.retry == 'true'/g)?.length,
        3,
    );
    assert.match(yaml, /path: \$\{\{ runner.temp \}\}\/pages-link-check-\*\//);
    assert.ok(
        yaml.indexOf("Require a valid complete replay report") <
            yaml.indexOf("uses: actions/upload-pages-artifact"),
    );
});

const binary = process.env.PAGES_LINK_CHECK_LYCHEE;
for (const mode of ["fresh", "recovered", "persistent", "mixed"] as const) {
    test(
        `real Lychee v0.24.2: ${mode} full-site check with a fresh same-job cache`,
        { skip: !binary, timeout: 45_000 },
        async (t) => {
            const { root, html, directory, first, retry } = fixture(t);
            assert.match(
                (await exec(binary!, ["--version"])).stdout,
                /^lychee 0\.24\.2\s*$/,
            );
            const hits: Record<string, number> = {};
            let replay = false;
            const server = createServer((req, res) => {
                const path = req.url!;
                hits[path] = (hits[path] ?? 0) + 1;
                const code = Number(path.slice(1)) || 200;
                res.statusCode =
                    replay && mode === "recovered" && code >= 500 ? 200 : code;
                res.end("loopback link check");
            });
            await new Promise<void>((resolve) =>
                server.listen(0, "127.0.0.1", resolve),
            );
            t.after(
                () =>
                    new Promise<void>((resolve, reject) => {
                        server.closeAllConnections();
                        server.close((error) =>
                            error ? reject(error) : resolve(),
                        );
                    }),
            );
            const address = server.address();
            assert.ok(address && typeof address === "object");
            const paths = [
                "healthy",
                "429",
                ...(mode === "fresh" ? [] : ["502", "503", "504"]),
                ...(mode === "mixed" ? ["404"] : []),
                "extra",
            ];
            const link = (path: string) =>
                `<a href="http://127.0.0.1:${address.port}/${path}">${path}</a>`;
            writeFileSync(
                html,
                paths.slice(0, -1).map(link).join("\n") +
                    '<a href="https://40oleg.github.io/excluded">excluded</a>',
            );
            writeFileSync(
                join(root, "site/.vitepress/dist/extra.html"),
                link("extra") +
                    (mode === "fresh" ? link("healthy").repeat(300) : ""),
            );

            async function run(path: string) {
                const code = await exec(
                    binary!,
                    ["--format", "json", "--output", path, ...verificationArgs],
                    { cwd: root, timeout: 30_000 },
                ).then(
                    () => "0",
                    (error) => {
                        assert.equal(error.code, 2, error.stderr);
                        return "2";
                    },
                );
                return { code, report: JSON.parse(readFileSync(path, "utf8")) };
            }
            async function verdict(command: string, exitCode: string) {
                const output = join(directory, command + ".output");
                await exec(
                    process.execPath,
                    [resolve("scripts/pages-link-check.mjs"), command],
                    {
                        cwd: root,
                        env: {
                            ...process.env,
                            LINK_REPORT_DIR: directory,
                            LYCHEE_EXIT_CODE: exitCode,
                            GITHUB_OUTPUT: output,
                        },
                    },
                );
                return readFileSync(output, "utf8").trim();
            }

            const initial = await run(first);
            assert.equal(
                initial.report.total,
                paths.length + 1 + (mode === "fresh" ? 300 : 0),
            );
            if (mode === "fresh") assert.ok(initial.report.cached > 0);
            else assert.equal(initial.report.cached, 0);
            assert.equal(initial.report.excludes, 1);
            for (const path of paths) assert.equal(hits["/" + path], 1);
            if (mode === "mixed") {
                assert.equal(initial.code, "2");
                await assert.rejects(
                    verdict("first", initial.code),
                    unresolved,
                );
                return;
            }
            assert.equal(
                await verdict("first", initial.code),
                `retry=${mode !== "fresh"}`,
            );
            if (mode === "fresh") return;
            const cache = readFileSync(join(root, ".lycheecache"), "utf8");
            assert.match(cache, /\/healthy/);
            assert.doesNotMatch(cache, /\/(502|503|504|404)/);
            const original = readFileSync(first, "utf8");
            const before = { ...hits };
            replay = true; // Production waits once in the workflow; no local sleep.
            const second = await run(retry);
            assert.equal(second.report.total, initial.report.total);
            assert.equal(second.report.cached, 2);
            // The pinned cache reloads 200s; accepted 429s are rechecked.
            for (const path of paths)
                assert.equal(
                    hits["/" + path],
                    before["/" + path]! + (Number(path) >= 429 ? 1 : 0),
                );
            if (mode === "recovered") {
                assert.equal(second.code, "0");
                assert.equal(
                    await verdict("retry", second.code),
                    "retry=false",
                );
            } else {
                assert.equal(second.code, "2");
                await assert.rejects(verdict("retry", second.code), unresolved);
            }
            assert.equal(readFileSync(first, "utf8"), original);
            t.diagnostic(
                JSON.stringify({
                    mode,
                    first: initial.code,
                    retry: second.code,
                    total: second.report.total,
                    cached: second.report.cached,
                    hits,
                }),
            );
        },
    );
}
