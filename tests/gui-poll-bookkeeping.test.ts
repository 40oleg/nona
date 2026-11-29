import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";

test("mixed GUI/child turns reuse the live poller list without changing ready work", (t) => {
    const child = readFileSync(
        "src/lib/modules/child-process-common.js",
        "utf8",
    )
        .replace(/^import .*;\r?\n/gm, "")
        .replace(/^export default /gm, "void ")
        .replace(/^export /gm, "");
    const timers = readFileSync("src/lib/runtime/timers.js", "utf8");
    const network = timers.slice(
        timers.indexOf("    function pollNetwork(timeout) {"),
        timers.indexOf("    // Nothing is left to do:"),
    );
    const ready = timers.slice(
        timers.indexOf("    function runReady(poller, ready) {"),
        timers.indexOf("    // Only one poller can block."),
    );
    const context: any = {
        EventEmitter,
        Readable,
        Writable,
        Buffer,
        sys: { READ: 1, WRITE: 2, EXIT: 4 },
        __nonaIoLoop() {},
    };
    runInNewContext(
        child +
            `
globalThis.childPoller = poller;
globalThis.snapshotReady = () => readyTargets;
globalThis.addTarget = watch;
`,
        context,
    );
    const calls: number[] = [];
    let callbacks = 0;
    for (let i = 0; i < 3; i++)
        context.addTarget({
            index: -1,
            refed: true,
            handle: i,
            kind: i === 2 ? 4 : 1,
            owner: {
                _ready() {
                    callbacks++;
                },
            },
        });
    context.gui = {
        total: () => 1,
        poll(timeout: number) {
            calls.push(timeout);
            return 0;
        },
    };
    context.childPollerPoll = (timeout: number) => calls.push(timeout);
    const initial = context.snapshotReady();
    runInNewContext(
        `
var maps = 0, liveInsertions = 0, drains = 0, liveLists = new Set();
var nativeMap = Array.prototype.map;
Array.prototype.map = function(callback) { maps++; return Reflect.apply(nativeMap, this, [callback]); };
sys.poll = function(targets, timeout) { childPollerPoll(timeout); return [0]; };
var pollers = [childPoller, gui], livePollers = [], heap = [{when:50}], origin = 0, IO_SLICE = 10;
function serviceIO() {}
function append(array, value) { liveLists.add(array); liveInsertions++; array.push(value); }
function drain() { drains++; }
function hostWait() { throw new Error('ready work must not sleep'); }
` +
            ready +
            network +
            "\npollNetwork(50); pollNetwork(50);",
        context,
    );
    assert.deepEqual(calls, [0, 0, 0, 0]);
    assert.equal(callbacks, 2);
    assert.equal(context.drains, 2);
    assert.equal(context.maps, 2);
    assert.equal(context.liveInsertions, 4);
    assert.equal(context.liveLists.size, 1);
    assert.notEqual(context.snapshotReady(), initial);
    t.diagnostic(
        JSON.stringify({
            turns: 2,
            watchedChildTargets: 3,
            readyChildTargets: 1,
            liveListArrays: context.liveLists.size,
            liveListAppends: context.liveInsertions,
            childMapCalls: context.maps,
            childReadySnapshots: 2,
            childCallbacks: callbacks,
            guiPolls: 2,
        }),
    );
});

const timerSource = readFileSync("src/lib/runtime/timers.js", "utf8");
function loopHarness() {
    let now = 0;
    const events: string[] = [],
        jobs: (() => void)[] = [],
        waits: number[] = [];
    const context: any = {
        __nonaHostNow: () => now,
        __nonaHostWait(ms: number) {
            waits.push(ms);
            now += ms;
        },
        __nonaRegexpVm: {
            enqueueJob(job: () => void) {
                jobs.push(job);
            },
            flushTicks() {
                events.push("drain");
                while (jobs.length) jobs.shift()!();
            },
            dispatchUncaught(error: Error) {
                events.push(error.message);
            },
        },
        __nonaPromiseDrainJobs() {},
    };
    runInNewContext(timerSource, context);
    return {
        context,
        events,
        waits,
        advance(ms: number) {
            now += ms;
        },
    };
}

