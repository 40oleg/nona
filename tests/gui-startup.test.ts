import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import { RuntimeBuilder } from "../src/runtime/abi.js";
import { prependFunctionBuiltin } from "../src/runtime/function-builtin.js";
import {
    canRunGuiProbe,
    probeProgram,
    runGuiProbe,
} from "./helpers/gui-native.js";

function fragment(file: string, start: string, end: string) {
    const source = readFileSync(file, "utf8");
    assert.equal(source.split(start).length, 2, start);
    assert.equal(source.split(end).length, 2, end);
    return source.slice(source.indexOf(start), source.indexOf(end));
}

const splitNul = fragment(
    "src/lib/runtime/process.js",
    "    function splitNul(",
    "    function nativeString(",
);
const cString = fragment(
    "src/lib/modules/child-process-linux.js",
    "function cString(",
    "function setPointer(",
);

test("bridge acknowledgement receipts distinguish stream failure from completion", () => {
    const callback = fragment(
        "tests/fixtures/gui-window.mjs",
        '            child.stdin.end("disposed\\n",',
        '            trace("dispose-ack-return");',
    );
    for (const failed of [true, false]) {
        let acknowledge: (error?: Error) => void = () => {};
        const receipts: string[] = [];
        runInNewContext(callback, {
            child: {
                stdin: {
                    end(text: string, complete: typeof acknowledge) {
                        assert.equal(text, "disposed\n");
                        acknowledge = complete;
                    },
                },
            },
            trace: (name: string) => receipts.push(name),
        });
        if (failed) {
            const error = new Error("synthetic pipe failure");
            assert.throws(
                () => acknowledge(error),
                (value) => value === error,
            );
            assert.deepEqual(receipts, ["dispose-ack-error"]);
        } else {
            acknowledge();
            assert.deepEqual(receipts, ["dispose-ack-finished"]);
        }
    }
});

test("bridge receipts distinguish disposal, acknowledgement and close while preserving stdout", async () => {
    const source = readFileSync(
        "tests/fixtures/gui-window.mjs",
        "utf8",
    ).replace(/^import \{[\s\S]*?;\r?\n/gm, "");
    let now = 0,
        close: () => void = () => {},
        acknowledge: () => void = () => {};
    const stdout: string[] = [],
        receipts: any[][] = [],
        writes: string[] = [];
    const windows: Window[] = [],
        timers: { callback: () => void; delay: number }[] = [];
    let interval = () => {};
    class Window {
        isOpen = false;
        constructor(readonly options: any) {
            windows.push(this);
        }
        open() {
            this.isOpen = true;
            return this;
        }
        close() {
            this.isOpen = false;
        }
        dispose() {
            this.close();
        }
        resize() {
            return this;
        }
        show() {
            return this;
        }
    }
    const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stdin: {
            write(text: string, callback: () => void) {
                writes.push(text);
                callback();
            },
            end(text: string, callback: () => void) {
                writes.push(text);
                acknowledge = callback;
            },
        },
    });
    const process = new EventEmitter();
    const context = {
        Window,
        define(_library: string, name: string) {
            return () => {
                if (name === "g_list_model_get_n_items")
                    return windows.filter((w) => w.isOpen).length;
                if (name === "gtk_window_close")
                    close = () => {
                        windows[1]!.isOpen = false;
                        try {
                            windows[1]!.options.onEvent({ type: "close" });
                        } catch (error) {
                            process.emit("uncaughtException", error);
                        }
                    };
                return 0;
            };
        },
        spawn: () => child,
        process,
        performance: { now: () => now },
        Date: { now: () => 1795900000000 + now },
        console: {
            log: (...values: any[]) => stdout.push(values.join(" ")),
            error: (...values: any[]) => receipts.push(values),
        },
        setInterval(callback: () => void, delay: number) {
            assert.equal(delay, 5);
            interval = callback;
        },
        setTimeout(callback: () => void, delay: number) {
            const timer = { callback, delay };
            timers.push(timer);
            return timer;
        },
        clearInterval() {},
        clearTimeout() {},
    };
    runInNewContext(source, context);
    assert.deepEqual(
        timers.map((t) => t.delay),
        [4000],
    );
    await Promise.resolve();
    windows[1]!.options.onEvent({ type: "resize", width: 320, height: 240 });
    windows[1]!.options.onEvent({ type: "scale", scaleFactor: 1 });
    now = 5;
    interval();
    child.stdout.emit("data", Buffer.from("first\n"));
    now = 10;
    close();
    await Promise.resolve();
    assert.deepEqual(
        timers.map((t) => t.delay),
        [4000, 5],
    );
    now = 15;
    timers[1]!.callback();
    assert.deepEqual(writes, ["start\n", "disposed\n"]);
    assert.deepEqual(stdout, [
        "initial job",
        "native close",
        "caught listener",
        "close job",
        "disposed",
    ]);
    assert.ok(!receipts.some((r) => r[1] === "dispose-ack-finished"));
    now = 20;
    acknowledge();
    interval();
    await Promise.resolve();
    child.stdout.emit("data", Buffer.from("second\nthird\n"));
    child.stdout.emit("end");
    child.stdout.emit("close");
    child.emit("exit", 0);
    child.emit("close", 0);
    await Promise.resolve();
    assert.equal(
        stdout.join("\n") + "\n",
        "initial job\nnative close\ncaught listener\nclose job\ndisposed\nstdout ended\nprogress true true true true true true true\nnormal exit\n",
    );
    for (const name of [
        "async-start",
        "start-ack-written",
        "dispose-end",
        "dispose-ack-return",
        "dispose-ack-finished",
        "timer-after-disposal",
        "disposal-job",
        "stdout-eof",
        "child-exit",
        "child-close",
        "finished",
    ])
        assert.ok(
            receipts.some((r) => r[1] === name),
            name,
        );
    assert.ok(receipts.length <= 48);
    assert.ok(
        receipts.every((r) => r.slice(2).every((v) => typeof v === "number")),
    );
});

