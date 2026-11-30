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
    function visit(
        node: any,
        parent?: any,
        key?: string,
        checkpoint = false,
        workPhase = phase,
    ) {
        if (!node || typeof node !== "object") return;
        if (
            node.type === "FunctionDeclaration" &&
            node.id?.name === "appendLog"
        )
            workPhase = "framing";
        checkpoint ||=
            (node.type === "FunctionDeclaration" &&
                node.id?.name === "serviceScene") ||
            (node.type === "ExpressionStatement" &&
                node.expression?.callee?.name === "serviceScene");
        const step = `step(${JSON.stringify(checkpoint ? "checkpoint" : workPhase)});`;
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
                for (const child of value)
                    visit(child, node, k, checkpoint, workPhase);
            else if (value && typeof value === "object")
                visit(value, node, k, checkpoint, workPhase);
        }
    }
    visit(tree);
    for (const edit of edits.sort((a, b) => b.at - a.at))
        source = source.slice(0, edit.at) + edit.text + source.slice(edit.at);
    return source;
}

// Execute the pinned production .set body, rather than V8's implementation.
// The bridge supplies only its native leaves. Counts include managed builtin
// statements; native validation, allocation, byte copying and GC need hosted
// compiled measurements and are not assigned fictional statement costs here.
const binaryData = readFileSync("src/lib/runtime/binary-data.js", "utf8");
const setNode = (
    parsers.babel.parse(binaryData, {} as any) as any
).program.body.find(
    (node: any) =>
        node.expression?.callee?.object?.name === "Object" &&
        node.expression?.callee?.property?.name === "defineProperty" &&
        node.expression?.arguments?.[1]?.value === "set",
);
assert.ok(setNode, "production typed setter must be inspected when it changes");
const pinnedSet = instrument(
    binaryData.slice(setNode.start, setNode.end),
    "typed-set",
);
const binaryTree = (parsers.babel.parse(binaryData, {} as any) as any).program
    .body;
const pinnedViews = binaryTree
    .filter(
        (node: any) =>
            ["typedArraySpeciesCreateView", "typedArrayRelativeIndex"].includes(
                node.expression?.left?.property?.name,
            ) || node.expression?.arguments?.[1]?.value === "subarray",
    )
    .map((node: any) =>
        instrument(binaryData.slice(node.start, node.end), "typed-view"),
    )
    .join("\n");

