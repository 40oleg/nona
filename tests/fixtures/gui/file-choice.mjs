import { Window, Element } from "nona:gui";
import { observeReadySurface } from "./fixture-surface.mjs";
import { readFile } from "node:fs/promises";

const scenario = process.argv[1] || "matching";
const initialFolder = process.argv[2];
let seq = 0,
    request = 0,
    pending = false;
const trace = (type, detail = {}) =>
    console.log(
        JSON.stringify({ seq: ++seq, pid: process.pid, type, ...detail }),
    );
const invoker = new Element("button", {
    text: "Choose file",
    width: 180,
    height: 40,
});
const background = new Element("button", {
    text: "Background",
    width: 180,
    height: 40,
});
const root = new Element("column", { padding: 16, gap: 16 }, [
    invoker,
    background,
]);
const window = new Window({
    title: "Nona file choice",
    width: 480,
    height: 300,
    onEvent(event) {
        if (event.type === "close") {
            trace("owner-close");
            if (!pending) finish();
        }
    },
});
function finish() {
    window.dispose();
    clearTimeout(deadline);
    trace("done");
}
background.on("activate", () => trace("background"));
window.addShortcut(100, 4, () => trace("background"));
async function select() {
    if (pending) {
        trace("repeated");
        return;
    }
    pending = true;
    const id = ++request;
    const selection = window.chooseFile({
        title: "Nona media or model",
        initialFolder,
        filters: [
            { name: "Images", patterns: ["*.png"] },
            { name: "Models", patterns: ["*.gguf"] },
            { name: "Text MIME", mimeTypes: ["text/plain"] },
        ],
    });
    trace("invoked", { request: id });
    setTimeout(async () => {
        const bytes = await readFile("/proc/self/status");
        await Promise.resolve();
        trace("progress", {
            request: id,
            timer: true,
            promise: true,
            io: bytes.length > 0,
        });
        if (scenario === "detached") {
            root.setChildren([background]);
            trace("invoker-detached");
        }
        if (scenario === "owner-dispose") {
            trace("owner-dispose");
            window.dispose();
        }
        if (scenario === "cancel-request") {
            trace("cancel-request");
            window.cancelFile();
        }
        if (scenario === "reopen" && id === 1) {
            window.close();
            window.open();
            invoker.focus();
            trace("reopened", { surface: window.inspectSurface() });
        }
    }, 250);
    try {
        const path = await selection;
        trace("result", { request: id, path });
    } catch (error) {
        trace("error", { request: id, message: error.message });
        process.exitCode = 1;
        finish();
        return;
    }
    pending = false;
    if (scenario === "reopen" && id === 1) {
        select();
        return;
    }
    if (scenario === "owner-close" || scenario === "owner-dispose") finish();
}
invoker.on("activate", select);
window.setRoot(root).open();
if (scenario === "owner-close") {
    // EOF is a lifecycle signal after the driver observes the native chooser;
    // compositor delete events can be suppressed while GTK owns the modal grab.
    process.stdin.once("end", () => {
        window.close();
        trace("owner-close", { source: "application" });
    });
    process.stdin.resume();
}
const deadline = setTimeout(() => {
    trace("deadline");
    window.dispose();
    process.exitCode = 1;
}, 45000);
observeReadySurface(window, (surface) => trace("ready", { scenario, surface }));
