import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Run the public sample's actions, not a second implementation of the example.
// Native keyboard/IME/AT-SPI/clipboard acceptance belongs to the hosted driver.
test("GUI multiline sample batches output, submits through window capture and copies a Unicode URL", () => {
    const nodes: any[] = [],
        shortcuts = new Map<number, () => void>();
    class Element {
        kind: string;
        children: any[];
        properties: any;
        events = new Map<string, (event?: any) => void>();
        constructor(kind: string, properties: any = {}, children: any[] = []) {
            this.kind = kind;
            this.children = children;
            this.properties = { ...properties };
            nodes.push(this);
        }
        on(type: string, fn: () => void) {
            this.events.set(type, fn);
        }
        update(value: any) {
            if (value.text?.length > 65535) throw RangeError();
            this.properties = { ...this.properties, ...value };
        }
        appendText(text: string, options: any = {}) {
            if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|\0/.test(text))
                throw TypeError();
            if ((options.trimStart ?? 0) < 0) throw RangeError();
            this.update({
                text: this.properties.text.slice(options.trimStart ?? 0) + text,
            });
        }
        getSelection() {
            return { text: "", start: 0, end: 0, anchor: 0, caret: 0 };
        }
    }
    let clipboard: string | undefined;
    class Window {
        setRoot() {
            return this;
        }
        addShortcut(key: number, modifiers: number, fn: () => void) {
            assert.equal(modifiers, 4);
            shortcuts.set(key, fn);
        }
        open() {}
        dispose() {}
        inspectSurface() {
            return {};
        }
        writeClipboardText(text: string) {
            clipboard = text;
        }
    }
    const events: any[] = [];
    let tick: () => void;
    const source = readFileSync(
        "site/samples/gui-multiline.linux.mjs",
        "utf8",
    ).replace('import { Window, Element } from "nona:gui";', "");
    runInNewContext(source, {
        Window,
        Element,
        process: { env: { NONA_GUI_ACCEPTANCE: "1" }, pid: 42 },
        console: { log: (line: string) => events.push(JSON.parse(line)) },
        setInterval(callback: () => void) {
            tick = callback;
        },
        setTimeout() {},
        clearInterval() {},
        clearTimeout() {},
    });
    const node = (name: string) =>
        nodes.find((n) => n.properties.accessibleName === name);
    const click = (name: string) => node(name).events.get("activate")();
    tick!();
    assert.equal(events.at(-1).ticks, 0);
    shortcuts.get(103)!();
    assert.equal(events.at(-1).type, "redraw-enabled");
    tick!();
    assert.equal(events.at(-1).ticks, 1);
    assert.equal(node("Output").properties.editable, false);
    assert.equal(node("Single line").kind, "entry");
    const original = node("Output").properties.text;
    click("Batch append");
    assert.equal(node("Output").properties.text.split("\n").length, 125);
    click("Trim head");
    assert.ok(node("Output").properties.text.startsWith("log 010:"));
    assert.ok(original.startsWith("log 000:"));
    click("Copy URL");
    assert.equal(clipboard, "https://example.invalid/Ж/🐈?q=東京%20тест");
    node("Question").update({ text: "question\n🐈" });
    shortcuts.get(65293)!();
    assert.equal(events.filter((e) => e.type === "submit").length, 1);
    assert.equal(events.find((e) => e.type === "submit").text, "question\n🐈");
    click("Capacity");
    assert.equal(events.find((e) => e.type === "capacity").rejected, 4);
    assert.equal(node("Output").properties.text.length, 65535);
});

test("GUI workflows explicitly retain multiline checks alongside existing entry acceptance", () => {
    const desktop = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    const bridge = readFileSync(".github/workflows/gui-bridge.yml", "utf8");
    for (const path of [
        "tests/gui-text.test.ts",
        "tests/helpers/gui-text-native.ts",
        "tests/gui-multiline-acceptance.test.ts",
        "site/samples/gui-multiline.linux.mjs",
    ])
        assert.ok(
            JSON.parse(readFileSync("scripts/ci-pr-paths.json", "utf8"))[
                "gui-bridge"
            ].includes(path),
            path,
        );
    for (const file of [
        "gui-text.test.js",
        "gui-multiline-acceptance.test.js",
        "gui-controls.test.js",
    ])
        assert.ok(bridge.includes("dist/tests/" + file), file);
    assert.ok(desktop.includes("backend: [x11, wayland]"));
    assert.ok(desktop.includes("scale: [1, 2]"));
    assert.ok(desktop.includes('gc: ["off", "on"]'));
    assert.ok(desktop.includes("multiline_desktop.py launch"));
    assert.ok(desktop.includes("desktop.py launch"));
});
