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

test("desktop sample captures a real observation at a live scale callback", () => {
    type Event = { type: string; scaleFactor?: number };
    let notify: (event: Event) => void = () => {
        throw new Error("sample window callback was not installed");
    };
    let observations = 0;
    const scheduledReopens: { callback(): void; delay: number }[] = [];
    const log: [string, any][] = [];
    const firstSurface = {
        slot: 0,
        session: 1,
        surface: "0:owned",
        mapped: true,
        backend: "GdkWaylandDisplay",
        width: 848,
        height: 729,
        scaleFactor: 2,
        frame: 250,
        presentationTime: 342384944,
        complete: true,
    };
    const reopenedSurface = {
        ...firstSurface,
        session: 2,
        surface: "0:reopened",
        frame: 4,
        presentationTime: 342440000,
    };
    let surface = firstSurface;
    const bounds = { x: 1, y: 2, width: 3, height: 4 };
    class SampleWindow {
        constructor(options: { onEvent(event: Event): void }) {
            notify = options.onEvent;
        }
        open() {
            surface = { ...reopenedSurface, scaleFactor: 1 };
            log.push(["native open", surface.session]);
        }
        inspectSurface() {
            observations++;
            log.push(["native observation", surface.frame]);
            return { ...surface };
        }
    }
    const sample = fragment(
        "site/samples/gui.linux.mjs",
        "function scrollLog()",
        'guard(run, "activate", activate);',
    );
    runInNewContext(sample, {
        Window: SampleWindow,
        trace: (type: string, detail: unknown) => log.push([type, detail]),
        session: 1,
        setTimeout(callback: () => void, delay: number) {
            scheduledReopens.push({ callback, delay });
        },
        input: { bounds },
        run: { bounds },
        art: { bounds },
        log: { bounds },
    });
    notify({ type: "scale", scaleFactor: 1 });
    notify({ type: "scale", scaleFactor: 2 });
    notify({ type: "scale", scaleFactor: 2 });
    notify({ type: "close" });
    assert.equal(scheduledReopens.length, 1);
    assert.equal(scheduledReopens[0]!.delay, 100);
    scheduledReopens[0]!.callback();
    // The previous lifetime ended at 2. Initial/repeated 1 must not be
    // mistaken for a live change when the queued reopen has actually run.
    notify({ type: "scale", scaleFactor: 1 });
    notify({ type: "scale", scaleFactor: 1 });
    assert.equal(
        observations,
        1,
        "the reopened lifetime starts without a live-scale observation",
    );
    surface = reopenedSurface;
    notify({ type: "scale", scaleFactor: 2 });
    notify({ type: "scale", scaleFactor: 2 });
    assert.equal(
        observations,
        2,
        "live-scale callback must capture the actual frame",
    );
    assert.deepEqual(
        log.map(([type]) => type),
        [
            "scale",
            "native observation",
            "scale",
            "surface",
            "scale",
            "close",
            "native open",
            "reopen",
            "scale",
            "scale",
            "native observation",
            "scale",
            "surface",
            "scale",
        ],
    );
    const seen = log.filter(([type]) => type === "surface");
    for (const [index, expected] of [firstSurface, reopenedSurface].entries()) {
        for (const [key, value] of Object.entries(expected))
            assert.equal(seen[index]![1][key], value);
        for (const name of ["input", "run", "drawing", "log"])
            assert.equal(seen[index]![1].bounds[name], bounds);
    }
});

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
            progress() {},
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

