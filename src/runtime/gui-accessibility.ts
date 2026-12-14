import { RuntimeBuilder, slot } from "./abi.js";
import type { Assembler } from "../backend/machine/context.js";
import { renderCall as call } from "./gui-render-api.js";

// GTK 4.14 concrete roles and states, not ARIA strings or arbitrary enum values.
// The managed validator restricts element kinds; this boundary checks the wire
// representation again before constructing any native candidate.
export const guiAccessibilityCalls: [string, string, string][] = [
    ["libgtk-4.so.1", "gtk_fixed_get_type", ""],
    ["libgtk-4.so.1", "gtk_label_get_type", ""],
    ["libgtk-4.so.1", "gtk_label_set_text", "pp"],
    ["libgtk-4.so.1", "gtk_bin_layout_new", ""],
    ["libgtk-4.so.1", "gtk_custom_layout_new", "ppp"],
    ["libgtk-4.so.1", "gtk_widget_set_layout_manager", "pp"],
    ["libgtk-4.so.1", "gtk_widget_set_parent", "pp"],
    ["libgtk-4.so.1", "gtk_widget_get_first_child", "p"],
    ["libgtk-4.so.1", "gtk_widget_get_next_sibling", "p"],
    ["libgtk-4.so.1", "gtk_widget_get_size_request", "ppp"],
    ["libgtk-4.so.1", "gtk_widget_allocate", "ppppp"],
    ["libgtk-4.so.1", "gsk_transform_translate", "pp"],
    ["libgtk-4.so.1", "gtk_widget_set_can_target", "pp"],
    ["libgtk-4.so.1", "gtk_widget_set_opacity", "pd"],
    ["libgtk-4.so.1", "gtk_accessible_update_state", "pppp"],
    ["libgobject-2.0.so.0", "g_object_new", "pppp"],
    ["libgobject-2.0.so.0", "g_object_set_data", "ppp"],
    ["libgobject-2.0.so.0", "g_object_get_data", "pp"],
];
const mem = (name: string) => ({ rip: "gui.a11y." + name });
function windowSlot(a: Assembler) {
    // RCX is a GuiRecord (128 bytes); accessibility owns two native pointers
    // per window: committed root and off-tree candidate. No managed addresses.
    a.lea("rax", { rip: "gui.records" });
    a.sub("rcx", "rax");
    a.shr("rcx", 3);
    a.lea("rax", mem("windows"));
    a.add("rcx", "rax");
}

/** Synchronous scene transaction. No GTK iteration, JS entry or managed
 * safepoint occurs between prepare and commit/rollback. GTK copies all strings;
 * only native widgets survive. The scratch pointer table is bounded by the
 * managed scene's 4096-element limit and never escapes prepare. */
