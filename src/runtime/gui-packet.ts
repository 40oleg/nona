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

export function guiTextSeparatorKernel(b: RuntimeBuilder): void {
    // Validated GUI text is at most 65,535 UTF-16 code units. Scan without
    // allocating or invoking the regular expression engine on paint edits.
    emitNativeFunction(b, "gui.hasPangoSeparators", "hasPangoSeparators", 1);
    b.fn("gui.hasPangoSeparators.code", 8, (a) => {
        a.cmp("rdx", 1);
        failIf(a, "b", "rt.throwTypeError");
        a.load("rax", { base: "r8" });
        a.cmp("rax", 4);
        failIf(a, "ne", "rt.throwTypeError");
        a.load("r10", { base: "r8", disp: 8 });
        a.load("r11", { base: "r10" });
        a.add("r10", 8);
        const loop = a.unique("scan"),
            present = a.unique("present"),
            absent = a.unique("absent"),
            done = a.unique("done");
        a.test("r11", "r11");
        a.jcc("e", absent);
        a.label(loop);
        a.load("rax", { base: "r10" }, 16);
        a.cmp("rax", 13);
        a.jcc("e", present);
        a.and("rax", -2);
        a.cmp("rax", 0x2028);
        a.jcc("e", present);
        a.add("r10", 2);
        a.sub("r11", 1);
        a.jcc("ne", loop);
        a.label(absent);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(present);
        a.mov("rax", 1);
        a.label(done);
        a.store({ base: "rcx", disp: 8 }, "rax");
        a.mov("rax", 2);
        a.store({ base: "rcx" }, "rax");
    });
}

