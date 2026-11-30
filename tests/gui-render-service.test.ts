import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { parsers } from "prettier/plugins/babel";

// Count executed statements in the real managed bodies, including recursive
// extent/layout and both packet passes. This clock models work, not GTK latency.
// Instrumentation never inserts production checkpoints or substitutes rendering.
function instrument(source: string, phase: string) {
    const tree = parsers.babel.parse(source, {} as any) as any;
    const edits: { at: number; text: string }[] = [];
    function visit(node: any, parent?: any, key?: string, checkpoint = false) {
        if (!node || typeof node !== "object") return;
        checkpoint ||=
            (node.type === "FunctionDeclaration" &&
                node.id?.name === "serviceScene") ||
            (node.type === "ExpressionStatement" &&
                node.expression?.callee?.name === "serviceScene");
        const step = `step(${JSON.stringify(checkpoint ? "checkpoint" : phase)});`;
        if (
            node.type &&
            (node.type.endsWith("Statement") ||
                node.type.endsWith("Declaration")) &&
            node.type !== "BlockStatement" &&
            node.type !== "CatchClause" &&
            // for(let ...; ...; ...) and class methods are not statement positions.
            !(
                parent?.type?.startsWith("For") &&
                (key === "init" || key === "left")
            )
        ) {
            const single =
                parent?.type === "IfStatement" ||
                (parent?.type?.startsWith("For") && key === "body") ||
                (parent?.type === "WhileStatement" && key === "body");
            edits.push({ at: node.start, text: (single ? "{" : "") + step });
            if (single) edits.push({ at: node.end, text: "}" });
        }
        for (const [k, value] of Object.entries(node)) {
            if (k === "loc" || k === "comments" || k === "tokens") continue;
            if (Array.isArray(value))
                for (const child of value) visit(child, node, k, checkpoint);
            else if (value && typeof value === "object")
                visit(value, node, k, checkpoint);
        }
    }
    visit(tree);
    for (const edit of edits.sort((a, b) => b.at - a.at))
        source = source.slice(0, edit.at) + edit.text + source.slice(edit.at);
    return source;
}

