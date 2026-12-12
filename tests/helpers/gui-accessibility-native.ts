// Executes production peer validation/publication with leaf GTK calls replaced.
// Physical AT-SPI assertions are in drive-interaction.py, never inferred here.
import { RuntimeBuilder, slot, failIf } from "../../src/runtime/abi.js";
import { prependFunctionBuiltin } from "../../src/runtime/function-builtin.js";
import { guiPointerProbe } from "./gui-pointer-native.js";
import type { Assembler } from "../../src/backend/machine/context.js";

export function guiAccessibilityProbe(source: string, stress: boolean) {
    const program = guiPointerProbe(source, stress),
        b = new RuntimeBuilder();
    b.bundle = program;
    const m = (n: number) => ({ rip: "gui.test.a11y.stats", addend: n * 8 });
    b.data("gui.test.a11y.stats", new Uint8Array(128), ".data");
    b.data("gui.test.a11y.objects", new Uint8Array(4096 * 64), ".data");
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
        a.shl("rax", 6);
        a.lea("r10", { rip: "gui.test.a11y.objects" });
        a.add("rax", "r10");
        a.store({ base: "rax" }, "rdx");
        a.label(done);
    });
    replace("gtk_widget_set_opacity", (a) => {
        // GTK 4.14 prunes PRESENTATION roots and the descendants behind them.
        // A separate flag distinguishes this root from nested GROUP peers.
        a.load("rax", { base: "rdi" });
        a.cmp("rax", 18); // GTK_ACCESSIBLE_ROLE_GROUP
        failIf(a, "ne");
        a.mov("rax", 1);
        a.store({ base: "rdi", disp: 56 }, "rax");
    });
    replace("g_object_unref", (a) => {
        const done = a.unique("done");
        a.lea("r10", { rip: "gui.test.a11y.objects" });
        a.mov("rax", "rdi");
        a.sub("rax", "r10");
        a.cmp("rax", 4096 * 64);
        a.jcc("ae", done);
        a.load("rax", { base: "rdi", disp: 56 });
        a.cmp("rax", 1);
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
        const container = a.unique("container"),
            done = a.unique("done");
        a.cmp("rsi", 0x7000);
        a.jcc("e", container);
        a.cmp("rsi", 0x6000);
        failIf(a, "ne");
        a.load("rax", { base: "rdi" });
        for (const role of [18, 27]) {
            a.cmp("rax", role);
            failIf(a, "e");
        }
        a.mov("rax", 1);
        a.store({ base: "rdi", disp: 8 }, "rax");
        a.jmp(done);
        a.label(container);
        a.load("rax", { base: "rdi" });
        const valid = a.unique("valid");
        a.cmp("rax", 18);
        a.jcc("e", valid);
        a.cmp("rax", 27);
        failIf(a, "ne");
        a.label(valid);
        a.label(done);
    });
    replace("gtk_custom_layout_new", (a) => {
        a.test("rdi", "rdi");
        failIf(a, "ne");
        a.store(m(8), "rsi");
        a.store(m(9), "rdx");
        a.mov("rax", 0x7000);
    });
    // Native object fields model GTK-owned topology and copied scalar data.
    // The production callbacks supply the allocations; no GTK sizing policy
    // is simulated here. Real container minima/extents are checked on desktop.
    replace("g_object_set_data", (a) =>
        a.store({ base: "rdi", disp: 16 }, "rdx"),
    );
    replace("g_object_get_data", (a) =>
        a.load("rax", { base: "rdi", disp: 16 }),
    );
    replace("gtk_widget_set_parent", (a) => {
        a.load("rax", { base: "rsi", disp: 40 });
        a.store({ base: "rdi", disp: 48 }, "rax");
        a.store({ base: "rsi", disp: 40 }, "rdi");
    });
    replace("gtk_widget_get_first_child", (a) =>
        a.load("rax", { base: "rdi", disp: 40 }),
    );
    replace("gtk_widget_get_next_sibling", (a) =>
        a.load("rax", { base: "rdi", disp: 48 }),
    );
    replace("gtk_widget_set_size_request", (a) => {
        a.store({ base: "rdi", disp: 24 }, "rsi", 32);
        a.store({ base: "rdi", disp: 32 }, "rdx", 32);
    });
    replace("gtk_widget_get_size_request", (a) => {
        a.load("rax", { base: "rdi", disp: 24 }, 32);
        a.store({ base: "rsi" }, "rax", 32);
        a.load("rax", { base: "rdi", disp: 32 }, 32);
        a.store({ base: "rdx" }, "rax", 32);
    });
    replace("gsk_transform_translate", (a) => {
        a.test("rdi", "rdi");
        failIf(a, "ne");
        a.mov("rax", "rsi");
    });
    replace("gtk_widget_allocate", (a) => {
        a.cmp("rcx", -1);
        failIf(a, "ne");
        for (const [offset, index] of [
            [0, 10],
            [4, 11],
        ] as const) {
            a.cvtss2sd("xmm0", { base: "r8", disp: offset });
            a.cvttsd2si("rax", "xmm0");
            a.store(m(index), "rax");
        }
        a.store(m(12), "rsi");
        a.store(m(13), "rdx");
        a.load("rax", m(14));
        a.add("rax", 1);
        a.store(m(14), "rax");
    });
    prependFunctionBuiltin(
        b,
        "gui.test.a11y.layout",
        "a11yLayout",
        1,
        "rt.globalObject",
    );
    b.fn("gui.test.a11y.layout.code", 120, (a) => {
        a.store(slot(48), "rdi");
        a.store(slot(56), "rsi");
        a.store(slot(64), "rcx");
        a.movsd("xmm0", { base: "r8", disp: 8 });
        a.cvttsd2si("rax", "xmm0");
        a.shl("rax", 3);
        a.lea("r10", { rip: "gui.a11y.peers" });
        a.add("rax", "r10");
        a.load("rdi", { base: "rax" });
        a.store(slot(88), "rdi");
        const done = a.unique("done");
        a.load("rax", m(8));
        a.test("rax", "rax");
        a.jcc("e", done);
        a.mov("rsi", 0);
        a.mov("rdx", -1);
        a.lea("rcx", slot(72));
        a.lea("r8", slot(76));
        a.lea("r9", slot(80));
        a.lea("r10", slot(84));
        a.store(slot(0), "r10");
        a.callRegister("rax");
        for (const [offset, expected] of [
            [72, 0],
            [76, 0],
            [80, -1],
            [84, -1],
        ] as const) {
            a.load("rax", slot(offset), 32);
            a.mov("r10", expected === -1 ? 0xffffffff : expected);
            a.cmp("rax", "r10");
            failIf(a, "ne");
        }
        a.load("rdi", slot(88));
        a.mov("rsi", 1);
        a.mov("rdx", 1);
        a.mov("rcx", -1);
        a.load("rax", m(9));
        a.callRegister("rax");
        a.mov("rax", 1);
        a.label(done);
        a.load("rcx", slot(64));
        a.cvtsi2sd("xmm0", "rax");
        a.mov("rax", 3);
        a.store({ base: "rcx" }, "rax");
        a.storesd({ base: "rcx", disp: 8 }, "xmm0");
        a.load("rdi", slot(48));
        a.load("rsi", slot(56));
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
