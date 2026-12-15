// Physical-input fixture: shortcuts request replacement; no test action calls
// selection listeners or supplies a synthetic semantic selection event.
import { Window, Element } from "nona:gui";
import { define } from "nona:ffi";

// Fixture-only geometry. GTK 4.14's AT-SPI GetExtents combines the
// content origin with the border-box size, which offsets padded rows.
const toplevels = define("libgtk-4.so.1", "gtk_window_get_toplevels", "ptr()");
const count = define("libgio-2.0.so.0", "g_list_model_get_n_items", "u32(ptr)");
const item = define("libgio-2.0.so.0", "g_list_model_get_item", "ptr(ptr,u32)");
const unref = define("libgobject-2.0.so.0", "g_object_unref", "void(ptr)");
const isA = define(
    "libgobject-2.0.so.0",
    "g_type_check_instance_is_a",
    "i32(ptr,u64)",
);
const compare = define("libglib-2.0.so.0", "g_strcmp0", "i32(ptr,str)");
const first = define("libgtk-4.so.1", "gtk_widget_get_first_child", "ptr(ptr)");
const next = define("libgtk-4.so.1", "gtk_widget_get_next_sibling", "ptr(ptr)");
const mapped = define("libgtk-4.so.1", "gtk_widget_get_mapped", "i32(ptr)");
const menuType = define("libgtk-4.so.1", "gtk_menu_button_get_type", "u64()");
const getPopup = define(
    "libgtk-4.so.1",
    "gtk_menu_button_get_popover",
    "ptr(ptr)",
);
const getScroller = define(
    "libgtk-4.so.1",
    "gtk_popover_get_child",
    "ptr(ptr)",
);
const getViewport = define(
    "libgtk-4.so.1",
    "gtk_scrolled_window_get_child",
    "ptr(ptr)",
);
const getList = define("libgtk-4.so.1", "gtk_viewport_get_child", "ptr(ptr)");
const getRow = define(
    "libgtk-4.so.1",
    "gtk_list_box_get_row_at_index",
    "ptr(ptr,i32)",
);
const getLabel = define(
    "libgtk-4.so.1",
    "gtk_list_box_row_get_child",
    "ptr(ptr)",
);
const getText = define("libgtk-4.so.1", "gtk_label_get_text", "ptr(ptr)");
const bounds = define(
    "libgtk-4.so.1",
    "gtk_widget_compute_bounds",
    "i32(ptr,ptr,buf)",
);
const getScrollbar = define(
    "libgtk-4.so.1",
    "gtk_scrolled_window_get_vscrollbar",
    "ptr(ptr)",
);
const getSurface = define(
    "libgtk-4.so.1",
    "gtk_native_get_surface",
    "ptr(ptr)",
);
const surfaceMapped = define(
    "libgtk-4.so.1",
    "gdk_surface_get_mapped",
    "i32(ptr)",
);
const waylandSurface = define(
    "libgtk-4.so.1",
    "gdk_wayland_surface_get_wl_surface",
    "ptr(ptr)",
);
const proxyId = define("libwayland-client.so.0", "wl_proxy_get_id", "u32(ptr)");
const surfaceTransform = define(
    "libgtk-4.so.1",
    "gtk_native_get_surface_transform",
    "void(ptr,buf,buf)",
);
const viewportBounds = new Float32Array(4);
const rowBounds = new Float32Array(4);
const scrollbarBounds = new Float32Array(4);
const transformX = new Float64Array(1);
const transformY = new Float64Array(1);
const wayland = process.env.GDK_BACKEND === "wayland";
let overflowActive = false,
    lastOverflowGeometry = null,
    lastPopupSeat = "";

function findMenuButton(widget, type) {
    if (!mapped(widget)) return 0;
    if (isA(widget, type)) return widget;
    for (let child = first(widget); child; child = next(child)) {
        const menu = findMenuButton(child, type);
        if (menu) return menu;
    }
    return 0;
}