test("GUI child argument preparation preserves UTF-8 vectors and reports only aggregate sizes", () => {
    const source = readFileSync(
        "src/lib/modules/child-process-linux.js",
        "utf8",
    ).replace(/^import .*;\r?\n/gm, "");
    const receipts: [string, number][] = [];
    const copies: Uint8Array[] = [];
    const context: any = {
        TextEncoder,
        __nonaSpawnTrace(name: string, count: number) {
            assert.equal(typeof name, "string");
            assert.equal(typeof count, "number");
            receipts.push([name, count]);
        },
        define(_library: string, number: string) {
            return (...args: any[]) => {
                switch (number) {
                    case "9":
                        return 0x100000;
                    case "293":
                        args[0].set([10, 11]);
                        return 0;
                    case "1":
                        copies.push(Uint8Array.from(args[1]));
                        return args[2];
                    case "0":
                        return args[2];
                    default:
                        throw new Error("unexpected syscall " + number);
                }
            };
        },
    };
    runInNewContext(
        source +
            "\nglobalThis.memory=argumentMemory(['sh','ü'],['SECRET=synthetic-🐈'],['/bin/sh']);",
        context,
    );
    assert.deepEqual(
        receipts.map(([name]) => name),
        ["encode-start", "encode-end", "pack-end", "copy-end"],
    );
    assert.ok(
        receipts.every(
            ([, count]) => Number.isSafeInteger(count) && count >= 0,
        ),
    );
    assert.equal(receipts[0]![1], 1);
    const bytes = Buffer.concat(copies);
    const pointer = (offset: number) =>
        Number(bytes.readBigUInt64LE(offset)) - context.memory.address;
    const string = (offset: number) =>
        bytes.subarray(offset, bytes.indexOf(0, offset)).toString();
    assert.equal(string(pointer(0)), "sh");
    assert.equal(string(pointer(8)), "ü");
    assert.equal(bytes.readBigUInt64LE(16), 0n);
    assert.equal(string(pointer(24)), "SECRET=synthetic-🐈");
    assert.equal(bytes.readBigUInt64LE(32), 0n);
    assert.equal(
        string(context.memory.pointers[0] - context.memory.address),
        "/bin/sh",
    );
    assert.ok(!JSON.stringify(receipts).includes("SECRET"));
});

