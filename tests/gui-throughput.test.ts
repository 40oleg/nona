import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { spawn } from "node:child_process";

const StringDecoder = runInNewContext(
    readFileSync("src/lib/modules/string-decoder.js", "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace("export class", "class")
        .replace("export default { StringDecoder };", "StringDecoder;"),
    { Buffer },
);

// Exercise the current application, layout and packet writer. Only the native
// boundary and clocks are substituted; no compiler or native workload runs here.
function application() {
    const managed = ["gui-elements", "gui-layout", "gui-scene", "gui"]
        .map((name) =>
            readFileSync("src/lib/modules/" + name + ".js", "utf8")
                .replace(/^import [\s\S]*?;\r?\n/gm, "")
                .replace(/^export \{ Element \};\r?\n/gm, "")
                .replace(/export (class|function) /g, "$1 "),
        )
        .join("\n");
    const callbacks = new Map<string, (chunk?: Buffer) => void>();
    const events: any[] = [];
    const timeouts = new Map<() => void, number>();
    const intervals = new Set<() => void>();
    let killed = 0;
    let packet: Uint32Array | undefined;
    let recordings = 0;
    const context: any = {
        TextEncoder,
        TextDecoder,
        StringDecoder,
        performance: { now: () => 0 },
        process: { pid: 42, env: {}, execPath: "/app/desktop" },
        console: {
            log(value: string) {
                events.push(JSON.parse(value));
            },
        },
        setTimeout(callback: () => void, delay: number) {
            timeouts.set(callback, delay);
            return callback;
        },
        clearTimeout: (callback: () => void) => timeouts.delete(callback),
        setInterval(callback: () => void) {
            intervals.add(callback);
            return callback;
        },
        clearInterval: (callback: () => void) => intervals.delete(callback),
        __nonaIoLoop() {},
        spawn(command: string, args: string[]) {
            assert.equal(command, "/usr/bin/python3");
            assert.match(args[2]!, /range\(900\)/);
            assert.match(args[2]!, /time\.sleep\(0\.1\)/);
            return {
                stdout: {
                    on: (name: string, cb: any) => callbacks.set(name, cb),
                },
                on() {},
                kill() {
                    killed++;
                },
            };
        },
        __nonaGui(value: Uint32Array) {
            if (value[0] === 1) {
                value[1] = 0;
                value[2] = 1;
            }
            if (value[0] === 6) {
                packet = value.slice();
                recordings++;
            }
            return 0;
        },
    };
    const source = readFileSync("site/samples/gui.linux.mjs", "utf8").replace(
        /^import .*;\r?\n/gm,
        "",
    );
    runInNewContext(
        `
const logWork = {slices: 0, shifts: 0, maxSplit: 0};
const sliceString = String.prototype.slice, splitString = String.prototype.split,
    shiftArray = Array.prototype.shift;
String.prototype.slice = function(...args) {
    if (this.startsWith('service stdout ')) logWork.slices++;
    return sliceString.apply(this, args);
};
String.prototype.split = function(...args) {
    const parts = splitString.apply(this, args);
    if (this.startsWith('service stdout ')) logWork.maxSplit = Math.max(logWork.maxSplit, parts.length);
    return parts;
};
Array.prototype.shift = function(...args) {
    if (typeof this[0] === 'string' && this[0].startsWith('service stdout ')) logWork.shifts++;
    return shiftArray.apply(this, args);
};
globalThis.logWork = logWork;
` +
            managed +
            "\n" +
            source +
            `
globalThis.sample = {logText,log,art,scrollLog,finishDemo,get lines(){return lines;},get logs(){return logs;},get pending(){return typeof pendingLog === 'undefined' ? '' : pendingLog;}};`,
        context,
    );
    return {
        logText: context.sample.logText,
        log: context.sample.log,
        art: context.sample.art,
        scrollLog: () => context.sample.scrollLog(),
        sample: context.sample,
        work: context.logWork as {
            slices: number;
            shifts: number;
            maxSplit: number;
        },
        events,
        timeouts,
        intervals,
        get killed() {
            return killed;
        },
        data: (chunk: Buffer) => callbacks.get("data")!(chunk),
        end: () => callbacks.get("end")?.(),
        get recordings() {
            return recordings;
        },
        textCommands() {
            const bytes = new Uint8Array(packet!.buffer),
                records = [];
            const view = new DataView(packet!.buffer);
            const string = (start: number) =>
                start
                    ? new TextDecoder().decode(
                          bytes.subarray(start, bytes.indexOf(0, start)),
                      )
                    : "";
            for (let i = 0; i < packet![10]!; i++) {
                const at = 160 + i * 32;
                if (packet![at] !== 6) continue;
                records.push({
                    text: string(packet![at + 1]!),
                    family: string(packet![at + 30]!),
                    font: string(packet![at + 31]!),
                    y: view.getFloat64(at * 4 + 16, true),
                });
            }
            return records;
        },
    };
}

for (const count of [20, 900])
    test(`GUI stdout constructs only retained history for ${count} coalesced lines`, (t) => {
        const app = application();
        const records = Array.from(
            { length: count },
            (_, i) => "service stdout " + i,
        );
        const before = app.recordings;
        app.data(Buffer.from(records.join("\n") + "\n"));
        assert.equal(app.sample.lines, count);
        assert.equal(
            app.logText.properties.text,
            records.slice(-28).join("\n"),
        );
        assert.deepEqual(
            app
                .textCommands()
                .slice(-Math.min(count, 28))
                .map((c) => c.text),
            records.slice(-28),
        );
        assert.equal(
            app.recordings,
            before + 1,
            "real text recording still runs",
        );
        t.diagnostic(JSON.stringify({ count, ...app.work }));
        // The old callback sliced once per incoming line and shifted every
        // discarded line. Count actual operations in the unmodified sample,
        // including its real text update, rather than a copy of the log parser.
        assert.ok(app.work.slices <= 2, "construct the retained tail in bulk");
        assert.equal(app.work.shifts, 0, "trim discarded history once");
        assert.ok(
            app.work.maxSplit <= 28,
            "never split discarded history into strings",
        );
    });

test("GUI stdout retains the latest 28 logical lines independently of pipe segmentation", () => {
    const real = Array.from({ length: 900 }, (_, i) => "service stdout " + i);
    // The last records also catch trimming, blank-line loss and split UTF-8/CRLF.
    real.push("  café 🙂  ", "", "終わり");
    const bytes = Buffer.from(real.join("\r\n") + "\r\n");
    for (const sizes of [[bytes.length], [1], [3, 511, 2, 4096, 7]]) {
        const app = application();
        for (let at = 0, i = 0; at < bytes.length; i++) {
            const next = Math.min(bytes.length, at + sizes[i % sizes.length]!);
            const before = app.recordings;
            app.data(bytes.subarray(at, next));
            assert.ok(
                app.recordings - before <= 1,
                "coalesced output publishes at most one recording per delivery",
            );
            assert.ok(app.sample.logs.length <= 28);
            assert.ok(app.sample.pending.length <= 4096);
            at = next;
        }
        app.end();
        assert.equal(app.sample.lines, 903);
        assert.equal(app.logText.properties.text, real.slice(-28).join("\n"));
        const commands = app.textCommands();
        assert.deepEqual(
            commands.slice(-28).map((c) => c.text),
            real.slice(-28),
        );
        assert.equal(commands.length, 31, "3 fixed labels plus 28 log records");
        assert.ok(
            commands.every(
                (c) =>
                    c.font === "/app/gui-assets/Abel-Regular.ttf" &&
                    c.family === "Abel",
            ),
        );
        assert.equal(commands[3]!.y, 236);
        app.scrollLog();
        assert.equal(app.log.properties.scrollY, 104);
        assert.deepEqual(
            app
                .textCommands()
                .slice(-28)
                .map((c) => c.text),
            real.slice(-28),
        );
        assert.equal(app.textCommands()[3]!.y, 132);
        assert.deepEqual(JSON.parse(JSON.stringify(app.log.bounds)), {
            x: 16,
            y: 228,
            width: 728,
            height: 160,
        });
        assert.equal(app.art.properties.commands.length, 3);
    }
});

test("GUI stdout preserves an unterminated final line and rejects oversized pending input", () => {
    const app = application();
    const before = app.recordings;
    app.data(Buffer.from("fir"));
    assert.equal(app.recordings, before, "an incomplete line does not redraw");
    app.data(Buffer.from("st\nlast caf"));
    app.data(Buffer.from("é 🙂"));
    assert.equal(app.logText.properties.text, "first");
    app.end();
    assert.equal(app.logText.properties.text, "first\nlast café 🙂");
    assert.equal(app.sample.lines, 2);
    const invalid = application();
    invalid.data(Buffer.alloc(4096, 65));
    assert.throws(() => invalid.data(Buffer.from("B")), /stdout line/);
    assert.ok(invalid.sample.pending.length <= 4096);
});

test("GUI stdout counts leading and consecutive blank lines and strips CR only at LF", () => {
    for (const [value, expected] of [
        ["\n\n", ["", ""]],
        ["\r\n\nx\n", ["", "", "x"]],
        ["\npart\r", ["", "part\r"]],
        ["\n\r\n\n", ["", "", ""]],
        ["\r", ["\r"]],
        ["A\n", ["A"]],
    ] as const) {
        for (const size of [1, value.length]) {
            const app = application();
            for (let at = 0; at < value.length; at += size)
                app.data(Buffer.from(value.slice(at, at + size)));
            app.end();
            assert.equal(
                app.sample.lines,
                expected.length,
                JSON.stringify(value),
            );
            assert.equal(app.logText.properties.text, expected.join("\n"));
            assert.deepEqual(Array.from(app.sample.logs), expected);
        }
    }
});

test("GUI stdout validates the cap in history that would be discarded", () => {
    const tail =
        Array.from({ length: 29 }, (_, i) => "service stdout " + i).join("\n") +
        "\n";
    for (const value of [
        "A".repeat(4097) + "\n" + tail,
        "first\n" + "A".repeat(4097) + "\n" + tail,
        "A".repeat(4096) + "\r\n" + tail,
    ]) {
        const app = application();
        assert.throws(() => app.data(Buffer.from(value)), /stdout line/);
    }
    const valid = application();
    valid.data(Buffer.from("A".repeat(4095) + "\r\n" + tail));
    valid.end();
    assert.equal(valid.sample.lines, 30);
    assert.equal(
        valid.logText.properties.text,
        tail.trimEnd().split("\n").slice(-28).join("\n"),
    );
});

test("GUI stdout small-chunk proof includes pending input and switches to validating bounded fallback", () => {
    // At 4096 total units the builtin split has at most 4097 entries. At
    // 4097+ the fallback must still reject invalid discarded/partial records.
    for (const count of [4095, 4096, 4097, 65536]) {
        const app = application();
        app.data(Buffer.from("\n".repeat(count)));
        assert.equal(app.sample.lines, count);
        assert.deepEqual(Array.from(app.sample.logs), Array(28).fill(""));
        assert.equal(app.sample.pending, "");
    }
    for (const length of [4095, 4096]) {
        const app = application();
        app.data(Buffer.from("A".repeat(length)));
        app.data(Buffer.from("\nend\r"));
        app.end();
        assert.deepEqual(Array.from(app.sample.logs), [
            "A".repeat(length),
            "end\r",
        ]);
        assert.equal(app.sample.lines, 2);
    }
    const invalid = application();
    invalid.data(Buffer.from("A".repeat(4096)));
    assert.throws(
        () => invalid.data(Buffer.from("\r\n\n".repeat(30))),
        /stdout line/,
    );
    assert.equal(invalid.sample.lines, 0);
    assert.equal(invalid.sample.pending.length, 4096);
});

test("GUI stdout merges retained history with partial and final deliveries in order", () => {
    const app = application();
    app.data(
        Buffer.from(
            Array.from({ length: 30 }, (_, i) => "service stdout " + i).join(
                "\n",
            ) + "\nnext",
        ),
    );
    assert.equal(app.sample.lines, 30);
    assert.equal(app.sample.logs[0], "service stdout 2");
    assert.equal(app.sample.logs[27], "service stdout 29");
    assert.equal(app.sample.pending, "next");
    app.data(Buffer.from("\r"));
    assert.equal(app.sample.lines, 30);
    app.data(Buffer.from("\n\nfinal\r"));
    assert.equal(app.sample.lines, 32);
    assert.equal(app.sample.logs[0], "service stdout 4");
    assert.deepEqual(Array.from(app.sample.logs.slice(-3)), [
        "service stdout 29",
        "next",
        "",
    ]);
    app.end();
    assert.equal(app.sample.lines, 33);
    assert.equal(app.sample.logs.length, 28);
    assert.equal(app.sample.logs[0], "service stdout 5");
    assert.deepEqual(Array.from(app.sample.logs.slice(-3)), [
        "next",
        "",
        "final\r",
    ]);
    assert.equal(app.sample.pending, "");
    const recordings = app.recordings;
    app.end();
    assert.equal(app.sample.lines, 33);
    assert.equal(app.recordings, recordings, "empty EOF does not add a record");
});

test("GUI stdout consumes every line of a real 10Hz child through split and coalesced deliveries", async () => {
    const app = application();
    const child = spawn(process.execPath, [
        "-e",
        `let i=0;const t=setInterval(()=>{process.stdout.write('service stdout '+i+'\\n');if(++i===4)clearInterval(t);},100);`,
    ]);
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    const code = await new Promise<number | null>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", resolve);
    });
    assert.equal(code, 0);
    const bytes = Buffer.concat(chunks);
    assert.equal(
        bytes.toString(),
        "service stdout 0\nservice stdout 1\nservice stdout 2\nservice stdout 3\n",
    );
    app.data(bytes.subarray(0, 5));
    app.data(bytes.subarray(5));
    app.end();
    assert.equal(app.sample.lines, 4);
    assert.equal(
        app.logText.properties.text,
        "service stdout 0\nservice stdout 1\nservice stdout 2\nservice stdout 3",
    );
});

