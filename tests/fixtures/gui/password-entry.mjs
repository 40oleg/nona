// Synthetic-only production Nona application. stdout/stdin is the observer's
// trusted application API pipe, never a diagnostic log or uploaded artifact.
import { Window, Element } from "nona:gui";
import { define } from "nona:ffi";

// Test observer only: inspect actual native protection properties without
// adding any test hooks or introspection API to the production GUI module.
const toplevels = define("libgtk-4.so.1", "gtk_window_get_toplevels", "ptr()");
const item = define("libgio-2.0.so.0", "g_list_model_get_item", "ptr(ptr,u32)");
const unref = define("libgobject-2.0.so.0", "g_object_unref", "void(ptr)");
const first = define("libgtk-4.so.1", "gtk_widget_get_first_child", "ptr(ptr)");
const next = define("libgtk-4.so.1", "gtk_widget_get_next_sibling", "ptr(ptr)");
const passwordType = define(
    "libgtk-4.so.1",
    "gtk_password_entry_get_type",
    "u64()",
);
const isA = define(
    "libgobject-2.0.so.0",
    "g_type_check_instance_is_a",
    "i32(ptr,u64)",
);
const delegate = define(
    "libgtk-4.so.1",
    "gtk_editable_get_delegate",
    "ptr(ptr)",
);
const visibility = define(
    "libgtk-4.so.1",
    "gtk_text_get_visibility",
    "i32(ptr)",
);
const purpose = define(
    "libgtk-4.so.1",
    "gtk_text_get_input_purpose",
    "i32(ptr)",
);
const peek = define(
    "libgtk-4.so.1",
    "gtk_password_entry_get_show_peek_icon",
    "i32(ptr)",
);
const undo = define(
    "libgtk-4.so.1",
    "gtk_editable_get_enable_undo",
    "i32(ptr)",
);

const popoverType = define(
    "libgtk-4.so.1",
    "gtk_popover_menu_get_type",
    "u64()",
);
const typeFromName = define(
    "libgobject-2.0.so.0",
    "g_type_from_name",
    "u64(str)",
);
const mapped = define("libgtk-4.so.1", "gtk_widget_get_mapped", "i32(ptr)");
const sensitive = define(
    "libgtk-4.so.1",
    "gtk_widget_is_sensitive",
    "i32(ptr)",
);
const activate = define("libgtk-4.so.1", "gtk_widget_activate", "i32(ptr)");
const getString = define(
    "libgobject-2.0.so.0",
    "g_object_get",
    "void(ptr,str,buf,ptr)",
);
const copyString = define("libglib-2.0.so.0", "g_strlcpy", "u64(buf,ptr,u64)");
const free = define("libglib-2.0.so.0", "g_free", "void(ptr)");

function mappedWidgets(widget, type, found) {
    if (!mapped(widget)) return;
    if (isA(widget, type)) found.push(widget);
    for (let child = first(widget); child; child = next(child)) {
        mappedWidgets(child, type, found);
    }
}

function menuLabel(button) {
    const pointer = new Uint32Array(2);
    getString(button, "text", pointer, null);
    const text = pointer[0] + pointer[1] * 0x100000000;
    if (!text) throw new Error("GTK menu button has no label");
    try {
        const bytes = new Uint8Array(256);
        const length = copyString(bytes, text, bytes.length);
        if (length >= bytes.length) throw new Error("GTK menu label too long");
        return new TextDecoder().decode(bytes.subarray(0, length));
    } finally {
        free(text);
    }
}

function nativeMenu(label) {
    const nativeWindow = item(toplevels(), 0);
    if (!nativeWindow) throw new Error("GTK window unavailable");
    try {
        const popovers = [];
        mappedWidgets(nativeWindow, popoverType(), popovers);
        if (popovers.length === 0 && label === undefined) return null;
        if (popovers.length !== 1)
            throw new Error("Expected one mapped GTK context menu");
        const buttons = [];
        const buttonType = typeFromName("GtkModelButton");
        if (!buttonType) throw new Error("GTK model button type unavailable");
        mappedWidgets(popovers[0], buttonType, buttons);
        if (label === undefined) {
            return buttons.map((button) => ({
                label: menuLabel(button),
                sensitive: !!sensitive(button),
            }));
        }
        const matching = buttons.filter(
            (button) => menuLabel(button) === label,
        );
        if (matching.length !== 1)
            throw new Error("Expected one GTK menu action");
        return !!sensitive(matching[0]) && !!activate(matching[0]);
    } finally {
        unref(nativeWindow);
    }
}

