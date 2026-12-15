import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
    guiManagedSource,
    guiWrapper,
    guiProbe,
    runGuiProbe,
    canRunGuiProbe,
    guiPangoForegroundAlphaStat,
} from "./helpers/gui-native.js";
import {
    fontWorkCalls,
    guiRenderProgram,
    instrumentFontWork,
    runGuiRenderWork,
} from "./helpers/gui-render-native.js";

function managed(dynamic = false) {
    const calls: Uint32Array[] = [];
    let fail = false;
    const context: any = {
        TextEncoder,
        TextDecoder,
        process: { execPath: "/app/bin/demo" },
        performance: { now: () => 0 },
        __nonaIoLoop() {},
        __nonaGui(packet: Uint32Array) {
            calls.push(packet.slice());
            if (fail) {
                fail = false;
                return -6;
            }
            if (packet[0] === 1) {
                packet[1] = 0;
                packet[2] = 1;
            }
            if (packet[0] === 27) {
                const out = new Float64Array(packet.buffer, 64, 10);
                if (dynamic) {
                    const raw = new Uint8Array(packet.buffer),
                        start = packet[161]!;
                    const text = new TextDecoder().decode(
                        raw.subarray(start, raw.indexOf(0, start)),
                    );
                    const p = new Float64Array(packet.buffer, 648, 14),
                        width = p[2]!,
                        wrap = (p[11]! & 6) !== 0;
                    const count = text
                        .split(/\r\n|[\n\r\u2028\u2029]/)
                        .reduce(
                            (n, line) =>
                                n +
                                (wrap && width > 0
                                    ? Math.max(
                                          1,
                                          Math.ceil((line.length * 8) / width),
                                      )
                                    : 1),
                            0,
                        );
                    out.set([
                        0,
                        0,
                        Math.max(0, width),
                        count * p[5]!,
                        0,
                        0,
                        0,
                        0,
                        15,
                        count,
                    ]);
                } else out.set([0, 0, 32, 19.2, 1, 3, 30, 14, 15, 1]);
            }
            return 0;
        },
    };
    runInNewContext(
        guiManagedSource + "\nglobalThis.api = {Window, Element, measureText};",
        context,
    );
    return {
        ...context.api,
        calls,
        fail() {
            fail = true;
        },
    };
}
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

test("GUI measureText is window independent and returns logical pixel geometry", () => {
    const m = managed();
    assert.deepEqual(
        json(m.measureText("Привет 🦊 e\u0301", { fontSize: 16 })),
        {
            logical: { x: 0, y: 0, width: 32, height: 19.2 },
            ink: { x: 1, y: 3, width: 30, height: 14 },
            baseline: 15,
            lineCount: 1,
        },
    );
    assert.deepEqual(
        m.calls.map((p: Uint32Array) => p[0]),
        [27],
    );
    m.fail();
    assert.throws(() => m.measureText("failure"), /measurement failed/);
});

test("GUI text layout validates widths and copied half-open UTF-16 spans", () => {
    const { Element, measureText } = managed();
    const spans = [{ start: 1, end: 3, color: "#12345680" }];
    const t = new Element("text", {
        text: "a🦊б",
        spans,
        wrap: "word-char",
        textAlign: "center",
    });
    spans[0]!.color = "#ffffff";
    assert.deepEqual(json(t.properties.spans), [
        { start: 1, end: 3, color: "#12345680" },
    ]);
    assert.ok(Object.isFrozen(t.properties.spans));
    assert.ok(Object.isFrozen(t.properties.spans[0]));
    const old = t.properties;
    for (const span of [
        { start: 2, end: 3 },
        { start: 1, end: 2 },
        { start: -1, end: 1 },
        { start: 3, end: 5 },
        { start: 1, end: 1 },
    ])
        assert.throws(
            () => t.update({ spans: [{ ...span, color: "#ffffff" }] }),
            /span/,
        );
    assert.throws(() => t.update({ text: "a" }), /span/);
    assert.equal(t.properties, old);
    for (const width of [-1, NaN, Infinity, 1048577, "fill", null])
        assert.throws(() => measureText("x", { width }), /width|number/);
    assert.throws(() => measureText("x", { wrap: "word" }), /width/);
    assert.throws(
        () => measureText("x", { width: 30, wrap: "word", ellipsis: "end" }),
        /wrap|ellipsis/,
    );
    assert.throws(() => new Element("column", { wrap: "word" }), /text/);
});

