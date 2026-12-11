import { RuntimeBuilder, slot } from "./abi.js";
import type { GuiControl } from "./gui-input.js";
import { renderCall as call } from "./gui-render-api.js";

// The displayed editable owns MASKS ONLY, including while GTK emits AT-SPI
// events. The separate buffer is never attached to a widget or accessible.
export const guiSecretCalls: [string, string, string][] = [
    ...[
        ["gtk_password_entry_new", ""],
        ["gtk_password_entry_set_show_peek_icon", "pp"],
        ["gtk_password_entry_buffer_new", ""],
        ["gtk_entry_buffer_set_max_length", "pp"],
        ["gtk_entry_buffer_get_length", "p"],
        ["gtk_entry_buffer_get_text", "p"],
        ["gtk_entry_buffer_set_text", "ppp"],
        ["gtk_entry_buffer_insert_text", "pppp"],
        ["gtk_entry_buffer_delete_text", "ppp"],
        ["gtk_editable_get_delegate", "p"],
        ["gtk_editable_insert_text", "pppp"],
        ["gtk_editable_set_enable_undo", "pp"],
        ["gtk_text_set_max_length", "pp"],
        ["gtk_text_set_visibility", "pp"],
        ["gtk_widget_action_set_enabled", "ppp"],
        ["gtk_widget_observe_controllers", "p"],
        ["gtk_event_controller_key_get_type", ""],
        ["gtk_event_controller_key_get_im_context", "p"],
        ["gtk_im_context_get_type", ""],
    ].map(
        ([name, sig]) =>
            ["libgtk-4.so.1", name!, sig!] as [string, string, string],
    ),
    ["libglib-2.0.so.0", "g_utf8_strlen", "pp"],
    ["libgio-2.0.so.0", "g_list_model_get_item", "pp"],
    ["libgobject-2.0.so.0", "g_type_check_instance_is_a", "pp"],
    ["libgobject-2.0.so.0", "g_signal_lookup", "pp"],
    ["libgobject-2.0.so.0", "g_signal_handlers_block_matched", "ppppppp"],
];
const field = (base: "r10" | "rcx", disp: number) => ({ base, disp });
const data = (name: string) => ({ rip: "gui.secret." + name });

