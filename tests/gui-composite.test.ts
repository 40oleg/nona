import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
    guiManagedSource,
    guiWrapper,
    canRunGuiProbe,
    runGuiProbe,
} from "./helpers/gui-native.js";
import { guiCompositeProbe } from "./helpers/gui-composite-native.js";
import {
    readFileSync,
    mkdirSync,
    mkdtempSync,
    writeFileSync,
    copyFileSync,
    chmodSync,
    rmSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { compile } from "../src/compiler.js";

function managed() {
    let failure = false;
    const context: any = {
        TextEncoder,
        TextDecoder,
        process: { execPath: "/opt/launcher/demo" },
        performance: { now: () => 0 },
        __nonaIoLoop() {},
        __nonaGui(p: Uint32Array) {
            if (p[0] === 1) p[2] = 1;
            if (p[0] === 6 && failure) {
                failure = false;
                return -6;
            }
            return 0;
        },
    };
    runInNewContext(
        guiManagedSource + "\nglobalThis.api={Window,Element};",
        context,
    );
    return {
        ...context.api,
        fail() {
            failure = true;
        },
    };
}

function controls(w: any) {
    const p = w._scenePacket as Uint32Array;
    const bytes = Buffer.from(p.buffer);
    const string = (offset: number) =>
        offset ? bytes.toString("utf8", offset, bytes.indexOf(0, offset)) : "";
    const result: string[][] = [];
    for (let i = 0; i < p[10]!; i++) {
        const at = 160 + i * 32;
        if (p[at] === 10)
            result.push([
                string(p[at + 1]!),
                string(p[at + 30]!),
                string(p[at + 31]!),
            ]);
    }
    return result;
}

test("composite buttons validate optional source and remain leaf controls", () => {
    const { Element } = managed();
    const button = new Element("button", {
        text: "Launch",
        src: "assets/start.png",
    });
    assert.equal(button.properties.src, "assets/start.png");
    assert.equal(button.properties.role, "button");
    assert.equal(button.children.length, 0);
    for (const src of ["", 1, true, "bad\0.png", {}])
        assert.throws(() => button.update({ src }), /asset|string|src/i);
    for (const kind of ["entry", "toggle", "row", "text"])
        assert.throws(() => new Element(kind, { src: "start.png" }), /src/i);
    for (const kind of [
        "button",
        "entry",
        "toggle",
        "text",
        "image",
        "stack",
    ]) {
        assert.throws(() => button.setChildren([new Element(kind)]), /leaf/);
        assert.throws(
            () => new Element("button", {}, [new Element(kind)]),
            /leaf/,
        );
    }
    button.update({ src: null });
    assert.equal(button.properties.src, null);
    assert.throws(() => new Element("image", { src: null }), /string|src/i);
});

test("button packets resolve assets, preserve text-only sizing, names and transactional content", () => {
    const m = managed();
    const button = new m.Element("button", {
        text: "Launch",
        src: "assets/start.png",
    });
    const plain = new m.Element("button", { text: "Plain" });
    const status = new m.Element("text", { text: "Ready", height: 24 });
    const root = new m.Element("column", {}, [button, plain, status]);
    const w = new m.Window().setRoot(root).open();
    const expect = () =>
        assert.deepEqual(controls(w), [
            [
                button.properties.text,
                button.properties.accessibleName || button.properties.text,
                button.properties.src
                    ? "/opt/launcher/" + button.properties.src
                    : "",
            ],
            ["Plain", "Plain", ""],
        ]);
    expect();
    assert.equal(plain.bounds.width, 120);
    assert.equal(plain.bounds.height, 36);
    assert.equal(button.bounds.width, 146);
    assert.equal(button.bounds.height, 36);
    button.update({
        text: "Open",
        accessibleName: "Open application",
        src: "assets/next.png",
    });
    expect();
    // Geometry, retained text relocation, and full/cached subtree writers must
    // preserve the third string pointer used for composite image content.
    w._width += 50;
    w._render(true);
    expect();
    status.update({
        text: "A much longer status beyond the original slot\nwith another line",
    });
    expect();
    const packet = w._scenePacket;
    const before = Buffer.from(packet.buffer).toString("hex");
    const props = button.properties;
    const bounds = button.bounds;
    m.fail();
    assert.throws(
        () => button.update({ text: "Failed", src: "missing.png" }),
        /scene update failed/,
    );
    assert.equal(button.properties, props);
    assert.equal(w._scenePacket, packet);
    assert.deepEqual(button.bounds, bounds);
    assert.equal(Buffer.from(packet.buffer).toString("hex"), before);
    button.update({ src: null, accessibleName: "" });
    expect();
    assert.equal(button.bounds.width, 120);
    button.update({ src: "assets/start.png", text: "" });
    expect();
    status.update({ text: "Status after an image-only unnamed button" });
    expect();
    w._width += 50;
    w._render(true);
    expect();
    w.close();
    w.open();
    expect();
    w.dispose();
});

for (const stress of [false, true]) {
    test(
        `native composite rollback releases earlier staged buttons gcStress=${stress}`,
        { skip: !canRunGuiProbe },
        () => {
            const r = runGuiProbe(
                guiCompositeProbe(
                    guiWrapper +
                        `
const a=new Element('button',{text:'A',src:'one.png'});
const b=new Element('button',{text:'B',src:'two.png'});
const root=new Element('column',{},[a,b]);
const w=new Window().setRoot(root).open();
guiCompositeFail(5,1);
let failed=false;try{root.update({gap:8});}catch(e){failed=true;}
if(!failed||guiCompositeStat(8)!==8||guiCompositeStat(24)!==2||root.properties.gap!==0)throw Error('multi-button rollback');
guiCompositeFail(0);root.update({gap:8});
if(guiCompositeStat(8)!==8||guiCompositeStat(24)!==4)throw Error('retry');
w.dispose();if(guiCompositeStat(8)!==0)throw Error('leak');console.log('multi rollback ok');
`,
                    stress,
                ),
            );
            assert.equal(r.status, 0, r.stderr + r.stdout);
            assert.equal(r.stdout.trim(), "multi rollback ok");
        },
    );
    test(
        `physical GTK composite input and mixed focus traversal gcStress=${stress}`,
        {
            skip:
                process.platform !== "linux" ||
                process.env.NONA_GUI_COMPOSITE_DESKTOP !== "1",
        },
        () => {
            mkdirSync("work", { recursive: true });
            const directory = mkdtempSync(resolve("work/gui-composite-"));
            try {
                const source = "tests/fixtures/gui/composite.mjs";
                const result = compile(readFileSync(source, "utf8"), {
                    fileName: resolve(source),
                    target: "linux-x64",
                    gcStress: stress,
                });
                assert.ok(result.ok, JSON.stringify(result));
                if (!result.ok) return;
                const file = join(directory, "probe");
                writeFileSync(file, result.image);
                chmodSync(file, 0o755);
                copyFileSync(
                    "tests/fixtures/gui/pixels.png",
                    join(directory, "pixels.png"),
                );
                const run = spawnSync(
                    "python3",
                    ["-B", "tests/fixtures/gui/drive-composite.py", file],
                    {
                        encoding: "utf8",
                        timeout: 100000,
                        env: {
                            ...process.env,
                            GTK_A11Y: "atspi",
                            GDK_BACKEND: "x11",
                        },
                    },
                );
                assert.equal(run.error, undefined, run.stdout + run.stderr);
                assert.equal(
                    run.status,
                    0,
                    run.stdout +
                        run.stderr +
                        readFileSync(file + ".stdout", "utf8"),
                );
            } finally {
                assert.equal(resolve(directory, ".."), resolve("work"));
                rmSync(directory, { recursive: true, force: true });
            }
        },
    );
    test(
        `native composite activation routing and accessible content gcStress=${stress}`,
        { skip: !canRunGuiProbe },
        () => {
            const r = runGuiProbe(
                guiCompositeProbe(
                    guiWrapper +
                        `
const button=new Element('button',{text:'Launch',src:'/assets/one.png'});
const entry=new Element('entry',{text:'Edit',accessibleName:'Name'});
const toggle=new Element('toggle',{text:'Enabled'});
const root=new Element('column',{pointerEvents:true},[entry,button,toggle]);
const w=new Window().setRoot(root).open();
let activations=0,ancestors=0;
button.on('activate',()=>activations++);
root.on('pointerdown',()=>ancestors++);
function drain(){for(let j=0;j<100;j++){const n=poller.poll(0);if(!n)break;for(let i=0;i<n;i++)poller.run(i);}}
// Scene routing must defer to the native button even inside an eligible parent.
guiPointer(2,5,40,1,0);guiPointer(3,5,40,1,0);
// Real production native control callbacks: pointer notifications never activate
// on their own; GTK's clicked signal is the sole semantic source.
guiEmit(8);guiEmit(10);guiEmit(4);drain();
if(activations!==1||ancestors!==0)throw Error('pointer precedence');
guiEmit(5);guiEmit(11);drain();
if(activations!==2)throw Error('Return duplicate');
guiEmit(5,0,65421);guiEmit(11,0,65421);drain();
if(activations!==3)throw Error('KP_Enter duplicate');
// Space and traversal keys propagate without a Nona activation. Actual GTK
// Space synthesis and mixed-control focus are covered by the desktop fixture.
for(const key of [32,65289,65056]){guiEmit(5,0,key);guiEmit(11,0,key);}
drain();if(activations!==3)throw Error('default GTK key intercepted');
guiEmit(4);drain();if(activations!==4)throw Error('GTK Space clicked');
button.update({text:'Open',accessibleName:'Open project',src:'/assets/two.png'});
button.update({text:'',accessibleName:'Start'});
button.update({src:null,text:'Plain',accessibleName:'Open application'});
button.update({src:'/assets/three.png',text:'',accessibleName:''});
w.dispose();if(guiCompositeStat(8)!==0)throw Error('leak');
console.log('activation ok');
`,
                    stress,
                    false,
                    {
                        labels: ["Launch", "Open", "", ""],
                        names: [
                            "Name",
                            "Launch",
                            "Enabled",
                            "Name",
                            "Open project",
                            "Enabled",
                            "Name",
                            "Start",
                            "Enabled",
                            "Name",
                            "Open application",
                            "Enabled",
                            "Name",
                            "",
                            "Enabled",
                        ],
                        paths: [
                            "/assets/one.png",
                            "/assets/two.png",
                            "/assets/two.png",
                            "/assets/three.png",
                        ],
                    },
                ),
            );
            assert.equal(r.status, 0, r.stderr + r.stdout);
            assert.equal(r.stdout.trim(), "activation ok");
        },
    );
    test(
        `native composite content stages, updates and rolls back gcStress=${stress}`,
        { skip: !canRunGuiProbe },
        () => {
            const source =
                guiWrapper +
                `
function check(v,label){if(!v)throw Error(label);}
const button=new Element('button',{text:'Launch',src:'assets/start.png'});
const w=new Window().setRoot(button).open();
check(guiCompositeStat(8)===4,'box image label texture live');
check(guiCompositeStat(24)===1,'one child publication');
const old=button.properties;
const packet=w._scenePacket;
const made=guiControlStat(0);
for(let failure=1;failure<=5;failure++){
    guiCompositeFail(failure);
    let failed=false;try{button.update({text:'Failed',src:'assets/failed.png'});}catch(e){failed=true;}
    check(failed,'asset/content failure');
    check(button.properties===old,'properties rollback');
    check(w._scenePacket===packet,'packet rollback');
    check(guiCompositeStat(8)===4,'candidate released');
    check(guiCompositeStat(24)===1,'committed child preserved');
}
check(guiCompositeStat(32)===1,'decode error freed');
guiCompositeFail(0);
button.update({text:'Open',src:'assets/next.png',accessibleName:'Open project'});
check(guiCompositeStat(8)===4,'old content released');
check(guiControlStat(0)===made,'button identity preserved');
button.update({src:null});
check(guiCompositeStat(8)===0,'text-only frees image content');
button.update({src:'assets/start.png',text:'',accessibleName:'Start'});
check(guiCompositeStat(8)===4,'image-only named button');
w.setRoot(null);
check(guiCompositeStat(8)===0,'detach frees all content');
w.setRoot(button);
check(guiCompositeStat(8)===4,'reattach');
w.close();
check(guiCompositeStat(8)===0,'close frees all content');
w.open();w.dispose();
check(guiCompositeStat(8)===0,'dispose frees all content');
console.log('composite ok');
`;
            const r = runGuiProbe(guiCompositeProbe(source, stress));
            assert.equal(r.status, 0, r.stderr + r.stdout);
            assert.equal(r.stdout.trim(), "composite ok");
        },
    );
    test(
        `native composite recording failure preserves committed content gcStress=${stress}`,
        { skip: !canRunGuiProbe },
        () => {
            const r = runGuiProbe(
                guiCompositeProbe(
                    guiWrapper +
                        `
const button=new Element('button',{text:'Ready',src:'assets/one.png'});
const w=new Window().setRoot(button).open();
let failed=false;try{button.update({src:'assets/two.png'});}catch(e){failed=true;}
if(!failed||guiCompositeStat(8)!==4||guiCompositeStat(24)!==1||button.properties.src!=='assets/one.png')throw Error('recording rollback');
w.dispose();if(guiCompositeStat(8)!==0)throw Error('leak');console.log('recording ok');
`,
                    stress,
                    true,
                ),
            );
            assert.equal(r.status, 0, r.stderr + r.stdout);
            assert.equal(r.stdout.trim(), "recording ok");
        },
    );
}
