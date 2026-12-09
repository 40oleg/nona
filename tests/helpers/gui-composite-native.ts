// GTK ownership doubles around the production scene transaction. These check
// floating references, child replacement, and rollback; desktop input is tested
// separately with real GTK (these probes do not simulate focus traversal).
import { RuntimeBuilder, slot, failIf } from "../../src/runtime/abi.js";
import { prependFunctionBuiltin } from "../../src/runtime/function-builtin.js";
import { guiPointerProbe } from "./gui-pointer-native.js";
import type { Assembler } from "../../src/backend/machine/context.js";

export function guiCompositeProbe(
    source: string,
    stress: boolean,
    failRecording = false,
    strings?: { labels: string[]; names: string[]; paths: string[] },
) {
    const program = guiPointerProbe(source, stress, {
        failSecondRecording: failRecording,
    });
    const b = new RuntimeBuilder();
    b.bundle = program;
    const m = (offset: number) => ({
        rip: "gui.test.composite.stats",
        addend: offset,
    });
    b.data("gui.test.composite.stats", new Uint8Array(96), ".data");
    // refs, floating, first child/paintable, sibling: 32 bytes per object.
    b.data("gui.test.composite.objects", new Uint8Array(65536), ".data");
    b.data("gui.test.composite.error", new Uint8Array(16), ".data");
    function replace(name: string, body: (a: Assembler) => void, frame = 72) {
        const symbol = "gui.test." + name;
        program.fragments = program.fragments.filter((f) => f.name !== symbol);
        program.functions = program.functions.filter((f) => f.begin !== symbol);
        b.fn(symbol, frame, body);
    }
    function bump(a: Assembler, offset: number, delta = 1) {
        a.load("rax", m(offset));
        a.add("rax", delta);
        a.store(m(offset), "rax");
    }
    function expectString(
        a: Assembler,
        values: string[],
        counter: number,
        register: "rdi" | "rdx",
    ) {
        const symbol = "gui.test.composite.strings" + counter;
        const encoded = new TextEncoder().encode(values.join("\0") + "\0");
        b.data(symbol, encoded);
        // The counter is a byte cursor, not a managed string comparison.
        a.load("r10", m(counter));
        a.cmp("r10", encoded.length);
        failIf(a, "ae");
        a.lea("r11", { rip: symbol });
        a.add("r10", "r11");
        a.mov("r9", register);
        const loop = a.unique("string");
        a.label(loop);
        a.load("rax", { base: "r9" }, 8);
        a.load("r8", { base: "r10" }, 8);
        a.cmp("rax", "r8");
        failIf(a, "ne");
        a.add("r9", 1);
        a.add("r10", 1);
        a.test("rax", "rax");
        a.jcc("ne", loop);
        a.sub("r10", "r11");
        a.store(m(counter), "r10");
    }
    // RDI is a test object, volatile scratch only; sets flags on return.
    function inArena(a: Assembler, name: string) {
        a.mov("r11", "rdi");
        a.lea("r10", { rip: name });
        a.sub("rdi", "r10");
        a.cmp("rdi", 65536);
        a.mov("rdi", "r11");
    }
    b.fn("gui.test.composite.release", 88, (a) => {
        a.store(slot(48), "rdi");
        const ordinary = a.unique("ordinary"),
            done = a.unique("done"),
            children = a.unique("children");
        inArena(a, "gui.test.composite.objects");
        a.jcc("ae", ordinary);
        a.load("rax", { base: "rdi" });
        a.cmp("rax", 1);
        failIf(a, "b");
        a.sub("rax", 1);
        a.store({ base: "rdi" }, "rax");
        a.jcc("ne", done);
        bump(a, 8, -1);
        a.load("rdi", slot(48));
        a.load("rax", { base: "rdi", disp: 16 });
        a.store(slot(56), "rax");
        a.label(children);
        a.load("rdi", slot(56));
        a.test("rdi", "rdi");
        a.jcc("e", done);
        a.load("rax", { base: "rdi", disp: 24 });
        a.store(slot(56), "rax");
        a.call("gui.test.composite.release");
        a.jmp(children);
        a.label(ordinary);
        inArena(a, "gui.test.objects");
        a.jcc("ae", done);
        a.load("rdi", { base: "rdi" });
        a.test("rdi", "rdi");
        a.jcc("e", done);
        a.call("gui.test.composite.release");
        a.label(done);
    });
    // Keep the existing font/environment resource accounting too.
    const unref = program.fragments.find(
        (f) => f.name === "gui.test.g_object_unref",
    )!;
    unref.name = "gui.test.composite.originalUnref";
    const rename = (s: string) =>
        s.replace("gui.test.g_object_unref", unref.name);
    unref.symbols = Object.fromEntries(
        Object.entries(unref.symbols).map(([s, at]) => [rename(s), at]),
    );
    for (const fixup of unref.fixups) fixup.target = rename(fixup.target);
    const unrefFn = program.functions.find(
        (f) => f.begin === "gui.test.g_object_unref",
    );
    if (unrefFn) {
        unrefFn.begin = unref.name;
        unrefFn.end = rename(unrefFn.end);
    }
    replace("g_object_unref", (a) => {
        a.load("rax", m(72));
        a.cmp("rax", "rdi");
        failIf(a, "e"); // no button may retire without naming its new child
        a.store(slot(48), "rdi");
        a.call("gui.test.composite.originalUnref");
        a.load("rdi", slot(48));
        a.call("gui.test.composite.release");
    });
    replace("g_object_ref_sink", (a) => {
        a.mov("rax", "rdi");
        const done = a.unique("done");
        inArena(a, "gui.test.composite.objects");
        a.jcc("ae", done);
        a.mov("rax", 0);
        a.store({ base: "rdi", disp: 8 }, "rax");
        a.mov("rax", "rdi");
        a.label(done);
    });
    for (const [name, floating, failure] of [
        ["g_file_new_for_path", 0, 1],
        ["gdk_texture_new_from_file", 0, 2],
        ["gtk_box_new", 1, 3],
        ["gtk_image_new_from_paintable", 1, 4],
        ["gtk_label_new", 1, 5],
    ] as const)
        replace(name, (a) => {
            a.store(slot(48), "rdi");
            if (failure === 3) {
                a.cmp("rdi", 0); // horizontal GtkBox
                failIf(a, "ne");
                a.cmp("rsi", 6);
                failIf(a, "ne");
            }
            if (strings && (failure === 1 || failure === 5))
                expectString(
                    a,
                    failure === 1 ? strings.paths : strings.labels,
                    failure === 1 ? 40 : 48,
                    "rdi",
                );
            const ok = a.unique("ok"),
                done = a.unique("done");
            a.load("rax", m(16));
            a.cmp("rax", failure);
            a.jcc("ne", ok);
            const fail = a.unique("fail");
            a.load("rax", m(64));
            a.test("rax", "rax");
            a.jcc("e", fail);
            a.sub("rax", 1);
            a.store(m(64), "rax");
            a.jmp(ok);
            a.label(fail);
            if (failure === 2) {
                a.lea("rax", { rip: "gui.test.composite.error" });
                a.store({ base: "rsi" }, "rax");
            }
            a.mov("rax", 0);
            a.jmp(done);
            a.label(ok);
            bump(a, 0);
            a.cmp("rax", 2048);
            failIf(a, "ae");
            a.shl("rax", 5);
            a.lea("r10", { rip: "gui.test.composite.objects" });
            a.add("r10", "rax");
            a.store(slot(56), "r10");
            a.mov("rax", 1);
            a.store({ base: "r10" }, "rax");
            a.mov("rax", floating);
            a.store({ base: "r10", disp: 8 }, "rax");
            if (failure === 4) {
                a.load("rdi", slot(48));
                a.load("rax", { base: "rdi" });
                a.add("rax", 1);
                a.store({ base: "rdi" }, "rax");
                a.store({ base: "r10", disp: 16 }, "rdi");
            }
            bump(a, 8);
            a.load("rax", slot(56));
            a.label(done);
        });
    replace("gtk_box_append", (a) => {
        a.load("rax", { base: "rsi", disp: 8 });
        a.cmp("rax", 1);
        failIf(a, "ne");
        a.mov("rax", 0);
        a.store({ base: "rsi", disp: 8 }, "rax");
        a.load("rax", { base: "rdi", disp: 16 });
        a.store({ base: "rsi", disp: 24 }, "rax");
        a.store({ base: "rdi", disp: 16 }, "rsi");
    });
    replace("gtk_image_set_pixel_size", (a) => {
        a.cmp("rsi", 20);
        failIf(a, "ne");
    });
    replace("gtk_widget_set_focusable", (a) => {
        // Wrappers and passive content must never add independent tab stops.
        a.cmp("rsi", 0);
        failIf(a, "ne");
    });
    replace("gtk_button_set_child", (a) => {
        a.load("rax", m(72));
        a.test("rax", "rax");
        failIf(a, "ne");
        a.store(m(72), "rdi");
        a.store(slot(48), "rdi");
        a.store(slot(56), "rsi");
        a.load("rdi", { base: "rdi" });
        const empty = a.unique("empty");
        a.test("rdi", "rdi");
        a.jcc("e", empty);
        a.call("gui.test.composite.release");
        a.label(empty);
        a.load("rsi", slot(56));
        a.load("rax", { base: "rsi" });
        a.add("rax", 1); // staged content is already sunk: GTK takes another ref
        a.store({ base: "rsi" }, "rax");
        a.load("rdi", slot(48));
        a.store({ base: "rdi" }, "rsi");
        bump(a, 24);
    });
    // Text-only replacement must retire the previous composite as GTK does.
    replace("gtk_button_set_label", (a) => {
        // GtkButton installs a LABELLED_BY relation to its visual label.
        a.store(m(80), "rsi");
        a.store(m(88), "rdi");
        a.load("rax", m(72));
        a.test("rax", "rax");
        failIf(a, "ne");
        a.store(m(72), "rdi");
        a.store(slot(48), "rdi");
        a.load("rdi", { base: "rdi" });
        const empty = a.unique("empty");
        a.test("rdi", "rdi");
        a.jcc("e", empty);
        a.call("gui.test.composite.release");
        a.label(empty);
        a.load("rdi", slot(48));
        a.mov("rax", 0);
        a.store({ base: "rdi" }, "rax");
    });
    replace("gtk_accessible_reset_relation", (a) => {
        a.cmp("rsi", 10); // GTK_ACCESSIBLE_RELATION_LABELLED_BY
        failIf(a, "ne");
        a.load("rax", m(72));
        a.cmp("rax", "rdi");
        failIf(a, "ne");
        a.mov("rax", 0);
        a.store(m(80), "rax");
        a.store(m(88), "rax");
    });
    replace("g_error_free", (a) => bump(a, 32));
    replace("gtk_accessible_update_property", (a) => {
        const noChild = a.unique("noChild");
        a.load("rax", m(72));
        a.test("rax", "rax");
        a.jcc("e", noChild);
        a.cmp("rax", "rdi");
        failIf(a, "ne");
        a.mov("rax", 0);
        a.store(m(72), "rax");
        a.label(noChild);
        a.cmp("rsi", 4);
        failIf(a, "ne");
        a.cmp("rcx", -1);
        failIf(a, "ne");
        if (strings) {
            // GTK computes the name from the relation before the property.
            const effectiveName = a.unique("effectiveName");
            a.load("rax", m(88));
            a.cmp("rax", "rdi");
            a.jcc("ne", effectiveName);
            a.load("rdx", m(80));
            a.label(effectiveName);
            expectString(a, strings.names, 56, "rdx");
        }
    });
    prependFunctionBuiltin(
        b,
        "gui.compositeStat",
        "guiCompositeStat",
        1,
        "rt.globalObject",
    );
    b.fn("gui.compositeStat.code", 8, (a) => {
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.lea("r10", m(0));
        a.add("r10", "rax");
        a.load("rax", { base: "r10" });
        a.cvtsi2sd("xmm0", "rax");
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    prependFunctionBuiltin(
        b,
        "gui.compositeFail",
        "guiCompositeFail",
        2,
        "rt.globalObject",
    );
    b.fn("gui.compositeFail.code", 8, (a) => {
        a.mov("rax", 0);
        const noSkip = a.unique("noSkip");
        a.cmp("rdx", 2);
        a.jcc("b", noSkip);
        a.movsd("xmm0", { base: "r8", disp: 24 });
        a.cvttsd2si("rax", "xmm0");
        a.label(noSkip);
        a.store(m(64), "rax");
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.store(m(16), "rax");
        a.mov("rax", 2);
        a.store({ base: "rcx" }, "rax");
    });
    return program;
}
