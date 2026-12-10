// Build: node dist/cli.js build site/samples/gui-text.linux.mjs --target linux-x64 -o work/gui-text
import { Window, Element, measureText } from "nona:gui";

const font = { fontFamily: "sans", fontSize: 18, lineHeight: 26 };
const caption = "Рабочая папка / supplementary 🦊";
const metrics = measureText(caption, font);
const label = new Element("text", {
    ...font,
    text: caption,
    width: Math.ceil(metrics.logical.width),
    color: "#253347",
});
const value = new Element("text", {
    ...font,
    text: "/home/user/projects/Очень длинное имя проекта/measurements — é 🦊",
    width: "fill",
    wrap: "word-char",
    color: "#253347",
});
const highlighted = new Element("text", {
    ...font,
    text: "Привет, мир! Hello 🦊",
    width: "fill",
    textAlign: "center",
    spans: [
        { start: 0, end: 6, color: "#176b50" },
        { start: 13, end: 21, color: "#b03c65cc" },
    ],
});
const window = new Window({
    title: "Measured multilingual text",
    width: Math.max(480, Math.ceil(metrics.logical.width) + 40),
    height: 260,
    onEvent(event) {
        if (event.type === "close") window.dispose();
    },
});
window
    .setRoot(
        new Element(
            "column",
            {
                width: "fill",
                height: "fill",
                padding: 20,
                gap: 12,
                background: "#ffffff",
            },
            [label, value, highlighted],
        ),
    )
    .open();
