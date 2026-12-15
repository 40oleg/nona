import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { resolve, join } from "node:path";
import { runInNewContext } from "node:vm";
import { matchesGlob } from "node:path";

test("scene interaction campaign requires all physical rows and keeps revision-bound receipts", () => {
    const workflow = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    for (const axis of [
        "backend: [x11, wayland]",
        "scale: [1, 2]",
        'gc: ["off", "on"]',
    ])
        assert.ok(workflow.includes(axis));
    assert.match(
        workflow,
        /desktop\.py launch --interaction --backend '\$\{\{ matrix.backend \}\}' --scale '\$\{\{ matrix.scale \}\}'/,
    );
    assert.match(
        workflow,
        /interaction-\$\{\{ matrix.backend \}\}-\$\{\{ matrix.scale \}\}-\$\{\{ matrix.gc \}\}/,
    );
    assert.match(
        workflow,
        /if test '\$\{\{ matrix.backend \}\}-\$\{\{ matrix.scale \}\}' = wayland-1; then live=\(--live-scale\)/,
    );
    assert.match(workflow, /const issueNumber = \[700, 698, 697, 695, 664\]/);
    assert.match(
        workflow,
        /\['enhancement', 'complex', 'full-ci', 'gc-stress'\]/,
    );
    assert.doesNotMatch(workflow, /continue-on-error/);
    const source = readFileSync("tests/fixtures/gui/build-desktop.mjs", "utf8");
    assert.match(
        source,
        /\["tests\/fixtures\/gui\/interaction.mjs", "interaction"\]/,
    );
});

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
        const patterns: string[] = JSON.parse(
            readFileSync("scripts/ci-pr-paths.json", "utf8"),
        )[file.replace(".yml", "")];
        assert.match(source, /^    workflow_call:/m);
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
            "tests/gui-metadata.test.ts",
            "tests/gui-file-choice.test.ts",
            "site/samples/gui-media.linux.mjs",
            "site/samples/gui-model.linux.mjs",
            "tests/helpers/gui-file-choice-native.ts",
            "tests/gui-text-layout.test.ts",
            "tests/gui-accessibility.test.ts",
            "tests/helpers/gui-accessibility-native.ts",
            "tests/fixtures/gui/drive-interaction.py",
            "tests/gui-service-trace.test.ts",
            "tests/gui-input-trace.test.ts",
            "tests/helpers/gui-service-trace.ts",
            "tests/helpers/gui-input-trace.ts",
            "tests/child-process-fairness.test.ts",
            ".github/workflows/" + file,
        ])
            assert.equal(triggers(path), true, file + ": " + path);
        assert.match(source, /^    workflow_dispatch:/m);
    }
});

test("hosted GUI installers share authenticated Ubuntu archive failover without reducing validation", () => {
    const installers = {
        "gui-bridge.yml": [
            "libgtk-4-1 libpangoft2-1.0-0 fonts-noto-color-emoji xvfb xauth dbus-x11 python3-pyatspi python3-xlib at-spi2-core xdotool",
        ],
        "gui-desktop.yml": [
            "libgtk-4-1 gir1.2-gtk-4.0 libpangoft2-1.0-0 xvfb x11-utils xdotool openbox wmctrl dbus-x11 python3-pyatspi python3-xlib at-spi2-core weston libweston-13-dev libwayland-dev wayland-utils imagemagick build-essential pkg-config",
            "libgtk-4-1 libpangoft2-1.0-0 python3-gi gir1.2-gtk-4.0 xvfb x11-utils xdotool openbox wmctrl dbus-x11 python3-pyatspi python3-xlib at-spi2-core weston libweston-13-dev libwayland-dev wayland-utils build-essential pkg-config",
            "libgtk-4-1 libpangoft2-1.0-0 python3-gi gir1.2-gtk-4.0 xvfb x11-utils xdotool openbox wmctrl dbus-x11 python3-pyatspi python3-xlib at-spi2-core weston libweston-13-dev libwayland-dev wayland-utils build-essential pkg-config",
            "libgtk-4-1 gir1.2-gtk-4.0 python3-gi python3-dbus gir1.2-atspi-2.0 at-spi2-core xvfb xdotool dbus-x11",
            "libgtk-4-1 libpangoft2-1.0-0 xvfb xauth dbus-x11 python3-gi gir1.2-gtk-4.0 python3-pyatspi python3-xlib at-spi2-core xdotool",
            "libgtk-4-1 gir1.2-gtk-4.0 python3-gi python3-xlib xvfb xdotool openbox wmctrl dbus-x11",
            "libgtk-4-1 gir1.2-gtk-4.0 libpangoft2-1.0-0 xvfb x11-utils xdotool openbox wmctrl dbus-x11 python3-pyatspi python3-xlib at-spi2-core weston libweston-13-dev libwayland-dev wayland-utils imagemagick build-essential pkg-config",
            "libgtk-4-1 libpangoft2-1.0-0 xvfb x11-utils xdotool openbox wmctrl dbus-x11 python3-pyatspi python3-xlib at-spi2-core imagemagick weston",
        ],
    };
    for (const [file, packages] of Object.entries(installers)) {
        const source = readFileSync(".github/workflows/" + file, "utf8");
        const commands = [
            ...source.matchAll(
                /test '\$\{\{ runner.environment \}\}' = github-hosted\r?\n\s+sudo (?:\/usr\/bin\/)?python3 tests\/fixtures\/gui\/install_ubuntu_deps.py (.*)/g,
            ),
        ].map((match) => match[1]);
        assert.deepEqual(commands, packages, file);
        assert.doesNotMatch(source, /sudo apt-get install[^\n]*python3-xlib/);
    }
    const desktop = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    assert.match(
        desktop,
        /sudo apt-get update -qq\r?\n\s+sudo apt-get install -y libgtk-4-1 libpangoft2-1.0-0\r?\n/,
    );
    assert.match(
        desktop,
        /ubuntu:20\.04 bash \/repo\/scripts\/gui-ubuntu20.sh/,
    );
    for (const command of [
        "npm run format:check",
        "npm run check:doc-links",
        "npm --prefix site run check:samples",
        "npm run compare -- --linux",
        "bash scripts/gui-baseline.sh",
    ])
        assert.ok(desktop.includes(command), command);
});

