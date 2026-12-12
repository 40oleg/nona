import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
    guiManagedSource,
    guiWrapper,
    canRunGuiProbe,
    runGuiProbe,
} from "./helpers/gui-native.js";
import { guiFileChoiceProbe } from "./helpers/gui-file-choice-native.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compile } from "../src/compiler.js";

function managed() {
    let poller: any,
        generation = 0;
    const calls: Uint32Array[] = [],
        events: any[] = [];
    const context: any = {
        TextEncoder,
        TextDecoder,
        performance: { now: () => 0 },
        __nonaIoLoop(p: any) {
            poller = p;
        },
        __nonaGui(p: Uint32Array) {
            calls.push(p.slice());
            if (p[0] === 1) {
                p[1] = 0;
                p[2] = ++generation;
            }
            if ((p[0] !== 3 && p[0] !== 14) || !events.length) return 0;
            const e = events.shift();
            p[1] = 0;
            p[2] = generation;
            p[6] = e.code;
            p[15] = e.request;
            p[12] = e.error || 0;
            const bytes = new TextEncoder().encode(e.path || "");
            p[14] = bytes.length;
            new Uint8Array(p.buffer).set(bytes, 64);
            return 1;
        },
    };
    runInNewContext(guiManagedSource + "\nglobalThis.api={Window};", context);
    return {
        ...context.api,
        calls,
        events,
        get poller() {
            return poller;
        },
        drain() {
            const n = poller.poll(0);
            for (let i = 0; i < n; i++) poller.run(i);
        },
    };
}

test("GUI file filters validate before native work and encode named pattern/MIME alternatives", async () => {
    const m = managed(),
        w = new m.Window().open(),
        before = m.calls.length;
    for (const options of [
        null,
        { filters: null },
        { filters: {} },
        { filters: new Array(1) },
        { filters: [{ name: "x", patterns: new Array(1) }] },
        { filters: new Array(9).fill({ name: "x", patterns: ["*"] }) },
        { filters: [{}] },
        { filters: [{ name: "", patterns: ["*"] }] },
        { filters: [{ name: "x", patterns: [] }] },
        { filters: [{ name: "x", patterns: "*.png" }] },
        { filters: [{ name: "x", patterns: ["a\0b"] }] },
        { filters: [{ name: "x", patterns: ["a/b"] }] },
        { filters: [{ name: "x", mimeTypes: ["image"] }] },
        { filters: [{ name: "x", mimeTypes: ["*/png"] }] },
        { filters: [{ name: "x", mimeTypes: ["image/*png"] }] },
        {
            filters: [
                {
                    name: "x",
                    patterns: ["*.png"],
                    mimeTypes: new Array(8).fill("image/png"),
                },
            ],
        },
        { filters: [{ name: "x", patterns: new Array(9).fill("*") }] },
        { filters: [{ name: "猫".repeat(43), patterns: ["*"] }] },
        { initialFolder: "relative" },
    ])
        assert.throws(() => w.chooseFile(options));
    assert.equal(m.calls.length, before);
    const pending = w.chooseFile({
        title: "Media",
        initialFolder: "/tmp/猫",
        filters: [
            {
                name: "Images",
                patterns: ["*.png", "*.jpg"],
                mimeTypes: ["image/png"],
            },
            { name: "Models", patterns: ["*.gguf"] },
        ],
    });
    const packet = m.calls.at(-1)!;
    assert.equal(packet[0], 21);
    assert.equal(packet[10], 2);
    const text = (start: number, length: number) =>
        new TextDecoder()
            .decode(new Uint8Array(packet.buffer, start, length))
            .split("\0")[0];
    assert.equal(text(64, 512), "Media");
    assert.equal(text(640, 4096), "/tmp/猫");
    assert.equal(text(4800, 128), "Images");
    assert.equal(packet[(4800 + 128) / 4], 2);
    assert.equal(packet[(4800 + 132) / 4], 1);
    assert.equal(text(4800 + 144, 128), "*.png");
    assert.equal(text(4800 + 144 + 256, 128), "image/png");
    assert.equal(text(4800 + 1168, 128), "Models");
    m.events.push({ code: 28, request: packet[15], path: "/tmp/猫.png" });
    m.drain();
    assert.equal(await pending, "/tmp/猫.png");
    w.dispose();
});