function application(stepMs = 1 / 20, forceFull = false) {
    let measuring = false,
        ticks = 0,
        lastService = 0,
        maxGap = 0,
        renderSince: number | null = null,
        maxRenderGap = 0,
        services = 0,
        recordings = 0,
        full = 0,
        textOnly = 0,
        fail: boolean | "service" = false,
        borrowed = false,
        constructing = true,
        initialEncodes = 0,
        initialTicks = 0,
        layouts = 0;
    const phases: Record<string, number> = {},
        servicePhases: Record<string, number> = {};
    let phase = "",
        poller: any,
        scratch: Uint32Array | undefined,
        checkService = () => {};
    const callbacks = new Map<string, (chunk: Buffer) => void>(),
        queue: { code: number; id: number; text?: string; scale?: number }[] =
            [],
        packets: Uint32Array[] = [],
        encodedValues: string[] = [];
    let encodes = 0,
        bytes = 0,
        takes = 0;
    class Encoder extends TextEncoder {
        override encode(value?: string) {
            const encoded = super.encode(value);
            if (measuring) {
                encodes++;
                bytes += encoded.length;
                encodedValues.push(value || "");
            } else if (constructing) initialEncodes++;
            return encoded;
        }
    }
    const context: any = {
        TextEncoder: Encoder,
        TextDecoder,
        Buffer,
        performance: { now: () => ticks * stepMs },
        process: { pid: 42, env: {}, execPath: "/app/desktop" },
        console: { log() {} },
        setTimeout() {},
        clearTimeout() {},
        setInterval() {},
        clearInterval() {},
        spawn: () => ({
            stdout: { on: (name: string, cb: any) => callbacks.set(name, cb) },
            on() {},
            kill() {},
        }),
        __nonaIoLoop(value: unknown) {
            poller = value;
        },
        step(name: string) {
            if (!measuring) {
                if (constructing) initialTicks++;
                return;
            }
            if (name === "gui" && renderSince === null) renderSince = ticks;
            if (name !== "checkpoint") phase = name;
            phases[name] = (phases[name] || 0) + 1;
            ticks++;
        },
        __nonaGui(p: Uint32Array) {
            assert.equal(borrowed, false, "no nested native borrowing");
            borrowed = true;
            try {
                if (p[0] === 1) {
                    p[1] = 0;
                    p[2] = 1;
                }
                if (p[0] === 12 && measuring) {
                    assert.notEqual(
                        p,
                        scratch,
                        "service has a separate packet",
                    );
                    maxGap = Math.max(maxGap, ticks - lastService);
                    lastService = ticks;
                    if (renderSince !== null) {
                        maxRenderGap = Math.max(
                            maxRenderGap,
                            ticks - renderSince,
                        );
                        renderSince = ticks;
                    }
                    services++;
                    servicePhases[phase] = (servicePhases[phase] || 0) + 1;
                    // Observer assertions aren't application work.
                    measuring = false;
                    try {
                        checkService();
                    } finally {
                        measuring = true;
                    }
                    if (fail === "service") return -5;
                }
                if (p[0] === 6 && measuring) {
                    if (renderSince !== null)
                        maxRenderGap = Math.max(
                            maxRenderGap,
                            ticks - renderSince,
                        );
                    renderSince = null;
                    recordings++;
                    if (p[12]) textOnly++;
                    else full++;
                    packets.push(p.slice());
                    if (fail === true) return -6;
                }
                if (p[0] === 3 || p[0] === 14) {
                    scratch = p;
                    takes++;
                    const event = queue.shift();
                    if (!event) return 0;
                    p[1] = 0;
                    p[2] = 1;
                    p[6] = event.code;
                    p[9] = event.scale || 0;
                    p[10] = event.id;
                    p[11] = 1;
                    const encoded = new TextEncoder().encode(event.text || "");
                    new Uint8Array(p.buffer, 64).set(encoded);
                    p[14] = encoded.length;
                    return 1;
                }
                return 0;
            } finally {
                borrowed = false;
            }
        },
    };
    const sourceRoot = process.env.NONA_GUI_RENDER_SOURCE || "src/lib/modules";
    const managed = ["gui-elements", "gui-layout", "gui-scene", "gui"]
        .map((name) =>
            instrument(
                readFileSync(sourceRoot + "/" + name + ".js", "utf8")
                    .replace(/^import [\s\S]*?;\r?\n/gm, "")
                    .replace(/^export \{ Element \};\r?\n/gm, "")
                    .replace(/export (class|function) /g, "$1 "),
                name,
            ),
        )
        .join("\n");
    const decoder = readFileSync("src/lib/modules/string-decoder.js", "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace("export class", "class")
        .replace("export default { StringDecoder };", "");
    const sample = readFileSync("site/samples/gui.linux.mjs", "utf8").replace(
        /^import .*;\r?\n/gm,
        "",
    );
    runInNewContext(
        managed +
            "\nconst originalScene = scene; scene = (...args) => { if (isMeasuring()) layoutCall(); return originalScene(...args); };\n" +
            "\n" +
            instrument(decoder, "decoder") +
            "\n" +
            instrument(sample, "sample") +
            "\nglobalThis.app = {window,logText,log,run,input,root,scrollLog,state,Element};",
        Object.assign(context, {
            isMeasuring: () => measuring,
            layoutCall: () => layouts++,
        }),
    );
    constructing = false;
    if (forceFull)
        context.app.window._renderText = () => context.app.window._render();
    return {
        ...context.app,
        clock: context.performance,
        packets,
        queue,
        encodedValues,
        start() {
            lastService = ticks;
        },
        stop() {
            measuring = false;
            maxGap = Math.max(maxGap, ticks - lastService);
        },
        turn() {
            // The existing scheduler services between stdout callbacks. Measure
            // each synchronous delivery; don't invent one 35-delivery callback.
            maxGap = Math.max(maxGap, ticks - lastService);
            measuring = false;
            poller.service();
            lastService = ticks;
            renderSince = null;
        },
        data(text: string) {
            measuring = true;
            try {
                callbacks.get("data")!(Buffer.from(text));
            } finally {
                measuring = false;
            }
        },
        update(text: string) {
            this.edit(context.app.logText, { text });
        },
        edit(element: any, patch: any) {
            measuring = true;
            try {
                element.update(patch);
            } finally {
                measuring = false;
            }
        },
        fail(value: boolean | "service") {
            fail = value;
        },
        check(callback: () => void) {
            checkService = callback;
        },
        get poller() {
            return poller;
        },
        get scratch() {
            return scratch;
        },
        get takes() {
            return takes;
        },
        receipt() {
            return {
                ticks,
                maxGap,
                maxRenderGap,
                services,
                recordings,
                full,
                textOnly,
                encodes,
                bytes,
                layouts,
                initialEncodes,
                initialTicks,
                phases,
                servicePhases,
            };
        },
    };
}

// Decode all effective native operands, rather than packet offsets, padding or
// the recording-only transaction flag. Per-line Pango draws remain separate.
function effectiveScene(p: Uint32Array) {
    const raw = new Uint8Array(p.buffer),
        view = new DataView(p.buffer);
    const string = (at: number) => {
        const offset = view.getUint32(at, true);
        return offset
            ? new TextDecoder().decode(
                  raw.subarray(offset, raw.indexOf(0, offset)),
              )
            : "";
    };
    return Array.from({ length: p[10]! }, (_, i) => {
        const at = 640 + i * 128;
        return [
            view.getUint32(at, true),
            ...Array.from({ length: 14 }, (_, j) =>
                view.getFloat64(at + 8 + j * 8, true),
            ),
            string(at + 4),
            string(at + 120),
            string(at + 124),
        ];
    });
}

function textRecords(p: Uint32Array) {
    const raw = new Uint8Array(p.buffer),
        view = new DataView(p.buffer),
        records: any[] = [];
    for (let i = 0; i < p[10]!; i++) {
        const at = 640 + i * 128;
        if (view.getUint32(at, true) !== 6) continue;
        const offset = view.getUint32(at + 4, true);
        records.push({
            text: offset
                ? new TextDecoder().decode(
                      raw.subarray(offset, raw.indexOf(0, offset)),
                  )
                : "",
            x: view.getFloat64(at + 8, true),
            y: view.getFloat64(at + 16, true),
        });
    }
    return records;
}

test("GUI growing fixed-height desktop log repaints without full layout or unrelated encoding", (t) => {
    const app = application(),
        reference = application(0, true),
        bounds = JSON.stringify(app.logText.bounds);
    // Real GTK reports its initial scale before the first stdout callback.
    // This establishes the scale of the already committed logical scene.
    app.queue.push({ code: 3, id: 0, scale: 2 });
    assert.equal(app.poller.poll(0), 1);
    app.poller.run(0);
    app.start();
    for (let i = 0; i < 35; i++) {
        app.turn();
        app.data("service stdout " + i + "\n");
        reference.data("service stdout " + i + "\n");
        assert.deepEqual(
            effectiveScene(app.packets.at(-1)!),
            effectiveScene(reference.packets.at(-1)!),
        );
        assert.equal(JSON.stringify(app.logText.bounds), bounds);
        const expected = Array.from(
            { length: Math.min(i + 1, 28) },
            (_, j) => "service stdout " + (Math.max(0, i - 27) + j),
        );
        assert.equal(app.logText.properties.text, expected.join("\n"));
        const records = textRecords(app.packets.at(-1)!).slice(
            -expected.length,
        );
        assert.deepEqual(
            records.map((r) => r.text),
            expected,
        );
        assert.deepEqual(
            records.map((r) => r.y),
            expected.map((_, j) => 236 + j * 26),
        );
    }
    app.stop();
    const receipt = app.receipt();
    t.diagnostic(JSON.stringify(receipt));
    assert.equal(receipt.recordings, 35);
    assert.equal(receipt.full, 0, "fixed-height log never rebuilds controls");
    assert.equal(receipt.layouts, 0);
    assert.equal(receipt.textOnly, 35);
    assert.equal(receipt.encodes, 35);
    assert.equal(
        receipt.initialEncodes,
        15,
        "encode repeated fonts once during initial construction",
    );
    assert.ok(
        receipt.initialTicks < 7623,
        "reduce initial construction work from eacef931",
    );
    assert.deepEqual(
        app.encodedValues,
        Array.from({ length: 35 }, (_, i) =>
            Array.from(
                { length: Math.min(i + 1, 28) },
                (_, j) => "service stdout " + (Math.max(0, i - 27) + j),
            ).join("\n"),
        ),
    );
    assert.equal(receipt.phases["gui-layout"] || 0, 0);
    assert.ok(
        receipt.ticks < 60000,
        "reduce synchronous work on the same sample",
    );
    assert.ok(
        receipt.servicePhases["gui-scene"]! > 0,
        "service within packet writing",
    );
    assert.ok(
        receipt.maxRenderGap <= 260,
        "bounded renderer work, including checkpoint overhead",
    );
    assert.ok(
        receipt.maxGap <= 400,
        "include validation/publication in the delivery work bound",
    );
});

test("GUI packet span repairs preserve every effective operand across text siblings and geometry changes", () => {
    const app = application(),
        reference = application(0, true);
    function tree(a: typeof app) {
        const E = a.Element;
        const texts = [24, "fill", "auto"].map(
            (height, i) =>
                new E("text", {
                    text: ["first", "", "last"][i],
                    height,
                    padding: [1.5, 2, 3, 4.25],
                    lineHeight: 17.3,
                    fontSize: 13.5,
                    fontWeight: 600,
                    fontFamily: "Abel",
                    font: "assets/Abel-Regular.ttf",
                    color: "#11223380",
                    borderWidth: 0.5,
                    background: "#ffffff",
                    radius: 2,
                }),
        );
        const root = new E(
            "column",
            {
                width: 300,
                height: 260,
                padding: 7.5,
                scroll: true,
                scrollX: 3.25,
                scrollY: 9.5,
                gap: 2.5,
            },
            [
                texts[0],
                new E("button", { text: "before" }),
                texts[1],
                new E("image", {
                    src: "assets/image.png",
                    width: 10,
                    height: 10,
                }),
                texts[2],
                new E("entry", { text: "after" }),
            ],
        );
        a.window.setRoot(root);
        return { texts, root };
    }
    const actual = tree(app),
        expected = tree(reference);
    for (const [index, patch, full] of [
        [1, { text: "café 🙂\n\n終わり\n" }, false],
        [0, { text: "\ud800\nwide 界\n" }, false],
        [2, { text: "é".repeat(50) }, false], // intrinsic height, same count
        [2, { text: "é".repeat(16) }, false], // 32 UTF-8 bytes: bounded copy
        [2, { text: "a" + "é".repeat(16) }, false], // 33 bytes: bulk copy
        [2, { text: "\ud800 e\u0301 🐈" }, false], // encoded replacement/combining/astral
        [1, { text: "" }, false],
        [0, { text: "\n" }, false],
        [2, { text: "one\n\ntwo\n" }, true], // intrinsic height changes
        [1, { text: "a\nb", height: 80, lineHeight: 21.5 }, true],
        [1, { text: "🙂\n\n" }, false],
    ] as const) {
        const oldPacket = app.window._scenePacket,
            oldBytes = oldPacket.slice(),
            scene = app.window._scene,
            metadata = JSON.stringify([...scene.textRecords]),
            attached = app.window._attached;
        app.edit(actual.texts[index], patch);
        expected.texts[index].update(patch);
        assert.equal(app.window._scenePacket[12], full ? 0 : 1);
        assert.deepEqual(
            effectiveScene(app.window._scenePacket),
            effectiveScene(reference.window._scenePacket),
        );
        assert.equal(
            JSON.stringify(actual.root.bounds),
            JSON.stringify(expected.root.bounds),
        );
        assert.deepEqual(oldPacket, oldBytes, "independent committed packet");
        assert.equal(
            JSON.stringify([...scene.textRecords]),
            metadata,
            "independent committed metadata",
        );
        if (!full) assert.equal(app.window._attached, attached);
    }
});

test("GUI text span growth retains native command and memory limits with rollback", () => {
    for (const limit of ["commands", "bytes"]) {
        const app = application(),
            E = app.Element,
            target = new E("text", { text: "small", height: 780 });
        const children =
            limit === "commands"
                ? []
                : Array.from(
                      { length: 42 },
                      () =>
                          new E("text", {
                              text: "\u0800".repeat(65535),
                              height: 1,
                          }),
                  );
        app.window.setRoot(new E("stack", {}, [...children, target]));
        const packet = app.window._scenePacket,
            bytes = packet.slice(),
            scene = app.window._scene,
            props = target.properties;
        assert.throws(
            () =>
                app.edit(target, {
                    text:
                        limit === "commands"
                            ? "\n".repeat(16384)
                            : "\u0800".repeat(65535),
                }),
            limit === "commands" ? /command capacity/ : /8 MiB/,
        );
        assert.equal(app.window._scenePacket, packet);
        assert.deepEqual(packet, bytes);
        assert.equal(app.window._scene, scene);
        assert.equal(target.properties, props);
        assert.equal(app.receipt().recordings, 0);
        app.edit(target, { text: "retry\n" });
        assert.equal(app.window._scenePacket[12], 1);
    }
});

test("GUI render checkpoints use elapsed time and leave fast growing-log work unserviced", (t) => {
    const receipts = [];
    for (const stepMs of [0, 1 / 40]) {
        const app = application(stepMs);
        app.start();
        for (let i = 0; i < 35; i++) {
            app.turn();
            app.data("service stdout " + i + "\n");
        }
        app.stop();
        const receipt = app.receipt();
        t.diagnostic(JSON.stringify({ stepMs, ...receipt }));
        assert.equal(receipt.full, 0);
        if (stepMs === 0)
            assert.equal(receipt.services, 0, "no per-command native spinning");
        else {
            assert.ok(
                receipt.services > 0 && receipt.services < 600,
                "faster clock work needs fewer service calls",
            );
            assert.ok(
                receipt.maxRenderGap * stepMs <= 13,
                "same elapsed budget with different per-statement cost",
            );
        }
        receipts.push(receipt);
    }
    assert.equal(receipts[0]!.encodes, receipts[1]!.encodes);
    assert.equal(receipts[0]!.bytes, receipts[1]!.bytes);
});

test("GUI rendering never calls a replaced public clock inside candidate construction", () => {
    const app = application();
    app.clock.now = () =>
        assert.fail("arbitrary public clock callback during rendering");
    app.start();
    app.update("service stdout 0\nservice stdout 1");
    app.stop();
    assert.ok(app.receipt().services > 0);
    assert.deepEqual(
        textRecords(app.window._scenePacket)
            .slice(-2)
            .map((r) => r.text),
        ["service stdout 0", "service stdout 1"],
    );
});

test("GUI native service failure rolls back the private growing-log candidate", () => {
    const app = application(),
        packet = app.window._scenePacket,
        bytes = packet.slice(),
        scene = app.window._scene,
        attached = app.window._attached,
        props = app.logText.properties,
        bounds = JSON.stringify(app.logText.bounds);
    app.fail("service");
    assert.throws(
        () => app.update("service stdout 0\nservice stdout 1"),
        /native service failed/,
    );
    assert.equal(app.logText.properties, props);
    assert.equal(app.window._scene, scene);
    assert.equal(app.window._attached, attached);
    assert.equal(app.window._scenePacket, packet);
    assert.deepEqual(packet, bytes);
    assert.equal(JSON.stringify(app.logText.bounds), bounds);
    app.fail(false);
    app.update("service stdout 0\nservice stdout 1");
    assert.deepEqual(
        textRecords(app.window._scenePacket)
            .slice(-2)
            .map((r) => r.text),
        ["service stdout 0", "service stdout 1"],
    );
});

test("GUI render service preserves committed scene, scratch, ready order and rollback", (t) => {
    const app = application(),
        delivered: string[] = [];
    let queuedDuringBuild = false;
    app.input.on("input", (e: any) => delivered.push("input:" + e.text));
    app.run.on("activate", () => delivered.push("activate"));
    app.input.on("focus", () => delivered.push("focus"));
    app.queue.push(
        { code: 5, id: app.input.id, text: "first" },
        { code: 4, id: app.run.id },
    );
    assert.equal(app.poller.poll(0), 2);
    const scratch = app.scratch!.slice(),
        takes = app.takes;
    const stable = {
        scene: app.window._scene,
        packet: app.window._scenePacket,
        attached: app.window._attached,
        bounds: JSON.stringify(app.root.bounds),
        props: app.logText.properties,
    };
    const bytes = stable.packet.slice();
    app.check(() => {
        if (!queuedDuringBuild) {
            app.queue.push({ code: 7, id: app.input.id });
            queuedDuringBuild = true;
        }
        assert.equal(app.window._scene, stable.scene);
        assert.equal(app.window._scenePacket, stable.packet);
        assert.equal(app.window._attached, stable.attached);
        assert.equal(JSON.stringify(app.root.bounds), stable.bounds);
        assert.deepEqual(app.scratch, scratch);
        assert.equal(app.takes, takes, "service never takes a native event");
        assert.deepEqual(delivered, [], "service never dispatches JS");
        assert.equal(
            app.poller.poll(0),
            0,
            "taken ready enumeration stays owned",
        );
    });
    app.fail(true);
    app.start();
    assert.throws(
        () => app.data("service stdout 0\nservice stdout 1\n"),
        /scene update failed/,
    );
    app.stop();
    assert.equal(app.logText.properties, stable.props);
    assert.equal(app.window._scene, stable.scene);
    assert.equal(app.window._scenePacket, stable.packet);
    assert.equal(app.window._attached, stable.attached);
    assert.deepEqual(stable.packet, bytes);
    const receipt = app.receipt();
    t.diagnostic(JSON.stringify(receipt));
    assert.ok(
        receipt.services > 0,
        "exercise service while the candidate is private",
    );
    app.check(() => {});
    app.fail(false);
    app.logText.update({ text: "café 🙂\n\n終わり\n" });
    assert.deepEqual(
        textRecords(app.window._scenePacket)
            .slice(-4)
            .map((r) => r.text),
        ["café 🙂", "", "終わり", ""],
    );
    app.poller.run(0);
    app.poller.run(1);
    assert.deepEqual(delivered, ["input:first", "activate"]);
    assert.equal(app.input.properties.text, "first");
    assert.equal(app.poller.poll(0), 1);
    app.poller.run(0);
    assert.deepEqual(delivered, ["input:first", "activate", "focus"]);
});
