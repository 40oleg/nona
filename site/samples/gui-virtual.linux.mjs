// Linux x64 + GTK 4.14. No font/image assets are required by these native controls.
import {
    Window,
    Element,
    VirtualList,
    createVirtualLog,
    createVirtualTable,
} from "nona:gui";

const button = (text) =>
    new Element("button", {
        text,
        accessibleName: text,
        width: 110,
        height: 36,
    });
const cards = button("99 cards"),
    logs = button("Logs"),
    sql = button("SQL table"),
    burst = button("Burst 5000"),
    follow = button("Follow/pause"),
    copy = button("Copy selection"),
    quit = button("Quit");
const status = new Element("entry", {
    text: "Ready",
    accessibleName: "Last action",
    width: 780,
    height: 36,
});
const page = new Element("column", { height: 320, width: "fill" });
const root = new Element("column", { gap: 8, padding: 8 }, [
    new Element("row", { gap: 2, height: 36 }, [
        cards,
        logs,
        sql,
        burst,
        follow,
        copy,
        quit,
    ]),
    page,
    status,
]);
let viewMode = "cards",
    view = null,
    nextRecord = 0,
    timer = null;
const window = new Window({
    title: "Nona virtual views",
    width: 800,
    height: 430,
    onEvent(event) {
        if (event.type === "close") finish();
    },
});
function replace(next) {
    if (view) view.dispose();
    view = next;
    page.setChildren([view.root]);
    view.bindNavigation(window);
}
function showCards() {
    viewMode = "cards";
    replace(
        new VirtualList({
            height: 320,
            rowHeight: 48,
            contentWidth: 780,
            items: Array.from({ length: 99 }, (_, id) => ({ id })),
            key: (item) => item.id,
            createRow(item) {
                return new Element(
                    "row",
                    { width: 780 },
                    ["Open", "Stop", "Delete"].map((action) => {
                        const control = new Element("button", {
                            text: action + " card " + item.id,
                            accessibleName: action + " card " + item.id,
                            width: 250,
                            height: 40,
                        });
                        control.on("activate", () =>
                            status.update({
                                text: action + " card " + item.id,
                            }),
                        );
                        return control;
                    }),
                );
            },
        }),
    );
}
function showLog() {
    viewMode = "log";
    nextRecord = 1;
    replace(
        createVirtualLog({
            height: 320,
            rowHeight: 40,
            contentWidth: 1200,
            items: [
                {
                    id: 0,
                    text: "Select part of this record, pause, then append a burst.",
                },
            ],
        }),
    );
}
function showTable() {
    viewMode = "sql";
    replace(
        createVirtualTable({
            height: 320,
            rowHeight: 48,
            key: (item) => item.id,
            columns: [
                { key: "id", label: "ID", width: 100 },
                { key: "name", label: "Name", width: 240 },
                { key: "value", label: "SQL value", width: 1200 },
            ],
            items: Array.from({ length: 99 }, (_, id) => ({
                id,
                name: id % 3 === 0 ? null : "Row " + id,
                value:
                    "Long Unicode 🐈 SQL value " +
                    "wide ".repeat(200) +
                    "\nSecond line " +
                    id,
            })),
        }),
    );
}
function appendBurst() {
    if (!view || typeof view.append !== "function") showLog();
    const records = Array.from({ length: 5000 }, () => {
        const id = nextRecord++;
        return { id, text: "Record " + id + " synthetic log payload 🐈" };
    });
    const start = performance.now();
    view.append(records);
    const elapsedMs = performance.now() - start;
    status.update({ text: "5000 records committed in " + elapsedMs + " ms" });
    console.log(
        JSON.stringify({
            type: "burst",
            records: 5000,
            rowHeight: 40,
            elapsedMs,
            mounted: view.mountedCount,
            viewport: view.root.viewport,
        }),
    );
    return start;
}
function finish() {
    clearInterval(timer);
    window.dispose();
}
cards.on("activate", showCards);
logs.on("activate", showLog);
sql.on("activate", showTable);
burst.on("activate", appendBurst);
follow.on("activate", () => view.setFollow(!view.follow));
copy.on("activate", () => {
    view.copySelection(window);
    status.update({ text: "Selection copied" });
});
quit.on("activate", finish);
window.addShortcut(98, 4, appendBurst);
window.addShortcut(102, 4, () => view.setFollow(!view.follow));
window.addShortcut(114, 4, () => {
    if (viewMode === "sql")
        view.setItems(
            view.items
                .slice()
                .reverse()
                .map((item) => ({ ...item })),
        );
});
window.setRoot(root).open();
showCards();

// Opt-in hosted smoke: real GTK allocation/scene visibility, never a local popup.
// Physical selection/clipboard acceptance uses the interactive controls above.
if (process.env.NONA_GUI_VIRTUAL_ACCEPTANCE === "1") {
    let phase = 0,
        started = performance.now(),
        lastInspectionError = "",
        deadline = started + 30000;
    timer = setInterval(() => {
        if (performance.now() > deadline)
            throw Error(
                "Virtual GUI acceptance timed out: " + lastInspectionError,
            );
        if (!window.inspectSurface().mapped) return;
        if (phase === 0) {
            showLog();
            view.focusItem(0);
            view.setFollow(false).scrollToIndex(0);
            status.focus();
            view.setFollow(true);
            started = appendBurst();
            phase = 1;
            return;
        }
        const last = view._rows.get(5000).element,
            bounds = last.bounds,
            frame = view.root.bounds;
        let control;
        try {
            control = window.inspectControl(last);
        } catch (error) {
            lastInspectionError = String(error);
            return;
        }
        if (
            !control.content ||
            control.content.viewport.width <= 0 ||
            control.content.viewport.height <= 0 ||
            control.content.viewport.y < frame.y - 2 ||
            control.content.viewport.y + control.content.viewport.height >
                frame.y + frame.height + 2 ||
            bounds.y < frame.y ||
            bounds.y + bounds.height > frame.y + frame.height
        )
            return;
        const elapsedMs = performance.now() - started;
        console.log(
            JSON.stringify({
                type: "visible-tail",
                records: 5000,
                elapsedMs,
                mounted: view.mountedCount,
                control,
                bounds,
                frame,
            }),
        );
        if (elapsedMs > 5000)
            throw Error("Last record was not visible within five seconds");
        const retained = view;
        showTable();
        if (retained.items.length || retained.mountedCount)
            throw Error("Old page retained data/views");
        view.focusItem(98, 2);
        view.moveFocus(-1, -1);
        finish();
        if (view.items.length || view.mountedCount)
            throw Error("Closed window retained data/views");
        console.log("virtual acceptance passed");
    }, 20);
}
