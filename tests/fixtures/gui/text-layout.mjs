// Hosted mapped-surface evidence, separate from offscreen glyph edge tests.
import { Window, Element, measureText } from "nona:gui";
const font = { fontFamily: "sans", fontSize: 16, lineHeight: 24 };
const text =
    "Привет 🦊 — proportional Wi iii é. A wrapped multilingual value with a trailing line.\n";
const label = new Element("text", {
    ...font,
    text,
    width: "fill",
    wrap: "word-char",
    textAlign: "center",
    spans: [{ start: 0, end: 6, color: "#b0206080" }],
});
let previousFrame = -1,
    previousPresentation = 0,
    phase = 0,
    emitted = -1;
const window = new Window({
    title: "Nona text geometry",
    width: 420,
    height: 300,
});
window
    .setRoot(
        new Element(
            "column",
            {
                padding: 12,
                width: "fill",
                height: "fill",
                background: "#ffffff",
            },
            [label],
        ),
    )
    .open();
const watchdog = setTimeout(() => {
    throw new Error("text geometry watchdog");
}, 60000);
const timer = setInterval(() => {
    const surface = window.inspectSurface();
    const target = phase === 0 ? 396 : 236;
    if (
        emitted === phase ||
        !surface.mapped ||
        surface.width < (phase === 0 ? 420 : 260) ||
        label.bounds.width !== target ||
        (surface.backend === "GdkWaylandDisplay" &&
            (!surface.complete ||
                surface.frame <= previousFrame ||
                surface.presentationTime <= previousPresentation))
    )
        return;
    emitted = phase;
    previousFrame = surface.frame;
    previousPresentation = surface.presentationTime;
    console.log(
        JSON.stringify({
            phase,
            pid: process.pid,
            surface,
            bounds: label.bounds,
            measured: measureText(text, {
                ...font,
                width: target,
                wrap: "word-char",
                textAlign: "center",
                spans: label.properties.spans,
            }),
        }),
    );
}, 150);
process.stdin.on("data", (chunk) => {
    const request = chunk.toString();
    if (request.includes("resize") && phase === 0) {
        phase = 1;
        window.resize(260, 300);
    }
    if (request.includes("dispose")) {
        clearInterval(timer);
        clearTimeout(watchdog);
        window.dispose();
        process.stdin.pause();
    }
});