test("GUI text packets translate Unicode ranges to UTF-8 bytes in overlap order", () => {
    const m = managed();
    m.measureText("я🦊é", {
        spans: [
            { start: 0, end: 5, color: "#ff0000" },
            { start: 1, end: 3, color: "#00ff0080" },
            { start: 4, end: 5, color: "#0000ff" },
        ],
    });
    const packet = m.calls[0]!,
        values = new Float64Array(packet.buffer, 648, 14);
    const spans = new Uint32Array(packet.buffer, values[12]!, 12);
    assert.deepEqual(
        Array.from(spans),
        [0, 9, 0xff0000ff, 0, 2, 6, 0x00ff0080, 0, 7, 9, 0x0000ffff, 0],
    );
});

test("GUI layout validation and native failure preserve the committed scene", () => {
    const m = managed(),
        w = new m.Window({ width: 200, height: 100 }).open();
    const t = new m.Element("text", {
        text: "Привет 🦊",
        width: 100,
        wrap: "word-char",
        spans: [{ start: 0, end: 6, color: "#ff000080" }],
    });
    w.setRoot(new m.Element("column", {}, [t]));
    const props = t.properties,
        bounds = json(t.bounds),
        packet = w._scenePacket;
    assert.throws(() => t.update({ text: "no" }), /span/);
    m.fail();
    assert.throws(() => t.update({ text: "Изменено 🦊" }));
    assert.equal(t.properties, props);
    assert.deepEqual(json(t.bounds), bounds);
    assert.equal(w._scenePacket, packet);
    w.dispose();
});

test("GUI layout sizes the same child snapshot it commits", () => {
    const m = managed(true),
        wrapped = new m.Element("text", { text: "A\r\nB", lineHeight: 20 }),
        plain = new m.Element("text", { text: "plain", lineHeight: 20 }),
        children = [wrapped];
    let reads = 0;
    Object.defineProperty(children, 0, {
        get() {
            return ++reads === 1 ? wrapped : plain;
        },
    });
    const root = new m.Element("column", {}, children),
        w = new m.Window({ width: 200, height: 100 }).setRoot(root).open();
    assert.equal(reads, 1);
    assert.equal(root.children[0], wrapped);
    assert.equal(w._scene.hasTextLayout, true);
    assert.equal(wrapped.bounds.height, 40);
    w.dispose();
});

test("GUI text edits before open and between sessions refresh paragraph sizing", () => {
    const m = managed(true),
        label = new m.Element("text", { text: "plain", lineHeight: 20 }),
        root = new m.Element("column", {}, [label]),
        w = new m.Window({ width: 200, height: 100 }).setRoot(root);
    label.update({ text: "A\rB" });
    w.open();
    assert.equal(label.bounds.height, 40);
    assert.equal(w._scene.hasTextLayout, true);
    w.close();
    label.update({ text: "plain again" });
    w.open();
    assert.equal(label.bounds.height, 20);
    assert.ok(!w._scene.hasTextLayout);
    w.dispose();
});

test("GUI width-dependent remeasurement preserves row cross-axis stretch", () => {
    const m = managed();
    for (const options of [
        { wrap: "word" },
        { textAlign: "center" },
        { spans: [{ start: 0, end: 1, color: "#ff0000" }] },
    ]) {
        const child = new m.Element("text", { text: "value", ...options });
        const row = new m.Element("row", { height: 100, align: "stretch" }, [
            child,
        ]);
        const w = new m.Window({ width: 300, height: 150 }).setRoot(row).open();
        assert.equal(child.bounds.height, 100);
        w._width = 260;
        w._render(true);
        assert.equal(child.bounds.height, 100);
        w.dispose();
    }
});