// Private, bounded packet writers. Validation precedes borrowing fixed storage;
// these leaves never allocate, call JS/native services, or retain an address.
export function guiPacketKernels(b: RuntimeBuilder): void {
    guiTextSeparatorKernel(b);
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
    b.fn("gui.writeRecord.code", 152, (a) => {
        a.store(slot(48), "rdx");
        view(a, 4);
        number(a, 1, 72, 16383);
        number(a, 2, 80, 15);
        // Optional bounded repetition reuses the same checked numeric prefix.
        // Only Y varies, evaluated as baseY + i * lineHeight (never accumulated).
        a.mov("rax", 1);
        a.store(slot(104), "rax");
        a.mov("rax", 0);
        a.store(slot(112), "rax");
        const single = a.unique("single");
        a.load("rax", slot(48));
        a.cmp("rax", 6);
        a.jcc("b", single);
        number(a, 4, 104, 32);
        a.load("rax", slot(104));
        a.test("rax", "rax");
        failIf(a, "e", "rt.throwRangeError");
        a.load("rax", { base: "r8", disp: 80 });
        a.cmp("rax", 3);
        failIf(a, "ne", "rt.throwTypeError");
        a.load("rax", { base: "r8", disp: 88 });
        a.mov("r10", "rax");
        a.shl("rax", 1);
        a.shr("rax", 1);
        a.mov("r11", 0x4130000000000000n); // |lineHeight| <= 1048576.
        a.cmp("rax", "r11");
        failIf(a, "a", "rt.throwRangeError");
        a.store(slot(112), "r10");
        a.label(single);
        a.load("rax", slot(72));
        a.load("r10", slot(104));
        a.add("rax", "r10");
        a.cmp("rax", 16384);
        failIf(a, "a", "rt.throwRangeError");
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
        a.store(slot(88), "r9");
        a.store(slot(96), "rdx");
        a.load("r10", slot(56));
        a.load("r11", { base: "r10", disp: T.buffer });
        a.load("r11", { base: "r11", disp: B.bytes });
        a.load("rax", { base: "r10", disp: T.byteOffset });
        a.add("r11", "rax");
        a.load("rax", slot(72));
        a.shl("rax", 7);
        a.add("r11", "rax");
        a.mov("rax", 0);
        a.store(slot(120), "rax");
        const repeat = a.unique("repeat"),
            nextRecord = a.unique("nextRecord");
        a.label(repeat);
        a.store(slot(128), "r11");
        a.load("r9", slot(88));
        a.load("rdx", slot(96));
        a.load("rax", slot(80));
        a.store({ base: "r11" }, "rax", 32);
        a.add("r11", 8);
        a.label(write);
        a.test("rdx", "rdx");
        a.jcc("e", nextRecord);
        a.load("rax", { base: "r9", disp: 8 });
        a.store({ base: "r11" }, "rax");
        a.add("r9", 16);
        a.add("r11", 8);
        a.sub("rdx", 1);
        a.jmp(write);
        a.label(nextRecord);
        a.load("rax", slot(120));
        const noY = a.unique("noY");
        a.load("rdx", slot(48));
        a.cmp("rdx", 6);
        a.jcc("b", noY);
        a.load("rdx", slot(96));
        a.cmp("rdx", 2);
        a.jcc("b", noY);
        a.cvtsi2sd("xmm0", "rax");
        a.mulsd("xmm0", slot(112));
        a.load("r9", slot(88));
        a.addsd("xmm0", { base: "r9", disp: 24 });
        a.load("r11", slot(128));
        a.storesd({ base: "r11", disp: 16 }, "xmm0");
        a.label(noY);
        a.add("rax", 1);
        a.store(slot(120), "rax");
        a.load("r10", slot(104));
        a.cmp("rax", "r10");
        a.jcc("ae", done);
        a.load("r11", slot(128));
        a.add("r11", 128);
        a.jmp(repeat);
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
    b.fn("gui.packLines.code", 152, (a) => {
        a.store(slot(128), "rdx");
        a.store(slot(136), "r8");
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
        // The optional string form fuses bounded ASCII encoding and LF packing.
        // First prove every unit, line count and capacity without writing. A
        // seventh true argument is a read-only query, so fallback never needs
        // to allocate/copy a candidate for unsupported Unicode or line changes.
        a.mov("rax", 0);
        a.store(slot(104), "rax");
        a.load("rax", slot(128));
        a.cmp("rax", 6);
        const encoded = a.unique("encoded");
        a.jcc("b", encoded);
        a.load("r8", slot(136));
        a.load("rax", { base: "r8", disp: 80 });
        a.cmp("rax", 4);
        a.jcc("ne", bad);
        a.load("r11", { base: "r8", disp: 88 });
        a.load("rax", { base: "r11" });
        a.load("r10", slot(96));
        a.cmp("rax", "r10");
        a.jcc("a", bad); // Maximum payload excludes the owned terminator.
        a.store(slot(96), "rax");
        a.add("r11", 8);
        a.store(slot(104), "r11");
        a.load("r8", slot(80));
        a.test("r8", "r8");
        a.jcc("e", bad);
        a.sub("r8", 1);
        a.mov("rdx", 0);
        const checkAscii = a.unique("checkAscii"),
            asciiChecked = a.unique("asciiChecked"),
            nextAscii = a.unique("nextAscii");
        a.label(checkAscii);
        a.load("rax", slot(96));
        a.cmp("rdx", "rax");
        a.jcc("ae", asciiChecked);
        a.mov("rax", "rdx");
        a.shl("rax", 1);
        a.add("rax", "r11");
        a.load("rax", { base: "rax" }, 16);
        a.cmp("rax", 127);
        a.jcc("a", bad);
        a.test("rax", "rax");
        a.jcc("e", bad);
        a.cmp("rax", 10);
        a.jcc("ne", nextAscii);
        a.test("r8", "r8");
        a.jcc("e", bad);
        a.sub("r8", 1);
        a.label(nextAscii);
        a.add("rdx", 1);
        a.jmp(checkAscii);
        a.label(asciiChecked);
        a.test("r8", "r8");
        a.jcc("ne", bad);
        a.load("rax", slot(128));
        a.cmp("rax", 7);
        a.jcc("b", encoded);
        a.load("r8", slot(136));
        a.load("rax", { base: "r8", disp: 96 });
        a.cmp("rax", 2);
        a.jcc("ne", encoded);
        a.load("rax", { base: "r8", disp: 104 });
        a.test("rax", "rax");
        a.jcc("e", encoded);
        a.mov("rax", 1);
        a.jmp(returned);
        a.label(encoded);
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
        a.load("r11", slot(104));
        const bytes = a.unique("bytes"),
            loaded = a.unique("loaded");
        a.test("r11", "r11");
        a.jcc("e", bytes);
        a.mov("rcx", "rdx");
        a.shl("rcx", 1);
        a.add("r11", "rcx");
        a.load("r11", { base: "r11" }, 16);
        a.store({ base: "rax" }, "r11", 8);
        a.jmp(loaded);
        a.label(bytes);
        a.load("r11", { base: "rax" }, 8);
        a.label(loaded);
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
        a.load("rax", slot(104));
        const noTerminator = a.unique("noTerminator");
        a.test("rax", "rax");
        a.jcc("e", noTerminator);
        a.load("rax", slot(88));
        a.load("rdx", slot(96));
        a.add("rax", "rdx");
        a.add("rax", "r9");
        a.mov("r11", 0);
        a.store({ base: "rax" }, "r11", 8);
        a.label(noTerminator);
        a.mov("rax", 1);
        a.jmp(returned);
        a.label(bad);
        a.mov("rax", 0);
        a.label(returned);
        result(a);
    });
}
