import { Window, Element } from "nona:gui";

const launch = new Element("button", {
    text: "Launch",
    src: "gui-assets/pixels.png",
    accessibleName: "Launch application",
    width: 220,
});
const status = new Element("text", {
    text: "Ready",
    role: "status",
    accessibleName: "Launch status",
    height: 28,
});
const window = new Window({
    title: "Image and label button",
    width: 300,
    height: 140,
    onEvent(event) {
        if (event.type === "close") window.dispose();
    },
});
launch.on("activate", () => status.update({ text: "Launched" }));
window
    .setRoot(new Element("column", { padding: 12, gap: 8 }, [launch, status]))
    .open();
