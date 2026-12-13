// Build beside gui-assets/ as described in docs/gui-elements.md.
import { Window, Element } from "nona:gui";

const trace = (type, detail = {}) =>
    console.log(JSON.stringify({ type, pid: process.pid, ...detail }));
const label = (text, props = {}) =>
    new Element("text", {
        text,
        font: "gui-assets/Abel-Regular.ttf",
        fontFamily: "Abel",
        fontSize: 18,
        lineHeight: 24,
        color: "#182030",
        ...props,
    });
const button = (text) =>
    new Element("button", {
        text,
        accessibleName: text,
        width: 120,
        height: 36,
    });
const append = button("Append to end"),
    appendNative = button("Append native text"),
    shrink = button("Shrink log"),
    reset = button("Reset scroll"),
    quit = button("Quit scroll");
const input = new Element("entry", {
    text: "Edit me",
    accessibleName: "Scroll focus entry",
    width: 170,
    height: 36,
});
const nativeLog = new Element("textview", {
    text: "Native log",
    editable: false,
    accessibleName: "Native scroll sample log",
    width: 240,
    height: 36,
});
const nativeActions = new Element(
    "column",
    { width: 120, height: 36, scroll: true },
    [appendNative, label("", { height: 64 })],
);
const tableText = label(
    Array.from(
        { length: 20 },
        (_, i) =>
            `Service ${i}                    Status: running                    Worker ${i}                    Output at the far right`,
    ).join("\n"),
    { width: 1200, height: 480 },
);
const table = new Element(
    "column",
    { width: "fill", height: 160, scroll: true, background: "#eef4ff" },
    [tableText],
);
let lines = Array.from({ length: 32 }, (_, i) => "Log line " + i);
const logText = label(lines.join("\n"), { width: 900 });
const log = new Element(
    "column",
    { width: "fill", height: 140, scroll: true, background: "#f1fff4" },
    [logText],
);
const root = new Element("column", { padding: 16, gap: 12, width: "fill" }, [
    new Element("row", { gap: 8, height: 36 }, [append, shrink, reset, quit]),
    new Element("row", { gap: 8, height: 36 }, [
        input,
        nativeLog,
        nativeActions,
    ]),
    table,
    log,
]);
let mapped = false,
    interval,
    watchdog;
const watchdogMs =
    process.env.NONA_GUI_SCROLL_WATCHDOG_MS === "160000" ? 160000 : 80000;
const window = new Window({
    title: "Nona desktop acceptance",
    width: 660,
    height: 460,
    onEvent(event) {
        if (event.type === "close") finish();
    },
});
for (const [name, element] of [
    ["table", table],
    ["log", log],
    ["nativeActions", nativeActions],
])
    element.on("viewportchange", (event) =>
        trace("viewport", { name, viewport: event.viewport }),
    );
append.on("activate", () => {
    for (let i = 0; i < 8; i++) lines.push("Appended line " + lines.length);
    logText.update({ text: lines.join("\n") });
    log.scrollToEnd();
    trace("appended", { lines: lines.length, viewport: log.viewport });
});
appendNative.on("activate", () => {
    nativeLog.appendText("\nNative log entry");
    trace("native-appended");
});
shrink.on("activate", () => {
    trace("shrink-start");
    lines = ["Short log"];
    logText.update({ text: lines.join("\n") });
    trace("shrunk", { viewport: log.viewport });
});
reset.on("activate", () => {
    table.scrollTo(0, 0);
    log.scrollTo(0, 0);
    nativeActions.scrollTo(0, 0);
    trace("reset", {
        table: table.viewport,
        log: log.viewport,
        nativeActions: nativeActions.viewport,
    });
});
function finish() {
    clearInterval(interval);
    clearTimeout(watchdog);
    window.dispose();
}
quit.on("activate", finish);
window.setRoot(root).open();
interval = setInterval(() => {
    const surface = window.inspectSurface();
    if (!mapped && surface.mapped) {
        const native = window.inspectControl(reset);
        if (!native.content) return;
        const appendControl = window.inspectControl(appendNative);
        mapped = true;
        trace("ready", {
            surface,
            watchdogMs,
            table: table.bounds,
            log: log.bounds,
            nativeActions: nativeActions.bounds,
            appendControl: {
                border: appendControl.border,
                viewport: appendControl.viewport,
            },
            tableViewport: table.viewport,
            logViewport: log.viewport,
            nativeActionsViewport: nativeActions.viewport,
            canvas: native.content.canvasWindow,
        });
    }
}, 100);
watchdog = setTimeout(() => {
    trace("timeout");
    finish();
}, watchdogMs);
