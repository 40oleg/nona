import { Window, Element } from "nona:gui";

const status = new Element("text", { text: "Synthetic items: 1", height: 40 });
const remove = new Element("button", {
    text: "Delete synthetic item",
    width: 240,
});
const window = new Window({
    title: "Safe confirmation",
    width: 480,
    height: 240,
    onEvent(event) {
        if (event.type === "close") window.dispose();
    },
});
let pending = false,
    items = 1;
remove.on("activate", async () => {
    if (pending || items === 0) return;
    pending = true;
    try {
        const result = await window.confirm({
            message: "Delete the synthetic item?",
            detail: "Enter and Escape cancel. Choose Accept to delete it.",
        });
        if (result === "accept") {
            items--;
            status.update({ text: "Synthetic items: " + items });
        }
    } finally {
        pending = false;
    }
});
window
    .setRoot(new Element("column", { padding: 20, gap: 12 }, [status, remove]))
    .open();
