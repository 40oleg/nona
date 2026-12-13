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
    guiProbeFont,
    canRunGuiProbe,
    runGuiProbe,
} from "./helpers/gui-native.js";
import { guiControlProbe } from "./helpers/gui-controls-native.js";
import { fullDesktopSource } from "./helpers/gui-full-render.js";
import { coldDesktopSource } from "./helpers/gui-cold-desktop.js";
import { guiThroughput } from "./helpers/gui-throughput.js";
import { linkHost } from "./helpers/program.js";
import {
    countGuiAllocations,
    guiAllocationCounter,
} from "./helpers/gui-allocation-counter.js";
import { RuntimeBuilder, slot, failIf } from "../src/runtime/abi.js";
import { prependFunctionBuiltin } from "../src/runtime/function-builtin.js";
import { HeapLayout as H } from "../src/runtime/heap-layout.js";

// Reuse the full source/render fixture for opaque inputs, never for timings.
// Pin the hosted executable directory's width so the genuine asset strings
// retain stable packet shapes on every host, including scrollbar overlays.
const packetApp = guiThroughput(
    "/home/runner/work/nona/nona/work/gui-probe-source/probe",
);
const initialPacket = packetApp.packet;
const history = Array.from(
    { length: 28 },
    (_, i) => "service stdout " + i,
).join("\n");
packetApp.data(Buffer.from(history + "\n"));
const desktopPackets = [initialPacket, packetApp.packet];
const packetInputs = desktopPackets.map((p) => new Uint8Array(p.buffer));