test(
    "GUI last inactive poller preserves real child stdout and close dispatch",
    { skip: !canRunGuiProbe },
    () => {
        // Small, ordinary-GC scheduling control. The hosted GTK fixture still
        // owns the genuine shell handshake and forced-GC lifecycle acceptance.
        const childSource = `let input='';process.stdin.on('data',chunk=>{
input+=chunk;if(input==='start\\n')process.stdout.write('first\\n');
if(input.includes('disposed\\n')){process.stdout.write('second\\n');setTimeout(()=>{process.stdout.write('third\\n');process.exit();},10);}});`;
        const program = probeProgram(
            `import {spawn} from 'node:child_process';
let windows=2,ticks=0,jobs=0,output='',closing=false;
globalThis.__nonaIoLoop({active(){return windows;},total(){return windows;},poll(){return 0;},run(){}});
const timer=setInterval(()=>{ticks++;},5);
const child=spawn(${JSON.stringify(process.execPath)},['-e',${JSON.stringify(childSource)}],{windowsHide:true});
child.stdout.on('data',chunk=>{
 output+=chunk.toString();if(closing)return;closing=true;windows=1;
 setTimeout(()=>{windows=0;child.stdin.end('disposed\\n');Promise.resolve().then(()=>{jobs++;});},5);
});
child.on('error',error=>{throw error;});
child.on('close',code=>{clearInterval(timer);clearTimeout(deadline);console.log('drained',code===0,output==='first\\nsecond\\nthird\\n',ticks>0,jobs===1,windows===0);});
child.stdin.write('start\\n');
const deadline=setTimeout(()=>{child.kill();console.log('deadline');},4000);`,
            false,
        );
        const result = runGuiProbe(program);
        assert.equal(result.error, undefined, result.stdout);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        assert.equal(result.stdout, "drained true true true true true\n");
    },
);

test(
    "GUI startup POSIX helpers have bounded GC work on tiny synthetic inputs",
    { skip: !canRunGuiProbe },
    (t) => {
        // Only 32 input bytes and one C string; no GUI, process bootstrap,
        // inherited environment, child or large forced-GC workload runs here.
        const program = probeProgram(
            `const decoder=new TextDecoder(),textEncoder=new TextEncoder();
${splitNul}
${cString}
const stat=globalThis.startupGc;
const bytes=textEncoder.encode('ONE=synthetic-value\\0TWO=ü-🐈\\0');
let before=stat();const items=splitNul(bytes);const splitWork=stat()-before;
before=stat();const string=cString('synthetic=ASCII-ü-🐈');const stringWork=stat()-before;
console.log('work',splitWork,stringWork);
console.log('values',JSON.stringify(items),string.length,string[string.length-1]);`,
            true,
        );
        const b = new RuntimeBuilder();
        b.bundle = program;
        prependFunctionBuiltin(
            b,
            "startup.gc",
            "startupGc",
            0,
            "rt.globalObject",
        );
        b.fn("startup.gc.code", 8, (a) => {
            a.load("rax", { rip: "rt.gcEpoch" });
            a.cvtsi2sd("xmm0", "rax");
            a.mov("rax", 3);
            a.store({ base: "rcx" }, "rax");
            a.storesd({ base: "rcx", disp: 8 }, "xmm0");
        });
        const result = runGuiProbe(program);
        assert.equal(result.error, undefined, result.stdout);
        assert.equal(result.status, 0, result.stderr + result.stdout);
        const match = result.stdout.match(
            /^work (\d+) (\d+)\nvalues \["ONE=synthetic-value","TWO=ü-🐈"\] 24 0\n$/,
        );
        assert.ok(match, result.stdout);
        t.diagnostic(result.stdout.trim());
        assert.ok(
            Number(match[1]) < 300,
            "per-byte process vector scan: " + result.stdout,
        );
        assert.ok(
            Number(match[2]) < 150,
            "redundant POSIX string copy: " + result.stdout,
        );
    },
);
