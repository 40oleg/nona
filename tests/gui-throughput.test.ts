import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { guiThroughput } from "./helpers/gui-throughput.js";

for (const count of [20, 900])
    test(`GUI stdout constructs only retained history for ${count} coalesced lines`, (t) => {
        const app = guiThroughput();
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
        const app = guiThroughput();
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
    const app = guiThroughput();
    const before = app.recordings;
    app.data(Buffer.from("fir"));
    assert.equal(app.recordings, before, "an incomplete line does not redraw");
    app.data(Buffer.from("st\nlast caf"));
    app.data(Buffer.from("é 🙂"));
    assert.equal(app.logText.properties.text, "first");
    app.end();
    assert.equal(app.logText.properties.text, "first\nlast café 🙂");
    assert.equal(app.sample.lines, 2);
    const invalid = guiThroughput();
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
            const app = guiThroughput();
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
        const app = guiThroughput();
        assert.throws(() => app.data(Buffer.from(value)), /stdout line/);
    }
    const valid = guiThroughput();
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
        const app = guiThroughput();
        app.data(Buffer.from("\n".repeat(count)));
        assert.equal(app.sample.lines, count);
        assert.deepEqual(Array.from(app.sample.logs), Array(28).fill(""));
        assert.equal(app.sample.pending, "");
    }
    for (const length of [4095, 4096]) {
        const app = guiThroughput();
        app.data(Buffer.from("A".repeat(length)));
        app.data(Buffer.from("\nend\r"));
        app.end();
        assert.deepEqual(Array.from(app.sample.logs), [
            "A".repeat(length),
            "end\r",
        ]);
        assert.equal(app.sample.lines, 2);
    }
    const invalid = guiThroughput();
    invalid.data(Buffer.from("A".repeat(4096)));
    assert.throws(
        () => invalid.data(Buffer.from("\r\n\n".repeat(30))),
        /stdout line/,
    );
    assert.equal(invalid.sample.lines, 0);
    assert.equal(invalid.sample.pending.length, 4096);
});

test("GUI stdout merges retained history with partial and final deliveries in order", () => {
    const app = guiThroughput();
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
    const app = guiThroughput();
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
    const app = guiThroughput();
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