function desktopPacketSource(legacyCopy = false, allocationProbe = false) {
    // One compiled process observes both sizes and all six retained updates.
    // Binary fixture reads and correctness receipts are outside the intervals.
    // The retained scene has the sample's fixed-height status and 28-line log;
    // the full application's setup/cold callbacks/desktop checks stay separate.
    let wrapper = guiWrapper;
    if (legacyCopy) {
        // The counterfactual must also bypass direct string packing, which
        // otherwise avoids the encoded-byte branch being replaced below.
        const fused = /packSceneLines &&\s*record.packed &&/g;
        assert.equal([...wrapper.matchAll(fused)].length, 1);
        wrapper = wrapper.replace(fused, "false && record.packed &&");
        // Exact pre-5ee576f6 operations, in the same retained branch. Keep the
        // candidate, scans, Unicode offsets, fallback and publication unchanged.
        const copies =
            /copySceneBytes\(\s*previous.buffer,\s*packet.buffer,\s*previous.byteOffset,\s*previous.byteLength,\s*0,?\s*\);\s*copySceneBytes\(\s*encoded.buffer,\s*packet.buffer,\s*encoded.byteOffset,\s*encoded.length,\s*record.start,?\s*\);/g;
        assert.equal([...wrapper.matchAll(copies)].length, 1);
        wrapper = wrapper.replace(
            copies,
            "packet.set(previous); raw.set(encoded, record.start);",
        );
    }
    return `import {readFileSync} from 'node:fs';
import {Buffer} from 'node:buffer';
${wrapper}
globalThis.__nonaIoLoop=()=>{};
const stat=globalThis.guiControlStat;
let sink;
function measure(name,fn){const n=stat(96),at=performance.now();fn();const elapsed=performance.now()-at,delta=stat(96)-n;console.log('packet-cost',name,'${allocationProbe ? "counter-delta" : "collections"}',delta,'elapsed-ms',elapsed);}
${allocationProbe ? "measure('counter-overhead',()=>{});" : ""}
function hex(view){return Buffer.from(view.buffer,view.byteOffset,view.byteLength).toString('hex');}
function checkCopy(name,copy,previous){console.log('packet-copy',name,copy.byteLength===previous.byteLength,copy.buffer!==previous.buffer,hex(copy));}
function inspectPacket(index){
 const input=readFileSync(process.execPath+'.input-'+index),previous=new Uint32Array(input.buffer,input.byteOffset,input.byteLength/4),copy=new Uint32Array(previous.length),raw=new Uint8Array(copy.buffer),short=new TextEncoder().encode('Actions: 12 · gateway');
 console.log('packet-bytes',previous.byteLength);
 measure('numeric-constructor',()=>{sink=new Uint32Array(previous.length);});
 checkCopy('numeric',sink,previous);
 measure('buffer-view-constructor',()=>{sink=new Uint32Array(previous.buffer,previous.byteOffset,previous.length);});
 console.log('packet-view',sink.buffer===previous.buffer,hex(sink));
 measure('typed-source-constructor',()=>{sink=new Uint32Array(previous);});
 checkCopy('typed-source',sink,previous);
 // Default-species slice alone, excluding the result view constructor.
 // Production does not adopt species-sensitive slicing.
 measure('buffer-slice',()=>{sink=previous.buffer.slice(previous.byteOffset,previous.byteOffset+previous.byteLength);});
 checkCopy('buffer-slice',new Uint32Array(sink),previous);
 measure('whole-packet-set',()=>{copy.set(previous);});
 checkCopy('whole-packet-set',copy,previous);
 measure('short-byte-set',()=>{raw.set(short,640);});
 console.log('packet-short','set',hex(raw));
 raw.fill(0,640,640+short.length);
 measure('short-byte-stores',()=>{for(let i=0;i<short.length;i++)raw[640+i]=short[i];});
 console.log('packet-short','stores',hex(raw));
 console.log('packet-original',hex(previous));
}
inspectPacket(0);inspectPacket(1);
const text=(value,height)=>new Element('text',{text:value,height,color:'#203047',fontFamily:'Abel',font:${JSON.stringify(allocationProbe ? guiProbeFont : "gui-assets/Abel-Regular.ttf")},fontSize:20,lineHeight:26});
const status=text('Actions: 0',28),logText=text(${JSON.stringify(history)},780);
const root=new Element('column',{width:'fill'},[status,new Element('column',{height:160,width:'fill',scroll:true,clip:true,padding:8},[logText])]);
const window=new Window({width:760,height:650});window.setRoot(root).open();
function update(name,element,value){
 const previous=window._scenePacket,commands=previous[10];
 measure(name,()=>element.update({text:value}));
 console.log('packet-update',name,element.properties.text===value,window._scenePacket!==previous,window._scenePacket[12]===1,window._scenePacket[10]-commands,hex(window._scenePacket));
}
update('status-growth',status,'Actions: 9 · gateway');
update('status-short',status,'Actions: 10 · gateway');
update('log-same-count',logText,${JSON.stringify(history + " 🐈")});
update('log-matched',logText,${JSON.stringify(Array.from({ length: 28 }, (_, i) => "service stdout " + (385 + i)).join("\n"))});
update('log-shifted',logText,${JSON.stringify(
        Array.from({ length: 28 }, (_, i) => "service stdout " + (385 + i))
            .join("\n")
            .replace("386\nservice", "386x\nservic"),
    )});
update('log-line-count',logText,${JSON.stringify(history + "\nlast")});
window.dispose();`;
}

test("GUI desktop packet fixture retains real initial and 28-line scene contents", () => {
    assert.deepEqual(
        desktopPackets.map((p) => p[13]),
        [9596, 13644],
    );
    assert.deepEqual(
        desktopPackets.map((p) => p.byteLength),
        [9956, 14472],
    );
    assert.deepEqual(
        desktopPackets.map((p) => p[10]),
        [65, 92],
    );
    assert.notEqual(desktopPackets[0]!.buffer, desktopPackets[1]!.buffer);
    assert.equal(packetApp.sample.lines, 28);
    assert.deepEqual(
        packetApp.textCommands().map((c) => c.text),
        [
            "Nona native service console",
            "Actions: 0",
            "Services: gateway / scheduler / backup",
            ...history.split("\n"),
        ],
    );
});

