// Executes production peer validation/publication with leaf GTK calls replaced.
// Physical AT-SPI assertions are in drive-interaction.py, never inferred here.
import { RuntimeBuilder, failIf } from "../../src/runtime/abi.js";
import { prependFunctionBuiltin } from "../../src/runtime/function-builtin.js";
import { guiPointerProbe } from "./gui-pointer-native.js";
import type { Assembler } from "../../src/backend/machine/context.js";

export function guiAccessibilityProbe(source: string, stress: boolean) {
    const program = guiPointerProbe(source, stress),
        b = new RuntimeBuilder();
    b.bundle = program;
    const m = (n: number) => ({ rip: "gui.test.a11y.stats", addend: n * 8 });
    b.data("gui.test.a11y.stats", new Uint8Array(64), ".data");
    b.data("gui.test.a11y.objects", new Uint8Array(65536), ".data");
    function replace(name: string, body: (a: Assembler) => void) {
        const symbol = "gui.test." + name;
        program.fragments = program.fragments.filter((f) => f.name !== symbol);
        program.functions = program.functions.filter((f) => f.begin !== symbol);
        b.fn(symbol, 40, body);
    }
    replace("g_object_new", (a) => {
        const create = a.unique("create"),
            done = a.unique("done");
        a.load("rax", m(6));
        a.test("rax", "rax");
        a.jcc("e", create);
        a.sub("rax", 1);
        a.store(m(6), "rax");
        a.jcc("ne", create);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(create);
        a.load("rax", m(0));
        a.add("rax", 1);
        a.store(m(0), "rax");
        a.cmp("rax", 4096);
        failIf(a, "ae");
        a.shl("rax", 4);
        a.lea("r10", { rip: "gui.test.a11y.objects" });
        a.add("rax", "r10");
        a.store({ base: "rax" }, "rdx");
        a.label(done);
    });
    replace("g_object_unref", (a) => {
        const done = a.unique("done");
        a.lea("r10", { rip: "gui.test.a11y.objects" });
        a.mov("rax", "rdi");
        a.sub("rax", "r10");
        a.cmp("rax", 65536);
        a.jcc("ae", done);
        a.load("rax", { base: "rdi" });
        a.cmp("rax", 43);
        a.jcc("ne", done);
        a.load("rax", m(1));
        a.add("rax", 1);
        a.store(m(1), "rax");
        a.label(done);
    });
    replace("gtk_accessible_update_state", (a) => {
        a.cmp("rsi", 7);
        failIf(a, "ne");
        a.cmp("rcx", -1);
        failIf(a, "ne");
        a.store(m(2), "rdx");
    });
    replace("gtk_label_set_text", (a) => {
        // A text peer must have its intrinsic GTK measurement replaced before
        // text is assigned. This checks the actual SysV widget argument too;
        // only the physical desktop can establish its final AT-SPI extents.
        a.load("rax", { base: "rdi", disp: 8 });
        a.cmp("rax", 1);
        failIf(a, "ne");
        a.mov("r10", 0);
        const loop = a.unique("loop"),
            done = a.unique("done");
        a.label(loop);
        a.load("rax", { base: "rsi" }, 8);
        a.test("rax", "rax");
        a.jcc("e", done);
        a.add("r10", "rax");
        a.add("rsi", 1);
        a.jmp(loop);
        a.label(done);
        a.store(m(3), "r10");
    });
    replace("gtk_bin_layout_new", (a) => {
        const create = a.unique("create");
        a.load("rax", m(6));
        a.test("rax", "rax");
        a.jcc("e", create);
        a.sub("rax", 1);
        a.store(m(6), "rax");
        a.jcc("e", create + ".done");
        a.label(create);
        a.mov("rax", 0x6000);
        a.label(create + ".done");
    });
    replace("gtk_widget_set_layout_manager", (a) => {
        a.cmp("rsi", 0x6000);
        failIf(a, "ne");
        a.load("rax", { base: "rdi" });
        for (const role of [18, 27, 43]) {
            a.cmp("rax", role);
            failIf(a, "e");
        }
        a.mov("rax", 1);
        a.store({ base: "rdi", disp: 8 }, "rax");
    });
    prependFunctionBuiltin(
        b,
        "gui.test.a11y.stat",
        "a11yStat",
        1,
        "rt.globalObject",
    );
    b.fn("gui.test.a11y.stat.code", 8, (a) => {
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        const root = a.unique("root"),
            ready = a.unique("ready");
        a.cmp("rax", 4);
        a.jcc("e", root);
        a.cmp("rax", 5);
        a.jcc("e", root);
        a.shl("rax", 3);
        a.lea("r10", m(0));
        a.add("rax", "r10");
        a.load("rax", { base: "rax" });
        a.jmp(ready);
        a.label(root);
        a.sub("rax", 4);
        a.shl("rax", 3);
        a.lea("r10", { rip: "gui.a11y.windows" });
        a.add("rax", "r10");
        a.load("rax", { base: "rax" });
        a.label(ready);
        a.cvtsi2sd("xmm0", "rax");
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
    });
    prependFunctionBuiltin(
        b,
        "gui.test.a11y.fail",
        "a11yFail",
        1,
        "rt.globalObject",
    );
    b.fn("gui.test.a11y.fail.code", 8, (a) => {
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.store(m(6), "rax");
    });
    return program;
}
