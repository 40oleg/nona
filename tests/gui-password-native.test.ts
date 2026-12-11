import { test } from "node:test";
import assert from "node:assert/strict";
import { guiSecret } from "../src/runtime/gui-secret.js";
import { GuiControl as C } from "../src/runtime/gui-input.js";
import type { RuntimeBuilder } from "../src/runtime/abi.js";

// Execute the production emitted callback instructions with scalar GTK API
// doubles. This tests the buffer boundary; hosted tests own actual GTK/AT-SPI.
function machine(nativePreeditHandler = true) {
    const memory = new DataView(new ArrayBuffer(2 ** 21));
    const raw = new Uint8Array(memory.buffer);
    const functions = new Map<string, any[][]>();
    const symbols = new Map<string, number>();
    let cursor = 16384,
        serial = 0;
    const allocate = (bytes: Uint8Array) => {
        const address = cursor;
        raw.set(bytes, address);
        cursor += bytes.length + 16;
        return address;
    };
    const string = (value: string) =>
        allocate(new TextEncoder().encode(value + "\0"));
    const put = (at: number, value: number | bigint, width = 64) => {
        if (width === 32) memory.setUint32(at, Number(value), true);
        else memory.setBigUint64(at, BigInt.asUintN(64, BigInt(value)), true);
    };
    const get = (at: number, width = 64) =>
        width === 32
            ? BigInt(memory.getUint32(at, true))
            : memory.getBigUint64(at, true);
    symbols.set("gui.input.empty", string(""));
    guiSecret(
        {
            data(name: string, bytes: Uint8Array) {
                symbols.set(name, allocate(bytes));
            },
            fn(name: string, _frame: number, body: (a: any) => void) {
                const ops: any[][] = [];
                functions.set(name, ops);
                symbols.set(name, 100000 + functions.size);
                body(
                    new Proxy(
                        {},
                        {
                            get: (_, op) =>
                                op === "unique"
                                    ? () => "label" + serial++
                                    : (...args: any[]) =>
                                          ops.push([op, ...args]),
                        },
                    ),
                );
            },
        } as unknown as RuntimeBuilder,
        C,
    );
    const control = 4096,
        widget = 8192,
        delegate = 8200,
        buffer = 12288,
        controllers = 10240,
        unrelatedController = 10248,
        keyController = 10256,
        imContext = 10264;
    const controllerRefs = new Set<number>();
    let preeditBlocked = false;
    put(control + C.widget, widget);
    const registers: Record<string, bigint> = { rsp: 2n ** 20n };
    let equal = false,
        privateText = "",
        displayed = "",
        stopped = false;
    let max = 1024,
        mirrorWrites = 0,
        lastInputBytes = 0,
        undo = true,
        visible = false;
    let refs = 1;
    const handlers = new Map<number, { signal: string; callback: string }>();
    const exports: string[] = [];
    const value = (arg: any): bigint =>
        typeof arg === "string" ? registers[arg]! : BigInt(arg);
    const address = (arg: any) =>
        arg.rip
            ? symbols.get(arg.rip)! + (arg.addend || 0)
            : Number(registers[arg.base]) + (arg.disp || 0);
    const read = (pointer: bigint | number, bytes = -1) => {
        const at = Number(pointer),
            end = raw.indexOf(0, at);
        return new TextDecoder().decode(
            raw.subarray(at, bytes < 0 ? end : Math.min(end, at + bytes)),
        );
    };
    const chars = (text: string) => Array.from(text);
    function invoke(
        name: string,
        initial: Record<string, number | bigint> = {},
    ) {
        const oldStack = registers.rsp!;
        registers.rsp = oldStack - 4096n;
        for (const [reg, val] of Object.entries(initial))
            registers[reg] = BigInt(val);
        const ops = functions.get(name);
        assert.ok(ops, "missing emitted function " + name);
        const labels = new Map(
            ops.flatMap((o, i) => (o[0] === "label" ? [[o[1], i]] : [])),
        );
        for (let pc = 0; pc < ops.length; pc++) {
            const [op, x, y, width = 64]: any[] = ops[pc]!;
            switch (op) {
                case "mov":
                    registers[x] = value(y);
                    break;
                case "load":
                    registers[x] = get(address(y), width);
                    break;
                case "store":
                    put(address(x), value(y), width);
                    break;
                case "lea":
                    registers[x] = BigInt(address(y));
                    break;
                case "add":
                    registers[x] = value(x) + value(y);
                    break;
                case "sub":
                    registers[x] = value(x) - value(y);
                    break;
                case "shl":
                    registers[x] = BigInt.asIntN(64, value(x) << value(y));
                    break;
                case "sar":
                    registers[x] = BigInt.asIntN(64, value(x)) >> value(y);
                    break;
                case "test":
                    equal = (value(x) & value(y)) === 0n;
                    break;
                case "cmp":
                    equal = value(x) === value(y);
                    break;
                case "jcc":
                    assert.ok(x === "e" || x === "ne");
                    if (x === "e" ? equal : !equal) pc = labels.get(y)!;
                    break;
                case "jmp":
                    pc = labels.get(x)!;
                    break;
                case "label":
                    break;
                case "call": {
                    if (!x.startsWith("gui.abi.")) {
                        invoke(x, { rcx: registers.rcx! });
                        break;
                    }
                    const saved = { ...registers };
                    const args = ["rcx", "rdx", "r8", "r9"].map(
                        (r) => registers[r] || 0n,
                    );
                    args.push(
                        get(Number(registers.rsp) + 32),
                        get(Number(registers.rsp) + 40),
                        get(Number(registers.rsp) + 48),
                    );
                    const result = external(x.slice(8), args);
                    Object.assign(registers, saved);
                    // Native calls may destroy every Win64 volatile register.
                    for (const reg of ["rcx", "rdx", "r8", "r9", "r10", "r11"])
                        registers[reg] = 0xdeadn;
                    registers.rax = BigInt(result || 0);
                    break;
                }
                default:
                    assert.fail("unhandled production instruction " + op);
            }
        }
        registers.rsp = oldStack;
        return registers.rax;
    }
    function insert(text: string, position: number, byteLength = -1) {
        const positionAt = allocate(new Uint8Array(8));
        put(positionAt, position, 32);
        const oldStopped = stopped;
        stopped = false;
        const ptr = string(text);
        invoke("gui.secret.insertCallback", {
            rdi: delegate,
            rsi: ptr,
            rdx: byteLength < 0 ? 0xffffffff : byteLength,
            rcx: positionAt,
            r8: control,
        });
        if (!stopped) {
            const n = Math.min(text.length, max - displayed.length);
            displayed =
                displayed.slice(0, position) +
                text.slice(0, n) +
                displayed.slice(position);
            exports.push(displayed);
            put(positionAt, position + n, 32);
        }
        stopped = oldStopped;
        return Number(get(positionAt, 32));
    }
    function remove(start: number, end: number) {
        invoke("gui.secret.deleteCallback", {
            rdi: delegate,
            rsi: start,
            rdx: end < 0 ? 0xffffffff : end,
            rcx: control,
        });
        displayed =
            displayed.slice(0, start) + (end < 0 ? "" : displayed.slice(end));
        exports.push(displayed);
    }
    function external(name: string, a: bigint[]): number | bigint | void {
        const [p, q, r, s] = a as [bigint, bigint, bigint, bigint];
        switch (name) {
            case "gtk_password_entry_buffer_new":
                return buffer;
            case "gtk_entry_buffer_set_max_length":
                max = Number(q);
                return;
            case "gtk_password_entry_set_show_peek_icon":
                assert.equal(q, 0n);
                return;
            case "gtk_editable_get_delegate":
                return delegate;
            case "gtk_widget_observe_controllers":
                assert.equal(p, BigInt(delegate));
                controllerRefs.add(controllers);
                return controllers;
            case "g_list_model_get_item": {
                assert.equal(p, BigInt(controllers));
                const item = [unrelatedController, keyController][Number(q)];
                if (item) controllerRefs.add(item);
                return item;
            }
            case "gtk_event_controller_key_get_type":
                return 91;
            case "g_type_check_instance_is_a":
                assert.equal(q, 91n);
                return Number(p === BigInt(keyController));
            case "gtk_event_controller_key_get_im_context":
                assert.equal(p, BigInt(keyController));
                return imContext;
            case "gtk_im_context_get_type":
                return 92;
            case "g_signal_lookup":
                assert.equal(read(p), "preedit-changed");
                assert.equal(q, 92n);
                return 93;
            case "g_signal_handlers_block_matched":
                assert.deepEqual(a, [
                    BigInt(imContext),
                    17n,
                    93n,
                    0n,
                    0n,
                    0n,
                    BigInt(delegate),
                ]);
                preeditBlocked = nativePreeditHandler;
                return Number(preeditBlocked);
            case "gtk_text_set_max_length":
                assert.equal(q, 1024n);
                return;
            case "gtk_editable_set_enable_undo":
                undo = !!q;
                return;
            case "gtk_widget_action_set_enabled":
                assert.equal(r, 0n);
                return;
            case "g_signal_connect_data": {
                const id = handlers.size + 1;
                handlers.set(id, {
                    signal: read(q),
                    callback: [...symbols].find(([, v]) => BigInt(v) === r)![0],
                });
                return id;
            }
            case "g_signal_handler_disconnect":
                assert.ok(handlers.delete(Number(q)));
                return;
            case "gtk_entry_buffer_set_text":
                assert.equal(p, BigInt(buffer));
                privateText = chars(read(q))
                    .slice(
                        0,
                        Number(BigInt.asIntN(32, r)) < 0 ? max : Number(r),
                    )
                    .join("");
                return;
            case "gtk_entry_buffer_get_length":
                return chars(privateText).length;
            case "gtk_editable_set_text": {
                const text = read(q);
                assert.match(text, /^\**$/, "plaintext reached GTK's setter");
                mirrorWrites++;
                remove(0, -1);
                insert(text, 0);
                return;
            }
            case "g_utf8_strlen":
                lastInputBytes = Number(BigInt.asIntN(64, q));
                return chars(read(p, lastInputBytes)).length;
            case "gtk_entry_buffer_insert_text": {
                const previous = chars(privateText),
                    position = Math.min(Number(q), previous.length);
                const added = chars(read(r)).slice(
                    0,
                    Math.min(Number(s), max - previous.length),
                );
                previous.splice(position, 0, ...added);
                privateText = previous.join("");
                return added.length;
            }
            case "gtk_entry_buffer_delete_text": {
                const previous = chars(privateText);
                previous.splice(
                    Number(q),
                    BigInt.asIntN(32, r) < 0 ? previous.length : Number(r),
                );
                privateText = previous.join("");
                return;
            }
            case "gtk_editable_insert_text": {
                const text = read(q, Number(r));
                assert.match(
                    text,
                    /^\**$/,
                    "plaintext reached GTK's insertion",
                );
                const position = insert(
                    text,
                    Number(get(Number(s), 32)),
                    Number(r),
                );
                put(Number(s), position, 32);
                return;
            }
            case "g_signal_stop_emission_by_name":
                assert.equal(read(q), "insert-text");
                stopped = true;
                return;
            case "gtk_text_set_visibility":
                visible = !!q;
                return;
            case "g_object_unref":
                if (p !== BigInt(buffer)) {
                    assert.ok(
                        controllerRefs.delete(Number(p)),
                        "unbalanced controller reference",
                    );
                    return;
                }
                assert.equal(p, BigInt(buffer));
                assert.equal(privateText, "");
                refs--;
                return;
            default:
                assert.fail("unexpected GTK boundary " + name);
        }
    }
    const initialized = invoke("gui.secret.initialize", { rcx: control });
    return {
        initialized,
        preeditBlocked,
        controllerRefs,
        insert,
        remove,
        exports,
        set(text: string) {
            invoke("gui.secret.set", { rcx: control, rdx: string(text) });
        },
        dispose() {
            invoke("gui.secret.dispose", { rcx: control });
        },
        reveal() {
            visible = true;
            invoke("gui.secret.visibilityCallback", { rdi: delegate });
        },
        get privateText() {
            return privateText;
        },
        get displayed() {
            return displayed;
        },
        get lastInputBytes() {
            return lastInputBytes;
        },
        get undo() {
            return undo;
        },
        get visible() {
            return visible;
        },
        get refs() {
            return refs;
        },
        get handlers() {
            return handlers.size;
        },
        get mirrorWrites() {
            return mirrorWrites;
        },
        get privatePointer() {
            return get(control + C.secret);
        },
    };
}