function findPassword(widget) {
    if (isA(widget, passwordType())) return widget;
    let child = first(widget);
    while (child) {
        const found = findPassword(child);
        if (found) return found;
        child = next(child);
    }
    return 0;
}
function protection() {
    const nativeWindow = item(toplevels(), 0);
    const password = findPassword(nativeWindow);
    unref(nativeWindow);
    if (!password) throw new Error("Password native control missing");
    const text = delegate(password);
    return {
        visible: !!visibility(text),
        purpose: purpose(text),
        peek: !!peek(password),
        undo: !!undo(text),
    };
}

const entries = {
    regular: new Element("entry", { accessibleName: "regular", width: 480 }),
    secret: new Element("password", { accessibleName: "secret", width: 480 }),
    sink: new Element("entry", { accessibleName: "sink", width: 480 }),
};
const counters = {},
    lastInput = {},
    focused = {};
for (const name of ["regular", "secret", "sink"]) {
    counters[name] = { changed: 0, activated: 0, keys: 0 };
    focused[name] = false;
    const entry = entries[name];
    lastInput[name] = "";
    entry.on("input", (event) => {
        counters[name].changed++;
        lastInput[name] = event.text;
    });
    entry.on("activate", () => counters[name].activated++);
    entry.on("keydown", () => counters[name].keys++);
    entry.on("focus", () => (focused[name] = true));
    entry.on("blur", () => (focused[name] = false));
}
const window = new Window({
    title: "Nona synthetic password compatibility",
    width: 520,
    height: 220,
});
window
    .setRoot(
        new Element("column", { padding: 16, gap: 16 }, [
            entries.regular,
            entries.secret,
            entries.sink,
        ]),
    )
    .open();
function reply(value) {
    console.log(JSON.stringify(value));
}
function state(name) {
    const bounds = window.inspectControl(entries[name]).border;
    return {
        value: entries[name].properties.text,
        lastInput: lastInput[name],
        focused: focused[name],
        counters: counters[name],
        protection: name === "secret" ? protection() : null,
        bounds: [bounds.x, bounds.y, bounds.width, bounds.height],
    };
}
const watchdogMs =
    process.env.NONA_GUI_PASSWORD_FORCED === "1" ? 435000 : 315000;
const watchdog = setTimeout(() => {
    window.dispose();
    process.exit(2);
}, watchdogMs);
const ready = setInterval(() => {
    try {
        window.inspectControl(entries.secret);
        clearInterval(ready);
        reply({ pid: process.pid, implementation: "nona:gui", watchdogMs });
    } catch (_) {
        /* GTK has not mapped the native controls yet. */
    }
}, 20);
let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
    pending += chunk;
    let end = pending.indexOf("\n");
    while (end >= 0) {
        const request = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        const name = request.name || "secret";
        if (request.op === "quit") {
            window.dispose();
            clearTimeout(watchdog);
            reply({ stopped: true });
            process.exit(0);
        } else if (request.op === "dispose") {
            entries[name].dispose();
            delete entries[name];
            lastInput[name] = "";
            reply({ disposed: true, inputs: counters[name].changed });
        } else if (request.op === "status") {
            reply({ inputs: counters.secret.changed });
        } else if (request.op === "menu") {
            reply({ menu: nativeMenu() });
        } else if (request.op === "menu-activate") {
            reply({ activated: nativeMenu(request.label) });
        } else {
            if (request.op === "set")
                entries[name].update({ text: request.value });
            else if (request.op !== "state")
                throw new Error("Invalid password fixture command");
            setTimeout(() => reply(state(name)), 10);
        }
        end = pending.indexOf("\n");
    }
});
process.stdin.on("end", () => {
    window.dispose();
    process.exit(2);
});
