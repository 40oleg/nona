import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { guiManagedSource } from "./helpers/gui-native.js";

// Managed work counts, not native latency: execute the real controls fixture's
// background callback and update/render/encoder path, replacing only OS edges
// and scheduling. The hosted fixture, real child and acceptance clocks stay intact.
function controls(textOnly = true, source = guiManagedSource) {
    let count = false,
        failure = false,
        generation = 0,
        onRecord: (() => void) | undefined;
    const work = {
        splits: 0,
        maps: 0,
        mappedLines: 0,
        dispatchSearches: 0,
        encodes: 0,
        encodedBytes: 0,
        recordings: 0,
    };
    class Encoder extends TextEncoder {
        override encode(text?: string) {
            const bytes = super.encode(text);
            if (count) {
                work.encodes++;
                work.encodedBytes += bytes.length;
            }
            return bytes;
        }
    }
    const context: any = {
        TextEncoder: Encoder,
        TextDecoder,
        // Substitute only the existing native transcoder leaf. The production
        // sizing, view construction, writer, packet and ownership paths run.
        __nonaRegexpVm: {
            utf8Encode(value: string, destination?: Uint8Array) {
                const bytes = new TextEncoder().encode(value);
                if (destination) destination.set(bytes);
                return bytes.length;
            },
        },
        performance: { now: () => 0 },
        process: { execPath: "/app/demo", env: {}, exit() {} },
        console: { log() {}, error() {} },
        setTimeout() {
            return 1;
        },
        clearTimeout() {},
        spawn() {
            return { stdout: { on() {} }, on() {}, kill() {} };
        },
        __nonaIoLoop() {},
        __nonaGui(packet: Uint32Array) {
            if (packet[0] === 1) {
                packet[1] = 0;
                packet[2] = ++generation;
            }
            if (count && packet[0] === 6) {
                work.recordings++;
                if (textOnly)
                    assert.equal(packet[12], 1, "recording-only native turn");
                onRecord?.();
                if (failure) return -6;
            }
            return 0;
        },
        observe(op: keyof typeof work, n = 1) {
            if (count) work[op] += n;
        },
    };
    runInNewContext(
        `
const split = String.prototype.split, map = Array.prototype.map,
    includes = Array.prototype.includes;
String.prototype.split = function(...args) { observe('splits'); return split.apply(this,args); };
Array.prototype.map = function(...args) { observe('maps'); observe('mappedLines',this.length); return map.apply(this,args); };
Array.prototype.includes = function(...args) { observe('dispatchSearches'); return includes.apply(this,args); };
`,
        context,
    );
    const fixture = readFileSync(
        "tests/fixtures/gui/controls.mjs",
        "utf8",
    ).replace(/^import .*;\r?\n/gm, "");
    runInNewContext(
        source +
            "\n" +
            fixture +
            `
globalThis.api = { label, entry, run, window, state, background, stop };
`,
        context,
    );
    return {
        ...context.api,
        work,
        measure() {
            count = true;
        },
        fail(value: boolean) {
            failure = value;
        },
        onRecord(callback: () => void) {
            onRecord = callback;
        },
        flush: () => runInNewContext("void 0", context),
    };
}

test("GUI repeated controls text redraw avoids generic dispatch and line arrays", async (t) => {
    const app = controls(),
        snapshot = app.label.properties,
        firstPacket = app.window._scenePacket,
        firstBytes = firstPacket.slice(),
        scene = app.window._scene,
        attached = app.window._attached;
    app.measure();
    // Job 141653570078: all 63 real redraws use Background 1 .. Background 63.
    for (let tick = 1; tick <= 63; tick++) {
        app.background();
        await app.flush();
        assert.equal(app.label.properties.text, "Background " + tick);
        assert.ok(Object.isFrozen(app.label.properties));
        assert.ok(
            Buffer.from(app.window._scenePacket.buffer).includes(
                Buffer.from("Background " + tick + "\0"),
            ),
        );
    }
    assert.equal(snapshot.text, "Background progress");
    assert.deepEqual(
        firstPacket,
        firstBytes,
        "committed packet is never edited",
    );
    assert.equal(app.window._scene, scene);
    assert.equal(app.window._attached, attached);
    t.diagnostic(JSON.stringify(app.work));
    assert.equal(app.work.recordings, 63);
    assert.equal(app.work.encodes, 0);
    assert.equal(app.work.encodedBytes, 0);
    assert.equal(app.work.splits, 0, "one-line redraw needs no line array");
    assert.equal(
        app.work.maps,
        0,
        "one-line redraw needs no encoded-line array",
    );
    assert.equal(
        app.work.dispatchSearches,
        0,
        "known text needs no property dispatch",
    );
    app.stop(0);
});