test("GUI stdout and EOF keep counting after dispose while timers/jobs drain normally", async () => {
    const app = application();
    app.data(Buffer.from("first\n"));
    app.sample.finishDemo();
    const recordings = app.recordings;
    app.data(Buffer.from("after\nfinal caf"));
    app.data(Buffer.from([0xc3]));
    app.data(Buffer.from([0xa9]));
    app.end();
    assert.equal(app.sample.lines, 3);
    assert.deepEqual(Array.from(app.sample.logs), [
        "first",
        "after",
        "final café",
    ]);
    assert.equal(app.sample.pending, "");
    assert.equal(
        app.recordings,
        recordings,
        "disposed text never records again",
    );
    for (const callback of app.intervals) callback();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const drain = [...app.timeouts].find(([, delay]) => delay === 400);
    assert.ok(drain, "the unchanged disposal drain runs after 400 ms");
    drain[0]();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const receipt = app.events.find((e) => e.type === "drain");
    assert.equal(receipt.progress, true);
    assert.equal(receipt.late, 0);
    assert.equal(receipt.rootDisposed, true);
    assert.equal(receipt.inputDisposed, true);
    assert.equal(app.killed, 1);
    assert.equal(app.intervals.size, 0);
    assert.ok(![...app.timeouts.values()].includes(80000));
    assert.equal(app.events.at(-1).type, "normal-exit");
});
