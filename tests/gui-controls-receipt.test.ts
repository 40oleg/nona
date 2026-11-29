import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { resolve, join } from "node:path";
import { runInNewContext } from "node:vm";
import { matchesGlob } from "node:path";

test("real controls gate compiles production in both modes and diagnostic replay cannot repair its failure", () => {
    // Execute the actual acceptance callbacks with substituted compiler/processes.
    // This regression never compiles an image or starts a native desktop.
    const source = stripTypeScriptTypes(
        readFileSync("tests/gui-controls.test.ts", "utf8"),
    ).replace(/^import [\s\S]*?;\r?\n/gm, "");
    for (const diagnostic of [false, true])
        for (const status of [0, 7, null]) {
            const callbacks: (() => void)[] = [],
                builds: any[] = [],
                runs: any[] = [];
            const files = new Map<string, any>();
            const timeout =
                status === null
                    ? Object.assign(new Error("production timeout"), {
                          code: "ETIMEDOUT",
                      })
                    : undefined;
            const context = {
                test(name: string, ...args: any[]) {
                    if (name.startsWith("GUI real GTK accessibility"))
                        callbacks.push(args.at(-1));
                },
                assert,
                resolve,
                join,
                process: {
                    platform: "linux",
                    arch: "x64",
                    env: {
                        NONA_GTK_INPUT_TESTS: "1",
                        NONA_GUI_SERVICE_DIAGNOSTIC: diagnostic ? "1" : "0",
                    },
                },
                canRunGuiProbe: false,
                mkdirSync() {},
                mkdtempSync: () => resolve("work/receipt-test"),
                chmodSync() {},
                rmSync() {},
                readFileSync: () => "production fixture",
                writeFileSync: (path: string, value: any) =>
                    files.set(path, value),
                compile(source: string, options: any) {
                    builds.push({ source, ...options });
                    return { ok: true, image: "production image" };
                },
                guiServiceProbe(gcStress: boolean, path: string) {
                    builds.push({ diagnostic: true, gcStress, path });
                    return {
                        image: "diagnostic image",
                        phases: {},
                        bytes: 64,
                        capacity: 0,
                    };
                },
                spawnSync(command: string, args: string[], options: any) {
                    runs.push({ command, args, options });
                    return args.includes("--service-diagnostic")
                        ? { status: 0, stdout: "diagnostic pass", stderr: "" }
                        : {
                              status,
                              error: timeout,
                              signal: status === null ? "SIGTERM" : null,
                              stdout: "original stdout",
                              stderr: "original stderr",
                          };
                },
                executionFailure: (value: any) => JSON.stringify(value),
            };
            runInNewContext(source, context);
            assert.equal(callbacks.length, 2);
            for (const callback of callbacks) {
                if (status === 0) callback();
                else
                    assert.throws(
                        callback,
                        status === null
                            ? /production timeout/
                            : /original stderr/,
                    );
            }
            assert.deepEqual(
                builds.filter((x) => !x.diagnostic).map((x) => x.gcStress),
                [false, true],
            );
            assert.equal(
                builds.filter((x) => x.diagnostic).length,
                diagnostic ? 2 : 0,
            );
            for (const stress of [false, true]) {
                const production = resolve(
                    "work/gui-evidence/controls-default-1-gc-" + stress,
                );
                assert.equal(
                    files.get(join(production, "image.bin")),
                    "production image",
                );
                assert.equal(
                    files.get(join(production, "driver.stdout.txt")),
                    "original stdout",
                );
                assert.equal(
                    JSON.parse(files.get(join(production, "result.json")))
                        .status,
                    status,
                );
                if (diagnostic) {
                    const path = production + "-service-diagnostic";
                    assert.equal(
                        files.get(join(path, "image.bin")),
                        "diagnostic image",
                    );
                    assert.equal(
                        JSON.parse(files.get(join(path, "result.json"))).build,
                        "service-diagnostic",
                    );
                }
            }
            assert.ok(runs.every((run) => run.options.timeout === 180000));
            assert.equal(
                runs.filter((run) => !run.args.includes("--service-diagnostic"))
                    .length,
                2,
            );
        }
});

test("GUI PR filters end with the Markdown exclusion and retain regression and manual routes", () => {
    for (const file of ["gui-bridge.yml", "gui-desktop.yml"]) {
        const source = readFileSync(".github/workflows/" + file, "utf8");
        const patterns = [...source.matchAll(/^            - "(.*?)"$/gm)].map(
            (m) => m[1]!,
        );
        assert.equal(patterns.at(-1), "!**/*.md");
        const triggers = (path: string) => {
            let selected = false;
            for (const pattern of patterns) {
                if (matchesGlob(path, pattern.replace(/^!/, "")))
                    selected = !pattern.startsWith("!");
            }
            return selected;
        };
        for (const path of [
            "tests/fixtures/gui/README.md",
            "docs/gui.md",
            "CHANGELOG.md",
        ])
            assert.equal(triggers(path), false, file + ": " + path);
        for (const path of [
            "src/runtime/gui-bridge.ts",
            "tests/fixtures/gui/desktop_accessibility.py",
            "tests/fixtures/gui/test_desktop_accessibility.py",
            "tests/gui-poll-bookkeeping.test.ts",
            "tests/gui-controls-receipt.test.ts",
            "tests/gui-service-trace.test.ts",
            "tests/helpers/gui-service-trace.ts",
            "tests/child-process-fairness.test.ts",
            ".github/workflows/" + file,
        ])
            assert.equal(triggers(path), true, file + ": " + path);
        assert.match(source, /^    workflow_dispatch:/m);
    }
});