test("GUI wrapped auto-height follows row fills, resize, text and scroll edits", () => {
    const m = managed(true),
        right = new m.Element("text", {
            text: "x".repeat(64),
            width: "fill",
            padding: 4,
            lineHeight: 24,
            wrap: "char",
        });
    const row = new m.Element("row", { width: "fill", padding: 8, gap: 8 }, [
        new m.Element("text", { text: "label", width: 96 }),
        right,
    ]);
    const button = new m.Element("button", { text: "native control" });
    const root = new m.Element(
        "column",
        { width: "fill", height: "fill", scroll: true },
        [row, button],
    );
    const w = new m.Window({ width: 320, height: 100 }).setRoot(root).open();
    assert.equal(right.bounds.width, 200);
    assert.equal(row.bounds.height, 96);
    assert.equal(button.bounds.y, 96);
    w._width = 400;
    w._render(true);
    assert.equal(right.bounds.width, 280);
    assert.equal(row.bounds.height, 72);
    assert.equal(button.bounds.y, 72);
    right.update({ text: "x".repeat(128) });
    assert.equal(row.bounds.height, 120);
    assert.equal(button.bounds.y, 120);
    const previous = w._scenePacket;
    root.update({ scrollY: 10 });
    assert.notEqual(w._scenePacket, previous);
    assert.equal(w._scenePacket[12], 0);
    assert.equal(root.viewport.maxScrollY, 56);
    assert.equal(root.viewport.scrollY, 10);
    assert.equal(row.bounds.y, -10);
    assert.equal(button.bounds.y, 110);
    w.dispose();
});

test("GUI default paragraph sizing survives text edits, resize and color spans", () => {
    const m = managed(true);
    const cases: [string, number][] = [
        ["A\rB", 2],
        ["A\r\nB", 2],
        ["A\u2028B", 2],
        ["A\u2029B", 2],
        ["\r", 2],
        ["я\r\n\r\n🦊\u2029", 4],
    ];
    for (const [text, lines] of cases) {
        const label = new m.Element("text", { text, lineHeight: 40 }),
            next = new m.Element("button", { text: "next" }),
            root = new m.Element("column", {}, [label, next]),
            w = new m.Window({ width: 300, height: 300 }).setRoot(root).open();
        const check = () => {
            assert.equal(label.bounds.height, lines * 40);
            assert.equal(next.bounds.y, lines * 40);
            const packet = w._scenePacket,
                raw = new Uint8Array(packet.buffer);
            let textRecords = 0;
            for (let i = 0; i < packet[10]; i++) {
                const at = 640 + i * 128;
                if (packet[at / 4] !== 6) continue;
                textRecords++;
                const start = packet[at / 4 + 1],
                    values = new Float64Array(packet.buffer, at + 8, 14);
                assert.ok(values[11]! & 1, "draw uses the shared layout");
                assert.equal(
                    new TextDecoder().decode(
                        raw.subarray(start, raw.indexOf(0, start)),
                    ),
                    text,
                    "Pango receives the complete paragraph separators",
                );
            }
            assert.equal(textRecords, 1);
        };
        check();
        label.update({ text: "plain" });
        assert.equal(label.bounds.height, 40);
        label.update({ text });
        check();
        w._width = 260;
        w._render(true);
        check();
        label.update({ spans: [{ start: 0, end: 1, color: "#ff0000" }] });
        check();
        label.update({ spans: [] });
        check();
        w.dispose();
    }
});

