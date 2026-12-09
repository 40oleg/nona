import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
    guiManagedSource,
    guiWrapper,
    canRunGuiProbe,
    runGuiProbe,
} from "./helpers/gui-native.js";
import { guiTextProbe } from "./helpers/gui-text-native.js";

function managedText() {
    let generation = 0,
        text = "",
        anchor = 0,
        caret = 0,
        clipboard = "",
        fail = false;
    const calls: Uint32Array[] = [];
    const context: any = {
        TextEncoder,
        TextDecoder,
        process: { execPath: "/app/demo" },
        performance: { now: () => 0 },
        __nonaIoLoop() {},
        __nonaGui(p: Uint32Array) {
            calls.push(p.slice());
            if (fail) {
                fail = false;
                return -2;
            }
            if (p[0] === 1) {
                p[1] = 0;
                p[2] = ++generation;
            }
            if (p[0] === 16) {
                p[7] = anchor;
                p[8] = caret;
                const bytes = new TextEncoder().encode(text);
                p[14] = bytes.length;
                new Uint8Array(p.buffer).set(bytes, 64);
            }
            if (p[0] === 18)
                clipboard = new TextDecoder().decode(
                    new Uint8Array(p.buffer, 64, p[14]),
                );
            return 0;
        },
    };
    runInNewContext(
        guiManagedSource +
            "\nglobalThis.api={Element,Window,state,deliverEvent};",
        context,
    );
    return {
        ...context.api,
        calls,
        copied: () => clipboard,
        snapshot(value: string, a: number, c: number) {
            text = value;
            anchor = a;
            caret = c;
        },
        fail() {
            fail = true;
        },
    };
}

test("GUI text selection is an owned consistent UTF-16 snapshot including backward and empty ranges", () => {
    const m = managedText(),
        v = new m.Element("textview"),
        w = new m.Window().setRoot(v).open();
    m.snapshot("a🐈\nЖz", 6, 1);
    const selection = v.getSelection();
    assert.deepEqual(JSON.parse(JSON.stringify(selection)), {
        start: 1,
        end: 6,
        anchor: 6,
        caret: 1,
        text: "🐈\nЖz",
    });
    m.snapshot("new", 2, 2);
    assert.equal(v.getSelection().text, "");
    assert.equal(selection.text, "🐈\nЖz");
    w.close();
    assert.throws(() => v.getSelection());
    w.dispose();
    assert.throws(() => v.getSelection());
});

test("GUI append validates before mutation, uses native text and invalidates queued edits", () => {
    const m = managedText(),
        v = new m.Element("textview", { text: "stale" }),
        w = new m.Window().setRoot(v).open();
    m.snapshot("a🐈\nЖ", 1, 4);
    const old = v.properties,
        revision = m.state(v).revision;
    for (const [text, options] of [
        ["\ud800", {}],
        ["a\0b", {}],
        ["", { trimStart: 2 }],
        ["", { trimStart: 7 }],
        ["", { trimStart: -1 }],
        ["", { trimStart: 1.5 }],
        ["", { followEnd: 1 }],
        ["x".repeat(65535), {}],
    ] as [string, any][]) {
        assert.throws(() => v.appendText(text, options));
        assert.equal(v.properties, old);
        assert.equal(m.state(v).revision, revision);
    }
    assert.equal(v.appendText("\n尾🐈", { trimStart: 3, followEnd: true }), v);
    assert.equal(v.properties.text, "\nЖ\n尾🐈");
    assert.equal(old.text, "stale");
    assert.equal(m.state(v).revision, revision + 1);
    const operation = m.calls.findLast((p: Uint32Array) => p[0] === 17)!;
    assert.equal(operation[3], 3);
    assert.equal(operation[4], 1);
    m.deliverEvent({
        session: w._session,
        code: 5,
        id: v.id,
        epoch: m.state(v).epoch,
        revision,
        text: "queued",
    });
    assert.equal(v.properties.text, "\nЖ\n尾🐈");
    const committed = v.properties;
    m.fail();
    assert.throws(() => v.appendText("failure"));
    assert.equal(v.properties, committed);
    w.dispose();
    assert.throws(() => v.appendText("disposed"));
});