test("text geometry has both GC modes and mapped desktop evidence at both scales", () => {
    const bridge = readFileSync(".github/workflows/gui-bridge.yml", "utf8");
    const desktop = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    assert.match(bridge, /dist\/tests\/gui-text-layout\.test\.js/);
    assert.match(desktop, /--allocation-negatives --text-layout/);
    assert.match(desktop, /backend: \[x11, wayland\]/);
    assert.match(desktop, /scale: \[1, 2\]/);
    assert.match(desktop, /gc: \["off", "on"\]/);
    const builder = readFileSync(
        "tests/fixtures/gui/build-desktop.mjs",
        "utf8",
    );
    assert.match(
        builder,
        /\["tests\/fixtures\/gui\/text-layout\.mjs", "text-layout"\]/,
    );
    const driver = readFileSync(
        "tests/fixtures/gui/text-layout-driver.mjs",
        "utf8",
    );
    for (const observation of [
        "s.scaleFactor",
        "s.mapped",
        "s.complete",
        "receipt.bounds.height",
        "imageSha256",
        "receipt.json",
        "weston-screenshooter",
        "getwindowpid",
    ])
        assert.ok(driver.includes(observation), observation);
});

test("owned controls PR keeps the full bridge suite and separate replay; only explicit manual requests reduce coverage", () => {
    const workflow = readFileSync(".github/workflows/gui-bridge.yml", "utf8");
    const flag = (name: string, github: any, inputs = {}) => {
        const expression = workflow.match(
            new RegExp(name + ": \\$\\{\\{ (.*?) \\}\\}"),
        )?.[1];
        assert.ok(expression, name);
        return runInNewContext(expression, { github, inputs });
    };
    for (const action of ["opened", "synchronize", "reopened"])
        for (const [number, branch, owner, expected] of [
            [671, "nona/issue-664", "40oleg/nona", "1"],
            [672, "nona/issue-664", "40oleg/nona", "0"],
            [671, "other", "40oleg/nona", "0"],
            [671, "nona/issue-664", "fork/nona", "0"],
        ]) {
            const github = {
                event_name: "pull_request",
                repository: "40oleg/nona",
                head_ref: branch,
                event: {
                    action,
                    pull_request: {
                        number,
                        head: { repo: { full_name: owner } },
                    },
                },
            };
            assert.equal(
                flag("NONA_GUI_CONTROLS_WITNESS", github),
                "0",
                `${action}/${number}/${branch}/${owner}: full suite on every PR`,
            );
            assert.equal(
                flag("NONA_GUI_SERVICE_DIAGNOSTIC", github),
                expected,
                `${action}/${number}/${branch}/${owner}: separate replay`,
            );
        }
    for (const [inputs, witness, diagnostic] of [
        [{}, "0", "0"],
        [{ controls_witness: true }, "1", "1"],
        [{ service_diagnostic: true }, "0", "1"],
    ] as const) {
        const github = { event_name: "workflow_dispatch" };
        assert.equal(
            flag("NONA_GUI_CONTROLS_WITNESS", github, inputs),
            witness,
        );
        assert.equal(
            flag("NONA_GUI_SERVICE_DIAGNOSTIC", github, inputs),
            diagnostic,
        );
    }
    const selected = workflow.match(
        /tests=\(--test-name-pattern='([^']+)' ([^)]+)\)/,
    );
    assert.ok(selected);
    const names = new RegExp(selected[1]!);
    for (const stress of [false, true]) {
        assert.ok(
            names.test(
                `GUI real GTK accessibility, Unicode, input and chooser (GC stress ${stress})`,
            ),
        );
        assert.ok(
            names.test(
                `GUI service diagnostic cross-links real fixture (GC stress ${stress})`,
            ),
        );
    }
    assert.ok(names.test("input diagnostic retains queued identity"));
    assert.ok(names.test("input setter diagnostic records widget identity"));
    assert.ok(names.test("input diagnostic records stay identical"));
    assert.ok(
        names.test(
            "GUI stdout retains the latest 28 logical lines independently of pipe segmentation",
        ),
    );
    for (const stress of [false, true]) {
        assert.ok(
            names.test(
                `GUI real recording bounds font loads by distinct files and releases failed owners (GC stress ${stress})`,
            ),
        );
        assert.ok(
            names.test(
                `GUI real shared font pixels match per-line setup and missing/replaced assets roll back (GC stress ${stress})`,
            ),
        );
    }
    assert.equal(names.test("GUI executable controls, copied text"), false);
    assert.deepEqual(selected[2]!.split(" "), [
        "dist/tests/gui-controls.test.js",
        "dist/tests/gui-service-trace.test.js",
        "dist/tests/gui-input-trace.test.js",
        "dist/tests/gui-throughput.test.js",
        "dist/tests/gui-elements.test.js",
    ]);
    const full = workflow.match(/tests=\((dist\/tests\/[^)]+)\)/);
    assert.ok(full);
    const files = full[1]!.split(" ");
    assert.deepEqual(files, [
        "dist/tests/gui-virtual.test.js",
        "dist/tests/gui-accessibility.test.js",
        "dist/tests/gui-composite.test.js",
        "dist/tests/gui-pointer.test.js",
        "dist/tests/gui-multiline-acceptance.test.js",
        "dist/tests/gui-text.test.js",
        "dist/tests/gui-control-geometry.test.js",
        "dist/tests/gui-controls-receipt.test.js",
        "dist/tests/gui-poll-bookkeeping.test.js",
        "dist/tests/gui-service-trace.test.js",
        "dist/tests/gui-input-trace.test.js",
        "dist/tests/gui-startup.test.js",
        "dist/tests/child-process-fairness.test.js",
        "dist/tests/gui-bridge.test.js",
        "dist/tests/gui-metadata.test.js",
        "dist/tests/gui-file-choice.test.js",
        "dist/tests/gui-elements.test.js",
        "dist/tests/gui-text-layout.test.js",
        "dist/tests/gui-throughput.test.js",
        "dist/tests/gui-controls.test.js",
        "dist/tests/gui-selection.test.js",
    ]);
    assert.equal(new Set(files).size, files.length);
    // Derive the scenario budget from the actual driver slots and workflow.
    const controls = readFileSync("tests/gui-controls.test.ts", "utf8");
    const watchdogs = [
        ...controls
            .slice(controls.indexOf("`GUI real GTK accessibility,"))
            .matchAll(/encoding: "utf8", timeout: (\d+)/g),
    ].map((m) => Number(m[1]));
    assert.deepEqual(watchdogs, [180000, 180000]);
    const focusedMs =
        Number(
            workflow.match(
                /if test "\$NONA_GUI_SERVICE_DIAGNOSTIC" = 1; then\s+bridge_timeout=(\d+)m/,
            )?.[1],
        ) * 60000;
    const jobMs = Number(workflow.match(/timeout-minutes: (\d+)/)?.[1]) * 60000;
    // Keep the original ten-minute full-suite allowance, eight one-minute real
    // render subprocesses, and the two additional diagnostic driver slots.
    assert.ok(
        focusedMs - 600000 - 8 * 60000 - watchdogs.reduce((a, b) => a + b, 0) >=
            180000,
        "full coverage plus render regressions and separate replay leave compile/link headroom",
    );
    assert.ok(
        jobMs - focusedMs >= 600000,
        "ten minutes remain for setup and upload",
    );
    assert.match(workflow, /^\s+bridge_timeout=29m$/m);
    assert.match(workflow, /set -o pipefail/);
    assert.match(
        workflow,
        /timeout "\$bridge_timeout" xvfb-run -a dbus-run-session -- node --test --test-concurrency=1/,
    );
    assert.doesNotMatch(workflow, /continue-on-error|--test-bail/);
    assert.match(
        workflow,
        /uses: actions\/upload-artifact@v4\s+if: always\(\)\s+with:\s+name: gui-window-bridge\s+path: work\/gui-evidence/,
    );
});