test("GUI short strings preserve encoder packet bytes through real controls reopen and fallback", async (t) => {
    // Same renderer and fixture; force only string preparation through the
    // encoder in the reference. Compare complete committed packets, not logs.
    const encodedSource = guiManagedSource.replace("sceneUtf8 &&", "false &&");
    assert.notEqual(encodedSource, guiManagedSource);
    const app = controls(false),
        reference = controls(false, encodedSource);
    const same = () => {
        assert.deepEqual(
            Buffer.from(app.window._scenePacket.buffer),
            Buffer.from(reference.window._scenePacket.buffer),
        );
        assert.equal(
            JSON.stringify(app.label.bounds),
            JSON.stringify(reference.label.bounds),
        );
    };
    same();
    for (const a of [app, reference]) a.measure();
    // Candidate trace: 44 real background callbacks before chooser 3's result.
    for (let i = 0; i < 44; i++) {
        for (const a of [app, reference]) {
            a.background();
            await a.flush();
        }
        same();
    }
    const saved = app.window._scenePacket,
        bytes = saved.slice(),
        session = app.window._session,
        epoch = app.window._attached.get(app.entry.id).epoch;
    for (const a of [app, reference]) {
        a.window.close();
        assert.equal(a.window._scenePacket, null);
        a.label.update({ text: "closed update" });
        a.entry.update({ text: "closed entry", accessibleName: "new name" });
        a.window.open();
    }
    same();
    assert.notEqual(app.window._session, session);
    assert.ok(app.window._session.generation > session.generation);
    assert.ok(app.window._attached.get(app.entry.id).epoch > epoch);
    assert.deepEqual(packetTexts(app.window._scenePacket), ["closed update"]);
    assert.ok(
        Buffer.from(app.window._scenePacket.buffer).includes(
            Buffer.from("closed entry\0"),
        ),
    );
    assert.deepEqual(saved, bytes);
    // Every cold string and recurring label in this actual fixture is bounded
    // ASCII. Fresh ownership still builds and commits all controls and paint.
    assert.equal(app.work.encodes, 0);
    assert.ok(reference.work.encodes > 44);
    t.diagnostic(JSON.stringify({ direct: app.work, encoded: reference.work }));
    for (const a of [app, reference]) {
        a.window._width = 420;
        a.window._height = 360;
        a.window._render(true);
    }
    same();
    for (const a of [app, reference])
        a.entry.update({ text: "日本語", accessibleName: "é name" });
    same();
    for (const text of [
        "",
        "a".repeat(32),
        "a".repeat(33),
        "tab\treturn\rDEL\x7f",
        "é".repeat(16),
        "日本語 é 🐈",
        "\ud800",
        "\udc00",
        "a\nb\n",
        "short",
        "x".repeat(5000),
        "short again",
    ]) {
        for (const a of [app, reference]) a.label.update({ text });
        same();
    }
    for (const a of [app, reference]) {
        a.fail(true);
        const previous = a.window._scenePacket;
        assert.throws(
            () => a.label.update({ text: "uncommitted" }),
            /scene update failed/,
        );
        assert.equal(a.window._scenePacket, previous);
        a.fail(false);
        a.window.close();
        a.window.open();
    }
    same();
    for (const a of [app, reference]) a.stop(0);
});

test("GUI text getter publication preserves every old snapshot on success and native failure", () => {
    for (const fail of [false, true]) {
        const app = controls(),
            packet = app.window._scenePacket,
            bytes = packet.slice();
        let published: any,
            reads = 0;
        let candidate: any;
        app.measure();
        app.fail(fail);
        app.onRecord(() => {
            candidate = app.label.properties;
        });
        const update = () =>
            app.label.update({
                get text() {
                    reads++;
                    published = app.label.properties;
                    return "new";
                },
            });
        if (fail) assert.throws(update, /scene update failed/);
        else update();
        assert.equal(reads, 1);
        assert.ok(Object.isFrozen(published));
        assert.equal(published.text, "Background progress");
        assert.ok(Object.isFrozen(candidate));
        assert.equal(
            candidate.text,
            "new",
            "even a failed published candidate keeps its value",
        );
        assert.deepEqual(packet, bytes);
        assert.equal(
            app.label.properties.text,
            fail ? "Background progress" : "new",
        );
        if (fail) {
            assert.equal(app.label.properties, published);
            assert.equal(app.window._scenePacket, packet);
        } else assert.notEqual(app.label.properties, published);
        app.fail(false);
        app.onRecord(() => {});
        app.label.update({ text: "retry" });
        assert.equal(published.text, "Background progress");
        assert.equal(
            candidate.text,
            "new",
            "later updates cannot reuse a published candidate",
        );
        assert.equal(app.label.properties.text, "retry");
        app.stop(0);
    }
});