function sameBounds(a, b) {
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function popupSurfaceBounds(rect) {
    return [rect[0] - transformX[0], rect[1] - transformY[0], rect[2], rect[3]];
}

function observePopupSeat(popup, scroller, viewport, list) {
    const surface = getSurface(popup);
    if (!surface || !surfaceMapped(surface)) return;
    const native = waylandSurface(surface);
    if (!native) return;
    const surfaceId = proxyId(native);
    const row = getRow(list, overflowActive ? 255 : 0);
    const label = row && getLabel(row);
    const name = overflowActive ? "Ветка 255" : "Alpha";
    surfaceTransform(popup, transformX, transformY);
    const rowTarget =
        label &&
        compare(getText(label), name) === 0 &&
        bounds(row, popup, rowBounds)
            ? popupSurfaceBounds(rowBounds)
            : null;
    const scrollbar = overflowActive && getScrollbar(scroller);
    const scrollbarTarget =
        scrollbar &&
        mapped(scrollbar) &&
        bounds(scrollbar, popup, scrollbarBounds)
            ? popupSurfaceBounds(scrollbarBounds)
            : null;
    const data = {
        surfaceId,
        name,
        row: rowTarget,
        scrollbar: scrollbarTarget,
    };
    const fingerprint = JSON.stringify(data);
    if (fingerprint === lastPopupSeat) return;
    lastPopupSeat = fingerprint;
    log("popup-seat", data);
}

function observePopupGeometry() {
    const model = toplevels();
    if (count(model) !== 1) return;
    const root = item(model, 0);
    if (!root) return;
    try {
        const menu = findMenuButton(root, menuType());
        const popup = menu && getPopup(menu);
        if (!popup || !mapped(popup)) {
            if (lastPopupSeat) {
                lastPopupSeat = "";
                log("popup-seat", { surfaceId: 0 });
            }
            return;
        }
        const scroller = getScroller(popup);
        const viewport = scroller && getViewport(scroller);
        if (!viewport || !mapped(viewport)) return;
        const list = getList(viewport);
        if (!list) return;
        if (wayland) observePopupSeat(popup, scroller, viewport, list);
        if (!overflowActive) return;
        const row = getRow(list, 255);
        if (!row || !mapped(row)) return;
        // GTK bounds transforms stop at the popover's native surface.
        // Compare both rectangles in the same popup-local coordinates.
        if (
            !bounds(viewport, popup, viewportBounds) ||
            !bounds(row, popup, rowBounds)
        )
            return;
        if (
            lastOverflowGeometry &&
            sameBounds(
                viewportBounds,
                lastOverflowGeometry.viewport.popup_bounds,
            ) &&
            sameBounds(rowBounds, lastOverflowGeometry.row.popup_bounds)
        )
            return;
        const label = getLabel(row);
        if (!label || compare(getText(label), "Ветка 255") !== 0) return;
        lastOverflowGeometry = {
            viewport: { popup_bounds: Array.from(viewportBounds) },
            row: { popup_bounds: Array.from(rowBounds) },
        };
        log("overflow-geometry", lastOverflowGeometry);
    } finally {
        unref(root);
    }
}

let seq = 0,
    session = 1,
    inspectedSession = 0;
function log(type, detail = {}) {
    console.log(
        JSON.stringify({
            seq: ++seq,
            pid: process.pid,
            session,
            time: performance.now(),
            type,
            ...detail,
        }),
    );
}
const initial = [
    { id: "a", label: "Alpha" },
    { id: "б", label: "Бета" },
    { id: "c", label: "Same" },
    { id: "d", label: "Same" },
];
const dropdown = new Element("dropdown", {
    accessibleName: "Repository",
    items: initial,
    width: 300,
});
const list = new Element("list", {
    accessibleName: "Branch",
    items: initial,
    width: 300,
    height: 180,
});
const entry = new Element("entry", { accessibleName: "Other", width: 300 });
const finish = new Element("button", { text: "Finish selection", width: 200 });
const window = new Window({
    title: "Nona desktop acceptance",
    width: 400,
    height: 390,
});
window
    .setRoot(
        new Element("column", { padding: 12, gap: 12 }, [
            dropdown,
            list,
            entry,
            finish,
        ]),
    )
    .open();
function state(name) {
    log("state", {
        name,
        repository: dropdown.properties.selectedId,
        branch: list.properties.selectedId,
    });
}
for (const [control, name] of [
    [dropdown, "Repository"],
    [list, "Branch"],
    [entry, "Other"],
    [finish, "Finish selection"],
]) {
    for (const type of ["focus", "blur", "keydown", "keyup"])
        control.on(type, (e) => log(type, { name, keyval: e.keyval }));
    if (control === dropdown || control === list)
        control.on("change", (e) => {
            log("change", {
                name,
                selectedId: e.selectedId,
                property: control.properties.selectedId,
            });
            if (control === dropdown) {
                list.update({
                    items: [
                        { id: "a", label: "Alpha" },
                        { id: "б", label: "Бета" },
                    ],
                });
                state("repository-branches");
            }
        });
}
// Window capture stays installed while the popup owns input. This exercises
// replacement at the actual input checkpoint, including pending old events.
let round = 0;
window.addShortcut(114, 4, () => {
    round++;
    const items =
        round % 2
            ? [
                  { id: "б", label: "Бета renamed" },
                  { id: "new", label: "Inserted" },
                  { id: "c", label: "Same" },
                  { id: "a", label: "Alpha" },
              ]
            : initial;
    dropdown.update({ items });
    list.update({ items });
    state("reorder");
});
window.addShortcut(100, 4, () => {
    const items = [{ id: "a", label: "Alpha" }];
    dropdown.update({ items });
    list.update({ items });
    state("remove");
});
window.addShortcut(101, 4, () => {
    dropdown.update({ items: [] });
    list.update({ items: [] });
    state("empty");
});
window.addShortcut(112, 4, () => {
    overflowActive = false;
    round = 0;
    dropdown.update({ items: initial });
    list.update({ items: initial });
    state("populate");
});
window.addShortcut(105, 4, () => state("popup-cancelled"));
window.addShortcut(108, 4, () => {
    state("overflow-start");
    const items = [];
    for (let index = 0; index < 256; index++)
        items.push({ id: "overflow-" + index, label: "Ветка " + index });
    state("overflow-items-built");
    dropdown.update({ items, selectedId: null });
    state("overflow");
    lastOverflowGeometry = null;
    overflowActive = true;
});
window.addShortcut(111, 4, () => {
    window.close();
    session++;
    window.open();
    log("reopen");
});
finish.on("activate", () => {
    window.dispose();
    clearTimeout(watchdog);
    clearInterval(observations);
    log("done");
});
function hasAllocation(control) {
    const content = control.content;
    return (
        content &&
        [
            control.border,
            control.viewport,
            content.root,
            content.rootLocal,
            content.canvas,
            content.canvasWindow,
            content.border,
            content.viewport,
            content.window,
        ].every((bounds) => bounds.width > 0 && bounds.height > 0)
    );
}
// Observe the real surface after mapping/presentation, including after reopen.
// Requested GDK_SCALE/GDK_BACKEND values alone are not acceptance evidence.
const observations = setInterval(() => {
    if (!window.isOpen) return;
    if (wayland || overflowActive) observePopupGeometry();
    if (inspectedSession === session) return;
    const surface = window.inspectSurface();
    if (
        !surface.mapped ||
        surface.width <= 1 ||
        surface.height <= 1 ||
        (surface.backend === "GdkWaylandDisplay" &&
            (!surface.complete || surface.presentationTime <= 0))
    )
        return;
    const repository = window.inspectControl(dropdown);
    const branch = window.inspectControl(list);
    // A mapped surface can precede GTK's allocation of its children.
    if (!hasAllocation(repository) || !hasAllocation(branch)) return;
    log("surface", surface);
    log("control-allocation", {
        slot: surface.slot,
        surface: surface.surface,
        scaleFactor: surface.scaleFactor,
        controls: { repository, branch },
    });
    inspectedSession = session;
}, 150);
// Wayland exercises the maximum-size list twice, with a bounded wait per fill.
const forcedSelection = process.env.NONA_GUI_SELECTION_GC === "1";
const watchdogMs = forcedSelection ? 300000 : 210000;
const watchdog = setTimeout(() => {
    log("deadline");
    clearInterval(observations);
    window.dispose();
}, watchdogMs);
log("ready", {
    lifecycleMode: forcedSelection ? "forced-selection" : "selection",
    lifecycleBudgetMs: watchdogMs,
});
