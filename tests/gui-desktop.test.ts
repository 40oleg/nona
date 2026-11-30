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
import { coldDesktopSource } from "./helpers/gui-cold-desktop.js";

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
    test(`GUI cold desktop probe sources compile without execution (GC ${gcStress})`, () => {
        for (const baseline of [false, true]) {
            const result = compile(coldDesktopSource(24, baseline), {
                fileName: resolve("gui-cold-probe.mjs"),
                target: "linux-x64",
                gcStress,
            });
            assert.ok(result.ok, JSON.stringify(result));
        }
    });
    test(
        `GUI cold desktop actual first callbacks have isolated compiled costs (GC ${gcStress})`,
        { skip: !canRunGuiProbe },
        (t) => {
            for (const first of [19, 24]) {
                const costs: Record<string, number> = {};
                for (const baseline of [false, true]) {
                    const result = runGuiProbe(
                        guiControlProbe(
                            coldDesktopSource(first, baseline),
                            gcStress,
                        ),
                    );
                    assert.equal(result.error, undefined, result.stdout);
                    assert.equal(
                        result.status,
                        0,
                        result.stderr + result.stdout,
                    );
                    t.diagnostic(
                        JSON.stringify({
                            first,
                            baseline,
                            stdout: result.stdout,
                        }),
                    );
                    assert.match(
                        result.stdout,
                        new RegExp(
                            `cold-result ${first} ${first} true true true true true`,
                        ),
                    );
                    const rows = [
                        ...result.stdout.matchAll(
                            /^cold-cost (\S+) (\d+) (\S+)$/gm,
                        ),
                    ];
                    assert.deepEqual(
                        rows.map((r) => r[1]),
                        [
                            "decode",
                            "framing",
                            "paint",
                            "stdout",
                            "first-status",
                        ],
                    );
                    for (const row of rows) {
                        assert.ok(
                            Number.isFinite(Number(row[3])) &&
                                Number(row[3]) >= 0,
                        );
                        costs[(baseline ? "search-" : "split-") + row[1]] =
                            Number(row[2]);
                    }
                    const traces = result.stdout
                        .split("\n")
                        .filter((s) => s.startsWith("{"))
                        .map((s) => JSON.parse(s));
                    assert.deepEqual(
                        traces
                            .filter(
                                (e) =>
                                    e.type === "stdout" || e.type === "state",
                            )
                            .map((e) => [e.type, e.lines]),
                        [
                            ["stdout", first],
                            ["state", first],
                        ],
                    );
                }
                if (gcStress)
                    assert.ok(
                        costs["split-framing"]! < costs["search-framing"]!,
                        JSON.stringify(costs),
                    );
            }
        },
    );
    test(
        `GUI desktop packet allocation and short byte copy costs are isolated (GC ${gcStress})`,
        { skip: !canRunGuiProbe },
        (t) => {
            const setup = readFileSync("site/samples/gui.linux.mjs", "utf8")
                .replace(/^import .*;\r?\n/gm, "")
                .split("// A real child")[0];
            // Hosted compiled measurements, separate from managed source counts.
            // Keep constructors out of the copy intervals and hold the real
            // desktop packet/graph fixed while changing only the operation.
            // stat(96) counts collections, not native conversion/copy work;
            // report it alongside elapsed time without assuming an ordering.
            const source = `import {spawn} from 'node:child_process';
${guiWrapper}
globalThis.__nonaIoLoop=()=>{};
${setup}
const stat=globalThis.guiControlStat;
let sink;
function measure(name,fn){const n=stat(96),at=performance.now();fn();const elapsed=performance.now()-at,collections=stat(96)-n;console.log('packet-cost',name,'collections',collections,'elapsed-ms',elapsed);}
function checkCopy(name,copy,previous){console.log('packet-copy',name,copy.byteLength===previous.byteLength,copy.buffer!==previous.buffer,copy[0]===previous[0]&&copy[10]===previous[10]&&copy[Math.floor(previous.length/2)]===previous[Math.floor(previous.length/2)]&&copy[copy.length-1]===previous[previous.length-1]);}
function inspectPacket(){
 const previous=window._scenePacket,copy=new Uint32Array(previous.length),raw=new Uint8Array(copy.buffer),short=new TextEncoder().encode('Actions: 12 · gateway');
 console.log('packet-bytes',previous.byteLength);
 measure('numeric-constructor',()=>{sink=new Uint32Array(previous.length);});
 measure('buffer-view-constructor',()=>{sink=new Uint32Array(previous.buffer);});
 measure('typed-source-constructor',()=>{sink=new Uint32Array(previous);});
 checkCopy('typed-source',sink,previous);
 // Measure the default-species slice alone, excluding the view constructor.
 // This comparison does not adopt species-sensitive slicing in production.
 measure('buffer-slice',()=>{sink=previous.buffer.slice(0,previous.byteLength);});
 checkCopy('buffer-slice',new Uint32Array(sink),previous);
 measure('whole-packet-set',()=>{copy.set(previous);});
 checkCopy('whole-packet-set',copy,previous);
 measure('short-byte-set',()=>{raw.set(short,640);});
 measure('short-byte-stores',()=>{for(let i=0;i<short.length;i++)raw[640+i]=short[i];});
}
inspectPacket();
let history='';for(let i=0;i<28;i++)history+=(i?'\\n':'')+'service stdout '+i;
logText.update({text:history});inspectPacket();
measure('status-growth',()=>status.update({text:'Actions: 9 · gateway'}));
measure('status-short',()=>status.update({text:'Actions: 10 · gateway'}));
measure('log-same-count',()=>logText.update({text:history+' 🐈'}));
measure('log-line-count',()=>logText.update({text:history+'\\nlast'}));
window.dispose();`;
            const result = runGuiProbe(guiControlProbe(source, gcStress));
            assert.equal(result.error, undefined, result.stdout);
            assert.equal(result.status, 0, result.stderr + result.stdout);
            t.diagnostic(result.stdout.trim());
            const sizes = [
                ...result.stdout.matchAll(/^packet-bytes (\d+)$/gm),
            ].map((row) => Number(row[1]));
            assert.equal(sizes.length, 2, result.stdout);
            assert.ok(sizes[0]! > 640 && sizes[1]! > sizes[0]!, result.stdout);
            const copies = [
                ...result.stdout.matchAll(/^packet-copy (\S+) (.*)$/gm),
            ];
            assert.deepEqual(
                copies.map((row) => [row[1], row[2]]),
                Array.from({ length: 2 }, () =>
                    ["typed-source", "buffer-slice", "whole-packet-set"].map(
                        (name) => [name, "true true true"],
                    ),
                ).flat(),
                result.stdout,
            );
            const costs = [
                ...result.stdout.matchAll(
                    /^packet-cost (\S+) collections (\d+) elapsed-ms (\S+)$/gm,
                ),
            ];
            const operations = [
                "numeric-constructor",
                "buffer-view-constructor",
                "typed-source-constructor",
                "buffer-slice",
                "whole-packet-set",
                "short-byte-set",
                "short-byte-stores",
            ];
            assert.deepEqual(
                costs.map((row) => row[1]),
                [
                    ...operations,
                    ...operations,
                    "status-growth",
                    "status-short",
                    "log-same-count",
                    "log-line-count",
                ],
                result.stdout,
            );
            for (const row of costs) {
                assert.ok(Number.isSafeInteger(Number(row[2])), result.stdout);
                assert.ok(
                    Number.isFinite(Number(row[3])) && Number(row[3]) >= 0,
                    result.stdout,
                );
            }
        },
    );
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