export function guiAccessibility(b: RuntimeBuilder): void {
    b.data("gui.a11y.windows", new Uint8Array(32 * 16), ".data");
    b.data("gui.a11y.peers", new Uint8Array(4096 * 8), ".data");
    b.data("gui.a11y.role", new TextEncoder().encode("accessible-role\0"));
    b.data(
        "gui.a11y.position",
        new TextEncoder().encode("nona-a11y-position\0"),
    );
    b.data("gui.a11y.zero", new Uint8Array(8));
    accessibilityLayout(b);

    for (const [name, offset] of [
        ["rollback", 8],
        ["destroy", 0],
    ] as const)
        b.fn("gui.a11y." + name, 72, (a) => {
            a.store(slot(48), "rcx");
            windowSlot(a);
            a.store(slot(56), "rcx");
            a.load("rax", { base: "rcx", disp: offset });
            a.store(slot(64), "rax");
            a.mov("rax", 0);
            a.store({ base: "rcx", disp: offset }, "rax");
            const done = a.unique("done");
            a.load("rax", slot(64));
            a.test("rax", "rax");
            a.jcc("e", done);
            if (offset === 0) {
                a.load("r10", slot(48));
                call(a, "gtk_fixed_remove", [
                    { base: "r10", disp: 80 },
                    slot(64),
                ]);
            }
            call(a, "g_object_unref", [slot(64)]);
            a.label(done);
        });

    b.fn("gui.a11y.prepare", 152, (a) => {
        a.store(slot(48), "rcx");
        a.store(slot(56), "rdx");
        windowSlot(a);
        a.store(slot(64), "rcx");
        // Header words 13/14 describe a table after all draw records/payload.
        a.load("rax", { base: "rdx", disp: 56 }, 32);
        a.store(slot(72), "rax");
        const fail = a.unique("fail"),
            done = a.unique("done"),
            empty = a.unique("empty");
        a.cmp("rax", 4096);
        a.jcc("a", fail);
        a.load("r10", { base: "rdx", disp: 52 }, 32);
        a.test("rax", "rax");
        a.jcc("e", empty);
        a.load("r11", { base: "rdx", disp: 40 }, 32);
        a.shl("r11", 7);
        a.add("r11", 640);
        a.cmp("r10", "r11");
        a.jcc("b", fail);
        a.shl("rax", 6);
        a.add("rax", "r10");
        a.load("r11", { base: "rdx", disp: 44 }, 32);
        a.cmp("rax", "r11");
        a.jcc("a", fail);
        a.store(slot(80), "rax"); // first permitted string offset
        a.add("r10", "rdx");
        a.store(slot(88), "r10");
        a.mov("rax", 0);
        a.store(slot(96), "rax");
        const validate = a.unique("validate"),
            checked = a.unique("checked"),
            next = a.unique("next");
        a.label(validate);
        a.load("rax", { base: "r10" }, 32);
        const roleOK = a.unique("roleOK");
        for (const role of [18, 19, 20, 22, 27, 42, 61]) {
            a.cmp("rax", role);
            a.jcc("e", roleOK);
        }
        a.jmp(fail);
        a.label(roleOK);
        a.load("r11", { base: "r10", disp: 16 }, 32);
        const selectedOK = a.unique("selectedOK");
        a.mov("rdx", 0xffffffff);
        a.cmp("r11", "rdx");
        a.jcc("e", selectedOK);
        a.cmp("rax", 42);
        a.jcc("ne", fail);
        a.cmp("r11", 1);
        a.jcc("a", fail);
        a.label(selectedOK);
        a.load("r11", { base: "r10", disp: 4 }, 32);
        a.load("rdx", slot(96));
        a.cmp("r11", "rdx"); // parent must precede child
        a.jcc("a", fail);
        const root = a.unique("root"),
            parentOK = a.unique("parentOK");
        a.test("r11", "r11");
        a.jcc("e", root);
        a.sub("r11", 1);
        a.shl("r11", 6);
        a.load("rdx", slot(88));
        a.add("r11", "rdx");
        a.load("r11", { base: "r11" }, 32);
        a.cmp("r11", 27);
        a.jcc("e", parentOK);
        a.cmp("rax", 42);
        a.jcc("e", fail);
        a.cmp("r11", 18);
        a.jcc("ne", fail);
        a.jmp(parentOK);
        a.label(root);
        a.cmp("rax", 42);
        a.jcc("e", fail);
        a.label(parentOK);
        for (const offset of [32, 40, 48, 56]) {
            a.load("rax", { base: "r10", disp: offset });
            if (offset >= 48) {
                a.test("rax", "rax");
                a.jcc("s", fail);
            }
            a.shl("rax", 1);
            a.shr("rax", 1);
            a.mov("r11", 0x41d0000000000000n);
            a.cmp("rax", "r11");
            a.jcc("a", fail);
        }
        for (const offset of [8, 12]) {
            a.load("rax", { base: "r10", disp: offset }, 32);
            a.load("r11", slot(80));
            a.cmp("rax", "r11");
            a.jcc("b", fail);
            const scan = a.unique("string"),
                end = a.unique("end");
            a.label(scan);
            a.load("rdx", slot(56));
            a.load("r11", { base: "rdx", disp: 44 }, 32);
            a.cmp("rax", "r11");
            a.jcc("ae", fail);
            a.add("rdx", "rax");
            a.load("r11", { base: "rdx" }, 8);
            a.test("r11", "r11");
            a.jcc("e", end);
            a.add("rax", 1);
            a.jmp(scan);
            a.label(end);
        }
        a.label(next);
        a.add("r10", 64);
        a.load("rax", slot(96));
        a.add("rax", 1);
        a.store(slot(96), "rax");
        a.load("r11", slot(72));
        a.cmp("rax", "r11");
        a.jcc("b", validate);
        a.jmp(checked);
        a.label(empty);
        a.test("r10", "r10");
        a.jcc("ne", fail);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(checked);
        call(a, "gtk_fixed_get_type", []);
        a.lea("rdx", mem("role"));
        // GTK 4.14 prunes a PRESENTATION widget in AT-SPI GetChildren
        // without promoting its descendants. Expose an unnamed, nonfocusable
        // GROUP so the semantic peers remain reachable.
        call(a, "g_object_new", ["rax", "rdx", 18, 0]); // GTK_ACCESSIBLE_ROLE_GROUP
        a.test("rax", "rax");
        a.jcc("e", fail);
        call(a, "g_object_ref_sink", ["rax"]);
        a.load("r10", slot(64));
        a.store({ base: "r10", disp: 8 }, "rax");
        a.store(slot(104), "rax");
        call(a, "gtk_widget_set_opacity", [slot(104), { double: mem("zero") }]);
        call(a, "gtk_widget_set_can_target", [slot(104), 0]);
        call(a, "gtk_widget_set_focusable", [slot(104), 0]);
        call(a, "gtk_widget_set_overflow", [slot(104), 0]);
        a.mov("rax", 0);
        a.store(slot(96), "rax");
        const build = a.unique("build"),
            label = a.unique("label"),
            constructed = a.unique("constructed");
        a.label(build);
        a.load("rax", slot(96));
        a.shl("rax", 6);
        a.load("r10", slot(88));
        a.add("r10", "rax");
        a.store(slot(112), "r10");
        a.load("rax", { base: "r10" }, 32);
        a.store(slot(120), "rax");
        a.cmp("rax", 18);
        a.jcc("e", constructed);
        a.cmp("rax", 27);
        a.jcc("ne", label);
        a.label(constructed);
        call(a, "gtk_fixed_get_type", []);
        const haveType = a.unique("haveType");
        a.jmp(haveType);
        a.label(label);
        call(a, "gtk_label_get_type", []);
        a.label(haveType);
        a.lea("rdx", mem("role"));
        call(a, "g_object_new", ["rax", "rdx", slot(120), 0]);
        a.test("rax", "rax");
        a.jcc("e", fail);
        a.store(slot(128), "rax");
        // Copy the graphene_point_t bits into pointer-sized GObject data. This
        // is an opaque scalar, never dereferenced or borrowed packet storage;
        // zero means the origin. GtkFixed uses the same double-to-float mapping.
        a.load("r10", slot(112));
        for (const [offset, target] of [
            [32, 136],
            [40, 140],
        ] as const) {
            a.movsd("xmm0", { base: "r10", disp: offset });
            a.cvtsd2ss("xmm0", "xmm0");
            a.movqFromXmm("rax", "xmm0");
            a.store(slot(target), "rax", 32);
        }
        a.lea("rdx", mem("position"));
        call(a, "g_object_set_data", [slot(128), "rdx", slot(136)]);
        // Parent immediately so the staging root owns every constructed peer.
        a.load("r10", slot(112));
        a.load("rax", { base: "r10", disp: 4 }, 32);
        a.load("rcx", slot(104));
        const rootParent = a.unique("rootParent"),
            parented = a.unique("parented");
        a.test("rax", "rax");
        a.jcc("e", rootParent);
        a.sub("rax", 1);
        a.shl("rax", 3);
        a.lea("r11", mem("peers"));
        a.add("rax", "r11");
        a.load("rcx", { base: "rax" });
        a.store(slot(136), "rcx");
        // GtkFixed's put API requires its original GtkFixedLayout. Container
        // peers use our layout, so attach directly through GtkWidget instead.
        call(a, "gtk_widget_set_parent", [slot(128), slot(136)]);
        a.jmp(parented);
        a.label(rootParent);
        call(a, "gtk_fixed_put", [
            "rcx",
            slot(128),
            { double: { base: "r10", disp: 32 } },
            { double: { base: "r10", disp: 40 } },
        ]);
        a.label(parented);
        call(a, "gtk_widget_set_can_target", [slot(128), 0]);
        call(a, "gtk_widget_set_focusable", [slot(128), 0]);
        a.load("rax", slot(120));
        const container = a.unique("container"),
            noText = a.unique("noText");
        a.cmp("rax", 18);
        a.jcc("e", container);
        a.cmp("rax", 27);
        a.jcc("e", container);
        // These invisible, childless GtkLabels provide AT-SPI text only. An
        // empty BinLayout measures zero instead of the label's intrinsic text
        // size, so GtkFixed allocates the committed clipped size request even
        // for a 1x1 multiline leaf. Ellipsizing cannot constrain its height.
        // The widget takes ownership; staging-root teardown releases it too.
        call(a, "gtk_bin_layout_new", []);
        a.test("rax", "rax");
        a.jcc("e", fail);
        call(a, "gtk_widget_set_layout_manager", [slot(128), "rax"]);
        a.load("r10", slot(112));
        a.load("rdx", { base: "r10", disp: 8 }, 32);
        a.load("rax", slot(56));
        a.add("rdx", "rax");
        call(a, "gtk_label_set_text", [slot(128), "rdx"]);
        a.jmp(noText);
        a.label(container);
        a.lea("rdx", mem("measure"));
        a.lea("r8", mem("allocate"));
        call(a, "gtk_custom_layout_new", [0, "rdx", "r8"]);
        a.test("rax", "rax");
        a.jcc("e", fail);
        call(a, "gtk_widget_set_layout_manager", [slot(128), "rax"]);
        // Managed clipping already accounts for ancestors. Unclipped scene
        // descendants may overflow even a zero-sized semantic container.
        call(a, "gtk_widget_set_overflow", [slot(128), 0]);
        a.label(noText);
        a.load("r10", slot(112));
        a.load("r8", { base: "r10", disp: 12 }, 32);
        a.load("rax", slot(56));
        a.add("r8", "rax");
        call(a, "gtk_accessible_update_property", [slot(128), 4, "r8", -1]);
        a.load("r10", slot(112));
        a.load("r8", { base: "r10", disp: 16 }, 32);
        const noSelected = a.unique("noSelected");
        a.mov("rax", 0xffffffff);
        a.cmp("r8", "rax");
        a.jcc("e", noSelected);
        call(a, "gtk_accessible_update_state", [slot(128), 7, "r8", -1]);
        a.label(noSelected);
        a.load("r10", slot(112));
        a.movsd("xmm0", { base: "r10", disp: 48 });
        a.cvttsd2si("rdx", "xmm0");
        a.movsd("xmm0", { base: "r10", disp: 56 });
        a.cvttsd2si("r8", "xmm0");
        call(a, "gtk_widget_set_size_request", [slot(128), "rdx", "r8"]);
        a.load("rax", slot(96));
        a.shl("rax", 3);
        a.lea("r10", mem("peers"));
        a.add("r10", "rax");
        a.load("rax", slot(128));
        a.store({ base: "r10" }, "rax");
        a.load("rax", slot(96));
        a.add("rax", 1);
        a.store(slot(96), "rax");
        a.load("rdx", slot(72));
        a.cmp("rax", "rdx");
        a.jcc("b", build);
        a.mov("rax", 0);
        a.jmp(done);
        a.label(fail);
        a.load("rcx", slot(48));
        a.call("gui.a11y.rollback");
        a.mov("rax", -6);
        a.label(done);
    });
    b.fn("gui.a11y.commit", 72, (a) => {
        a.store(slot(48), "rcx");
        a.call("gui.a11y.destroy");
        a.load("rcx", slot(48));
        windowSlot(a);
        a.store(slot(56), "rcx");
        a.load("rax", { base: "rcx", disp: 8 });
        a.store(slot(64), "rax");
        a.mov("rax", 0);
        a.store({ base: "rcx", disp: 8 }, "rax");
        const done = a.unique("done");
        a.load("rax", slot(64));
        a.test("rax", "rax");
        a.jcc("e", done);
        a.store({ base: "rcx" }, "rax");
        a.load("r10", slot(48));
        call(a, "gtk_fixed_put", [
            { base: "r10", disp: 80 },
            slot(64),
            { double: mem("zero") },
            { double: mem("zero") },
        ]);
        a.label(done);
    });
}

