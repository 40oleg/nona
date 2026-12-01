import { RuntimeBuilder, slot, failIf } from "./abi.js";
import { emitNativeFunction } from "./function-builtin.js";
import { ObjectLayout as O } from "./object-layout.js";
import { ElementsLayout as E } from "./array-elements.js";
import {
    ArrayBufferKind,
    ArrayBufferLayout as B,
    TypedArrayKind,
    TypedArrayLayout as T,
} from "./array-buffer-layout.js";
import type { Assembler } from "../backend/machine/context.js";

// Private, bounded packet writers. Validation precedes borrowing fixed storage;
// these leaves never allocate, call JS/native services, or retain an address.
export function guiPacketKernels(b: RuntimeBuilder): void {
    const number = (
        a: Assembler,
        index: number,
        local: number,
        max: number,
    ) => {
        a.load("rax", { base: "r8", disp: index * 16 });
        a.cmp("rax", 3);
        failIf(a, "ne", "rt.throwTypeError");
        a.movsd("xmm0", { base: "r8", disp: index * 16 + 8 });
        a.cvttsd2si("rax", "xmm0");
        a.cvtsi2sd("xmm1", "rax");
        a.ucomisd("xmm0", "xmm1");
        failIf(a, "p", "rt.throwRangeError");
        failIf(a, "ne", "rt.throwRangeError");
        a.cmp("rax", max);
        failIf(a, "a", "rt.throwRangeError");
        a.store(slot(local), "rax");
    };
    const view = (a: Assembler, argc = 5) => {
        a.cmp("rdx", argc);
        failIf(a, "b", "rt.throwTypeError");
        a.store(slot(40), "rcx");
        a.load("rax", { base: "r8" });
        a.cmp("rax", 5);
        failIf(a, "ne", "rt.throwTypeError");
        a.load("r10", { base: "r8", disp: 8 });
        a.load("rax", { base: "r10", disp: O.kind });
        a.cmp("rax", TypedArrayKind);
        failIf(a, "ne", "rt.throwTypeError");
        a.load("rax", { base: "r10", disp: T.elementType });
        a.cmp("rax", 6);
        failIf(a, "ne", "rt.throwTypeError");
        a.load("r11", { base: "r10", disp: T.buffer });
        a.load("rax", { base: "r11", disp: O.kind });
        a.cmp("rax", ArrayBufferKind);
        failIf(a, "ne", "rt.throwTypeError");
        a.load("rax", { base: "r11", disp: B.maxByteLength });
        a.test("rax", "rax");
        failIf(a, "ns", "rt.throwTypeError");
        a.load("rax", { base: "r11", disp: B.detached });
        a.test("rax", "rax");
        failIf(a, "ne", "rt.throwTypeError");
        a.load("rax", { base: "r10", disp: T.byteLength });
        a.store(slot(64), "rax");
        a.store(slot(56), "r10");
    };
    const result = (a: Assembler) => {
        a.load("rcx", slot(40));
        a.store({ base: "rcx", disp: 8 }, "rax");
        a.mov("rax", 2);
        a.store({ base: "rcx" }, "rax");
    };
    // Write one compact record from a privately constructed numeric argument
    // array. Unsupported representations return false before any write; the
    // serviced managed writer remains the oracle. Borrow at most 14 Values,
    // with no allocation, property access, callback or service while borrowed.
    emitNativeFunction(b, "gui.writeRecord", "writeRecord", 4);
    b.fn("gui.writeRecord.code", 104, (a) => {
        view(a, 4);
        number(a, 1, 72, 16383);
        number(a, 2, 80, 12);
        a.load("rax", slot(72));
        a.add("rax", 1);
        a.shl("rax", 7);
        a.load("r10", slot(64));
        a.cmp("rax", "r10");
        failIf(a, "a", "rt.throwRangeError");
        const bad = a.unique("unsupported"),
            checked = a.unique("checked"),
            scan = a.unique("scan"),
            write = a.unique("write"),
            done = a.unique("done");
        a.load("rax", { base: "r8", disp: 48 });
        a.cmp("rax", 5);
        a.jcc("ne", bad);
        a.load("r9", { base: "r8", disp: 56 });
        a.load("rax", { base: "r9", disp: O.kind });
        a.cmp("rax", 1);
        a.jcc("ne", bad);
        a.load("rdx", { base: "r9", disp: O.length });
        a.cmp("rdx", 14);
        a.jcc("a", bad);
        a.load("r9", { base: "r9", disp: O.elements });
        a.test("r9", "r9");
        a.jcc("e", bad);
        a.load("rax", { base: "r9", disp: E.capacity });
        a.cmp("rax", "rdx");
        a.jcc("b", bad);
        a.lea("r9", { base: "r9", disp: E.values });
        a.mov("r10", "rdx");
        a.mov("r11", "r9");
        a.label(scan);
        a.test("r10", "r10");
        a.jcc("e", checked);
        a.load("rax", { base: "r11" });
        a.cmp("rax", 3);
        a.jcc("ne", bad);
        a.add("r11", 16);
        a.sub("r10", 1);
        a.jmp(scan);
        a.label(checked);
        a.load("r10", slot(56));
        a.load("r11", { base: "r10", disp: T.buffer });
        a.load("r11", { base: "r11", disp: B.bytes });
        a.load("rax", { base: "r10", disp: T.byteOffset });
        a.add("r11", "rax");
        a.load("rax", slot(72));
        a.shl("rax", 7);
        a.add("r11", "rax");
        a.load("rax", slot(80));
        a.store({ base: "r11" }, "rax", 32);
        a.add("r11", 8);
        a.label(write);
        a.test("rdx", "rdx");
        a.jcc("e", done);
        a.load("rax", { base: "r9", disp: 8 });
        a.store({ base: "r11" }, "rax");
        a.add("r9", 16);
        a.add("r11", 8);
        a.sub("rdx", 1);
        a.jmp(write);
        a.label(done);
        a.mov("rax", 1);
        result(a);
        const returned = a.unique("returned");
        a.jmp(returned);
        a.label(bad);
        a.mov("rax", 0);
        result(a);
        a.label(returned);
    });
    emitNativeFunction(b, "gui.packLines", "packLines", 5);
    b.fn("gui.packLines.code", 120, (a) => {
        view(a); // Uint32 packet; offsets are relative to this view.
        number(a, 1, 72, 16383);
        number(a, 2, 80, 32);
        number(a, 3, 88, 8388608);
        number(a, 4, 96, 4096);
        a.load("rax", slot(72));
        a.load("r10", slot(80));
        a.add("rax", "r10");
        a.cmp("rax", 16384);
        failIf(a, "a", "rt.throwRangeError");
        a.shl("rax", 7);
        a.add("rax", 640);
        a.load("r10", slot(88));
        a.cmp("rax", "r10");
        failIf(a, "a", "rt.throwRangeError");
        a.load("rax", slot(96));
        a.add("rax", "r10");
        a.load("r11", slot(64));
        a.cmp("rax", "r11");
        failIf(a, "ae", "rt.throwRangeError"); // Includes trailing NUL.
        const loop = a.unique("scan"),
            next = a.unique("next"),
            done = a.unique("done"),
            bad = a.unique("countChanged"),
            returned = a.unique("returned");
        a.load("r8", slot(80));
        a.test("r8", "r8");
        a.jcc("e", bad);
        a.sub("r8", 1);
        a.load("r10", slot(56));
        a.load("r11", { base: "r10", disp: T.buffer });
        a.load("r9", { base: "r11", disp: B.bytes });
        a.load("rax", { base: "r10", disp: T.byteOffset });
        a.add("r9", "rax");
        a.load("r10", slot(72));
        a.shl("r10", 7);
        a.add("r10", "r9");
        a.add("r10", 644);
        a.load("rax", slot(88));
        a.store({ base: "r10" }, "rax", 32);
        a.mov("rdx", 0);
        a.label(loop);
        a.load("r11", slot(96));
        a.cmp("rdx", "r11");
        a.jcc("ae", done);
        a.load("rax", slot(88));
        a.add("rax", "rdx");
        a.add("rax", "r9");
        a.load("r11", { base: "rax" }, 8);
        a.cmp("r11", 10);
        a.jcc("ne", next);
        a.test("r8", "r8");
        a.jcc("e", bad);
        a.mov("r11", 0);
        a.store({ base: "rax" }, "r11", 8);
        a.sub("r8", 1);
        a.add("r10", 128);
        a.load("rax", slot(88));
        a.add("rax", "rdx");
        a.add("rax", 1);
        a.store({ base: "r10" }, "rax", 32);
        a.label(next);
        a.add("rdx", 1);
        a.jmp(loop);
        a.label(done);
        a.test("r8", "r8");
        a.jcc("ne", bad);
        a.mov("rax", 1);
        a.jmp(returned);
        a.label(bad);
        a.mov("rax", 0);
        a.label(returned);
        result(a);
    });
}
