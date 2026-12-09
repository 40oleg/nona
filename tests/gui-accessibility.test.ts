import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
    guiManagedSource,
    guiWrapper,
    canRunGuiProbe,
    runGuiProbe,
} from "./helpers/gui-native.js";
import { guiAccessibilityProbe } from "./helpers/gui-accessibility-native.js";

function managed() {
    let last: Uint32Array,
        fail = false,
        calls = 0;
    const context: any = {
        TextEncoder,
        TextDecoder,
        process: { execPath: "/opt/launcher/demo" },
        performance: { now: () => 0 },
        __nonaIoLoop() {},
        __nonaGui(p: Uint32Array) {
            if (p[0] === 1) p[2] = 1;
            if (p[0] === 6) {
                calls++;
                if (fail) {
                    fail = false;
                    return -6;
                }
                last = p.slice();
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
        packet: () => last,
        calls: () => calls,
        fail() {
            fail = true;
        },
    };
}

function peers(p: Uint32Array) {
    const bytes = Buffer.from(p.buffer);
    const string = (at: number) =>
        at ? bytes.toString("utf8", at, bytes.indexOf(0, at)) : "";
    return Array.from({ length: p[14]! }, (_, i) => {
        const at = p[13]! + i * 64;
        return {
            role: bytes.readUInt32LE(at),
            parent: bytes.readUInt32LE(at + 4),
            text: string(bytes.readUInt32LE(at + 8)),
            name: string(bytes.readUInt32LE(at + 12)),
            selected: bytes.readInt32LE(at + 16),
            x: bytes.readDoubleLE(at + 32),
            y: bytes.readDoubleLE(at + 40),
            width: bytes.readDoubleLE(at + 48),
            height: bytes.readDoubleLE(at + 56),
        };
    });
}

test("scene accessibility rejects unsupported role/state combinations before native work", () => {
    const m = managed();
    for (const [kind, props] of [
        ["text", { role: "button" }],
        ["button", { role: "option" }],
        ["image", { role: "heading" }],
        ["row", { role: "status" }],
        ["text", { selected: true }],
        ["text", { role: "status", selected: false }],
        ["text", { role: "option", selected: "yes" }],
    ] as const)
        assert.throws(() => new m.Element(kind, props), /role|selected|state/i);
    const orphan = new m.Element("text", { role: "option", selected: true });
    assert.throws(() => new m.Window().setRoot(orphan).open(), /listbox/i);
    assert.equal(m.calls(), 0);
});

test("scene accessibility preserves full Unicode text and native control authority", () => {
    const m = managed();
    const status = new m.Element("text", {
        text: "Ready\nПривет 🐈",
        role: "status",
        accessibleName: "Build status",
        height: 50,
    });
    const option = new m.Element("text", {
        text: "First",
        role: "option",
        selected: true,
    });
    const list = new m.Element(
        "column",
        { role: "listbox", accessibleName: "Choices" },
        [option],
    );
    const root = new m.Element("column", {}, [
        status,
        list,
        new m.Element("button", { text: "Launch", src: "pixels.png" }),
        new m.Element("entry", { text: "Name" }),
        new m.Element("toggle", { text: "Enabled" }),
    ]);
    const w = new m.Window().setRoot(root).open();
    const initial = peers(m.packet());
    assert.deepEqual(
        initial.map((p) => [p.role, p.text, p.name, p.selected, p.parent]),
        [
            [61, "Ready\nПривет 🐈", "Build status", -1, 0],
            [27, "", "Choices", -1, 0],
            [42, "First", "First", 1, 2],
        ],
    );
    status.update({ text: "A longer updated status\n第二行" });
    assert.equal(peers(m.packet())[0]!.text, status.properties.text);
    option.update({ selected: false, accessibleName: "First choice" });
    assert.equal(peers(m.packet())[2]!.selected, 0);
    assert.equal(peers(m.packet())[2]!.name, "First choice");
    w._width += 50;
    w._render(true);
    assert.equal(peers(m.packet())[0]!.width, status.bounds.width);
    const packet = m.packet(),
        scene = w._scenePacket,
        props = status.properties;
    m.fail();
    assert.throws(
        () => status.update({ text: "Rejected" }),
        /scene update failed/,
    );
    assert.equal(status.properties, props);
    assert.equal(w._scenePacket, scene);
    assert.deepEqual(m.packet(), packet);
    root.setChildren([list]);
    assert.equal(peers(m.packet()).length, 2);
    root.setChildren([status, list]);
    assert.equal(peers(m.packet())[0]!.text, props.text);
    w.setRoot(null);
    assert.equal(peers(m.packet()).length, 0);
    w.dispose();
});

test("scroll accessibility follows clipped committed bounds and removes hidden peers", () => {
    const m = managed();
    const text = new m.Element("text", { text: "Scrollable", height: 20 });
    const scroll = new m.Element("column", { scroll: true, height: 20 }, [
        text,
    ]);
    const w = new m.Window().setRoot(scroll).open();
    assert.equal(peers(m.packet())[0]!.text, "Scrollable");
    scroll.update({ scrollY: 5 });
    assert.equal(peers(m.packet())[0]!.height, 15);
    scroll.update({ scrollY: 25 });
    assert.equal(peers(m.packet()).length, 0);
    scroll.update({ scrollY: 0 });
    assert.equal(peers(m.packet())[0]!.height, 20);
    w.dispose();
});

test("accessibility ancestry uses the candidate topology before parent links publish", () => {
    const m = managed();
    const list = new m.Element("column", { role: "listbox", height: 100 });
    const w = new m.Window().setRoot(list).open();
    const option = new m.Element("text", {
        role: "option",
        text: "New choice",
        selected: true,
    });
    list.setChildren([option]);
    assert.equal(peers(m.packet())[1]!.parent, 1);
    const before = m.packet(),
        props = list.properties;
    assert.throws(() => list.update({ role: "group" }), /listbox/);
    assert.equal(list.properties, props);
    assert.deepEqual(m.packet(), before);
    w.dispose();
});

for (const stress of [false, true])
    test(
        `native accessibility stages, rolls back and removes peers gcStress=${stress}`,
        { skip: !canRunGuiProbe },
        () => {
            const r = runGuiProbe(
                guiAccessibilityProbe(
                    guiWrapper +
                        `
const label = new Element("text", {text:"Привет 🐈", height:24});
const root = new Element("column", {}, [label]);
const w = new Window().setRoot(root).open();
const old = a11yStat(4);
console.log(old > 0, a11yStat(5), a11yStat(3));
for (const field of [0,4,8,12,16,48]) {
    const p = accessibleScenePacket(w._scenePacket,w._scene.bounds);
    const bytes = new DataView(p.buffer), at = p[13];
    if (field === 48) bytes.setFloat64(at+field,NaN,true);
    else bytes.setUint32(at+field,field === 0 ? 3 : field === 16 ? 1 : 0xffffffff,true);
    const before = a11yStat(0);
    if (guiNative(p) >= 0 || a11yStat(0) !== before || a11yStat(4) !== old)
        throw Error("invalid accessibility packet mutated GTK");
}
for (const fail of [1,2]) {
    a11yFail(fail);
    let caught = false;
    try { label.update({text:"Failed"}); } catch { caught = true; }
    console.log(caught, a11yStat(4) === old, a11yStat(5), label.properties.text);
}
label.update({text:"Updated"});
console.log(a11yStat(4) !== old, a11yStat(3));
const option = new Element("text", {text:"Choice", role:"option", selected:true});
root.setChildren([new Element("column", {role:"listbox"}, [option])]);
console.log(a11yStat(2));
option.update({selected:false});
console.log(a11yStat(2));
w.setRoot(null);
console.log(a11yStat(4), a11yStat(5));
w.setRoot(root); w.close();
console.log(a11yStat(4), a11yStat(5));
w.open(); w.dispose();
console.log(a11yStat(4), a11yStat(5));
`,
                    stress,
                ),
            );
            assert.equal(r.status, 0, r.stdout + r.stderr);
            const sum = Buffer.from("Привет 🐈").reduce((n, b) => n + b, 0);
            assert.equal(
                r.stdout.replaceAll("\r", ""),
                `true 0 ${sum}\ntrue true 0 Привет 🐈\ntrue true 0 Привет 🐈\ntrue 711\n1\n0\n0 0\n0 0\n0 0\n`,
            );
        },
    );
