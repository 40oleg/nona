import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compile } from "../src/compiler.js";
import { runInNewContext } from "node:vm";
import { StringDecoder } from "node:string_decoder";
import {
    guiManagedSource,
    guiWrapper,
    canRunGuiProbe,
    runGuiProbe,
} from "./helpers/gui-native.js";
import { guiControlProbe } from "./helpers/gui-controls-native.js";

test("GUI window fixture starts its lifecycle deadline after synchronous initialization", () => {
    const source = readFileSync("tests/fixtures/gui-window.mjs", "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace(/^import \{[\s\S]*?;\r?\n/gm, "");
    let now = 0;
    const deadlines: number[] = [];
    class Window {
        open() {
            now += 3000;
            return this;
        }
    }
    runInNewContext(source, {
        Window,
        define: () => () => 0,
        spawn: () => ({ stdout: { on() {} }, on() {} }),
        process: { on() {} },
        performance: { now: () => now },
        console: { error() {}, log() {} },
        setTimeout(_callback: unknown, delay: number) {
            deadlines.push(now + delay);
        },
        setInterval() {},
    });
    assert.deepEqual(deadlines, [10000]);
});

test("GUI workflow limits issue-specific metadata requirements to the issue PR", async () => {
    const workflow = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    const script = workflow.match(
        /script: \|\r?\n([\s\S]*?)\r?\n    desktop:/,
    )![1]!;
    const execute = new Function(
        "github",
        "context",
        "core",
        "return (async () => {\n" + script + "\n})();",
    );
    for (const [head, body, labels, milestone, expected] of [
        ["issue-900-bug", "Closes #900", ["bug"], 99, false],
        [
            "nona/issue-664",
            "Closes #664",
            ["enhancement", "complex", "full-ci", "gc-stress"],
            32,
            false,
        ],
        [
            "nona/issue-664",
            "Closes #664",
            ["enhancement", "complex", "full-ci"],
            32,
            true,
        ],
        [
            "feature",
            "Part of #664",
            ["enhancement", "complex", "full-ci", "gc-stress"],
            99,
            true,
        ],
    ] as const) {
        const failures: string[] = [];
        const github = {
            rest: {
                pulls: {
                    get: async () => ({
                        data: {
                            head: { ref: head },
                            body,
                            labels: labels.map((name) => ({ name })),
                            milestone: { number: milestone },
                        },
                    }),
                },
                issues: {
                    get: async () => ({
                        data: { milestone: { number: 32, title: "v0.37.0" } },
                    }),
                },
            },
        };
        await execute(
            github,
            { repo: {}, issue: { number: 1 } },
            {
                info() {},
                setFailed: (message: string) => failures.push(message),
            },
        );
        assert.equal(
            failures.length > 0,
            expected,
            head + ": " + failures.join(", "),
        );
    }
});

test("GUI acceptance layout matches independent logical and device fixtures", () => {
    const sample = readFileSync("site/samples/gui.linux.mjs", "utf8").replace(
        /^import .*;\r?\n/gm,
        "",
    );
    const context: any = {
        StringDecoder,
        TextEncoder,
        TextDecoder,
        performance: { now: () => 0 },
        process: { pid: 42, env: {}, execPath: "/app/desktop" },
        console: { log() {} },
        setTimeout() {},
        setInterval() {},
        spawn: () => ({ stdout: { on() {} }, on() {} }),
        __nonaIoLoop() {},
        __nonaGui(packet: Uint32Array) {
            if (packet[0] === 1) {
                packet[1] = 0;
                packet[2] = 1;
            }
            return 0;
        },
    };
    runInNewContext(
        guiManagedSource +
            "\n" +
            sample +
            "\nglobalThis.observed = {input:input.bounds,run:run.bounds,log:log.bounds,drawing:art.bounds};",
        context,
    );
    const fixture = JSON.parse(
        readFileSync("tests/fixtures/gui/desktop-layout.json", "utf8"),
    );
    for (const [name, expected] of Object.entries(fixture.logical)) {
        const actual = ["x", "y", "width", "height"].map(
            (k) => context.observed[name][k],
        );
        assert.deepEqual(actual, expected, name);
        for (const scale of [1, 2])
            assert.deepEqual(
                actual.map((v) => v * scale),
                fixture.device[scale][name],
            );
    }
});

test("GUI acceptance startup failure leaves no background child or timers", () => {
    const sample = readFileSync("site/samples/gui.linux.mjs", "utf8").replace(
        /^import .*;\r?\n/gm,
        "",
    );
    let children = 0,
        timers = 0;
    const context = {
        StringDecoder,
        TextEncoder,
        TextDecoder,
        performance: { now: () => 0 },
        process: { env: {}, execPath: "/app/desktop" },
        console: { log() {} },
        __nonaIoLoop() {},
        __nonaGui: () => -1,
        spawn() {
            children++;
            return { stdout: { on() {} }, on() {} };
        },
        setTimeout() {
            timers++;
        },
        setInterval() {
            timers++;
        },
    };
    assert.throws(
        () => runInNewContext(guiManagedSource + "\n" + sample, context),
        /GTK initialization failed/,
    );
    assert.equal(
        children,
        0,
        "GUI setup must finish before starting the stdout child",
    );
    assert.equal(
        timers,
        0,
        "startup time must not consume background/lifecycle deadlines",
    );
});

for (const gcStress of [false, true]) {
    test(
        `GUI desktop synchronous setup has bounded forced-GC work (GC ${gcStress})`,
        { skip: !canRunGuiProbe },
        (t) => {
            // Execute the real application's tree, listeners, layout and packet.
            // Only GTK and the later external child lifecycle are outside this CPU probe.
            const setup = readFileSync("site/samples/gui.linux.mjs", "utf8")
                .replace(/^import .*;\r?\n/gm, "")
                .split("// A real child")[0];
            const source = `import {spawn} from 'node:child_process';
${guiWrapper}
globalThis.__nonaIoLoop=()=>{};
const before=globalThis.guiControlStat(96);
${setup}
console.log('setup',globalThis.guiControlStat(96)-before,input.bounds.x,input.bounds.y,run.bounds.x,run.bounds.y);
window.dispose();`;
            const result = runGuiProbe(guiControlProbe(source, gcStress));
            assert.equal(result.error, undefined, result.stdout);
            assert.equal(result.status, 0, result.stderr + result.stdout);
            const match = result.stdout
                .trim()
                .match(/^setup (\d+) 16 186 284 186$/);
            assert.ok(match, result.stdout);
            t.diagnostic(result.stdout.trim());
            // Collect-before-every-IR-operation makes this a deterministic work
            // budget, independent of machine speed. The old setup used >214k.
            assert.ok(Number(match[1]) < 200000, result.stdout);
        },
    );
    test(`GUI acceptance application and headless probe compile (GC ${gcStress})`, () => {
        for (const file of [
            "site/samples/gui.linux.mjs",
            "tests/fixtures/gui/no-display.mjs",
        ]) {
            const result = compile(readFileSync(file, "utf8"), {
                fileName: resolve(file),
                target: "linux-x64",
                gcStress,
            });
            assert.ok(result.ok, JSON.stringify(result));
            assert.equal(
                Buffer.from(result.image.subarray(0, 4)).toString("hex"),
                "7f454c46",
            );
        }
    });
}