function assertPacketResult(stdout: string, allocationProbe = false) {
    const hexPackets = packetInputs.map((p) => Buffer.from(p).toString("hex"));
    const sizes = [...stdout.matchAll(/^packet-bytes (\d+)$/gm)].map((row) =>
        Number(row[1]),
    );
    assert.deepEqual(
        sizes,
        desktopPackets.map((p) => p.byteLength),
        stdout,
    );
    const copies = [...stdout.matchAll(/^packet-copy (\S+) (.*)$/gm)];
    assert.deepEqual(
        copies.map((row) => [row[1], row[2]]),
        desktopPackets.flatMap((packet) => [
            ["numeric", "true true " + "00".repeat(packet.byteLength)],
            ...["typed-source", "buffer-slice", "whole-packet-set"].map(
                (name) => [
                    name,
                    "true true " + Buffer.from(packet.buffer).toString("hex"),
                ],
            ),
        ]),
        stdout,
    );
    assert.deepEqual(
        [...stdout.matchAll(/^packet-view (.*)$/gm)].map((r) => r[1]),
        hexPackets.map((s) => "true " + s),
    );
    assert.deepEqual(
        [...stdout.matchAll(/^packet-original (.*)$/gm)].map((r) => r[1]),
        hexPackets,
        "all operations must preserve every byte of the input",
    );
    assert.deepEqual(
        [...stdout.matchAll(/^packet-short (\S+) (.*)$/gm)].map((r) => [
            r[1],
            r[2],
        ]),
        packetInputs.flatMap((p) => {
            const expected = Buffer.from(p);
            expected.set(
                new TextEncoder().encode("Actions: 12 · gateway"),
                640,
            );
            return ["set", "stores"].map((name) => [
                name,
                expected.toString("hex"),
            ]);
        }),
    );
    const updates = [
        ...stdout.matchAll(
            /^packet-update (\S+) (true true true) (\d+) (\S+)$/gm,
        ),
    ];
    assert.deepEqual(
        updates.map((r) => [r[1], Number(r[3])]),
        [
            ["status-growth", 0],
            ["status-short", 0],
            ["log-same-count", 0],
            ["log-matched", 0],
            ["log-shifted", 0],
            ["log-line-count", 1],
        ],
        "retained updates must commit independent packets with correct record growth",
    );
    for (const [i, row] of updates.entries()) {
        const packet = Buffer.from(row[4]!, "hex"),
            texts: string[] = [];
        for (let n = 0; n < packet.readUInt32LE(40); n++) {
            const at = 640 + n * 128;
            if (packet.readUInt32LE(at) !== 6) continue;
            const offset = packet.readUInt32LE(at + 4);
            texts.push(
                packet
                    .subarray(offset, packet.indexOf(0, offset))
                    .toString("utf8"),
            );
        }
        const status =
            i === 0 ? "Actions: 9 · gateway" : "Actions: 10 · gateway";
        const matched = Array.from(
            { length: 28 },
            (_, n) => "service stdout " + (385 + n),
        ).join("\n");
        const log =
            i === 2
                ? history + " 🐈"
                : i === 3
                  ? matched
                  : i === 4
                    ? matched.replace("386\nservice", "386x\nservic")
                    : i === 5
                      ? history + "\nlast"
                      : history;
        assert.deepEqual(texts, [status, ...log.split("\n")], row[1]!);
    }
    const costs = [
        ...stdout.matchAll(
            /^packet-cost (\S+) (collections|counter-delta) (\d+) elapsed-ms (\S+)$/gm,
        ),
    ];
    assert.equal(
        costs.length,
        stdout.split("\n").filter((line) => line.startsWith("packet-cost "))
            .length,
        "reject malformed or unexpected counter receipts",
    );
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
            ...(allocationProbe ? ["counter-overhead"] : []),
            ...operations,
            ...operations,
            "status-growth",
            "status-short",
            "log-same-count",
            "log-matched",
            "log-shifted",
            "log-line-count",
        ],
        stdout,
    );
    for (const row of costs) {
        assert.equal(row[2], allocationProbe ? "counter-delta" : "collections");
        assert.ok(Number.isSafeInteger(Number(row[3])), stdout);
        assert.ok(
            Number.isFinite(Number(row[4])) && Number(row[4]) >= 0,
            stdout,
        );
    }
    return costs.map((row) => ({ name: row[1]!, count: Number(row[3]) }));
}

