import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";

test("one mixed GUI/child turn counts current managed bookkeeping without changing its work", (t) => {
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
var pollers = [childPoller, gui], heap = [{when:50}], origin = 0, IO_SLICE = 10;
function append(array, value) { liveLists.add(array); liveInsertions++; array.push(value); }
function drain() { drains++; }
function hostWait() { throw new Error('ready work must not sleep'); }
` +
            ready +
            network +
            "\npollNetwork(50);",
        context,
    );
    assert.deepEqual(calls, [0, 0]);
    assert.equal(callbacks, 1);
    assert.equal(context.drains, 1);
    assert.equal(context.maps, 1);
    assert.equal(context.liveInsertions, 2);
    assert.equal(context.liveLists.size, 1);
    assert.notEqual(context.snapshotReady(), initial);
    t.diagnostic(
        JSON.stringify({
            turns: 1,
            watchedChildTargets: 3,
            readyChildTargets: 1,
            liveListArrays: context.liveLists.size,
            liveListAppends: context.liveInsertions,
            childMapCalls: context.maps,
            childReadySnapshots: 1,
            childCallbacks: callbacks,
            guiPolls: 1,
        }),
    );
});
