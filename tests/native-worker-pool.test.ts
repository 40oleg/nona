import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { compile } from "../src/compiler.js";
import { detectHostTarget } from "../src/target.js";
import { timersPreludeSource } from "../src/runtime/timers-source.js";
import { runNative } from "./helpers/native.js";

const target = detectHostTarget();
const nativeSupported = target === "win32-x64" || target === "linux-x64";
const poolImports = `
import { cancel, configure, release, shutdown, state, stats, submit } from 'nona:internal/worker-pool';
function check(ok, message) { if (!ok) throw Error(message); }
const bytes = () => new Uint8Array(0);
const turn = () => new Promise(resolve => setImmediate(resolve));
async function running(handle) {
    while (state(handle) !== 2) await turn();
}
`;

function runPool(source: string, gcStress = false): string {
    const result = compile(poolImports + source, {
        fileName: "native-worker-pool.mjs",
        target: target!,
        gcStress,
    });
    assert.ok(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
    const run = runNative(result.image, gcStress ? 60000 : 15000);
    assert.equal(
        run.status,
        0,
        `${run.error ?? ""}\n${run.stderr}\n${run.stdout}`,
    );
    assert.equal(run.stderr.toString(), "");
    return run.stdout.toString().replaceAll("\r\n", "\n");
}

test(
    "worker pool keeps roots and copied buffers through queued cancellation and slot reuse",
    { skip: !nativeSupported },
    () => {
        assert.equal(
            runPool(
                `
check(stats().threads === 0, 'lazy startup');
configure(1, 2);
check(stats().threads === 0, 'configuration started workers');
let firstCompletion, nextCompletion, queuedCompletion;
const firstDone = new Promise(resolve => { firstCompletion = resolve; });
const nextDone = new Promise(resolve => { nextCompletion = resolve; });
const queuedDone = new Promise(resolve => { queuedCompletion = resolve; });
function startOwner() {
    const owner = { label: 'retained owner' };
    const input = new Uint8Array([10, 20, 30, 40]);
    const handle = submit(1, input.subarray(1, 3), (error, result) => {
        check(!error && result.length === 2, 'probe failed');
        check(result[0] === 235 && result[1] === 225, 'input view was not snapshotted');
        console.log(owner.label);
        firstCompletion();
    }, true);
    input[1] = 99;
    return handle;
}
const first = startOwner();
let queuedCalls = 0, replacementCalls = 0;
const old = submit(2, bytes(), error => {
    queuedCalls++;
    check(error.code === 'ERR_NATIVE_POOL_CANCELLED', 'queued job executed');
    queuedCompletion();
});
check(cancel(old) && !cancel(old), 'queued cancel is not single-winner');
try {
    submit(1, bytes(), () => check(false, 'rejected callback'));
    check(false, 'ready completion freed its slot too soon');
} catch (error) { check(error.code === 'ERR_NATIVE_POOL_SATURATED', error.message); }
await queuedDone;
const replacement = submit(2, bytes(), error => {
    replacementCalls++;
    check(error.code === 'ERR_NATIVE_POOL_OPERATION' && error.nativeStatus === 1, 'native status lost');
    nextCompletion();
});
check(!cancel(old) && !release(old) && state(old) === 0, 'reused slot accepted a stale token');
await running(first);
await new Promise(resolve => setTimeout(resolve, 2));
check(state(first) === 2, 'timer did not run with gated native work');
check(release(first), 'native gate did not release');
const deadline = performance.now() + 3000;
while (state(first) !== 3)
    check(performance.now() < deadline, 'worker did not publish a result');
check(!cancel(first), 'cancel overrode a committed result');
await firstDone;
await nextDone;
check(!cancel(replacement) && queuedCalls === 1 && replacementCalls === 1, 'duplicate delivery');
await shutdown();
const s = stats();
console.log(s.threads, s.pending, s.submitted, s.completed, s.cancelled, s.failed, s.rejected);
`,
                true,
            ),
            "retained owner\n0 0 3 3 1 1 1\n",
        );
    },
);

test(
    "cancelling shutdown joins concurrent workers and drains queued and running completions",
    { skip: !nativeSupported },
    () => {
        assert.equal(
            runPool(`
configure(2, 3);
let callbacks = 0;
function cancelled(error) {
    check(error.code === 'ERR_NATIVE_POOL_CANCELLED', 'expected cancellation');
    callbacks++;
}
const one = submit(1, bytes(), cancelled, true);
const two = submit(1, bytes(), cancelled, true);
const waiting = submit(1, bytes(), cancelled, true);
await running(one);
await running(two);
check(state(waiting) === 1 && stats().threads === 2, 'pool exceeded worker count');
check(cancel(one), 'running cancellation lost');
const closing = shutdown(true);
check(shutdown() === closing, 'shutdown is not idempotent');
try {
    submit(1, bytes(), () => check(false, 'late callback'));
    check(false, 'late admission');
} catch (error) { check(error.code === 'ERR_NATIVE_POOL_CLOSED', error.message); }
await closing;
console.log(callbacks, stats().cancelled, stats().running, stats().pending, stats().threads);
`),
            "3 3 0 0 0\n",
        );
    },
);

test(
    "graceful shutdown delivers queued work and normal exit accepts beforeExit work",
    { skip: !nativeSupported },
    () => {
        assert.equal(
            runPool(`
configure(1, 2);
const first = submit(1, bytes(), (error, result) => {
    check(!error && result.length === 0, 'drain cancelled running work');
    console.log('first');
}, true);
submit(1, bytes(), (error) => { check(!error, 'drain cancelled queue'); console.log('second'); });
await running(first);
const closing = shutdown();
check(release(first), 'graceful drain requires releasing the gate');
await closing;
console.log('joined', stats().threads);
`),
            "first\nsecond\njoined 0\n",
        );
        assert.equal(
            runPool(`
configure(1, 1);
submit(1, bytes(), error => { check(!error, 'early exit'); console.log('first'); });
process.once('beforeExit', () => {
    submit(1, bytes(), error => { check(!error, 'pool closed during beforeExit'); console.log('last'); });
});
`),
            "first\nlast\n",
        );
    },
);

test("worker pool links to Linux and Windows x64 only when imported", () => {
    const workerModule = `import { configure } from 'nona:internal/worker-pool'; configure(1, 1);`;
    for (const target of ["linux-x64", "win32-x64"] as const) {
        const result = compile(workerModule, { fileName: "pool.mjs", target });
        assert.ok(
            result.ok,
            result.ok ? "" : JSON.stringify(result.diagnostics),
        );
        if (target === "win32-x64")
            assert.ok(
                result.imports.some((name) =>
                    name.includes("WakeByAddressAll"),
                ),
            );
    }
    const unused = compile("console.log(1);", {
        fileName: "unused.js",
        target: "win32-x64",
    });
    assert.ok(unused.ok);
    assert.ok(
        !unused.imports.some((name) => name.includes("WakeByAddressAll")),
    );
    const unsupported = compile(workerModule, {
        fileName: "pool.mjs",
        target: "linux-arm64",
    });
    assert.ok(!unsupported.ok);
    assert.match(JSON.stringify(unsupported.diagnostics), /E_HOST_MODULE/);
});

test("timerless native I/O keeps polling signal watches before it closes", () => {
    let alive = true,
        signalPending = false;
    const waits: number[] = [];
    let closed = 0;
    const context = createContext({
        __nonaHostNow: () => 0,
        __nonaHostWait: () => assert.fail("expected native I/O wait"),
        __nonaPromiseDrainJobs() {},
        __nonaRegexpVm: {
            hasSignalWatches: () => true,
            pumpSignals: () => {
                if (signalPending) alive = false;
            },
        },
    });
    runInContext(timersPreludeSource, context);
    const register = runInContext("__nonaIoLoop", context) as (
        poller: unknown,
    ) => void;
    register({
        active: () => Number(alive),
        total: () => Number(alive),
        poll: (timeout: number) => {
            waits.push(timeout);
            assert.ok(timeout >= 0, "signal delivery requires a bounded wait");
            if (timeout > 0) signalPending = true;
            return 0;
        },
        close: () => closed++,
    });
    runInContext("__nonaPromiseDrainJobs()", context);
    assert.deepEqual(waits, [0, 5]);
    assert.equal(closed, 1);
});