function packetFixtureStdout(source: string, execPath: string) {
    const output: string[] = [];
    runInNewContext(source.replace(/^import .*;\r?\n/gm, ""), {
        Buffer,
        TextEncoder,
        TextDecoder,
        process: { execPath },
        performance: { now: () => 0 },
        console: { log: (...args: unknown[]) => output.push(args.join(" ")) },
        readFileSync(path: string) {
            const index = Number(path.match(/\.input-(\d+)$/)![1]);
            return Buffer.from(packetInputs[index]!);
        },
        guiControlStat: () => 0,
        guiNative(packet: Uint32Array) {
            if (packet[0] === 1) {
                packet[1] = 0;
                packet[2] = 1;
            }
            return 0;
        },
    });
    return output.join("\n");
}

function assertUpdateFonts(stdout: string, expected: string) {
    const updates = [...stdout.matchAll(/^packet-update .* (\S+)$/gm)];
    assert.equal(updates.length, 6);
    for (const row of updates) {
        const packet = Buffer.from(row[1]!, "hex");
        let texts = 0;
        for (let n = 0; n < packet.readUInt32LE(40); n++) {
            const at = 640 + n * 128;
            if (packet.readUInt32LE(at) !== 6) continue;
            const offset = packet.readUInt32LE(at + 124);
            assert.ok(offset > 0);
            assert.equal(
                packet.subarray(offset, packet.indexOf(0, offset)).toString(),
                expected,
            );
            texts++;
        }
        assert.ok(texts >= 29);
    }
}

test("GUI desktop packet cost source preserves complete bytes and retained updates", () => {
    // Semantics only: the clock and collection counter are constant. Hosted
    // execution of this same source provides the Nona measurements in each GC mode.
    const stdout = packetFixtureStdout(desktopPacketSource(), "/fixture/probe");
    assertPacketResult(stdout);
    assertUpdateFonts(stdout, "/fixture/gui-assets/Abel-Regular.ttf");
    for (const invalid of [
        stdout.replace("collections 0 elapsed-ms", "collections -1 elapsed-ms"),
        stdout.replace("elapsed-ms 0", "elapsed-ms NaN"),
        stdout + "\npacket-cost unexpected collections 0 elapsed-ms 0",
    ])
        assert.throws(() => assertPacketResult(invalid), assert.AssertionError);
});

test("GUI ordinary packet allocation receipts preserve all bytes across POSIX executable directories", () => {
    let previous: string[] | undefined;
    for (const legacyCopy of [false, true]) {
        for (const suffix of ["AAAAAA", "BBBBBB"]) {
            const stdout = packetFixtureStdout(
                desktopPacketSource(legacyCopy, true),
                "/home/runner/work/nona/nona/work/gui-probe-" +
                    suffix +
                    "/probe",
            );
            assertPacketResult(stdout, true);
            const receipts = stdout
                .split("\n")
                .filter((line) => line.startsWith("packet-update "));
            if (previous) assert.deepEqual(receipts, previous);
            else previous = receipts;
            assert.deepEqual(
                receipts.map(
                    (line) =>
                        Buffer.from(line.split(" ").at(-1)!, "hex").length,
                ),
                [6600, 6600, 6732, 6732, 6732, 6860].map(
                    (bytes) => bytes + 4 * 128,
                ),
            );
            assertUpdateFonts(
                stdout,
                "/home/runner/work/nona/nona/work/gui-probe-FIXED0/gui-assets/Abel-Regular.ttf",
            );
        }
    }
});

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

