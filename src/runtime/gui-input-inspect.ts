import { RuntimeBuilder, slot } from "./abi.js";
import type { Assembler } from "../backend/machine/context.js";
import { renderCall as call } from "./gui-render-api.js";
import type { GuiControl } from "./gui-input.js";

const mem = (name: string, addend = 0) => ({
    rip: "gui.input." + name,
    addend,
});
const f = (offset: number) => ({ base: "r10" as const, disp: offset });
const narrow = (a: Assembler) => {
    a.shl("rax", 32);
    a.shr("rax", 32);
};

export function inspectControl(
    b: RuntimeBuilder,
    C: typeof GuiControl,
    controlSlots: number,
) {
    // RCX holds the window record and RDX the caller's buffer.
    // It copies GTK geometry without allocating on the managed heap.
    b.fn("gui.input.inspect", 136, (a) => {
        a.store(slot(56), "rdx");
        a.store(slot(88), "rcx");
        a.load("rax", { base: "rcx" });
        a.store(slot(48), "rax"); // the real GtkWindow, NOT its overlay/fixed
        a.load("r10", { base: "rcx", disp: 112 });
        const invalid = a.unique("invalid"),
            next = a.unique("next"),
            loop = a.unique("loop"),
            found = a.unique("found"),
            done = a.unique("done");
        a.test("r10", "r10");
        a.jcc("e", invalid);
        a.mov("r9", controlSlots);
        a.label(loop);
        a.load("r11", slot(56));
        a.load("rax", { base: "r11", disp: 40 }, 32);
        a.load("rdx", f(C.id));
        a.cmp("rax", "rdx");
        a.jcc("ne", next);
        a.load("rax", { base: "r11", disp: 44 }, 32);
        a.load("rdx", f(C.epoch));
        a.cmp("rax", "rdx");
        a.jcc("e", found);
        a.label(next);
        a.add("r10", C.size);
        a.sub("r9", 1);
        a.jcc("ne", loop);
        a.jmp(invalid);
        a.label(found);
        a.load("rax", f(C.owner));
        a.load("rdx", slot(88));
        a.cmp("rax", "rdx");
        a.jcc("ne", invalid);
        a.load("rax", f(C.generation));
        a.load("rdx", { base: "rdx", disp: 16 });
        a.cmp("rax", "rdx");
        a.jcc("ne", invalid);
        for (const [field, local] of [
            [C.widget, 64],
            [C.wrapper, 72],
        ] as const) {
            a.load("rax", f(field));
            a.test("rax", "rax");
            a.jcc("e", invalid);
            a.store(slot(local), "rax");
        }
        // GtkScrolledWindow inserts a real GtkViewport around our GtkFixed.
        // Query that clipping widget, not a geometrically matching ancestor.
        call(a, "gtk_scrolled_window_get_child", [slot(72)]);
        a.test("rax", "rax");
        a.jcc("e", invalid);
        a.store(slot(80), "rax");
        // Reject stale/reparented/unmapped subjects before reading allocations.
        for (const widget of [64, 72, 80]) {
            call(a, "gtk_widget_get_root", [slot(widget)]);
            a.load("rdx", slot(48));
            a.cmp("rax", "rdx");
            a.jcc("ne", invalid);
            call(a, "gtk_widget_get_mapped", [slot(widget)]);
            narrow(a);
            a.test("rax", "rax");
            a.jcc("e", invalid);
        }
        call(a, "gtk_widget_is_ancestor", [slot(64), slot(80)]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("e", invalid);
        for (const [widget, offset] of [
            [64, 64],
            [80, 80],
        ] as const) {
            a.load("r8", slot(56));
            a.add("r8", offset);
            call(a, "gtk_widget_compute_bounds", [
                slot(widget),
                slot(48),
                "r8",
            ]);
            narrow(a);
            a.test("rax", "rax");
            a.jcc("e", invalid);
        }
        a.lea("r8", mem("zero")); // Graphene point {float 0, float 0}
        a.load("r9", slot(56));
        a.add("r9", 96);
        call(a, "gtk_widget_compute_point", [slot(64), slot(48), "r8", "r9"]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("e", invalid);
        // Command 13 ends at byte 103. Command 15 adds canvas measurements
        // within the same 640-byte view, relative to its byteOffset.
        a.load("r11", slot(56));
        a.load("rax", { base: "r11" }, 32);
        a.cmp("rax", 15);
        const success = a.unique("success");
        a.jcc("ne", success);
        // Verify the live GtkWindow → committed overlay → render canvas.
        call(a, "gtk_window_get_child", [slot(48)]);
        a.test("rax", "rax");
        a.jcc("e", invalid);
        a.store(slot(96), "rax");
        a.load("r10", slot(88));
        a.load("rdx", f(88));
        a.cmp("rax", "rdx");
        a.jcc("ne", invalid);
        call(a, "gtk_overlay_get_child", [slot(96)]);
        a.test("rax", "rax");
        a.jcc("e", invalid);
        a.store(slot(104), "rax");
        a.load("r10", slot(88));
        a.load("rdx", f(64));
        a.cmp("rax", "rdx");
        a.jcc("ne", invalid);
        a.load("rax", f(80));
        a.test("rax", "rax");
        a.jcc("e", invalid);
        a.store(slot(112), "rax");
        for (const widget of [96, 104, 112]) {
            call(a, "gtk_widget_get_root", [slot(widget)]);
            a.load("rdx", slot(48));
            a.cmp("rax", "rdx");
            a.jcc("ne", invalid);
            call(a, "gtk_widget_get_mapped", [slot(widget)]);
            narrow(a);
            a.test("rax", "rax");
            a.jcc("e", invalid);
        }
        for (const [widget, parent] of [
            [104, 96],
            [112, 96],
            [72, 112],
        ]) {
            call(a, "gtk_widget_get_parent", [slot(widget!)]);
            a.load("rdx", slot(parent!));
            a.cmp("rax", "rdx");
            a.jcc("ne", invalid);
        }
        for (const [widget, target, offset] of [
            [96, 48, 104], // window child in the real window
            [104, 96, 120], // render canvas in the semantic child
            [64, 104, 136], // actual control in the actual canvas
            [80, 104, 152], // independent clipping viewport in that canvas
            [104, 48, 168], // canvas independently in the window
            [48, 48, 208], // real window allocation
            [96, 96, 224], // semantic child's own allocation
        ]) {
            a.load("r8", slot(56));
            a.add("r8", offset!);
            call(a, "gtk_widget_compute_bounds", [
                slot(widget!),
                slot(target!),
                "r8",
            ]);
            narrow(a);
            a.test("rax", "rax");
            a.jcc("e", invalid);
        }
        a.lea("r8", mem("zero"));
        a.load("r9", slot(56));
        a.add("r9", 184);
        call(a, "gtk_widget_compute_point", [slot(104), slot(48), "r8", "r9"]);
        narrow(a);
        a.test("rax", "rax");
        a.jcc("e", invalid);
        a.load("rdx", slot(56));
        a.add("rdx", 192); // GtkNative writes two doubles, not Graphene floats
        a.load("r8", slot(56));
        a.add("r8", 200);
        call(a, "gtk_native_get_surface_transform", [slot(48), "rdx", "r8"]);
        call(a, "gtk_widget_get_scale_factor", [slot(48)]);
        a.load("r11", slot(56));
        a.store({ base: "r11", disp: 244 }, "rax", 32);
        a.load("r11", slot(56));
        a.mov("rax", 1);
        a.store({ base: "r11", disp: 240 }, "rax", 32);
        a.label(success);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(invalid);
        a.mov("rax", -2);
        a.label(done);
    });
}