test("native password setters and edit callbacks store only masks in GTK, with Unicode character positions", () => {
    const m = machine();
    assert.equal(m.initialized, 1n);
    assert.equal(m.undo, false);
    m.set("Dummy-Ж🐈é");
    assert.equal(m.privateText, "Dummy-Ж🐈é");
    assert.equal(m.displayed, "*".repeat(10));
    assert.equal(m.insert("Ю🐕suffix", 2, 6), 4); // two Unicode chars, six UTF-8 bytes
    assert.equal(m.privateText, "DuЮ🐕mmy-Ж🐈é");
    assert.equal(m.displayed, "*".repeat(12));
    m.remove(2, 4);
    assert.equal(m.privateText, "Dummy-Ж🐈é");
    assert.equal(m.insert("Я", 10), 11);
    assert.equal(m.lastInputBytes, -1);
    m.remove(6, -1);
    assert.equal(m.privateText, "Dummy-");
    assert.equal(m.displayed, "******");
    m.reveal();
    assert.equal(m.visible, false);
    assert.ok(m.exports.every((value) => /^\**$/.test(value)));
});

test("native password limit, recursive masks, clearing and disposal do not retain or reinsert the secret", () => {
    const m = machine();
    m.set("Ж".repeat(1023));
    assert.equal(m.insert("Ю🐈", 1023), 1024);
    assert.equal(m.privateText, "Ж".repeat(1023) + "Ю");
    assert.equal(m.displayed.length, 1024);
    assert.equal(m.insert("overflow", 1024), 1024);
    m.set("");
    assert.equal(m.privateText, "");
    assert.equal(m.displayed, "");
    assert.equal(m.mirrorWrites, 2);
    m.set("dummy-again");
    m.dispose();
    assert.equal(m.privateText, "");
    assert.equal(m.handlers, 0);
    assert.equal(m.refs, 0);
    assert.equal(m.privatePointer, 0n);
});

test("native password blocks editable layout preedit and fails closed without its GTK handler", () => {
    const m = machine();
    assert.equal(m.initialized, 1n);
    assert.equal(m.preeditBlocked, true);
    assert.equal(m.controllerRefs.size, 0);
    const missing = machine(false);
    assert.equal(missing.initialized, 0n);
    assert.equal(missing.controllerRefs.size, 0);
});
