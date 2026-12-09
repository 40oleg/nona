// Run only on an isolated test desktop. The driver owns this process.
import { Window, Element } from "nona:gui";
const edit = new Element("entry", {
    text: "Edit",
    accessibleName: "Name",
    width: 220,
});
const button = new Element("button", {
    text: "Launch",
    src: "pixels.png",
    accessibleName: "Launch application",
    width: 220,
});
const disabled = new Element("button", {
    text: "Unavailable",
    src: "pixels.png",
    enabled: false,
    width: 220,
});
const toggle = new Element("toggle", { text: "Enabled", width: 220 });
const finish = new Element("button", { text: "Finish", width: 220 });
const root = new Element(
    "column",
    { padding: 12, gap: 8, pointerEvents: true },
    [edit, button, disabled, toggle, finish],
);
const window = new Window({
    title: "Nona composite probe",
    width: 300,
    height: 260,
    onEvent(event) {
        if (event.type === "close") {
            clearTimeout(deadline);
            window.dispose();
        }
    },
});
let count = 0;
const deadline = setTimeout(() => {
    console.log("timeout");
    window.dispose();
}, 120000);
for (const [control, name] of [
    [edit, "edit"],
    [button, "button"],
    [disabled, "disabled"],
    [toggle, "toggle"],
])
    control.on("focus", () => console.log("focus", name));
button.on("activate", () => {
    count++;
    if (count === 1) button.update({ text: "Opened" });
    if (count === 2)
        button.update({ src: null, accessibleName: "Open application" });
    if (count === 3) button.update({ src: "pixels.png" });
    if (count === 4) {
        try {
            button.update({ text: "Failed", src: "missing.png" });
        } catch {
            console.log(
                "rollback",
                button.properties.text,
                button.properties.accessibleName,
            );
        }
    }
    console.log("activated", count);
});
disabled.on("activate", () => console.log("disabled activation"));
root.on("pointerdown", () => console.log("ancestor pointer"));
finish.on("activate", () => {
    clearTimeout(deadline);
    console.log("finished", count);
    window.dispose();
});
window.setRoot(root).open();
console.log("ready");