for (const file of [
    "site/samples/gui-media.linux.mjs",
    "site/samples/gui-model.linux.mjs",
    "tests/fixtures/gui/file-choice.mjs",
])
    for (const gcStress of [false, true])
        test(`GUI file sample and hosted fixture compile: ${file} (GC stress ${gcStress})`, () => {
            const result = compile(readFileSync(file, "utf8"), {
                fileName: resolve(file),
                target: "linux-x64",
                gcStress,
            });
            assert.equal(
                result.ok,
                true,
                JSON.stringify(result.ok ? null : result.diagnostics),
            );
        });

test("GUI file filters accept the maximum encoded packet without truncation", async () => {
    const m = managed(),
        w = new m.Window().open();
    const name = "é".repeat(63) + "x";
    const selection = w.chooseFile({
        filters: Array.from({ length: 8 }, () => ({
            name,
            patterns: new Array(8).fill("p".repeat(127)),
        })),
    });
    const packet = m.calls.at(-1)!;
    assert.equal(packet[10], 8);
    const final = new Uint8Array(
        packet.buffer,
        4800 + 7 * 1168 + 144 + 7 * 128,
        128,
    );
    assert.equal(
        new TextDecoder().decode(final.subarray(0, 127)),
        "p".repeat(127),
    );
    assert.equal(final[127], 0);
    m.events.push({ code: 28, request: packet[15] });
    m.drain();
    assert.equal(await selection, null);
    w.dispose();
});

test("GUI file cancellation is scoped, survives extraction and rejects backend errors", async () => {
    const m = managed(),
        w = new m.Window().open();
    const file = w.chooseFile(),
        request = m.calls.at(-1)![15];
    w.cancelFolder();
    assert.equal(m.calls.at(-1)![0], 21);
    await assert.rejects(w.confirm(), /pending dialog/);
    m.events.push({ code: 20, request, path: "/wrong-kind" });
    m.drain();
    assert.equal(m.poller.total(), 2);
    m.events.push({ code: 28, request, path: "/selected" });
    assert.equal(m.poller.poll(0), 1);
    w.cancelFile();
    assert.equal(m.calls.at(-1)![0], 22);
    m.poller.run();
    assert.equal(await file, null);
    for (const error of [1, 2]) {
        const failed = w.chooseFile(),
            id = m.calls.at(-1)![15];
        const rejection = assert.rejects(failed, /file selection failed/);
        m.events.push({ code: 28, request: id, error });
        m.drain();
        await rejection;
    }
    const folder = w.chooseFolder(),
        id = m.calls.at(-1)![15];
    w.cancelFile();
    assert.equal(m.calls.at(-1)![0], 8);
    m.events.push({ code: 20, request: id, path: "/folder" });
    m.drain();
    assert.equal(await folder, "/folder");
    w.dispose();
    assert.equal(m.poller.total(), 0);
});

test("GUI file close, disposal and late completions never reach a reopened session", async () => {
    const m = managed(),
        w = new m.Window().open();
    const first = w.chooseFile(),
        old = m.calls.at(-1)![15];
    w.close();
    w.open();
    const second = w.chooseFile(),
        current = m.calls.at(-1)![15];
    m.events.push({ code: 28, request: old, path: "/stale" });
    m.drain();
    assert.equal(await first, null);
    assert.equal(m.poller.total(), 2);
    m.events.push({ code: 28, request: current, path: "/fresh" });
    m.drain();
    assert.equal(await second, "/fresh");
    const last = w.chooseFile(),
        id = m.calls.at(-1)![15];
    w.dispose();
    assert.equal(m.poller.active(), 1);
    m.events.push({ code: 28, request: id, path: "/disposed" });
    m.drain();
    assert.equal(await last, null);
    m.events.push({ code: 28, request: id, path: "/duplicate" });
    m.drain();
    assert.equal(m.poller.total(), 0);
});