for (const gcStress of [false, true])
    test(
        `GUI native text measurement validates borrowed storage without GTK initialization (GC stress ${gcStress})`,
        { skip: !canRunGuiProbe },
        () => {
            const source = `${guiWrapper}
const p=measureText('Привет 🦊 é',{width:64,textAlign:'center',spans:[{start:7,end:9,color:'#ff008080'}]});
console.log(p.logical.width,p.logical.height,p.baseline,p.lineCount,globalThis.guiStat(6));
const separates=globalThis.guiHasPangoSeparators;
console.log('separators',separates(''),separates('я\\n🦊'),separates('a\\r'),separates('a\\u2028'),separates('a\\u2029'));
for(const color of ['#ff000000','#ff000001','#ff000080','#ff0000ff']) {
 const m=measureText('Wi',{spans:[{start:0,end:2,color}]});
 console.log('alpha',globalThis.guiStat(${guiPangoForegroundAlphaStat}),m.logical.width);
}
const raw=new Uint32Array(200);raw[0]=27;raw[11]=800;raw[160]=6;raw[161]=900;
console.log('invalid',globalThis.guiNative(raw));
raw[161]=768;const values=new Float64Array(raw.buffer,648,14);values.set([0,0,30,0,16,20,400,0,0,0,1,1,796,4096]);
console.log('table',globalThis.guiNative(raw));
`;
            const run = runGuiProbe(
                guiProbe(source, gcStress, { render: true, initFails: true }),
            );
            assert.equal(run.error, undefined);
            assert.equal(run.status, 0, run.stderr);
            assert.equal(
                run.stdout,
                "32 19.2 15 1 0\nseparators false false true true true\nalpha 0 32\nalpha 257 32\nalpha 32896 32\nalpha 65535 32\ninvalid -6\ntable -6\n",
            );
        },
    );

test(
    "GUI plain drawing suppresses ink when padding consumes the content width",
    { skip: !canRunGuiProbe },
    () => {
        const source = `${guiWrapper}
const label=new Element('text',{text:'Wi',width:42,height:64,padding:20});
const w=new Window({width:64,height:64}).setRoot(label).open();
const paints=()=>globalThis.guiFontWork(${fontWorkCalls.indexOf("pango_cairo_show_layout")});
console.log('positive',paints()>0);
const before=paints();
for(const width of [40,32]) {
 label.update({width});
 console.log('zero',paints()===before);
}
label.update({width:42});
console.log('restored',paints()>before);
w.dispose();
`;
        const run = runGuiProbe(
            instrumentFontWork(guiProbe(source, false, { render: true })),
        );
        assert.equal(run.error, undefined);
        assert.equal(run.status, 0, run.stderr);
        assert.equal(
            run.stdout,
            "positive true\nzero true\nzero true\nrestored true\n",
        );
    },
);

const textLayoutParts = ["foreground", "wide", "narrow", "padding"] as const;