test(
    "GUI captured resize bounds ordinary compiled allocation work through publication",
    {
        skip: !canRunGuiProbe,
    },
    (t) => {
        const sample = readFileSync(
                "site/samples/gui.linux.mjs",
                "utf8",
            ).replace(/^import .*;\r?\n/gm, ""),
            setup = sample.slice(0, sample.indexOf("// A real child")),
            stdout = sample.slice(
                sample.indexOf("const logDecoder"),
                sample.indexOf("const timer"),
            );
        const source = `import {StringDecoder} from 'node:string_decoder';
import {Buffer} from 'node:buffer';
${guiWrapper}
globalThis.__nonaIoLoop=()=>{};
const callbacks={},child={stdout:{on(name,callback){callbacks[name]=callback;}},on(){},kill(){}};
${setup}
${stdout}
let first=0;
for(const end of [23,68,118,153,181,214,247,280,306,340,369,393,420,454,480,506,554,579]) {
 let chunk='';for(let i=first;i<end;i++)chunk+='service stdout '+i+'\\n';
 callbacks.data(Buffer.from(chunk));
 if([23,118,153].includes(end))activate();
 if([280,340,420,480].includes(end))deliverEvent({session:window._session,code:5,id:input.id,epoch:state(input).epoch,revision:state(input).revision,text:[280,420].includes(end)?'gateway🐈':'gateway🐈x',value:0,modifiers:0,x:0,y:0});
 if(end===506)scrollLog();first=end;
}
window._scaleFactor=2;
const stat=globalThis.guiControlStat,old=window._scenePacket;
const n=stat(96);window._width=820;window._height=700;window._render(true);
const cost=stat(96)-n,packet=window._scenePacket;
console.log('resize-cost',cost,root.bounds.width,root.bounds.height,log.bounds.width,input.properties.text,log.properties.scrollY,lines,packet!==old,state(logText).bounds===window._scene.textRecords.get(logText).bounds);
function decoded(p) {
 const raw=new Uint8Array(p.buffer),view=new DataView(p.buffer),records=[];
 const string=at=>{const offset=view.getUint32(at,true);return offset?new TextDecoder().decode(raw.subarray(offset,raw.indexOf(0,offset))):'';};
 for(let i=0;i<p[10];i++) {
  const at=640+i*128,record=[view.getUint32(at,true)];
  for(let j=0;j<14;j++)record.push(view.getFloat64(at+8+j*8,true));
  record.push(string(at+4),string(at+120),string(at+124));records.push(record);
 }
 return JSON.stringify(records);
}
window._render();
console.log('resize-parity',decoded(packet)===decoded(window._scenePacket));
window.dispose();`;
        const program = guiControlProbe(source, false, { fixedClock: true }),
            counter = program.fragments
                .find((f) => f.name === "gui.controlStat.code")!
                .fixups.find((f) => f.target === "rt.gcEpoch")!;
        // The exact same ordinary executable also verifies that no collection
        // occurred in this interval, making the live-block delta an allocation count.
        for (const target of ["rt.blocks", "rt.gcEpoch"]) {
            counter.target = target;
            const result = runGuiProbe(program);
            assert.equal(result.error, undefined, result.stdout);
            assert.equal(result.status, 0, result.stderr + result.stdout);
            const match = result.stdout.match(
                /^resize-cost (\d+) 820 700 788 gateway🐈x 104 579 true true$/m,
            );
            assert.ok(match, result.stdout);
            assert.match(result.stdout, /^resize-parity true$/m);
            const count = Number(match[1]);
            t.diagnostic(target + ": " + count);
            if (target === "rt.blocks")
                assert.ok(
                    count < 200,
                    "complete captured resize allocation work: " + count,
                );
            else assert.equal(count, 0, "ordinary interval must not collect");
        }
    },
);