test("GUI clipboard requires an open window and validates Unicode before borrowing storage", () => {
    const m = managedText(),
        w = new m.Window();
    assert.throws(() => w.writeClipboardText("closed"));
    w.open();
    const before = m.calls.length;
    for (const value of ["\udc00", "a\0b", "x".repeat(1048577), 42])
        assert.throws(() => w.writeClipboardText(value));
    assert.equal(m.calls.length, before);
    assert.equal(w.writeClipboardText("https://example.invalid/Ж/🐈\n"), w);
    const first = m.calls.at(-1)!;
    w.writeClipboardText("");
    assert.equal(first[0], 18);
    assert.equal(
        new TextDecoder().decode(new Uint8Array(first.buffer, 64, first[14])),
        "https://example.invalid/Ж/🐈\n",
    );
    w.close();
    assert.throws(() => w.writeClipboardText("closed"));
    w.dispose();
    assert.throws(() => w.writeClipboardText("disposed"));
});

test("GUI clipboard transfers whole logs and its own Unicode boundary without enlarging polling storage", () => {
    const m = managedText(),
        w = new m.Window().open();
    const log = Array.from(
        { length: 1500 },
        (_, i) => `log ${i}: Привет ${"界".repeat(90)} 🐈\n`,
    ).join("");
    assert.ok(log.length >= 142889);
    for (const text of [
        log,
        "界".repeat(1048576),
        "🐈".repeat(524288),
        "replacement Ж🐈",
        "",
    ]) {
        const count = m.calls.length;
        assert.equal(w.writeClipboardText(text), w);
        assert.equal(m.calls.length, count + 1);
        const packet = m.calls.at(-1)!;
        assert.equal(packet[0], 18);
        assert.ok(packet.length >= 160);
        const bytes = new TextEncoder().encode(text);
        assert.equal(packet[14], bytes.length);
        assert.ok(packet.byteLength >= 65 + bytes.length);
        assert.deepEqual(
            new Uint8Array(packet.buffer, 64, bytes.length),
            bytes,
        );
        assert.equal(new Uint8Array(packet.buffer)[64 + bytes.length], 0);
    }
    w.writeClipboardText("preserved 🐈");
    const count = m.calls.length;
    for (const value of [
        "界".repeat(1048577),
        "🐈".repeat(524288) + "x",
        "\ud800",
        "\udc00",
        "x".repeat(5000) + "\ud800",
        "a\0b",
        null,
        42,
    ])
        assert.throws(() => w.writeClipboardText(value));
    assert.equal(m.calls.length, count);
    assert.equal(m.copied(), "preserved 🐈");
    m.fail();
    assert.throws(() => w.writeClipboardText("native rejection"));
    assert.equal(m.copied(), "preserved 🐈");
    w.inspectSurface();
    assert.equal(m.calls.at(-1)!.byteLength, 8192);
    assert.throws(
        () => new m.Element("textview", { text: "界".repeat(65536) }),
    );
    w.dispose();
});