export function guiSecret(b: RuntimeBuilder, C: typeof GuiControl): void {
    b.data(
        "gui.secret.masks",
        new TextEncoder().encode("*".repeat(1024) + "\0"),
    );
    for (const name of [
        "insert-text",
        "delete-text",
        "notify::visibility",
        "misc.toggle-visibility",
        "preedit-changed",
    ])
        b.data("gui.secret." + name, new TextEncoder().encode(name + "\0"));

    // GTK 4.14 lays out the IM's raw preedit alongside the display masks.
    // AT-SPI boundary methods read that same layout. Block GtkText's preview
    // handler on this IM context, so native selection deletion and commit
    // remain connected without putting uncommitted text in the widget.
    b.fn("gui.secret.protectPreedit", 120, (a) => {
        const scan = a.unique("scan"),
            next = a.unique("next"),
            releaseItem = a.unique("releaseItem"),
            releaseModel = a.unique("releaseModel"),
            done = a.unique("done");
        // RCX=GtkText. The model and Controller items are owned, the IM context
        // is borrowed for the lifetime of the key controller.
        a.store(slot(56), "rcx");
        call(a, "gtk_widget_observe_controllers", ["rcx"]);
        a.test("rax", "rax");
        a.jcc("e", done);
        a.store(slot(64), "rax");
        a.mov("rax", 0);
        a.store(slot(80), "rax");
        a.store(slot(96), "rax");
        call(a, "gtk_event_controller_key_get_type", []);
        a.store(slot(88), "rax");
        a.label(scan);
        call(a, "g_list_model_get_item", [slot(64), slot(80)]);
        a.test("rax", "rax");
        a.jcc("e", releaseModel);
        a.store(slot(72), "rax");
        call(a, "g_type_check_instance_is_a", ["rax", slot(88)]);
        a.test("rax", "rax");
        a.jcc("e", next);
        call(a, "gtk_event_controller_key_get_im_context", [slot(72)]);
        a.test("rax", "rax");
        a.jcc("e", next);
        a.store(slot(104), "rax");
        call(a, "gtk_im_context_get_type", []);
        a.lea("rcx", data("preedit-changed"));
        call(a, "g_signal_lookup", ["rcx", "rax"]);
        a.test("rax", "rax");
        a.jcc("e", releaseItem);
        // G_SIGNAL_MATCH_ID | G_SIGNAL_MATCH_DATA. Only GtkText's own callback.
        call(a, "g_signal_handlers_block_matched", [
            slot(104),
            17,
            "rax",
            0,
            0,
            0,
            slot(56),
        ]);
        a.store(slot(96), "rax");
        a.label(releaseItem);
        call(a, "g_object_unref", [slot(72)]);
        a.jmp(releaseModel);
        a.label(next);
        call(a, "g_object_unref", [slot(72)]);
        a.load("rax", slot(80));
        a.add("rax", 1);
        a.store(slot(80), "rax");
        a.jmp(scan);
        a.label(releaseModel);
        call(a, "g_object_unref", [slot(64)]);
        a.load("rax", slot(96));
        a.label(done);
    });

    // RCX=control. The widget is owned already; rollback uses dispose below.
    b.fn("gui.secret.initialize", 88, (a) => {
        a.store(slot(48), "rcx");
        const failed = a.unique("failed"),
            done = a.unique("done");
        call(a, "gtk_password_entry_buffer_new", []);
        a.load("r10", slot(48));
        a.store(field("r10", C.secret), "rax");
        a.test("rax", "rax");
        a.jcc("e", failed);
        call(a, "gtk_entry_buffer_set_max_length", ["rax", 1024]);
        a.load("r10", slot(48));
        call(a, "gtk_password_entry_set_show_peek_icon", [
            field("r10", C.widget),
            0,
        ]);
        a.load("r10", slot(48));
        call(a, "gtk_editable_get_delegate", [field("r10", C.widget)]);
        a.store(slot(56), "rax");
        a.load("r10", slot(48));
        a.store(field("r10", C.delegate), "rax");
        a.test("rax", "rax");
        a.jcc("e", failed);
        a.load("rcx", slot(56));
        a.call("gui.secret.protectPreedit");
        a.cmp("rax", 1);
        a.jcc("ne", failed);
        call(a, "gtk_text_set_max_length", [slot(56), 1024]);
        call(a, "gtk_editable_set_enable_undo", [slot(56), 0]);
        a.lea("rdx", data("misc.toggle-visibility"));
        call(a, "gtk_widget_action_set_enabled", [slot(56), "rdx", 0]);
        for (const [signal, callback, offset] of [
            ["insert-text", "insert", C.secretInsert],
            ["delete-text", "delete", C.secretDelete],
            ["notify::visibility", "visibility", C.secretVisibility],
        ] as const) {
            a.lea("rdx", data(signal));
            a.lea("r8", data(callback + "Callback"));
            call(a, "g_signal_connect_data", [
                slot(56),
                "rdx",
                "r8",
                slot(48),
                0,
                0,
            ]);
            a.load("r10", slot(48));
            a.store(field("r10", offset), "rax");
            a.test("rax", "rax");
            a.jcc("e", failed);
        }
        a.mov("rax", 1);
        a.jmp(done);
        a.label(failed);
        a.mov("rax", 0);
        a.label(done);
    });

    // App setter: never pass plaintext to gtk_editable_set_text. The caller
    // mutes events for the complete transaction, as for an ordinary entry.
    b.fn("gui.secret.set", 88, (a) => {
        a.store(slot(48), "rcx");
        call(a, "gtk_entry_buffer_set_text", [
            field("rcx", C.secret),
            "rdx",
            -1,
        ]);
        a.load("r10", slot(48));
        call(a, "gtk_entry_buffer_get_length", [field("r10", C.secret)]);
        // A suffix of the static mask has exactly the committed char count.
        a.lea("rdx", data("masks"));
        a.add("rdx", 1024);
        a.sub("rdx", "rax");
        a.load("r10", slot(48));
        a.mov("rax", 1);
        a.store(field("r10", C.secretMirror), "rax");
        call(a, "gtk_editable_set_text", [field("r10", C.delegate), "rdx"]);
        a.load("r10", slot(48));
        a.mov("rax", 0);
        a.store(field("r10", C.secretMirror), "rax");
    });

    b.fn("gui.secret.insertCallback", 120, (a) => {
        // SysV (editable, UTF-8 bytes, byte length, int* position, control).
        a.store(slot(48), "r8");
        a.store(slot(56), "rdi");
        a.store(slot(64), "rsi");
        a.store(slot(72), "rcx");
        // The signed int byte length may be -1; do not zero-extend it.
        a.shl("rdx", 32);
        a.sar("rdx", 32);
        a.store(slot(80), "rdx");
        const done = a.unique("done");
        a.load("rax", { base: "r8", disp: C.secretMirror });
        a.test("rax", "rax");
        a.jcc("ne", done);
        // Stop the original emission BEFORE inserting masks recursively.
        a.lea("rdx", data("insert-text"));
        call(a, "g_signal_stop_emission_by_name", [slot(56), "rdx"]);
        call(a, "g_utf8_strlen", [slot(64), slot(80)]);
        a.store(slot(88), "rax");
        a.load("r10", slot(48));
        a.load("r11", slot(72));
        a.load("rdx", { base: "r11" }, 32);
        call(a, "gtk_entry_buffer_insert_text", [
            field("r10", C.secret),
            "rdx",
            slot(64),
            slot(88),
        ]);
        a.test("rax", "rax");
        a.jcc("e", done);
        a.store(slot(88), "rax");
        a.load("r10", slot(48));
        a.mov("rax", 1);
        a.store(field("r10", C.secretMirror), "rax");
        a.lea("rdx", data("masks"));
        call(a, "gtk_editable_insert_text", [
            slot(56),
            "rdx",
            slot(88),
            slot(72),
        ]);
        a.load("r10", slot(48));
        a.mov("rax", 0);
        a.store(field("r10", C.secretMirror), "rax");
        a.label(done);
    });

    b.fn("gui.secret.deleteCallback", 72, (a) => {
        // SysV (editable, start, end, control). GTK normalizes positions;
        // end=-1 denotes the rest of the text, as in GtkEntryBuffer.
        const done = a.unique("done"),
            rest = a.unique("rest");
        a.load("rax", { base: "rcx", disp: C.secretMirror });
        a.test("rax", "rax");
        a.jcc("ne", done);
        a.mov("r8", "rdx");
        a.shl("r8", 32);
        a.sar("r8", 32);
        a.cmp("r8", -1);
        a.jcc("e", rest);
        a.sub("r8", "rsi");
        a.label(rest);
        call(a, "gtk_entry_buffer_delete_text", [
            field("rcx", C.secret),
            "rsi",
            "r8",
        ]);
        // Allow GTK's default handler to delete masks and emit changed.
        a.label(done);
    });

    b.fn("gui.secret.visibilityCallback", 56, (a) => {
        // SysV (GtkText, GParamSpec, control). Reassert even if an accessible
        // action attempts to reveal; no plaintext is in this widget anyway.
        call(a, "gtk_text_set_visibility", ["rdi", 0]);
    });

    b.fn("gui.secret.dispose", 72, (a) => {
        a.store(slot(48), "rcx");
        for (const offset of [
            C.secretInsert,
            C.secretDelete,
            C.secretVisibility,
        ]) {
            const skip = a.unique("skip");
            a.load("r10", slot(48));
            a.load("rdx", field("r10", offset));
            a.test("rdx", "rdx");
            a.jcc("e", skip);
            call(a, "g_signal_handler_disconnect", [
                field("r10", C.delegate),
                "rdx",
            ]);
            a.label(skip);
        }
        a.load("r10", slot(48));
        a.load("rcx", field("r10", C.secret));
        const done = a.unique("done");
        a.test("rcx", "rcx");
        a.jcc("e", done);
        a.store(slot(56), "rcx");
        a.lea("rdx", { rip: "gui.input.empty" });
        call(a, "gtk_entry_buffer_set_text", ["rcx", "rdx", 0]);
        call(a, "g_object_unref", [slot(56)]);
        a.label(done);
        a.load("r10", slot(48));
        a.mov("rax", 0);
        for (const offset of [
            C.secret,
            C.delegate,
            C.secretMirror,
            C.secretInsert,
            C.secretDelete,
            C.secretVisibility,
        ])
            a.store(field("r10", offset), "rax");
    });
}
