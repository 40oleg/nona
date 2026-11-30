import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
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

function application(stepMs = 1 / 20) {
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
        borrowed = false;
    const phases: Record<string, number> = {},
        servicePhases: Record<string, number> = {};
    let phase = "",
        poller: any,
        scratch: Uint32Array | undefined,
        checkService = () => {};
    const callbacks = new Map<string, (chunk: Buffer) => void>(),
        queue: { code: number; id: number; text?: string }[] = [],
        packets: Uint32Array[] = [],
        digest = createHash("sha256");
    let encodes = 0,
        bytes = 0,
        takes = 0;
    class Encoder extends TextEncoder {
        override encode(value?: string) {
            const encoded = super.encode(value);
            if (measuring) {
                encodes++;
                bytes += encoded.length;
            }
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
            if (!measuring) return;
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
                    digest.update(new Uint8Array(p.buffer));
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
                    p[9] = 0;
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
            "\n" +
            instrument(decoder, "decoder") +
            "\n" +
            instrument(sample, "sample") +
            "\nglobalThis.app = {window,logText,log,run,input,root,scrollLog,state};",
        context,
    );
    return {
        ...context.app,
        clock: context.performance,
        packets,
        queue,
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
            measuring = true;
            try {
                context.app.logText.update({ text });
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
                phases,
                servicePhases,
                sha256: digest.digest("hex"),
            };
        },
    };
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

test("GUI growing desktop log services native protocols during full layout and packet work", (t) => {
    const app = application(),
        bounds = JSON.stringify(app.logText.bounds);
    app.start();
    for (let i = 0; i < 35; i++) {
        app.turn();
        app.data("service stdout " + i + "\n");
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
    assert.equal(
        receipt.full,
        34,
        "measured fallback still includes full layout and controls",
    );
    assert.equal(receipt.textOnly, 1, "preserve the existing label fast path");
    // Original source/ABI bytes for the exact same 35 growing-log updates.
    assert.equal(
        receipt.sha256,
        "8be358a3f954704ec89f084a8a8901ba2b4ae4a305f88ec31bed1a15bcebab05",
    );
    assert.equal(receipt.encodes, 2748);
    assert.equal(receipt.bytes, 45899);
    assert.ok(
        receipt.phases["gui-layout"]! > 20000,
        "include full recursive layout",
    );
    assert.ok(
        receipt.phases["gui-scene"]! > 20000,
        "include both packet passes and string copying",
    );
    assert.ok(
        receipt.servicePhases["gui-layout"]! > 0,
        "service within layout",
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
        assert.equal(
            receipt.sha256,
            "8be358a3f954704ec89f084a8a8901ba2b4ae4a305f88ec31bed1a15bcebab05",
        );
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
