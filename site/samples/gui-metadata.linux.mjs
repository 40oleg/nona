import { Window, Element } from "nona:gui";

const status = new Element("text", {
    text: "Return to this window to refresh activity.",
    height: 40,
});
const next = new Element("button", {
    text: "Change page title",
    width: 220,
    height: 40,
});
const close = new Element("button", { text: "Close", width: 120, height: 40 });
let page = 1;
const window = new Window({
    title: "Metadata — page 1",
    width: 560,
    height: 300,
    minWidth: 400,
    minHeight: 240,
    iconName: "applications-system",
    onEvent(event) {
        if (event.type === "activation")
            status.update({
                text: event.active
                    ? "Window active: access refreshed."
                    : "Window inactive.",
            });
        if (event.type === "close") window.dispose();
    },
});
next.on("activate", () => {
    page++;
    window
        .setTitle("Metadata — page " + page)
        .setIconName("document-open")
        .setMinimumSize(420, 240);
});
close.on("activate", () => window.dispose());
window
    .setRoot(
        new Element(
            "column",
            { width: "fill", height: "fill", padding: 16, gap: 12 },
            [status, next, close],
        ),
    )
    .open();