function accessibilityLayout(b: RuntimeBuilder): void {
    // SysV GtkCustomMeasureFunc: child minima must never enlarge a semantic
    // group/listbox. GTK adds this widget's committed size request separately.
    b.fn("gui.a11y.measure", 8, (a) => {
        a.mov("rax", 0);
        a.store({ base: "rcx" }, "rax", 32);
        a.store({ base: "r8" }, "rax", 32);
        a.mov("rax", -1);
        a.store({ base: "r9" }, "rax", 32);
        a.load("r10", slot(16)); // seventh SysV argument, above return/frame
        a.store({ base: "r10" }, "rax", 32);
    });
    // SysV GtkCustomAllocateFunc. Use only volatile registers and native GTK
    // objects: no JS entry, GC safepoint or pointer into a submitted packet.
    b.fn("gui.a11y.allocate", 104, (a) => {
        call(a, "gtk_widget_get_first_child", ["rdi"]);
        const loop = a.unique("child"),
            done = a.unique("done");
        a.label(loop);
        a.test("rax", "rax");
        a.jcc("e", done);
        a.store(slot(48), "rax");
        a.lea("rdx", mem("position"));
        call(a, "g_object_get_data", [slot(48), "rdx"]);
        a.store(slot(64), "rax");
        a.lea("rdx", slot(72));
        a.lea("r8", slot(80));
        call(a, "gtk_widget_get_size_request", [slot(48), "rdx", "r8"]);
        a.lea("rdx", slot(64));
        call(a, "gsk_transform_translate", [0, "rdx"]);
        a.load("rdx", slot(72), 32);
        a.load("r8", slot(80), 32);
        // gtk_widget_allocate takes ownership of the transform.
        call(a, "gtk_widget_allocate", [slot(48), "rdx", "r8", -1, "rax"]);
        call(a, "gtk_widget_get_next_sibling", [slot(48)]);
        a.jmp(loop);
        a.label(done);
    });
}
