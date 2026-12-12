import { Window, Element } from "nona:gui";
import { observeReadySurface } from "./fixture-surface.mjs";

export function metadataFixture(name) {
    let seq = 0;
    const trace = (type, detail = {}) =>
        console.log(
            JSON.stringify({ seq: ++seq, pid: process.pid, type, ...detail }),
        );
    const first = new Element("button", {
        text: "First",
        width: 160,
        height: 40,
    });
    const second = new Element("button", {
        text: "Second",
        width: 160,
        height: 40,
    });
    const w = new Window({
        title: "Nona metadata " + name,
        width: 560,
        height: 360,
        minWidth: 360,
        minHeight: 240,
        iconName: "applications-system",
        onEvent(event) {
            trace(event.type, { ...event, active: w.isActive });
            if (event.type === "close") {
                w.dispose();
                clearTimeout(deadline);
                trace("done");
            }
        },
    });
    first.on("focus", () => trace("focus", { control: "First" }));
    second.on("focus", () => trace("focus", { control: "Second" }));
    second.on("activate", () => {
        w.setTitle("Nona metadata changed")
            .setIconName("document-open")
            .setMinimumSize(420, 280);
        w.resize(1, 1);
        trace("metadata", {
            title: w.title,
            iconName: w.iconName,
            minWidth: w.minWidth,
            minHeight: w.minHeight,
        });
    });
    w.setRoot(
        new Element(
            "column",
            { width: "fill", height: "fill", padding: 16, gap: 12 },
            [first, second],
        ),
    ).open();
    const deadline = setTimeout(() => {
        w.dispose();
        process.exitCode = 1;
        trace("deadline");
    }, 60000);
    observeReadySurface(w, (surface) =>
        trace("ready", { fixture: name, surface }),
    );
}