test("GUI repeated text edits publish complete plain snapshots and preserve getter transactions", () => {
    const app = controls(false),
        original = app.label.properties,
        keys = Reflect.ownKeys(original),
        prototype = Object.getPrototypeOf(original),
        reads: string[] = [];
    app.measure();
    // No public snapshot between these private revisions.
    for (let i = 0; i < 80; i++) app.label.update({ text: "private " + i });
    const latest = app.label.properties;
    assert.equal(latest, app.label.properties);
    assert.equal(Object.getPrototypeOf(latest), prototype);
    assert.equal(Object.getPrototypeOf(prototype), null);
    assert.deepEqual(Reflect.ownKeys(latest), keys);
    for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(latest, key)!;
        assert.equal(descriptor.enumerable, true);
        assert.equal(descriptor.writable, false);
        assert.equal(descriptor.configurable, false);
        assert.equal(descriptor.get, undefined);
        if (key !== "text") assert.equal(latest[key], original[key]);
    }
    assert.equal(latest.text, "private 79");
    assert.equal(original.text, "Background progress");
    const fault = new Error("getter fault");
    assert.throws(
        () =>
            app.label.update({
                get text() {
                    reads.push("text");
                    return "candidate";
                },
                get color() {
                    reads.push("color");
                    throw fault;
                },
                get height() {
                    reads.push("height");
                    return 28;
                },
            }),
        (error) => error === fault,
    );
    assert.deepEqual(reads, ["text", "color"]);
    assert.equal(app.label.properties, latest);
    app.label.update({
        get text() {
            reads.push("text2");
            return "styled";
        },
        get color() {
            reads.push("color2");
            return "#abcdef";
        },
    });
    assert.deepEqual(reads, ["text", "color", "text2", "color2"]);
    const styled = app.label.properties;
    app.fail(true);
    let published: any;
    assert.throws(
        () =>
            app.label.update({
                get text() {
                    published = app.label.properties;
                    app.label.update({
                        get text() {
                            throw fault;
                        },
                    });
                    return "unreachable";
                },
            }),
        (error) => error === fault,
    );
    assert.equal(app.label.properties, styled);
    assert.equal(published, styled);
    assert.throws(
        () => app.label.update({ text: "failed", height: 48 }),
        /scene update failed/,
    );
    assert.equal(app.label.properties, styled);
    assert.equal(styled.height, 24);
    assert.equal(latest.text, "private 79");
    app.fail(false);
    app.label.update({ height: 32 });
    assert.equal(
        app.label.properties.text,
        "styled",
        "full layout uses the current private text",
    );
    assert.deepEqual(packetTexts(app.window._scenePacket), ["styled"]);
    app.stop(0);
});

function packetTexts(packet: Uint32Array) {
    const view = new DataView(packet.buffer),
        raw = new Uint8Array(packet.buffer),
        result: string[] = [];
    for (let i = 0; i < packet[10]!; i++) {
        const start = 640 + i * 128;
        if (view.getUint32(start, true) !== 6) continue;
        const offset = view.getUint32(start + 4, true);
        let end = offset;
        while (raw[end]) end++;
        result.push(
            offset ? new TextDecoder().decode(raw.subarray(offset, end)) : "",
        );
    }
    return result;
}

test("GUI single-line redraw validates strings and uses UTF-8 capacity including the terminator", () => {
    const app = controls(),
        original = app.label.properties,
        committed = app.window._scenePacket;
    for (const text of [null, 1, {}, "bad\0text", "x".repeat(65536)]) {
        assert.throws(() => app.label.update({ text }), /GUI string/);
        assert.equal(app.label.properties, original);
        assert.equal(app.window._scenePacket, committed);
    }
    for (const patch of [
        ["text"],
        { text: "ok", unknown: true },
        { text: "ok", fontSize: 0 },
    ]) {
        assert.throws(() => app.label.update(patch));
        assert.equal(app.label.properties, original);
        assert.equal(app.window._scenePacket, committed);
    }
    // Initial "Background progress" has a 19-byte payload plus its NUL slot.
    for (const [text, decoded] of [
        ["", ""],
        ["é 🐈", "é 🐈"],
        ["\ud800", "�"],
        ["é".repeat(9) + "a", "é".repeat(9) + "a"],
    ]) {
        app.label.update({ text });
        assert.equal(app.window._scenePacket[12], 1);
        assert.deepEqual(packetTexts(app.window._scenePacket), [decoded]);
    }
    app.label.update({ text: "é".repeat(10) });
    assert.equal(
        app.window._scenePacket[12],
        1,
        "UTF-8 storage growth reuses geometry",
    );
    assert.deepEqual(packetTexts(app.window._scenePacket), ["é".repeat(10)]);
    app.label.update({ text: "a\nb" });
    assert.equal(
        app.window._scenePacket[12],
        1,
        "fixed height permits changed line count",
    );
    app.label.update({ text: "c\n" });
    assert.equal(
        app.window._scenePacket[12],
        1,
        "multiline path still reuses slots",
    );
    assert.deepEqual(packetTexts(app.window._scenePacket), ["c", ""]);
    app.label.update({ text: "short" });
    assert.equal(
        app.window._scenePacket[12],
        1,
        "fixed height permits two lines to one",
    );
    assert.deepEqual(packetTexts(app.window._scenePacket), ["short"]);
    app.label.update({ text: "x".repeat(60000) });
    const large = app.window._scenePacket.byteLength;
    app.label.update({ text: "short" });
    assert.ok(
        app.window._scenePacket.byteLength < large - 50000,
        "large shrink releases old payload rather than retaining a high-water allocation",
    );
    assert.deepEqual(packetTexts(app.window._scenePacket), ["short"]);
    assert.equal(original.text, "Background progress");
    app.stop(0);
});