test("file chooser desktop gate retains every backend, scale and compiler GC row", () => {
    const workflow = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    const job = workflow.slice(
        workflow.indexOf("    file-choice:"),
        workflow.indexOf("    xtest-input:"),
    );
    const dimensions = ["backend", "scale", "gc"].map((name) =>
        JSON.parse(
            job
                .match(new RegExp(name + ": (\\[[^\\n]+\\])"))![1]!
                .replaceAll("x11", '"x11"')
                .replaceAll("wayland", '"wayland"'),
        ),
    );
    const rows = dimensions[0].flatMap((backend: string) =>
        dimensions[1].flatMap((scale: number) =>
            dimensions[2].map((gc: string) => [backend, scale, gc]),
        ),
    );
    assert.deepEqual(rows, [
        ["x11", 1, "off"],
        ["x11", 1, "on"],
        ["x11", 2, "off"],
        ["x11", 2, "on"],
        ["wayland", 1, "off"],
        ["wayland", 1, "on"],
        ["wayland", 2, "off"],
        ["wayland", 2, "on"],
    ]);
    assert.match(job, /--scale '\$\{\{ matrix.scale \}\}'/);
    assert.match(job, /python3 -B tests\/fixtures\/gui\/file_choice.py/);
    assert.match(job, /test_file_choice.py/);
    assert.match(job, /NONA_GUI_EXPECT_GC: \$\{\{ matrix.gc \}\}/);
    assert.match(job, /GDK_DEBUG: no-portals/);
    assert.match(job, /if: always\(\)/);
    assert.doesNotMatch(
        job,
        /continue-on-error|test-name-pattern|workflow_dispatch/,
    );
});