for (const stress of [false, true])
    test(
        `GUI native file lifecycle and bounded filters (GC stress ${stress})`,
        { skip: !canRunGuiProbe },
        () => {
            const result = runGuiProbe(
                guiFileChoiceProbe(
                    guiWrapper +
                        `
let loop;globalThis.__nonaIoLoop=p=>{loop=p;};
const complete=globalThis.guiFileComplete,stat=globalThis.guiFileStat;
const button=new Element('button',{text:'Choose'}),w=new Window().setRoot(button).open();
function drain(){for(let n=0;n<64;n++){const count=loop.poll(0);if(!count)break;for(let i=0;i<count;i++)loop.run(i);}}
async function run(){
drain();button.focus();const focused=guiConfirmStat(40);
let p=w.chooseFile({initialFolder:'/tmp',filters:[{name:'Images 猫',patterns:['*.png'],mimeTypes:['image/png']},{name:'Models',patterns:['*.gguf']}]});
const raw=filePacket.slice();let rejected=0;
filePacket[10]=9;if(guiNative(filePacket)<0)rejected++;
filePacket.set(raw);filePacket[(4800+128)/4]=9;if(guiNative(filePacket)<0)rejected++;
filePacket.set(raw);new Uint8Array(filePacket.buffer)[4800+127]=1;if(guiNative(filePacket)<0)rejected++;
filePacket.set(raw);new Uint8Array(filePacket.buffer)[4800+144]=47;if(guiNative(filePacket)<0)rejected++;
filePacket.set(raw);if(guiNative(new Uint32Array(filePacket.buffer,0,1200))<0)rejected++;
filePacket.set(raw);new Uint8Array(filePacket.buffer)[4800+144+128]=42;if(guiNative(filePacket)<0)rejected++;
filePacket.set(raw);filePacket[15]=0;if(guiNative(filePacket)<0)rejected++;
filePacket.set(raw);new Uint8Array(filePacket.buffer)[640]=120;if(guiNative(filePacket)<0)rejected++;
filePacket.set(raw);new Uint8Array(filePacket.buffer)[4800+144]=255;if(guiNative(filePacket)<0)rejected++;
console.log('bounds',rejected,stat(0),stat(16),stat(24),stat(40));
filePacket.fill(255);
console.log('strings',stat(48)===3597);console.log('retained',stat(56)===0);complete(1,1);complete(1,1);drain();console.log('file',await p);
console.log('focus',guiConfirmStat(40)===focused,'model freed',stat(56)===1,'packet freed',stat(64)===1);
p=w.chooseFile();w.cancelFolder();complete(2,1);drain();console.log('kind',await p);
p=w.chooseFile();complete(3,1);loop.poll(0);w.cancelFile();for(let i=0;i<8;i++)loop.run(i);console.log('extracted cancel',await p);
for(let status=0;status<7;status++){p=w.chooseFile();const id=nextChooser-1;complete(id,status);drain();try{console.log('result',status,await p);}catch(e){console.log('error',status,e.message.includes('file selection failed'));}}
p=w.chooseFile();const old=nextChooser-1;w.close();w.open();const newer=w.chooseFile();const current=nextChooser-1;
complete(old,1);drain();console.log('old',await p,'new retained',loop.total()===2);complete(current,1);drain();console.log('new',await newer);
p=w.chooseFile();const last=nextChooser-1;w.dispose();console.log('disposed retained',loop.total()===1);complete(last,1);drain();console.log('disposed',await p,'released',loop.total()===0);
const choice=new Element('button',{text:'Choose again'}),other=new Element('button',{text:'Other'}),extra=new Element('button',{text:'Extra'});
const tree=new Element('column',{},[choice,other,extra]),owner=new Window().setRoot(tree).open();
drain();choice.focus();const initial=guiConfirmStat(40);
p=owner.chooseFile();const request=nextChooser-1;tree.setChildren([choice,other]);
const unchanged=guiConfirmStat(40)===initial;tree.setChildren([other]);
console.log('detached modal invoker',unchanged,guiConfirmStat(40)===0);
complete(request,0);drain();await p;owner.dispose();
}
run();
`,
                    stress,
                ),
            );
            assert.equal(result.status, 0, result.stderr + result.stdout);
            assert.equal(
                result.stdout,
                "bounds 9 1 1 2 1\nstrings true\nretained true\nfile /tmp/日本語\nfocus true model freed true packet freed true\nkind /tmp/日本語\nextracted cancel null\nresult 0 null\nresult 1 /tmp/日本語\nerror 2 true\nerror 3 true\nerror 4 true\nerror 5 true\nerror 6 true\nold null new retained true\nnew /tmp/日本語\ndisposed retained true\ndisposed null released true\ndetached modal invoker true true\n",
            );
        },
    );
