import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

// Execute the diagnostic emitter's load/branch instructions in a tiny scalar
// machine. No compiler, linker, native image, display or GTK double is built.
const source = (file: string) =>
    stripTypeScriptTypes(readFileSync(file, "utf8"))
        .replace(/^import [\s\S]*?;\r?\n/gm, "")
        .replace(/^export /gm, "");
const layout = runInNewContext(
    source("src/runtime/gui-input.ts") + "\n({C:GuiControl,E:GuiEvent})",
    { guiSecretCalls: [] },
);
const emit = runInNewContext(
    source("tests/helpers/gui-input-trace.ts") + "\ntraceInput",
    {
        ...layout,
        slot: (disp: number) => ({ base: "rsp", disp }),
    },
);

function machine(
    kind: string,
    edge: string,
    initialize: (put: (at: number, value: number) => void) => void,
) {
    const data = new DataView(new ArrayBuffer(32768));
    const put = (at: number, value: number) =>
        data.setBigUint64(at, BigInt(value), true);
    initialize(put);
    const ops: any[][] = [];
    let serial = 0;
    const assembler = new Proxy(
        {},
        {
            get: (_, name) =>
                name === "unique"
                    ? () => "label" + serial++
                    : (...args: any[]) => ops.push([name, ...args]),
        },
    );
    emit(assembler, kind, edge, (name: string) => ops.push(["record", name]));
    const labels = new Map(
        ops.flatMap((op, i) =>
            op[0] === "label" ? [[op[1], i] as const] : [],
        ),
    );
    const registers: Record<string, number> = { rsp: 0 };
    const symbols: Record<string, number> = {
        "gui.input.indices": 4096,
        "gui.input.queue": 8192,
    };
    const address = (arg: any): number =>
        arg.rip
            ? symbols[arg.rip]! + (arg.addend || 0)
            : registers[arg.base]! + (arg.disp || 0);
    const value = (arg: any) =>
        typeof arg === "number" ? arg : registers[arg]!;
    const records: any[] = [];
    let equal = false;
    for (let i = 0; i < ops.length; i++) {
        const [op, x, y, width = 64] = ops[i]!;
        switch (op) {
            case "mov":
                registers[x] = value(y);
                break;
            case "load":
                registers[x] =
                    width === 8
                        ? data.getUint8(address(y))
                        : width === 32
                          ? data.getUint32(address(y), true)
                          : Number(data.getBigUint64(address(y), true));
                break;
            case "store":
                put(address(x), value(y));
                break;
            case "lea":
                registers[x] = address(y);
                break;
            case "shl":
                registers[x] = registers[x]! * 2 ** y;
                break;
            case "add":
                registers[x] = registers[x]! + value(y);
                break;
            case "test":
                equal = (value(x) & value(y)) === 0;
                break;
            case "cmp":
                equal = value(x) === value(y);
                break;
            case "jcc":
                if (x === "e" ? equal : !equal) i = labels.get(y)!;
                break;
            case "label":
                break;
            case "record":
                records.push([x, registers.rdx, registers.r8]);
                // Model service.record's volatile clobbers, not its syscall.
                for (const reg of [
                    "rax",
                    "rcx",
                    "rdx",
                    "r8",
                    "r9",
                    "r10",
                    "r11",
                ])
                    delete registers[reg];
                break;
            default:
                assert.fail("unexpected diagnostic instruction " + op);
        }
    }
    return records;
}

test("input diagnostic distinguishes muted ownership and rejected reservation without dereferencing a null owner", () => {
    for (const owner of [22000, 0]) {
        const records = machine("reserve", "enter", (put) => {
            put(48, 20000);
            put(56, 5);
            for (const [offset, v] of [
                [0, 123],
                [16, owner],
                [24, 2],
                [32, 1],
                [40, 7],
                [48, 11],
                [56, 3],
                [64, 1],
            ])
                put(20000 + offset!, v!);
            put(22016, 2);
            put(22024, 0);
            put(4096, 4);
            put(4112, 8);
        });
        assert.ok(
            records.some(
                (r) => r.join() === "input.reserve.code-control,5,20000",
            ),
        );
        assert.ok(
            records.some(
                (r) => r.join() === "input.control.generation-revision,2,3",
            ),
        );
        assert.ok(
            records.some((r) => r.join() === "input.control.muted-kind,1,11"),
        );
        assert.equal(
            records.some((r) => r[0] === "input.owner.generation-closing"),
            !!owner,
        );
    }
    assert.deepEqual(
        machine("reserve", "exit", (put) => {
            put(80, 0);
            put(4112, 256);
        }),
        [["input.reserve.result-count", 0, 256]],
    );
});

test("input diagnostic retains queued identity and empty packet ownership but never reports an old packet after an empty take", () => {
    const queued = machine("take", "enter", (put) => {
        put(4096, 2);
        put(4112, 1);
        for (const [offset, v] of [
            [0, 22000],
            [8, 2],
            [16, 1],
            [24, 7],
            [32, 5],
            [56, 3],
            [64, 24000],
        ])
            put(8448 + offset!, v!);
    });
    assert.ok(queued.some((r) => r.join() === "input.head.id-epoch,1,7"));
    assert.ok(queued.some((r) => r.join() === "input.head.code-revision,5,3"));
    assert.equal(
        queued.some((r) => r[0] === "input.head.text-value"),
        false,
    );
    for (const bytes of [0, 21]) {
        const packet = machine("take", "exit", (put) => {
            put(48, 16384);
            put(80, 1);
            put(16388, 0);
            put(16392, 2);
            put(16408, 5);
            put(16420, 3);
            put(16424, 1 + 7 * 2 ** 32);
            put(16440, bytes);
        });
        assert.ok(
            packet.some((r) => r.join() === "input.packet.code-revision,5,3"),
        );
        assert.ok(packet.some((r) => r.join() === "input.packet.id-epoch,1,7"));
        assert.equal(
            packet.some((r) => r[0] === "input.packet.bytes-value"),
            false,
        );
    }
    assert.deepEqual(
        machine("take", "exit", (put) => {
            put(48, 16384);
            put(80, 0);
            put(16408, 5);
        }),
        [],
    );
    assert.deepEqual(
        machine("take", "enter", (put) => put(4112, 0)),
        [],
    );
});

test("input setter diagnostic records widget identity without reading text", () => {
    assert.deepEqual(
        machine("set-text", "enter", (put) => {
            put(48, 123);
            put(56, 32768); // inaccessible: a diagnostic must not dereference it
        }),
        [["input.setter.widget", 123, 0]],
    );
});

test("input diagnostic records stay identical across text and printable key payloads", () => {
    // Test both queued native records and the copied application packet. The
    // diagnostic needs ownership/revision data, never text bytes, lengths or
    // Unicode keyvals, including for ordinary entries and window shortcuts.
    for (const code of [5, 9, 10, 11]) {
        for (const edge of ["enter", "exit"]) {
            const capture = (payload: number) =>
                machine("take", edge, (put) => {
                    put(4096, 0);
                    put(4112, 1);
                    put(8192 + layout.E.code, code);
                    put(8192 + layout.E.value, payload);
                    put(8192 + layout.E.text, payload ? 24000 : 0);
                    put(48, 16384);
                    put(80, 1);
                    put(16384 + 24, code);
                    put(16384 + 48, payload);
                    put(16384 + 56, payload);
                });
            const empty = capture(0);
            for (const payload of [65, 0x0100044f, 1024])
                assert.deepEqual(capture(payload), empty);
        }
    }
});