test("GUI issue 698 metadata gate requires full native and GC validation labels", async () => {
    const workflow = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    const block = workflow.slice(
        workflow.indexOf("                  script: |") +
            "                  script: |".length,
        workflow.indexOf("    desktop:"),
    );
    const source = block
        .split("\n")
        .map((line) => line.replace(/^ {22}/, ""))
        .join("\n");
    const execute = new (Object.getPrototypeOf(
        async function () {},
    ).constructor)("github", "context", "core", source);
    for (const missing of [null, "full-ci", "gc-stress"]) {
        const errors: string[] = [];
        const labels = ["enhancement", "complex", "full-ci", "gc-stress"]
            .filter((x) => x !== missing)
            .map((name) => ({ name }));
        await execute(
            {
                rest: {
                    pulls: {
                        get: async () => ({
                            data: {
                                number: 700,
                                head: { ref: "nona/issue-698" },
                                body: "Closes #698",
                                labels,
                                milestone: { number: 33 },
                            },
                        }),
                    },
                    issues: {
                        get: async (args: any) => {
                            assert.equal(args.issue_number, 698);
                            return { data: { milestone: { number: 33 } } };
                        },
                    },
                },
            },
            { repo: { owner: "40oleg", repo: "nona" }, issue: { number: 700 } },
            {
                info() {},
                setFailed(message: string) {
                    errors.push(message);
                },
            },
        );
        assert.deepEqual(
            errors,
            missing ? ["Missing PR label: " + missing] : [],
        );
    }
});

test("metadata and confirmation keep the same complete backend, scale and GC matrix", () => {
    const workflow = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    const job = workflow.slice(
        workflow.indexOf("    window-metadata:"),
        workflow.indexOf("    file-choice:"),
    );
    assert.match(job, /backend: \[x11, wayland\]/);
    assert.match(job, /scale: \[1, 2\]/);
    assert.match(job, /gc: \["off", "on"\]/);
    const commands = job
        .split("\n")
        .filter((line) => line.includes("run: dbus-run-session"));
    assert.equal(commands.length, 2);
    for (const line of commands)
        assert.match(line, /--scale '\$\{\{ matrix.scale \}\}'/);
    assert.match(
        job,
        /name: gui-metadata-\$\{\{ matrix.backend \}\}-\$\{\{ matrix.scale \}\}-\$\{\{ matrix.gc \}\}/,
    );
    assert.doesNotMatch(job, /continue-on-error/);
});