test(
    "GUI desktop packet copies bound ordinary allocated blocks against the old path",
    { skip: !canRunGuiProbe },
    (t) => {
        const allocations: Map<string, number>[] = [];
        let packetReceipts: string[] | undefined;
        for (const legacyCopy of [false, true]) {
            const program = guiControlProbe(
                    desktopPacketSource(legacyCopy, true),
                    false,
                    { fixedClock: true },
                ),
                counter = program.fragments
                    .find((f) => f.name === "gui.controlStat.code")!
                    .fixups.find((f) => f.target === "rt.gcEpoch")!;
            let blocks: ReturnType<typeof assertPacketResult> = [];
            // Like the captured resize probe: retarget just the counter in the
            // identical ordinary executable. Never interpret a stressed live
            // block delta as allocations; sweep resets blocks to survivors.
            for (const target of ["rt.blocks", "rt.gcEpoch"]) {
                counter.target = target;
                const result = runGuiProbe(program, packetInputs);
                assert.equal(result.error, undefined, result.stdout);
                assert.equal(result.status, 0, result.stderr + result.stdout);
                const rows = assertPacketResult(result.stdout, true);
                const receipts = result.stdout
                    .split("\n")
                    .filter((line) => line.startsWith("packet-update "));
                if (packetReceipts) assert.deepEqual(receipts, packetReceipts);
                else packetReceipts = receipts;
                t.diagnostic(
                    JSON.stringify({ legacyCopy, counter: target, rows }),
                );
                if (target === "rt.blocks") blocks = rows;
                else
                    assert.ok(
                        rows.every((r) => r.count === 0),
                        "every matched ordinary interval must be collection-free",
                    );
            }
            const counts = new Map(blocks.map((r) => [r.name, r.count]));
            assert.equal(counts.get("counter-overhead"), 0);
            allocations.push(counts);
        }
        for (const [name, limit] of [
            ["log-matched", 40],
            ["log-shifted", 40],
            ["log-line-count", 175],
        ] as const) {
            const bound = (counts: Map<string, number>) =>
                assert.ok(
                    counts.get(name)! < limit,
                    name +
                        " allocated blocks per complete update: " +
                        counts.get(name),
                );
            bound(allocations[0]!);
            // Each bound rejects the same operation with the optimization
            // disabled, including discarded reuse plus mismatch relocation.
            assert.throws(() => bound(allocations[1]!), assert.AssertionError);
            assert.ok(allocations[0]!.get(name)! < allocations[1]!.get(name)!);
        }
    },
);