test("bridge watchdog rejects stalled EOF and keeps its hard total cap", () => {
    const watchdog = fragment(
        "tests/fixtures/gui-window.mjs",
        "function watchdog()",
        "let deadline =",
    );
    for (const [now, milestoneAt, fails, delay] of [
        [4381, 4030, false, 3649], // retained genuine full-output milestone
        [8030, 4030, true, 0], // timers do not excuse missing EOF/close
        [12000, 11999, true, 0], // genuine progress cannot extend the hard cap
        [4000, 0, true, 0], // no initial acknowledgement
    ] as const) {
        let status = 0,
            killed = 0,
            disposed = 0;
        const delays: number[] = [];
        runInNewContext(watchdog + "\nlet deadline; watchdog();", {
            lifecycleStarted: 0,
            milestoneAt,
            performance: { now: () => now },
            setTimeout(_fn: unknown, ms: number) {
                delays.push(ms);
            },
            trace() {},
            flushTrace() {},
            console: { error() {} },
            output: "first\nsecond\nthird\n",
            ticks: 50,
            jobs: 2,
            closes: 1,
            observations: 3,
            started: true,
            disposed: true,
            dataEvents: 2,
            stdoutEnded: false,
            stdoutClosed: false,
            child: {
                exitCode: 0,
                stdin: { writableLength: 0, writableFinished: true },
                kill() {
                    killed++;
                },
            },
            window: {
                dispose() {
                    disposed++;
                },
            },
            peer: {
                dispose() {
                    disposed++;
                },
            },
            process: {
                exit(code: number) {
                    status = code;
                },
            },
        });
        assert.equal(status, fails ? 91 : 0);
        assert.equal(killed, fails ? 1 : 0);
        assert.equal(disposed, fails ? 2 : 0);
        assert.deepEqual(delays, fails ? [] : [delay]);
    }
});

test("bridge completion cannot bypass the hard lifecycle cap before the watchdog turn", () => {
    const finish = fragment(
        "tests/fixtures/gui-window.mjs",
        "function finish()",
        'process.on("uncaughtException"',
    );
    assert.throws(
        () =>
            runInNewContext(finish + "\nfinish();", {
                disposed: true,
                ioEnded: true,
                stdoutEnded: true,
                stdoutClosed: true,
                childExited: true,
                output: "first\nsecond\nthird\n",
                lifecycleStarted: 0,
                milestoneAt: 11999,
                performance: { now: () => 12001 },
                watchdog() {
                    throw new Error("hard deadline");
                },
                trace() {},
                flushTrace() {},
                clearTimeout() {},
                clearInterval() {},
                deadline: 0,
                timer: 0,
                ticks: 1,
                jobs: 2,
                closes: 1,
                observations: 3,
                window: { isOpen: false },
                peer: { isOpen: false },
                console: { log() {} },
            }),
        /hard deadline/,
    );
});

test("bridge late milestones cannot renew an expired stall bound", () => {
    const progress = fragment(
        "tests/fixtures/gui-window.mjs",
        "function progress()",
        "const timer = setInterval",
    );
    assert.throws(
        () =>
            runInNewContext(progress + "\nprogress();", {
                lifecycleStarted: 0,
                milestoneAt: 0,
                performance: { now: () => 4001 },
                watchdog() {
                    throw new Error("stalled milestone");
                },
            }),
        /stalled milestone/,
    );
});