for (const stress of [false, true]) {
    test(
        `GUI native whole-log clipboard has independent atomic limits and owns the entire payload (GC stress ${stress})`,
        { skip: !canRunGuiProbe },
        () => {
            // Host expectations are generated separately from the compiled program.
            const log = Array.from(
                { length: 1500 },
                (_, i) => `log ${i}: Привет ${"界".repeat(90)} 🐈\n`,
            ).join("");
            const expected = [
                log,
                "replacement Ж🐈",
                "",
                "界".repeat(1048576),
                "🐈".repeat(524288),
                "界".repeat(1048574) + "🐈",
            ];
            const source = `${guiWrapper}
globalThis.__nonaIoLoop=()=>{};
const w=new Window().open();
let log='';for(let i=0;i<1500;i++)log+='log '+i+': Привет '+'界'.repeat(90)+' 🐈\\n';
if(log.length<142889)throw Error('fixture length');
w.writeClipboardText(log);globalThis.guiTextClipboardCheck(0);
if(globalThis.guiTextStat(64)!==1)throw Error('whole log must be one call');
w.inspectSurface();globalThis.guiTextClipboardCheck(0);
w.writeClipboardText('replacement Ж🐈');globalThis.guiTextClipboardCheck(1);
function rejected(action){const before=globalThis.guiTextStat(64);let failed=false;try{action();}catch(e){failed=true;}if(!failed||globalThis.guiTextStat(64)!==before)throw Error('rejection replaced provider');globalThis.guiTextClipboardCheck(1);}
for(const value of ['界'.repeat(1048577),'🐈'.repeat(524288)+'x','\\ud800','\\udc00','x'.repeat(5000)+'\\ud800','a\\0b',42,null])rejected(()=>w.writeClipboardText(value));
const p=new Uint32Array(160),raw=new Uint8Array(p.buffer);p[0]=18;p[1]=w._session.slot;p[2]=w._session.generation;
let badCase=0;function bad(code=-2){badCase++;const count=globalThis.guiTextStat(64),result=globalThis.guiNative(p);if(result!==code||globalThis.guiTextStat(64)!==count)throw Error('native packet admitted '+badCase+' result '+result);globalThis.guiTextClipboardCheck(1);}
p[14]=576;bad();p[14]=3145729;bad();p[14]=4294967295;bad();
p[14]=1;raw[64]=65;raw[65]=66;bad();
p[14]=3;raw[64]=65;raw[65]=0;raw[66]=66;raw[67]=0;bad();
for(const bytes of [[255],[128],[192,128],[226,130],[237,160,128],[244,144,128,128],[240,159,144]]){p[14]=bytes.length;raw.set(bytes,64);raw[64+bytes.length]=0;bad();}
p[14]=0;raw[64]=0;p[2]++;bad(-3);p[2]--;p[1]=32;bad(-3);p[1]=w._session.slot;
const tiny=new Uint32Array(159);tiny[0]=18;tiny[1]=p[1];tiny[2]=p[2];rejected(()=>globalThis.guiNative(tiny));
const oldSlot=p[1],oldGeneration=p[2];w.close();w.open();p[1]=oldSlot;p[2]=oldGeneration;bad(-3);
w.writeClipboardText('');globalThis.guiTextClipboardCheck(2);
w.writeClipboardText('界'.repeat(1048576));globalThis.guiTextClipboardCheck(3);
w.writeClipboardText('🐈'.repeat(524288));globalThis.guiTextClipboardCheck(4);
w.writeClipboardText('界'.repeat(1048574)+'🐈');globalThis.guiTextClipboardCheck(5);
// A legal buffer capacity cannot relax the UTF-16 ceiling in the native API.
const over=new Uint32Array(262161);over[0]=18;over[1]=w._session.slot;over[2]=w._session.generation;over[14]=1048577;const overRaw=new Uint8Array(over.buffer);overRaw.fill(65,64,1048641);overRaw[1048641]=0;
const writes=globalThis.guiTextStat(64);if(globalThis.guiNative(over)!==-2||globalThis.guiTextStat(64)!==writes)throw Error('native unit limit');globalThis.guiTextClipboardCheck(5);
// Accepted raw storage is borrowed synchronously, then reusable immediately.
p[1]=w._session.slot;p[2]=w._session.generation;const replacement=new TextEncoder().encode('replacement Ж🐈');p[14]=replacement.length;raw.set(replacement,64);raw[64+replacement.length]=0;if(globalThis.guiNative(p)!==0)throw Error('raw packet');raw.fill(88);globalThis.guiTextClipboardCheck(1);
w.writeClipboardText(log);w.inspectSurface();w.close();globalThis.guiTextClipboardCheck(0);w.dispose();
console.log('whole clipboard');`;
            const run = runGuiProbe(
                guiTextProbe(source, stress, { clipboardExpected: expected }),
            );
            assert.equal(run.error, undefined);
            assert.equal(run.status, 0, run.stderr + run.stdout);
            assert.equal(run.stdout, "whole clipboard\n");
        },
    );
    test(
        `GUI native text snapshots, incremental edits and deferred viewport (GC stress ${stress})`,
        { skip: !canRunGuiProbe },
        () => {
            const source = `${guiWrapper}
let loop;globalThis.__nonaIoLoop=p=>{loop=p;};
function drain(){for(let n=loop.poll(0);n;n=loop.poll(0))for(let i=0;i<n;i++)loop.run(i);}
function selection(start,end,anchor,caret,text){const s=v.getSelection();if(s.start!==start||s.end!==end||s.anchor!==anchor||s.caret!==caret||s.text!==text)throw Error('selection '+JSON.stringify(s));}
const v=new Element('textview',{text:'a🐈\\nЖz',editable:false}),label=new Element('text',{text:'status'}),w=new Window().setRoot(new Element('column',{},[v,label])).open();drain();
globalThis.guiTextState(5,1,0,0);selection(1,6,6,1,'🐈\\nЖz');
globalThis.guiTextState(2,2,0,0);selection(3,3,3,3,'');
globalThis.guiTextState(1,5,0,0);selection(1,6,1,6,'🐈\\nЖz');
const sets=globalThis.guiTextStat(32);let inputs=0;v.on('input',()=>{inputs++;});
globalThis.guiTextEmit();if(loop.poll(0)!==1)throw Error('queued edit');
v.appendText('尾🐈');loop.run(0);drain();selection(1,6,1,6,'🐈\\nЖz');
if(inputs||v.properties.text!=='a🐈\\nЖz尾🐈'||globalThis.guiTextStat(32)!==sets||globalThis.guiTextStat(48)!==1)throw Error('incremental append');
label.update({text:'paint'});selection(1,6,1,6,'🐈\\nЖz');
if(globalThis.guiTextStat(32)!==sets)throw Error('sibling paint replaced text');
globalThis.guiTextFlush();
v.appendText('',{trimStart:3});selection(0,3,0,3,'\\nЖz');globalThis.guiTextFlush();
v.appendText('',{trimStart:6});selection(0,0,0,0,'');globalThis.guiTextFlush();
v.update({text:'0\\n1\\n2\\n3\\n4\\n5\\n6\\n7\\n8\\n9'});
globalThis.guiTextState(12,8,43,0);v.appendText('\\n10');globalThis.guiTextFlush();
if(globalThis.guiTextStat(16)!==43)throw Error('scrolled-away append');selection(8,12,12,8,'4\\n5\\n');
v.appendText('\\n11',{trimStart:4});globalThis.guiTextFlush();
if(globalThis.guiTextStat(16)!==23)throw Error('trim viewport');selection(4,8,8,4,'4\\n5\\n');
v.appendText('\\n12',{followEnd:true});globalThis.guiTextFlush();selection(4,8,8,4,'4\\n5\\n');
if(globalThis.guiTextStat(16)!==80)throw Error('follow end');
v.update({text:'abcdefghijklmnopqrstuvwx'});globalThis.guiTextState(12,4,23,4);
v.appendText('yz');globalThis.guiTextFlush();if(globalThis.guiTextStat(16)!==23)throw Error('wrapped append viewport');
v.appendText('',{trimStart:4});globalThis.guiTextFlush();if(globalThis.guiTextStat(16)!==13)throw Error('wrapped trim viewport');
selection(0,8,8,0,'efghijkl');
v.update({text:'0\\n1\\n2\\n3\\n4\\n5\\n6\\n7\\n8\\n9'});globalThis.guiTextState(12,8,43,0);globalThis.guiTextHorizontal(12.5);
const scheduled=globalThis.guiTextStat(72);v.appendText('\\n10');v.appendText('\\n11',{trimStart:4});globalThis.guiTextFlush();
if(globalThis.guiTextStat(16)!==23||globalThis.guiTextStat(112)!==12.5||globalThis.guiTextStat(72)!==scheduled+1)throw Error('batch viewport owner');
selection(4,8,8,4,'4\\n5\\n');
v.update({text:'0\\n1\\n2\\n3\\n4\\n5\\n6\\n7\\n8\\n9'});globalThis.guiTextState(12,8,43,0);
v.appendText('\\n10',{followEnd:true});v.appendText('\\n11\\n12\\n13');globalThis.guiTextFlush();
if(globalThis.guiTextStat(16)!==80)throw Error('follow then preserve pending viewport');selection(8,12,12,8,'4\\n5\\n');
v.appendText('\\n14');v.appendText('\\n15',{followEnd:true});globalThis.guiTextFlush();
if(globalThis.guiTextStat(16)!==130)throw Error('preserve then follow pending viewport');
v.appendText('\\n16',{followEnd:true});v.appendText('\\n17',{followEnd:true});globalThis.guiTextFlush();
if(globalThis.guiTextStat(16)!==150)throw Error('follow then follow pending viewport');
v.appendText('!');const removed=globalThis.guiTextStat(80);v.update({text:'replacement'});
if(globalThis.guiTextStat(80)!==removed+1)throw Error('replacement idle ownership');
selection(0,0,0,0,'');if(globalThis.guiTextStat(16)!==0)throw Error('replacement viewport');
v.appendText('!');v.dispose();globalThis.guiTextFlush();w.dispose();
console.log('native text',inputs,globalThis.guiTextStat(56));`;
            const run = runGuiProbe(guiTextProbe(source, stress));
            assert.equal(run.error, undefined);
            assert.equal(run.status, 0, run.stderr + run.stdout);
            assert.equal(run.stdout, "native text 0 0\n");
        },
    );
    test(
        `GUI native text capacity, atomic rejection and clipboard replacement (GC stress ${stress})`,
        { skip: !canRunGuiProbe },
        () => {
            const source = `${guiWrapper}
globalThis.__nonaIoLoop=()=>{};
const v=new Element('textview',{text:'🐈界'}),w=new Window().setRoot(v).open();
globalThis.guiTextState(2,0,0,0);const before=v.properties,rev=state(v).revision;
for(const operation of [()=>v.appendText('x',{trimStart:1}),()=>v.appendText('x',{trimStart:4}),()=>v.appendText('\\ud800'),()=>v.appendText('a\\0b')]){let failed=false;try{operation();}catch(e){failed=true;}if(!failed||v.properties!==before||state(v).revision!==rev)throw Error('atomic validation');}
const p=new Uint32Array(49168);p[0]=17;p[1]=w._session.slot;p[2]=w._session.generation;p[9]=rev+1;p[10]=v.id;p[11]=state(v).epoch;
for(const trim of [1,4]){p[3]=trim;if(globalThis.guiNative(p)!==-2)throw Error('native trim rejection');}
p[3]=0;p[4]=2;if(globalThis.guiNative(p)!==-2)throw Error('native follow validation');p[4]=0;
p[14]=65535;const raw=new Uint8Array(p.buffer);raw.fill(65,64,64+65535);raw[64+65535]=0;
if(globalThis.guiNative(p)!==-2)throw Error('native capacity validation');
p[14]=196606;if(globalThis.guiNative(p)!==-2)throw Error('native payload ceiling');
p[14]=3;raw[64]=65;raw[65]=0;raw[66]=66;raw[67]=0;if(globalThis.guiNative(p)!==-2)throw Error('native NUL validation');
p[14]=1;raw[64]=255;raw[65]=0;if(globalThis.guiNative(p)!==-2)throw Error('native Unicode validation');
p[14]=0;raw[64]=0;p[9]=rev;if(globalThis.guiNative(p)!==-2)throw Error('native revision validation');
const short=new Uint32Array(160);short[0]=16;short[1]=w._session.slot;short[2]=w._session.generation;short[10]=v.id;short[11]=state(v).epoch;
short[11]++;if(globalThis.guiNative(short)>=0)throw Error('native epoch validation');
v.appendText('界'.repeat(65532));if(v.properties.text.length!==65535||v.getSelection().text!=='🐈界')throw Error('capacity/supplementary');
const sets=globalThis.guiTextStat(32);let failed=false;try{v.appendText('x');}catch(e){failed=true;}if(!failed||globalThis.guiTextStat(32)!==sets)throw Error('capacity rejection');
v.appendText('🐈',{trimStart:2});if(v.properties.text.length!==65535)throw Error('capacity after trim');
globalThis.guiTextFlush();
w.writeClipboardText('first');w.writeClipboardText('https://example.invalid/Ж/🐈\\n');
 v.getSelection();w.close();globalThis.guiTextClipboardCheck(0);
if(globalThis.guiTextStat(64)!==2)throw Error('clipboard replacement');
let closed=false;try{w.writeClipboardText('closed');}catch(e){closed=true;}if(!closed)throw Error('closed clipboard');
w.open();w.writeClipboardText('');w.dispose();console.log('native limits',globalThis.guiTextStat(64));`;
            const run = runGuiProbe(guiTextProbe(source, stress));
            assert.equal(run.error, undefined);
            assert.equal(run.status, 0, run.stderr + run.stdout);
            assert.equal(run.stdout, "native limits 3\n");
        },
    );
}

test(
    "GUI native viewport allocation failure leaves the entire append unchanged",
    { skip: !canRunGuiProbe },
    () => {
        const source = `${guiWrapper}
globalThis.__nonaIoLoop=()=>{};
const v=new Element('textview',{text:'a🐈\\nЖ'}),w=new Window().setRoot(v).open();
globalThis.guiTextState(4,1,0,0);const props=v.properties,revision=state(v).revision;
let failed=false;try{v.appendText('tail',{trimStart:1});}catch(e){failed=true;}
const s=v.getSelection();if(!failed||v.properties!==props||state(v).revision!==revision||s.anchor!==5||s.caret!==1||s.text!=='🐈\\nЖ'||globalThis.guiTextStat(40)||globalThis.guiTextStat(48)||globalThis.guiTextStat(72))throw Error('allocation rollback');
w.dispose();console.log('allocation rollback');`;
        const run = runGuiProbe(
            guiTextProbe(source, false, { failViewport: true }),
        );
        assert.equal(run.error, undefined);
        assert.equal(run.status, 0, run.stderr + run.stdout);
        assert.equal(run.stdout, "allocation rollback\n");
    },
);
