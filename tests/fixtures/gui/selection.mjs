// Physical-input fixture: shortcuts request replacement; no test action calls
// selection listeners or supplies a synthetic semantic selection event.
import { Window, Element } from "nona:gui";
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
    round = 0;
    dropdown.update({ items: initial });
    list.update({ items: initial });
    state("populate");
});
window.addShortcut(105, 4, () => state("popup-cancelled"));
window.addShortcut(108, 4, () => {
    const items = [];
    for (let index = 0; index < 256; index++)
        items.push({ id: "overflow-" + index, label: "Ветка " + index });
    dropdown.update({ items, selectedId: null });
    state("overflow");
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
    if (!window.isOpen || inspectedSession === session) return;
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
const watchdog = setTimeout(() => {
    log("deadline");
    clearInterval(observations);
    window.dispose();
}, 120000);
log("ready");
