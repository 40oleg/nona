import { Window, Element } from "nona:gui";

const status = new Element("text", {
    text: "Choose a local model file",
    width: 480,
    height: 60,
});
const choose = new Element("button", { text: "Choose model", width: 180 });
const window = new Window({
    title: "Nona model selection",
    minWidth: 480,
    minHeight: 180,
    onEvent(event) {
        if (event.type === "close") window.dispose();
    },
});
choose.on("activate", async () => {
    try {
        const path = await window.chooseFile({
            title: "Select model",
            filters: [
                { name: "GGUF models", patterns: ["*.gguf"] },
                { name: "ONNX models", patterns: ["*.onnx"] },
            ],
        });
        // Filters guide selection. Validate a model's contents before loading it.
        if (window.isOpen)
            status.update({
                text: path === null ? "Selection cancelled" : path,
            });
    } catch (error) {
        if (window.isOpen) status.update({ text: error.message });
    }
});
window
    .setRoot(new Element("column", { padding: 16, gap: 12 }, [choose, status]))
    .open();