function application(stepMs = 1 / 20, forceFull = false, builtinClock = false) {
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
    const copies = {
        sets: 0,
        views: 0,
        bytes: 0,
        runtimeStatements: 0,
        directViews: 0,
        moves: 0,
        moveBytes: 0,
        maxMove: 0,
        sameBufferSets: 0,
    };
    let renderWorkSince: number | null = null,
        maxWorkGap = 0;
    const workNow = () => ticks + copies.runtimeStatements;
    const stringWork = { searches: 0, splits: 0, splitParts: 0 };
    const serviceWork: { ticks: number; builtin: number; phase: string }[] = [];
    const paintEntries: { ticks: number; builtin: number }[] = [];
    const events: any[] = [];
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
        performance: {
            now: () =>
                (ticks + (builtinClock ? copies.runtimeStatements : 0)) *
                stepMs,
        },
        process: { pid: 42, env: {}, execPath: "/app/desktop" },
        console: {
            log(value: string) {
                events.push(JSON.parse(value));
            },
        },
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
            // Keep the original renderer clock/bounds comparable. Builtin work
            // is measured separately, including any selected per-word loops.
            if (name === "typed-set" || name === "typed-view") {
                if (measuring) copies.runtimeStatements++;
                return;
            }
            if (!measuring) {
                if (constructing) initialTicks++;
                return;
            }
            if (name === "gui" && renderSince === null) {
                renderSince = ticks;
                renderWorkSince = workNow();
                paintEntries.push({ ticks, builtin: copies.runtimeStatements });
            }
            if (name !== "checkpoint") phase = name;
            phases[name] = (phases[name] || 0) + 1;
            ticks++;
        },
        copyWork(kind: "sets" | "views", bytes: number) {
            if (measuring) {
                copies[kind]++;
                if (kind === "sets") copies.bytes += bytes;
            }
        },
        directView() {
            if (measuring) copies.directViews++;
        },
        moveWork(bytes: number) {
            if (measuring) {
                copies.moves++;
                copies.moveBytes += bytes;
                copies.maxMove = Math.max(copies.maxMove, bytes);
            }
        },
        sameBufferSet() {
            if (measuring) copies.sameBufferSets++;
        },
        stringWork(kind: "searches" | "splits" | "splitParts", count: number) {
            if (measuring && phase === "framing") stringWork[kind] += count;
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
                    if (renderWorkSince !== null) {
                        maxWorkGap = Math.max(
                            maxWorkGap,
                            workNow() - renderWorkSince,
                        );
                        renderWorkSince = workNow();
                    }
                    serviceWork.push({
                        ticks,
                        builtin: copies.runtimeStatements,
                        phase,
                    });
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
                    if (renderWorkSince !== null)
                        maxWorkGap = Math.max(
                            maxWorkGap,
                            workNow() - renderWorkSince,
                        );
                    renderWorkSince = null;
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
    const sample = readFileSync(
        process.env.NONA_GUI_SAMPLE_SOURCE || "site/samples/gui.linux.mjs",
        "utf8",
    ).replace(/^import .*;\r?\n/gm, "");
    runInNewContext(
        `const stringIndex = String.prototype.indexOf, stringLastIndex = String.prototype.lastIndexOf,
    stringSplit = String.prototype.split;
String.prototype.indexOf = function(...args) { stringWork('searches',1); return stringIndex.apply(this,args); };
String.prototype.lastIndexOf = function(...args) { stringWork('searches',1); return stringLastIndex.apply(this,args); };
String.prototype.split = function(...args) { const result=stringSplit.apply(this,args); stringWork('splits',1); stringWork('splitParts',result.length); return result; };
const typedPrototype = Object.getPrototypeOf(Uint8Array.prototype),
    nativeTypedSet = typedPrototype.set, nativeMove = typedPrototype.copyWithin,
    tagGetter = Object.getOwnPropertyDescriptor(typedPrototype, Symbol.toStringTag).get;
const __nonaRegexpVm = {
    safeCall: (fn, receiver, ...args) => Reflect.apply(fn, receiver, args),
    typedArrayValues: typedPrototype.values,
    typedArrayLength: Object.getOwnPropertyDescriptor(typedPrototype, 'length').get,
    typedArrayBuffer: Object.getOwnPropertyDescriptor(typedPrototype, 'buffer').get,
    typedArrayRawByteOffset: value => value.byteOffset,
    typedArrayRawLength: (value, tracking) => tracking ? false : value.length,
    typedArrayDefaultConstructor: value => globalThis[Reflect.apply(tagGetter, value, [])],
    isTypedArray: value => ArrayBuffer.isView(value) && !(value instanceof DataView),
    arrayBufferTrunc: Math.trunc, arrayBufferMin: Math.min, arrayBufferMax: Math.max,
    bufferRangeError: RangeError, bufferTypeError: TypeError,
    arrayBufferCopy: (source, target, start, length, offset = 0) =>
        nativeTypedSet.call(new NativeBytes(target), new NativeBytes(source, start, length), offset)
};\n` +
            pinnedSet +
            pinnedViews +
            `\nconst typedSet = typedPrototype.set, typedSubarray = typedPrototype.subarray;
typedPrototype.set = function(source, offset) {
    copyWork('sets', source.byteLength || 0);
    if (source.buffer === this.buffer) sameBufferSet();
    return typedSet.call(this, source, offset);
};
typedPrototype.subarray = function(start, end) {
    copyWork('views', 0);
    return typedSubarray.call(this, start, end);
};
typedPrototype.copyWithin = function(target, start, end) {
    moveWork(Math.min(end-start,this.length-target)*this.BYTES_PER_ELEMENT);
    return nativeMove.call(this,target,start,end);
};
const NativeBytes = Uint8Array;
globalThis.Uint8Array = new Proxy(NativeBytes, {construct(target,args) {
    if(args.length === 3) directView();
    return Reflect.construct(target,args);
}});\n` +
            managed +
            "\nconst originalScene = scene; scene = (...args) => { if (isMeasuring()) layoutCall(); return originalScene(...args); };\n" +
            "\n" +
            instrument(decoder, "decoder") +
            "\n" +
            instrument(sample, "sample") +
            "\nglobalThis.app = {window,logText,log,run,input,status,root,scrollLog,state,Element,activate,get lines(){return lines;}};",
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
        events,
        serviceWork,
        paintEntries,
        activate() {
            measuring = true;
            try {
                context.app.activate();
            } finally {
                measuring = false;
            }
        },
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
                maxWorkGap,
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
                copies,
                stringWork,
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

for (const first of [19, 24, 28])
    test(`GUI cold ${first}-line packet bounds bulk preparation and its finite service tail`, (t) => {
        const app = application(1 / 20, false, true),
            reference = application(0, true);
        const packet = app.window._scenePacket,
            saved = packet.slice();
        const scene = app.window._scene,
            metadata = JSON.stringify([...scene.textRecords]);
        app.check(() => {
            assert.equal(app.window._scenePacket, packet);
            assert.equal(app.window._scene, scene);
            assert.deepEqual(packet, saved);
            assert.equal(JSON.stringify([...scene.textRecords]), metadata);
        });
        const chunk =
            Array.from({ length: first }, (_, i) => "service stdout " + i).join(
                "\n",
            ) + "\n";
        app.data(chunk);
        reference.data(chunk);
        app.stop();
        const receipt = app.receipt();
        t.diagnostic(JSON.stringify({ first, ...receipt }));
        assert.deepEqual(
            effectiveScene(app.window._scenePacket),
            effectiveScene(reference.window._scenePacket),
        );
        assert.equal(
            receipt.copies.views,
            0,
            "private fixed buffers do not need species preparation",
        );
        assert.ok(
            receipt.copies.sets <= 8,
            "bounded template preparation independent of burst line count",
        );
        assert.ok(
            receipt.ticks + receipt.copies.runtimeStatements < 1600,
            "reduce total cold work, including selected builtin preparation and service checks",
        );
        assert.equal(
            receipt.copies.sameBufferSets,
            0,
            "avoid the selected managed same-buffer element loops",
        );
        assert.ok(
            receipt.copies.maxMove <= 4096,
            "bounded native replication between checkpoints",
        );
        assert.ok(
            receipt.maxWorkGap <= 260,
            "include selected builtin work and the finite recording tail",
        );
    });

for (const first of [19, 24])
    test(`GUI cold first ${first}-line stdout burst and first application status avoid redundant framing and relocation`, (t) => {
        const app = application(),
            reference = application(0, true);
        const snapshots: {
            packet: Uint32Array;
            bytes: Uint32Array;
            scene: any;
            metadata: string;
        }[] = [];
        const profiles: any[] = [];
        function observe(name: string, action: (a: typeof app) => void) {
            const before = structuredClone(app.receipt()),
                serviceAt = app.serviceWork.length,
                paintAt = app.paintEntries.length;
            snapshots.push({
                packet: app.window._scenePacket,
                bytes: app.window._scenePacket.slice(),
                scene: app.window._scene,
                metadata: JSON.stringify([...app.window._scene.textRecords]),
            });
            app.turn();
            action(app);
            action(reference);
            app.stop();
            const after = structuredClone(app.receipt());
            const phases = Object.fromEntries(
                Object.keys(after.phases).map((k) => [
                    k,
                    (after.phases[k] || 0) - (before.phases[k] || 0),
                ]),
            );
            const profile = {
                name,
                phases,
                statements: after.ticks - before.ticks,
                builtin:
                    after.copies.runtimeStatements -
                    before.copies.runtimeStatements,
                sets: after.copies.sets - before.copies.sets,
                searches:
                    after.stringWork.searches - before.stringWork.searches,
                beforePaint: app.paintEntries
                    .slice(paintAt, paintAt + 1)
                    .map(
                        (s: { ticks: number; builtin: number }) =>
                            s.ticks -
                            before.ticks +
                            s.builtin -
                            before.copies.runtimeStatements,
                    ),
                firstService: app.serviceWork
                    .slice(serviceAt, serviceAt + 1)
                    .map(
                        (s: { ticks: number; builtin: number }) =>
                            s.ticks -
                            before.ticks +
                            s.builtin -
                            before.copies.runtimeStatements,
                    ),
            };
            profiles.push(profile);
            assert.deepEqual(
                effectiveScene(app.window._scenePacket),
                effectiveScene(reference.window._scenePacket),
            );
            assert.equal(app.window._scenePacket[12], 1);
            assert.equal(after.layouts, 0);
            return profile;
        }
        let next = 0;
        function burst(count: number) {
            const records = Array.from(
                { length: count },
                () => "service stdout " + next++,
            );
            return observe("stdout-" + count, (a) =>
                a.data(records.join("\n") + "\n"),
            );
        }
        const cold = burst(first);
        assert.equal(app.events.at(-1).type, "stdout");
        assert.equal(app.events.at(-1).lines, first);
        const firstStatus = observe("first-status", (a) => a.activate());
        assert.equal(app.status.properties.text, "Actions: 1 · gateway");
        assert.equal(app.events.at(-1).type, "state");
        assert.equal(app.events.at(-1).lines, first);
        const later = first === 19 ? [95, 59] : [62];
        for (const count of later) burst(count);
        observe("later-status", (a) => a.activate());
        assert.deepEqual(
            app.events
                .filter((e: any) => e.type === "stdout" || e.type === "state")
                .map((e: any) => [e.type, e.lines]),
            [
                ["stdout", first],
                ["state", first],
                ...later.map((_, i) => [
                    "stdout",
                    first + later.slice(0, i + 1).reduce((a, b) => a + b, 0),
                ]),
                ["state", next],
            ],
        );
        assert.equal(
            app.logText.properties.text,
            Array.from(
                { length: 28 },
                (_, i) => "service stdout " + (next - 28 + i),
            ).join("\n"),
        );
        for (const snapshot of snapshots) {
            assert.deepEqual(snapshot.packet, snapshot.bytes);
            assert.equal(
                JSON.stringify([...snapshot.scene.textRecords]),
                snapshot.metadata,
            );
        }
        t.diagnostic(JSON.stringify({ first, profiles }));
        assert.equal(
            cold.searches,
            0,
            "small first burst needs no per-line managed searches",
        );
        assert.ok(
            (cold.phases.framing || 0) < 45,
            "bounded work before the first paint service point",
        );
        assert.ok(
            firstStatus.sets <= 3,
            "first status growth must avoid unrelated relocation copies",
        );
        assert.ok(
            firstStatus.statements + firstStatus.builtin < 200,
            "improve the cold first status, not only warmed reuse",
        );
    });

test("GUI replicated text templates preserve divergent kept records, fonts and line operands", () => {
    for (const fonts of [
        { fontFamily: "" },
        { fontFamily: "sans" },
        { fontFamily: "", font: "/app/assets/Abel-Regular.ttf" },
        { fontFamily: "Abel", font: "/app/assets/Abel-Regular.ttf" },
    ]) {
        const app = application(),
            reference = application(0, true);
        function tree(a: typeof app) {
            const label = new a.Element("text", {
                text: "x",
                height: 160,
                lineHeight: 17.5,
                ...fonts,
            });
            a.window.setRoot(
                new a.Element("column", {}, [
                    new a.Element("text", { text: "before café" }),
                    label,
                    new a.Element("text", { text: "after 🐈" }),
                    new a.Element("entry", { text: "control" }),
                ]),
            );
            return label;
        }
        const actual = tree(app),
            expected = tree(reference);
        const previousEnd = app.window._scene.bytes;
        app.edit(actual, { text: "appended short label" });
        reference.edit(expected, { text: "appended short label" });
        assert.equal(
            app.window._scene.textRecords.get(actual).start,
            previousEnd,
            "grow the edited span itself from its relocated tail position",
        );
        assert.deepEqual(
            effectiveScene(app.window._scenePacket),
            effectiveScene(reference.window._scenePacket),
        );
        // Shrink, grow by one, grow by a non-power of two, cross the 32-record
        // move bound, then reuse a packed span with empty/trailing UTF-8 lines.
        for (const count of [3, 2, 19, 24, 28, 129, 130, 1, 0, 4]) {
            const text = Array.from({ length: count }, (_, i) =>
                i % 3 ? "é 🐈 é \ud800 " + i : "",
            ).join("\n");
            const before = app.window._scenePacket,
                saved = before.slice();
            app.edit(actual, { text });
            reference.edit(expected, { text });
            assert.deepEqual(
                effectiveScene(app.window._scenePacket),
                effectiveScene(reference.window._scenePacket),
            );
            assert.deepEqual(before, saved);
            assert.equal(app.window._scenePacket[12], 1);
        }
        assert.equal(app.receipt().copies.sameBufferSets, 0);
        assert.ok(app.receipt().copies.maxMove <= 4096);
        assert.ok(app.receipt().copies.moves > 0);
    }
});

test("GUI cold status growth rolls back appended bytes and metadata on recording failure", () => {
    const app = application(0),
        reference = application(0, true);
    const burst =
        Array.from({ length: 24 }, (_, i) => "service stdout " + i).join("\n") +
        "\n";
    app.data(burst);
    reference.data(burst);
    const packet = app.window._scenePacket,
        bytes = packet.slice(),
        scene = app.window._scene,
        metadata = JSON.stringify([...scene.textRecords]),
        props = app.status.properties,
        attached = app.window._attached;
    app.fail(true);
    assert.throws(() => app.activate(), /scene update failed/);
    assert.equal(app.status.properties, props);
    assert.equal(app.window._scenePacket, packet);
    assert.deepEqual(packet, bytes);
    assert.equal(app.window._scene, scene);
    assert.equal(JSON.stringify([...scene.textRecords]), metadata);
    assert.equal(app.window._attached, attached);
    assert.ok(
        !app.events.some((e: any) => e.type === "state"),
        "state is acknowledged only after a successful recording",
    );
    app.fail(false);
    // The sample's action counter advances before update; retry using the exact
    // first status so both candidates remain comparable after the failed action.
    app.edit(app.status, { text: "Actions: 1 · gateway" });
    reference.activate();
    assert.deepEqual(
        effectiveScene(app.window._scenePacket),
        effectiveScene(reference.window._scenePacket),
    );
    app.data("more\n\n最後\n");
    reference.data("more\n\n最後\n");
    assert.deepEqual(
        effectiveScene(app.window._scenePacket),
        effectiveScene(reference.window._scenePacket),
    );
});

test("GUI production desktop interleaves growing log and UTF-8 status with bounded packet preparation", (t) => {
    const app = application(0),
        reference = application(0, true);
    const intervals: Record<
        string,
        { updates: number; statements: number; sets: number }
    > = {};
    const snapshots: {
        packet: Uint32Array;
        bytes: Uint32Array;
        scene: any;
        metadata: string;
    }[] = [];
    const edit = (
        name: "status" | "logText",
        text: string,
        mode = name as string,
    ) => {
        const before = app.receipt(),
            statements = before.ticks + before.copies.runtimeStatements,
            sets = before.copies.sets;
        app.edit(app[name], { text });
        const after = app.receipt(),
            interval = (intervals[mode] ||= {
                updates: 0,
                statements: 0,
                sets: 0,
            });
        interval.updates++;
        interval.statements +=
            after.ticks + after.copies.runtimeStatements - statements;
        interval.sets += after.copies.sets - sets;
        reference.edit(reference[name], { text });
        assert.deepEqual(
            effectiveScene(app.window._scenePacket),
            effectiveScene(reference.window._scenePacket),
        );
        assert.equal(app.window._scenePacket[12], 1);
    };
    for (let tick = 0; tick < 36; tick++) {
        const lines = Array.from(
            { length: Math.min(tick + 1, 28) },
            (_, i) => "service stdout " + (tick + i) + " café 🐈",
        );
        edit(
            "logText",
            lines.join("\n"),
            tick < 28 ? "log-line-growth" : "log-stable-count",
        );
        edit("status", "Actions: " + tick + " · " + "界".repeat(tick % 12));
        // Inspect every earlier recording and metadata after later growth/shrink.
        if (tick % 9 === 0)
            snapshots.push({
                packet: app.window._scenePacket,
                bytes: app.window._scenePacket.slice(),
                scene: app.window._scene,
                metadata: JSON.stringify([...app.window._scene.textRecords]),
            });
    }
    // Fixed-height count changes, trailing/empty lines and short regular writes
    // on a production-sized packet, interleaved with unrelated labels.
    for (const text of [
        "x\n\n終わり\n",
        "",
        "x".repeat(300),
        "é",
        "\n",
        "é 🐈",
    ]) {
        edit("logText", text);
        edit("status", "Actions: 999 · 日本語");
    }
    for (const snapshot of snapshots) {
        assert.deepEqual(snapshot.packet, snapshot.bytes);
        assert.equal(
            JSON.stringify([...snapshot.scene.textRecords]),
            snapshot.metadata,
        );
    }
    const cost = app.receipt();
    t.diagnostic(JSON.stringify(cost));
    t.diagnostic(JSON.stringify(intervals));
    assert.ok(
        cost.copies.sets < 600,
        "avoid preparing tiny typed copies for every retained line",
    );
    assert.ok(
        cost.ticks + cost.copies.runtimeStatements < 45000,
        "reduce managed renderer plus selected builtin work on the same desktop shape",
    );
});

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

test("GUI reserved text compacts on demand when a fresh scene fits the byte cap", () => {
    const app = application(0),
        reference = application(0, true);
    for (const a of [app, reference]) {
        const E = a.Element;
        const labels = [
            new E("text", { text: "first", height: 1 }),
            new E("text", { text: "small", height: 1 }),
        ];
        a.window.setRoot(
            new E("stack", {}, [
                ...Array.from(
                    { length: 42 },
                    () =>
                        new E("text", {
                            text: "\u0800".repeat(65535),
                            height: 1,
                        }),
                ),
                ...labels,
            ]),
        );
        a.labels = labels;
    }
    const cap = 8388608;
    const length = Math.floor(
        (cap - reference.window._scene.bytes + 5 - 256) / 3,
    );
    assert.ok(length > 0 && length < 65536);
    const oldPacket = app.window._scenePacket,
        oldBytes = oldPacket.slice();
    app.edit(app.labels[0], { text: "first reserved" });
    reference.edit(reference.labels[0], { text: "first reserved" });
    app.edit(app.labels[1], { text: "\u0800".repeat(length) });
    reference.edit(reference.labels[1], { text: "\u0800".repeat(length) });
    assert.equal(
        app.window._scenePacket[12],
        0,
        "on-demand compact full serialization",
    );
    assert.ok(app.window._scenePacket.byteLength <= cap);
    assert.deepEqual(
        effectiveScene(app.window._scenePacket),
        effectiveScene(reference.window._scenePacket),
    );
    assert.deepEqual(oldPacket, oldBytes);
    app.edit(app.labels[1], { text: "short" });
    app.edit(app.labels[0], { text: "after compaction 🐈" });
    reference.edit(reference.labels[1], { text: "short" });
    reference.edit(reference.labels[0], { text: "after compaction 🐈" });
    assert.deepEqual(
        effectiveScene(app.window._scenePacket),
        effectiveScene(reference.window._scenePacket),
    );
});

test("GUI cold short-label append compacts at the cap when the fresh first status fits", () => {
    const app = application(0),
        reference = application(0, true),
        cap = 8388608;
    for (const a of [app, reference]) {
        const E = a.Element;
        a.filler = new E("text", { text: "", height: 1 });
        a.shortLabel = new E("text", { text: "x", height: 1 });
        a.window.setRoot(
            new E("stack", {}, [
                ...Array.from(
                    { length: 42 },
                    () =>
                        new E("text", {
                            text: "\u0800".repeat(65535),
                            height: 1,
                        }),
                ),
                a.filler,
                a.shortLabel,
            ]),
        );
    }
    const length = Math.floor((cap - reference.window._scene.bytes - 48) / 3);
    assert.ok(length > 0 && length < 65536);
    for (const a of [app, reference])
        a.edit(a.filler, { text: "\u0800".repeat(length) });
    assert.ok(
        cap - app.window._scene.bytes >= 48 &&
            cap - app.window._scene.bytes < 51,
    );
    const packet = app.window._scenePacket,
        bytes = packet.slice(),
        scene = app.window._scene,
        metadata = JSON.stringify([...scene.textRecords]);
    for (const a of [app, reference])
        a.edit(a.shortLabel, { text: "Actions: 1 · gateway" });
    assert.equal(
        app.window._scenePacket[12],
        0,
        "compact fallback, not a rejected fitting edit",
    );
    assert.ok(app.window._scenePacket.byteLength <= cap);
    assert.deepEqual(
        effectiveScene(app.window._scenePacket),
        effectiveScene(reference.window._scenePacket),
    );
    assert.deepEqual(packet, bytes);
    assert.equal(JSON.stringify([...scene.textRecords]), metadata);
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

test("GUI service failure after cold bulk copies rolls back the finite private tail", () => {
    const app = application(1),
        packet = app.window._scenePacket,
        saved = packet.slice(),
        scene = app.window._scene,
        metadata = JSON.stringify([...scene.textRecords]),
        props = app.logText.properties;
    app.check(() => {
        assert.equal(app.window._scenePacket, packet);
        assert.equal(app.window._scene, scene);
        if (app.receipt().copies.sets === 7) app.fail("service");
    });
    const text = Array.from({ length: 28 }, (_, i) => "line " + i).join("\n");
    assert.throws(() => app.update(text), /native service failed/);
    assert.equal(
        app.receipt().copies.sets,
        7,
        "reach payload and both font copies",
    );
    assert.equal(app.receipt().recordings, 0);
    assert.equal(app.logText.properties, props);
    assert.equal(app.window._scenePacket, packet);
    assert.deepEqual(packet, saved);
    assert.equal(JSON.stringify([...scene.textRecords]), metadata);
    app.check(() => {});
    app.fail(false);
    app.update(text);
    assert.equal(app.logText.properties.text, text);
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
