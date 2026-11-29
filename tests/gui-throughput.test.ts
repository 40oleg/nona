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
        setTimeout() {},
        setInterval() {},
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
        managed +
            "\n" +
            source +
            `
globalThis.sample = {logText,log,art,scrollLog,get lines(){return lines;},get logs(){return logs;},get pending(){return typeof pendingLog === 'undefined' ? '' : pendingLog;}};`,
        context,
    );
    return {
        logText: context.sample.logText,
        log: context.sample.log,
        art: context.sample.art,
        scrollLog: () => context.sample.scrollLog(),
        sample: context.sample,
        events,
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
