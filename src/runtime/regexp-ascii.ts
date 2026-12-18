import { RuntimeBuilder, slot } from "./abi.js";
import { ObjectLayout as O } from "./object-layout.js";
import {
    ArrayBufferKind,
    ArrayBufferLayout as AB,
    TypedArrayKind,
    TypedArrayLayout as T,
} from "./array-buffer-layout.js";

// Private leaf builtins. Neither path allocates or invokes the program.
export function emitRegExpAscii(b: RuntimeBuilder): void {
    b.fn("rt.regexpAscii.code", 32, (a) => {
        const loop = a.unique("loop"),
            done = a.unique("done"),
            yes = a.unique("yes");
        a.mov("r9", 0);
        a.test("rdx", "rdx");
        a.jcc("e", done);
        a.load("rax", { base: "r8" });
        a.cmp("rax", 4);
        a.jcc("ne", done);
        a.load("r10", { base: "r8", disp: 8 });
        a.load("rdx", { base: "r10" });
        a.test("rdx", "rdx");
        a.jcc("e", yes);
        a.label(loop);
        a.load("rax", { base: "r10", disp: 8 }, 16);
        a.cmp("rax", 128);
        a.jcc("ae", done);
        a.add("r10", 2);
        a.sub("rdx", 1);
        a.cmp("rdx", 0);
        a.jcc("ne", loop);
        a.label(yes);
        a.mov("r9", 1);
        a.label(done);
        a.mov("rax", 2);
        a.store({ base: "rcx" }, "rax");
        a.store({ base: "rcx", disp: 8 }, "r9");
    });

    // Mirror matchSlot in regexp-vm.js. A negative slot certifies a full
    // symbol match. Positive slots still require a search. -1 bypasses the
    // cache. Only the 32-byte scratch prefix may be written here.
    b.fn("rt.regexpMatchSlot.code", 64, (a) => {
        const bad = a.unique("bad"),
            loop = a.unique("loop"),
            store = a.unique("store"),
            check = a.unique("check"),
            done = a.unique("done");
        a.store(slot(32), "rcx");
        a.cmp("rdx", 3);
        a.jcc("b", bad);
        for (const [index, tag] of [4, 3, 5].entries()) {
            a.load("rax", { base: "r8", disp: 16 * index });
            a.cmp("rax", tag);
            a.jcc("ne", bad);
        }
        // The VM owns a whole fixed, attached Uint8Array. Reject other
        // layouts before taking any interior address.
        a.load("r11", { base: "r8", disp: 40 });
        for (const [disp, value] of [
            [O.kind, TypedArrayKind],
            [T.elementType, 1],
            [T.byteOffset, 0],
            [T.length, 1632],
        ] as const) {
            a.load("rax", { base: "r11", disp });
            a.cmp("rax", value);
            a.jcc("ne", bad);
        }
        a.load("r11", { base: "r11", disp: T.buffer });
        for (const [disp, value] of [
            [O.kind, ArrayBufferKind],
            [AB.detached, 0],
            [AB.maxByteLength, -1],
            [AB.byteLength, 1632],
        ] as const) {
            a.load("rax", { base: "r11", disp });
            a.cmp("rax", value);
            a.jcc("ne", bad);
        }
        a.load("r9", { base: "r11", disp: AB.bytes });
        a.store(slot(40), "r9");
        a.load("r10", { base: "r8", disp: 8 });
        a.load("rdx", { base: "r10" });
        a.cmp("rdx", 4);
        a.jcc("b", bad);
        a.cmp("rdx", 32);
        a.jcc("a", bad);
        a.store(slot(48), "rdx");
        a.movsd("xmm0", { base: "r8", disp: 24 });
        a.cvttsd2si("r8", "xmm0");
        a.cmp("r8", 7);
        a.jcc("a", bad);
        a.mov("rcx", 0);
        a.label(loop);
        a.load("rax", { base: "r10", disp: 8 }, 16);
        a.cmp("rax", 128);
        a.jcc("ae", bad);
        for (const [lo, hi, bit, folded] of [
            [48, 57, 1, 128],
            [65, 90, 2, 129],
            [97, 122, 4, 130],
        ] as const) {
            const next = a.unique("next");
            a.cmp("rax", lo);
            a.jcc("b", store);
            a.cmp("rax", hi);
            a.jcc("a", next);
            a.mov("r11", "r8");
            a.and("r11", bit);
            a.cmp("r11", 0);
            a.jcc("e", store);
            a.mov("rax", folded);
            a.jmp(store);
            a.label(next);
        }
        a.label(store);
        a.store({ base: "r9" }, "rax", 8);
        // 31 is -1 modulo 16.
        a.sub("rax", "rcx");
        a.and("rax", 15);
        a.mov("rcx", "rax");
        a.add("r9", 1);
        a.add("r10", 2);
        a.sub("rdx", 1);
        a.cmp("rdx", 0);
        a.jcc("ne", loop);
        a.mov("rax", 100);
        a.imul("rcx", "rax");
        a.add("rcx", 32);
        a.load("rdx", slot(48));
        a.load("r9", slot(40));
        a.mov("r10", "r9");
        a.add("r10", "rcx");
        a.load("rax", { base: "r10" }, 8);
        a.cmp("rax", "rdx");
        a.jcc("ne", done);
        a.label(check);
        a.load("rax", { base: "r9" }, 8);
        a.load("r11", { base: "r10", disp: 2 }, 8);
        a.cmp("rax", "r11");
        a.jcc("ne", done);
        a.add("r9", 1);
        a.add("r10", 1);
        a.sub("rdx", 1);
        a.cmp("rdx", 0);
        a.jcc("ne", check);
        a.mov("rax", 0);
        a.sub("rax", "rcx");
        a.mov("rcx", "rax");
        a.jmp(done);
        a.label(bad);
        a.mov("rcx", -1);
        a.label(done);
        a.cvtsi2sd("xmm0", "rcx");
        a.load("rcx", slot(32));
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
}
