import { Window, Element } from "nona:gui";
import { observeReadySurface } from "./fixture-surface.mjs";
import { readFile } from "node:fs/promises";

const scenario = process.argv[1] || "enter";
let seq = 0,
    actions = 0,
    attempts = 0,
    background = 0,
    pending = false;
const trace = (type, detail = {}) =>
    console.log(
        JSON.stringify({ seq: ++seq, pid: process.pid, type, ...detail }),
    );
const invoker = new Element("button", {
    text: "Confirm",
    width: 180,
    height: 40,
});
const other = new Element("button", {
    text: "Background",
    width: 180,
    height: 40,
});
const root = new Element("column", { padding: 16, gap: 16 }, [invoker, other]);
const window = new Window({
    title: "Nona confirmation",
    width: 480,
    height: 300,
    onEvent(event) {
        if (event.type === "close") {
            trace("owner-close");
            if (!pending) finish();
        }
    },
});
const finish = () => {
    window.dispose();
    clearTimeout(deadline);
    trace("done", { actions, attempts, background });
};
other.on("activate", () => trace("background", { background: ++background }));
window.addShortcut(100, 4, () =>
    trace("background", { background: ++background }),
);
invoker.on("activate", async () => {
    attempts++;
    trace("invoked", { attempts });
    if (pending) return;
    pending = true;
    const result = window.confirm({
        message: "Delete synthetic item?",
        detail: "Cancel is the safe default.",
    });
    // These execute while GTK owns modality. No nested dialog/main loop is used.
    setTimeout(async () => {
        const bytes = await readFile("/proc/self/status");
        await Promise.resolve();
        trace("progress", { timer: true, promise: true, io: bytes.length > 0 });
        if (scenario === "detached" || scenario === "reattached") {
            root.setChildren([other]);
            if (scenario === "reattached") root.setChildren([invoker, other]);
            trace("invoker-changed", { scenario });
        }
        if (scenario === "disposed") {
            invoker.dispose();
            trace("invoker-changed", { scenario });
        }
        if (scenario === "disabled") {
            invoker.update({ enabled: false });
            trace("invoker-changed", { scenario });
        }
        if (scenario === "owner-dispose") {
            trace("owner-dispose");
            window.dispose();
        }
    }, 100);
    const answer = await result;
    pending = false;
    if (answer === "accept") {
        actions++;
        trace("destructive", { actions });
    }
    trace("result", { result: answer, actions, attempts, background });
    if (scenario === "owner-close" || scenario === "owner-dispose") finish();
});
window.setRoot(root).open();
if (scenario === "owner-close") {
    // The driver sends EOF only after observing and exercising the native alert.
    // GTK suppresses compositor delete events for an owner with a modal grab.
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
}, 60000);
observeReadySurface(window, (surface) => trace("ready", { scenario, surface }));
