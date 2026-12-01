import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { guiManagedSource } from "./gui-native.js";

const StringDecoder = runInNewContext(
    readFileSync("src/lib/modules/string-decoder.js", "utf8")
        .replace(/^import .*;\r?\n/gm, "")
        .replace("export class", "class")
        .replace("export default { StringDecoder };", "StringDecoder;"),
    { Buffer },
);

// Exercise the current application, layout and packet writer. Only the native
// boundary and clocks are substituted; no compiler or native workload runs here.
export function guiThroughput(execPath = "/app/desktop") {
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
        __nonaGuiCopy(
            source: ArrayBuffer,
            target: ArrayBuffer,
            start: number,
            length: number,
            offset: number,
        ) {
            new Uint8Array(target).set(
                new Uint8Array(source, start, length),
                offset,
            );
        },
        performance: { now: () => 0 },
        process: { pid: 42, env: {}, execPath },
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
            guiManagedSource +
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
        get packet() {
            return packet!;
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