test("elapsed service checkpoints preserve ready enumeration, callback/job order and disposal", () => {
    const h = loopHarness(),
        { context: c, events } = h;
    let open = true,
        pending = true,
        polls = 0,
        native = 0;
    c.__nonaIoLoop({
        active: () => +open,
        total: () => +open,
        service() {
            if (open) {
                native++;
                events.push("service");
            }
        },
        poll() {
            polls++;
            return 0;
        },
        run() {
            assert.fail("service must not take an event");
        },
    });
    c.__nonaIoLoop({
        active: () => +pending,
        total: () => +pending,
        poll() {
            h.advance(30);
            return 3;
        },
        run(i: number) {
            events.push("ready" + i);
            h.advance(30);
            c.queueMicrotask(() => {
                events.push("job" + i);
                h.advance(30);
            });
            if (i === 1) throw new Error("caught");
            if (i === 2) {
                pending = false;
                open = false;
            }
        },
    });
    c.__nonaPromiseDrainJobs();
    assert.deepEqual(
        events.filter((x) => x !== "service" && x !== "drain"),
        ["ready0", "job0", "ready1", "caught", "job1", "ready2", "job2"],
    );
    assert.ok(
        events.indexOf("service") < events.indexOf("ready0"),
        "slow poll yields before dispatch",
    );
    for (const stage of ["ready0", "job0", "caught", "job1"])
        assert.equal(events[events.indexOf(stage) + 1], "service", stage);
    assert.equal(
        polls,
        1,
        "servicing must not repoll/replace a ready enumeration",
    );
    assert.equal(native, 6);
    assert.deepEqual(h.waits, []);
});

test("overdue timers and immediates give native protocols elapsed service turns without reordering jobs", () => {
    const h = loopHarness(),
        { context: c, events } = h;
    let open = true;
    c.__nonaIoLoop({
        active: () => +open,
        total: () => +open,
        service() {
            if (open) events.push("service");
        },
        poll() {
            return 0;
        },
        run() {},
    });
    for (const label of ["timer0", "timer1"])
        c.setTimeout(() => {
            events.push(label);
            h.advance(30);
            c.queueMicrotask(() => {
                events.push(label + "-job");
                h.advance(30);
            });
        }, 1);
    c.setImmediate(() => {
        events.push("immediate");
        h.advance(30);
        c.queueMicrotask(() => {
            events.push("immediate-job");
            h.advance(30);
            open = false;
        });
    });
    h.advance(1);
    c.__nonaPromiseDrainJobs();
    assert.deepEqual(
        events.filter((x) => x !== "service" && x !== "drain"),
        [
            "timer0",
            "timer0-job",
            "timer1",
            "timer1-job",
            "immediate",
            "immediate-job",
        ],
    );
    for (const label of [
        "timer0",
        "timer0-job",
        "timer1",
        "timer1-job",
        "immediate",
    ])
        assert.equal(events[events.indexOf(label) + 1], "service", label);
});

test("mixed poll snapshots survive nested enumeration, registration and exceptions", () => {
    const network = timerSource.slice(
        timerSource.indexOf("    function pollNetwork(timeout) {"),
        timerSource.indexOf("    // Nothing is left to do:"),
    );
    const ready = timerSource.slice(
        timerSource.indexOf("    function runReady(poller, ready) {"),
        timerSource.indexOf("    // Only one poller can block."),
    );
    const events: string[] = [];
    const c: any = {
        events,
        serviceIO() {},
        drain() {},
        hostWait() {},
        append: (a: any[], x: any) => a.push(x),
    };
    runInNewContext(
        `
var nested = false, added = false, livePollers = [], heap = [], origin = 0, IO_SLICE = 10;
var late = {total:()=>1,poll:()=>{events.push('late');return 0;}};
var first = {total:()=>nested?0:1,poll:()=>1,run:()=>{
    if (!added) { added = true; pollers.push(late); nested = true; pollNetwork(0); nested = false; }
    throw new Error('expected');
}};
var second = {total:()=>1,poll:()=>{events.push('second');return 0;}};
var pollers = [first, second];
var __nonaRegexpVm = {dispatchUncaught:()=>events.push('caught')};
` +
            ready +
            network +
            "pollNetwork(0);",
        c,
    );
    assert.deepEqual(events, ["second", "late", "caught", "second"]);
    assert.equal(
        c.livePollers.length,
        0,
        "scratch must release disposed poller references",
    );
    runInNewContext("__nonaRegexpVm = {};", c);
    assert.throws(() => runInNewContext("pollNetwork(0)", c), /expected/);
    assert.equal(
        c.livePollers.length,
        0,
        "throwing enumeration must release its scratch",
    );
});

test("idle service checkpoints stay throttled and retain a blocking wait", () => {
    const h = loopHarness(),
        { context: c } = h;
    const timeouts: number[] = [];
    let services = 0,
        open = true;
    c.__nonaIoLoop({
        active: () => +open,
        total: () => +open,
        service() {
            if (open) services++;
        },
        poll(timeout: number) {
            timeouts.push(timeout);
            if (timeout > 0) h.advance(timeout);
            return 0;
        },
        run() {},
    });
    c.setTimeout(() => {
        open = false;
    }, 40);
    c.__nonaPromiseDrainJobs();
    assert.equal(
        services,
        2,
        "fast checkpoints do not spin the native service hook",
    );
    assert.deepEqual(
        timeouts,
        [0, 40],
        "the idle wait still reaches the timer deadline",
    );
});