test("bridge unexpected failures retain buffered lifecycle receipts", () => {
    const source = readFileSync(
        "tests/fixtures/gui-window.mjs",
        "utf8",
    ).replace(/^import \{[\s\S]*?;\r?\n/gm, "");
    const process = new EventEmitter(),
        child = Object.assign(new EventEmitter(), {
            stdout: new EventEmitter(),
        });
    const receipts: any[][] = [];
    class Window {
        open() {
            return this;
        }
    }
    runInNewContext(source, {
        Window,
        define: () => () => 0,
        spawn: () => child,
        process,
        performance: { now: () => 0 },
        console: { log() {}, error: (...args: any[]) => receipts.push(args) },
        setTimeout() {},
        setInterval() {},
    });
    assert.equal(receipts.length, 0);
    let failure: unknown;
    try {
        child.emit("close", 1);
    } catch (error) {
        failure = error;
    }
    assert.ok(failure);
    assert.throws(
        () => process.emit("uncaughtException", failure),
        (value) => value === failure,
    );
    assert.ok(receipts.some((r) => r[1] === "child-close"));
    assert.ok(receipts.length <= 48);
    assert.ok(
        receipts.every((r) => r.slice(2).every((v) => typeof v === "number")),
    );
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
        kill() {
            throw new Error("fixture killed a progressing child");
        },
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
    const process = Object.assign(new EventEmitter(), {
        exit(code: number) {
            throw new Error("fixture exited " + code);
        },
    });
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
    now = 3205;
    acknowledge();
    await Promise.resolve();
    now = 3510;
    child.emit("exit", 0);
    now = 4030;
    child.stdout.emit("data", Buffer.from("second\nthird\n"));
    now = 4319;
    interval();
    now = 4381;
    timers[0]!.callback();
    assert.ok(
        timers.at(-1)!.delay > 0 && timers.at(-1)!.delay <= 4000,
        "the retained hosted sample gets a bounded EOF/close turn after real progress",
    );
    assert.equal(
        receipts.length,
        0,
        "no stderr formatting in the stressed critical path",
    );
    now = 4500;
    child.stdout.emit("end");
    child.stdout.emit("close");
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

test("GUI child argument preparation preserves UTF-8 vectors without consulting application observers", () => {
    const source = readFileSync(
        "src/lib/modules/child-process-linux.js",
        "utf8",
    ).replace(/^import .*;\r?\n/gm, "");
    const copies: Uint8Array[] = [];
    const context: any = {
        TextEncoder,
        Buffer,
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
    Object.defineProperty(context, "__nonaSpawnTrace", {
        get() {
            throw new Error("application accessor entered spawn ownership");
        },
    });
    runInNewContext(
        source +
            "\nglobalThis.memory=argumentMemory(['sh','ü'],['SECRET=synthetic-🐈'],['/bin/sh']);",
        context,
    );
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
});

test("Linux spawn never enters mutable application hooks while owning native resources", () => {
    const source = readFileSync(
        "src/lib/modules/child-process-linux.js",
        "utf8",
    ).replace(/^import .*;\r?\n/gm, "");
    for (const execFails of [false, true]) {
        for (const accessor of [false, true]) {
            let nextFd = 10,
                mapped = false,
                entered = 0;
            const fds = new Set<number>();
            const context: any = {
                TextEncoder,
                Buffer,
                define(_library: string, number: string) {
                    return (...args: any[]) => {
                        switch (number) {
                            case "9":
                                mapped = true;
                                return 0x100000;
                            case "11":
                                mapped = false;
                                return 0;
                            case "293": {
                                const ends = [nextFd++, nextFd++];
                                ends.forEach((fd) => fds.add(fd));
                                args[0].set(ends);
                                return 0;
                            }
                            case "3":
                                assert.ok(
                                    fds.delete(args[0]),
                                    "descriptor closed once",
                                );
                                return 0;
                            case "1":
                                return args[2];
                            case "0":
                                if (typeof args[1] === "number") return args[2];
                                args[1][0] = -2;
                                return execFails ? 4 : 0;
                            case "57":
                                return 123;
                            case "61":
                                args[1][0] = 0;
                                return 123;
                            case "434":
                                fds.add(500);
                                return 500;
                            case "14":
                            case "72":
                                return 0;
                            default:
                                throw new Error("unexpected syscall " + number);
                        }
                    };
                },
            };
            const observer = () => {
                entered++;
                // Reentry would reuse the module's scratch pipes/masks.
                context.platform.spawn({});
                throw new Error("application callback entered spawn ownership");
            };
            Object.defineProperty(
                context,
                "__nonaSpawnTrace",
                accessor
                    ? {
                          get() {
                              entered++;
                              return observer;
                          },
                      }
                    : { value: observer },
            );
            runInNewContext(source + "\nglobalThis.platform=sys;", context);
            const result = context.platform.spawn({
                file: "/bin/sh",
                args: ["sh"],
                envPairs: ["SYNTHETIC=value"],
                stdio: ["pipe", "pipe", "pipe"],
                detached: false,
            });
            assert.equal(entered, 0);
            assert.equal(mapped, false);
            if (execFails) assert.equal(result, -2);
            else {
                assert.equal(result.pid, 123);
                for (const fd of result.stdio) context.platform.close(fd);
                context.platform.release(result.process);
            }
            assert.deepEqual(
                [...fds],
                [10, 11],
                "only the reusable copy pipe remains",
            );
        }
    }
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