for (const gcStress of [false, true]) {
    test(`GUI desktop packet cost source compiles without execution (GC ${gcStress})`, () => {
        // Compile/link the very same composition used for native measurements.
        // No local executable, timing substitute or second measurement matrix.
        const program = guiControlProbe(desktopPacketSource(), gcStress);
        assert.ok(
            program.fragments
                .find((f) => f.name === "gui.test.guiCopySceneBytes")!
                .fixups.some((f) => f.target === "rt.arrayBufferCopy.fn.code"),
            "the flattened fixture must attach the production byte-copy primitive on both hosts",
        );
        assert.ok(
            program.fragments
                .find((f) => f.name === "gui.controlStat.code")!
                .fixups.some((f) => f.target === "rt.gcEpoch"),
            "the hosted forced-GC observation must remain the epoch counter",
        );
        assert.ok(
            program.fragments.some((f) => f.name === "rt.hexEncode.code"),
            "full-byte receipts need the native encoder, avoiding managed per-byte GC work",
        );
        assert.ok(linkHost(program).byteLength > 0);
    });
    test(`GUI cold desktop probe sources compile without execution (GC ${gcStress})`, () => {
        for (const source of [
            coldDesktopSource(24),
            coldDesktopSource(24, true),
            coldDesktopSource(28),
        ]) {
            const result = compile(source, {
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
            for (const first of [19, 24, 28]) {
                const costs: Record<string, number> = {};
                for (const baseline of first === 28 ? [false] : [false, true]) {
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
                if (gcStress && first !== 28)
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
            const result = runGuiProbe(
                guiControlProbe(desktopPacketSource(), gcStress),
                packetInputs,
            );
            assert.equal(result.error, undefined, result.stdout);
            assert.equal(result.status, 0, result.stderr + result.stdout);
            t.diagnostic(
                result.stdout
                    .split("\n")
                    .filter((s) => /^(packet-cost|packet-bytes) /.test(s))
                    .join("\n"),
            );
            // Epochs remain an independent hosted observation in both modes;
            // forced safepoints are not allocated blocks or byte-copy work.
            assertPacketResult(result.stdout);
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

test(
    "GUI test allocation counter counts raw fallback, recycled and large blocks across collection",
    { skip: !canRunGuiProbe },
    () => {
        const program = guiControlProbe(
            `
const epoch=globalThis.guiControlStat(96);
console.log('allocations',globalThis.guiAllocationCalibration(),globalThis.guiControlStat(96)-epoch);
`,
            false,
        );
        const b = new RuntimeBuilder();
        b.bundle = program;
        prependFunctionBuiltin(
            b,
            "gui.test.calibrateAllocations",
            "guiAllocationCalibration",
            0,
            "rt.globalObject",
        );
        b.fn("gui.test.calibrateAllocations.code", 72, (a) => {
            a.store(slot(40), "rcx");
            a.load("rax", { rip: guiAllocationCounter });
            a.store(slot(48), "rax");
            // Exercise zeroed small, raw slow, large, then recycled raw paths.
            for (const [allocator, bytes] of [
                ["rt.alloc", 32],
                ["rt.allocRaw", 128],
                ["rt.allocRaw", 65536],
            ] as const) {
                a.mov("rcx", bytes);
                a.call(allocator);
            }
            a.call("rt.collect");
            a.load("rax", { rip: "rt.blocks" });
            a.store(slot(56), "rax");
            a.mov("rcx", 128);
            a.call("rt.allocRaw");
            // Put this exact cell on its free list, guaranteeing that the next
            // raw call takes the fast recycled path rather than its fallback.
            a.mov("rcx", "rax");
            a.sub("rcx", H.size);
            a.mov("rdx", (128 + H.size + 15) & ~15);
            a.call("rt.freeCell");
            a.mov("rcx", 128);
            a.call("rt.allocRaw");
            // Live accounting still belongs to the collector/allocator.
            a.load("rax", { rip: "rt.blocks" });
            a.subMemory("rax", slot(56));
            a.cmp("rax", 1);
            failIf(a, "ne");
            a.load("rax", { rip: guiAllocationCounter });
            a.subMemory("rax", slot(48));
            a.cvtsi2sd("xmm0", "rax");
            a.load("rcx", slot(40));
            a.mov("rax", 3);
            a.store({ base: "rcx" }, "rax");
            a.storesd({ base: "rcx", disp: 8 }, "xmm0");
        });
        countGuiAllocations(program);
        const result = runGuiProbe(program);
        assert.equal(result.error, undefined);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        assert.equal(result.stdout, "allocations 5 1\n");
    },
);

test(
    "GUI complete cold open and live page switches preserve ordinary compiled records and allocation bounds",
    { skip: !canRunGuiProbe },
    (t) => {
        const program = guiControlProbe(fullDesktopSource(), false, {
                fixedClock: true,
            }),
            counter = program.fragments
                .find((f) => f.name === "gui.controlStat.code")!
                .fixups.find((f) => f.target === "rt.gcEpoch")!;
        countGuiAllocations(program);
        let receipts: string[] | undefined;
        for (const target of [guiAllocationCounter, "rt.gcEpoch"]) {
            counter.target = target;
            const result = runGuiProbe(program);
            assert.equal(result.error, undefined, result.stdout);
            assert.equal(result.status, 0, result.stderr + result.stdout);
            const resultLine = result.stdout
                .split("\n")
                .find((line) => line.startsWith("full-result "));
            assert.match(
                resultLine ?? "",
                /^full-result 685 28 gateway🐈x 0 820 788$/m,
                resultLine ??
                    result.stderr +
                        result.stdout
                            .split("\n")
                            .filter((line) => !line.startsWith("full-receipt "))
                            .join("\n"),
            );
            const next = result.stdout
                .split("\n")
                .filter((s) => s.startsWith("full-receipt "));
            assert.equal(next.length, 10);
            if (receipts) assert.deepEqual(next, receipts);
            else receipts = next;
            const costs = [
                ...result.stdout.matchAll(/^full-cost (\S+) (\d+)$/gm),
            ].map((r) => [r[1]!, Number(r[2])] as const);
            t.diagnostic(JSON.stringify({ target, costs }));
            assert.equal(costs.length, 11);
            if (target === "rt.gcEpoch")
                for (const [, n] of costs)
                    assert.equal(n, 0, "ordinary measured interval collected");
            else {
                const bounds: Record<string, number> = {
                    open: 4000,
                    initial: 1,
                    resize: 200,
                    // Actual 683-line f21 baseline: 922 and 1202. Include the
                    // complete first visits, proof/copies and publication.
                    settings: 620,
                    services: 650,
                    "equal-children": 900,
                    invalidation: 1200,
                    "changed-settings": 850,
                    "changed-services": 1000,
                    status: 200,
                    stdout: 1300,
                };
                for (const [name, n] of costs)
                    assert.ok(
                        n < bounds[name]!,
                        "bounded complete allocation work: " + name + " " + n,
                    );
            }
        }
    },
);
