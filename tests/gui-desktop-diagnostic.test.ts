import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("GUI lifecycle diagnostic preserves the default watchdog and cannot suppress its failure", () => {
    const sample = readFileSync("site/samples/gui.linux.mjs", "utf8").replace(
        /^import .*;\r?\n/gm,
        "",
    );
    class Element {
        addEventListener() {}
        on() {}
    }
    class Window extends Element {
        addShortcut() {}
        setRoot() {
            return this;
        }
        open() {}
        dispose() {}
    }
    for (const [env, expected] of [
        [{}, 80000],
        [{ NONA_GUI_ACCEPTANCE: "1" }, 80000],
        [{ NONA_GUI_LIFECYCLE_DIAGNOSTIC: "x11-1-forced" }, 80000],
        [
            { NONA_GUI_ACCEPTANCE: "1", NONA_GUI_LIFECYCLE_DIAGNOSTIC: "1" },
            80000,
        ],
        [
            {
                NONA_GUI_ACCEPTANCE: "1",
                NONA_GUI_LIFECYCLE_DIAGNOSTIC: "x11-1-forced",
            },
            240000,
        ],
    ] as const) {
        const timers: { callback: () => void; delay: number }[] = [];
        const events: any[] = [];
        const process = { env, pid: 42, exitCode: 0 };
        let now = 100;
        runInNewContext(sample, {
            Element,
            Window,
            StringDecoder,
            process,
            performance: { now: () => now },
            console: { log: (line: string) => events.push(JSON.parse(line)) },
            spawn: () => ({
                pid: 43,
                stdout: { on() {} },
                on() {},
                kill() {
                    now += 200000; // Slow teardown is after watchdog disarm.
                },
            }),
            setInterval() {},
            clearInterval() {},
            clearTimeout() {},
            setTimeout(callback: () => void, delay: number) {
                timers.push({ callback, delay });
            },
        });
        assert.deepEqual(
            timers.map((t) => t.delay),
            [expected],
        );
        assert.equal(events.at(-1).lifecycleBudgetMs, expected);
        assert.equal(events.at(-1).lifecycleArmedAtMs, 100);
        now = 100 + expected;
        timers[0]!.callback();
        assert.equal(process.exitCode, 91);
        assert.ok(events.some((e) => e.type === "deadline"));
        now += 400;
        timers[1]!.callback();
        const disarmed = events.find((e) => e.type === "watchdog-disarmed");
        assert.equal(disarmed.lifecycleDisarmedAtMs, 100 + expected + 400);
        assert.ok(now > disarmed.lifecycleDisarmedAtMs);
    }
});

test("GUI lifecycle followup runs only for trusted failing forced physical PR rows", () => {
    const workflow = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    const expression = workflow.match(
        /Separate full lifecycle diagnostic[^\n]*\r?\n\s+id: lifecycle_diagnostic[\s\S]*?\r?\n\s+if: >-\r?\n\s+\$\{\{ ([\s\S]*?) \}\}/,
    )![1]!;
    for (const changes of [
        {},
        { failed: false },
        { outcome: "success" },
        { outcome: "skipped" },
        { number: 672 },
        { branch: "other" },
        { owner: "fork/nona" },
        { backend: "wayland" },
        { scale: 2 },
        { backend: "wayland", scale: 2 },
        { gc: "off" },
        { event: "workflow_dispatch" },
    ]) {
        const c = {
            failed: true,
            outcome: "failure",
            number: 671,
            branch: "nona/issue-664",
            owner: "40oleg/nona",
            backend: "x11",
            scale: 1,
            gc: "on",
            event: "pull_request",
            ...changes,
        };
        assert.equal(
            runInNewContext(expression, {
                failure: () => c.failed,
                steps: { canonical: { outcome: c.outcome } },
                matrix: { backend: c.backend, scale: c.scale, gc: c.gc },
                github: {
                    event_name: c.event,
                    head_ref: c.branch,
                    repository: "40oleg/nona",
                    event: {
                        pull_request: {
                            number: c.number,
                            head: { repo: { full_name: c.owner } },
                        },
                    },
                },
            }),
            !Object.keys(changes).some(
                (key) => !["backend", "scale"].includes(key),
            ),
            JSON.stringify(changes),
        );
    }
});