function geometrySource(part: (typeof textLayoutParts)[number]) {
    const setup = `${guiWrapper}
const ok=(value,name)=>{if(!value)throw new Error(name);};
const base={fontFamily:'sans',fontSize:10,lineHeight:20};
`;
    const window = `
const label=new Element('text',{...base,text:'Wi я é',width:'fill',color:'#000000ff'});
const root=new Element('column',{align:'stretch'},[label]);
const w=new Window({width:64,height:64}).setRoot(root).open();
const edge=globalThis.guiInkEdge, cap=globalThis.guiCapture;
`;
    const measurements = `
ok(measureText('WWW',base).logical.width>measureText('iii',base).logical.width,'proportional');
for(const text of ['', '\\n', 'я\\n', 'Привет 🦊 é']) {
 const p=measureText(text,base);ok(p.lineCount===text.split('\\n').length,'explicit lines');
 ok(p.logical.height===p.lineCount*20,'line height');
}
`;
    const foreground = `
function checkForegroundSpans() {
 label.update({text:'Wi',color:'#000000ff',spans:[]});
 cap(1);ok(edge(4)>0&&edge(5)===0,'monochrome foreground control');
 label.update({text:'Wi',spans:[{start:0,end:2,color:'#ff000080'}]});cap(1);
 ok(edge(4)>0&&edge(4)<=128,'span alpha');
 const stable=globalThis.guiFingerprint(),props=label.properties,bounds=JSON.stringify(label.bounds),packet=w._scenePacket;
 for(const patch of [{text:'x'},{spans:[{start:0,end:9,color:'#fff000'}]},{width:-1},{font:'/missing-nona-696.ttf'}]) {
  let rejected=false;try{label.update(patch);}catch(e){rejected=true;}ok(rejected,'rollback rejected');cap(1);
  ok(label.properties===props&&JSON.stringify(label.bounds)===bounds&&packet===w._scenePacket&&globalThis.guiFingerprint()===stable,'rollback visible');
 }
 label.update({spans:[{start:0,end:2,color:'#0000ffff'},{start:0,end:2,color:'#ff000000'}]});
 cap(1);ok(edge(4)===0,'transparent overlapping span');
 const mixed='Wi🦊é';
 label.update({text:mixed,spans:[]});const mixedBounds=JSON.stringify(label.bounds);
 cap(2);ok(edge(4)>0,'unmasked Unicode glyphs');
 label.update({spans:[{start:0,end:mixed.length,color:'#00ff0000'}]});
 cap(2);ok(edge(4)===0&&JSON.stringify(label.bounds)===mixedBounds,'transparent Unicode preserves layout');
 label.update({text:'🦊',fontFamily:'Noto Color Emoji',spans:[]});
 const emojiBounds=JSON.stringify(label.bounds);
 for(const scale of [1,2]) {
  label.update({color:'#000000ff',spans:[]});
  cap(scale);const opaque=edge(4);
  ok(edge(5)===1,'intrinsic-color emoji fixture at '+scale+'×');
  label.update({color:'#00000080'});
  cap(scale);ok(opaque>128&&edge(4)>0&&edge(4)<=128,'partial base emoji opacity at '+scale+'×');
  label.update({color:'#00000000'});
  cap(scale);ok(edge(4)===0,'transparent base emoji color at '+scale+'×');
  label.update({spans:[{start:0,end:2,color:'#00000080'}]});
  cap(scale);
  ok(opaque>128&&edge(4)>0&&edge(4)<=128,'partial emoji opacity at '+scale+'×');
  ok(JSON.stringify(label.bounds)===emojiBounds,'emoji opacity preserves layout');
 }
 label.update({text:'Wi',fontFamily:base.fontFamily,color:'#000000ff',spans:[]});
 cap(2);const latinRight=edge(2);
 label.update({text:'Wi🦊',color:'#00000000',spans:[{start:0,end:2,color:'#000000ff'}]});
 cap(2);ok(edge(4)>0&&edge(2)===latinRight,'opaque span on transparent base');
 label.update({color:'#000000ff',spans:[]});
}
checkForegroundSpans();
`;
    const narrowResize = `
// Recreate the state left by the 56-pixel sweep before reflowing to 32.
label.update({text:'A very long Привет 🦊 é',wrap:'none',ellipsis:'end',textAlign:'start',spans:[]});
w._width=32;w._render(true);
`;
    const geometry = `
function compare(text,options,lines) {
 label.update({text,wrap:'none',ellipsis:'none',textAlign:'start',spans:[],...options});
 const p=measureText(text,{...base,width:label.bounds.width,...options});
 if(lines!==undefined)ok(p.lineCount===lines,'paragraph line count');
 ok(label.bounds.height===p.lineCount*20,'auto height');
 for(const scale of [1,2]) {
  cap(scale);const observed=[edge(0),edge(1),edge(2),edge(3)];
  const wanted=[p.ink.x,p.ink.y,p.ink.x+p.ink.width,p.ink.y+p.ink.height];
  // Cairo can hint a glyph differently at each raster scale. Compare each
  // captured edge in logical pixels, the units of the measurement API.
  for(let i=0;i<4;i++)if(Math.abs(observed[i]/scale-wanted[i])>1.01) {
   const packet=w._scenePacket,draw=[];
   for(let index=0;index<packet[10];index++) {
    const word=160+index*32;
    if(packet[word]===6)draw.push(Array.from(new Float64Array(packet.buffer,word*4+8,14)));
   }
   throw new Error('ink geometry '+i+' '+JSON.stringify({text,options,scale,bounds:label.bounds,measured:p,observed,draw}));
  }
 }
}
 // Exercise planned resize reflow synchronously; the separate mapped fixture
 // requires native allocation/presentation and actual resize observations.
 w._width=56;w._render(true);
 ${part === "narrow" ? narrowResize : ""}
 for(const options of [{wrap:'none',textAlign:'start'},{wrap:'word-char',textAlign:'center'},{wrap:'char',textAlign:'end'},{wrap:'word',textAlign:'start'},{wrap:'none',ellipsis:'end',textAlign:'start'}]) {
  compare('Wi я é',options);
 }
 compare('Wi\\nя\\n',{textAlign:'center'});
 for(const [text,lines] of [['Wi\\rя\\r',3],['Wi\\r\\nя\\r\\n',3],['Wi\\u2029я\\u2029',3],['Wi\\u2028я',2]]) {
  // Return to the LF-only path first so text-only edits must invalidate it.
  label.update({text:'plain',wrap:'none',ellipsis:'none',textAlign:'start',spans:[]});
  label.update({text});
  ok(label.bounds.height===lines*20,'paragraph text-only edit');
  compare(text,{},lines);
  const before=JSON.stringify(label.bounds);
  cap(1);const plain=globalThis.guiFingerprint();
  compare(text,{spans:[{start:0,end:1,color:'#000000'}]},lines);
  cap(1);ok(globalThis.guiFingerprint()===plain&&JSON.stringify(label.bounds)===before,'span preserves paragraph geometry');
 }
 compare('\\r',{},2);
 compare('\\u2029',{},2);
 compare('Wi\\r\\rя',{},3);
 compare('Wi\\u2028\\u2028я',{},3);
 compare('A🦊é',{textAlign:'start'});
 for(const ellipsis of ['start','middle','end'])compare('A very long Привет 🦊 é',{ellipsis});
`;
    const padding = `
w._width=32;w._render(true);
const zero=measureText('Wi\\nя',{...base,width:0,wrap:'char'});ok(zero.lineCount===2&&zero.logical.width===0&&zero.ink.width===0,'zero width');
// A nonempty border clip must not let glyphs leak into the padding when
// padding consumes the content width. A positive-width control catches
// accidental suppression of all plain text.
label.update({text:'Wi',height:64,padding:20,wrap:'none',ellipsis:'none',textAlign:'start',color:'#000000',spans:[]});
for(const width of [42,40,32,42]) {
 for(const spans of [[],[{start:0,end:2,color:'#000000'}]]) {
  label.update({width,spans});
  for(const scale of [1,2]) {
   cap(scale);ok((edge(4)>0)===(width>40),'padded content width '+width+' scale '+scale+' spans '+spans.length);
  }
 }
}
`;
    const exercise =
        part === "foreground"
            ? foreground
            : part === "padding"
              ? padding
              : geometry;
    return `${setup}${part === "foreground" ? measurements : ""}${window}${exercise}
w.dispose();cap(0);console.log('text layout ${part} passed');
`;
}

test("GUI text measurement and layout fixture compiles through the production Linux path", () => {
    // Also catches private ABI/register construction on hosts without GTK.
    for (const stress of [false, true])
        for (const part of textLayoutParts)
            assert.ok(
                guiRenderProgram(geometrySource(part), stress).fragments
                    .length > 0,
            );
});

for (const gcStress of [false, true])
    for (const part of textLayoutParts)
        test(
            `GUI real measured text and captured glyphs (${part}, GC stress ${gcStress})`,
            {
                skip:
                    process.platform !== "linux" ||
                    process.arch !== "x64" ||
                    process.env.NONA_GTK_GUI_TESTS !== "1",
            },
            () => {
                // Each phase has its own bounded process and evidence directory.
                // Both raster scales are checked in each native image.
                const run = runGuiRenderWork(
                    geometrySource(part),
                    gcStress,
                    `text-layout-${part}`,
                );
                assert.equal(run.error, undefined, run.stderr + run.stdout);
                assert.equal(run.status, 0, run.stderr + run.stdout);
                assert.equal(run.stdout, `text layout ${part} passed\n`);
            },
        );
