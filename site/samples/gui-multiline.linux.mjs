// Build: node dist/cli.js build site/samples/gui-multiline.linux.mjs --target linux-x64 -o work/multiline
import { Window, Element } from "nona:gui";

let seq = 0,
    ticks = 0,
    submissions = 0;
const acceptance = process.env.NONA_GUI_ACCEPTANCE === "1";
let redrawEnabled = !acceptance;
function trace(type, detail = {}) {
    if (acceptance)
        console.log(
            JSON.stringify({
                seq: ++seq,
                type,
                pid: process.pid,
                ticks,
                ...detail,
            }),
        );
}
function button(text, action) {
    const node = new Element("button", {
        text,
        accessibleName: text,
        width: 138,
        height: 32,
    });
    node.on("activate", action);
    return node;
}
function logLines(start, count) {
    let text = "";
    for (let i = start; i < start + count; i++)
        text += "log " + String(i).padStart(3, "0") + ": ready Ж🐈\n";
    return text;
}
// The complete filtered data model is independent of the bounded native view.
const logModel = [];
for (let i = 0; i < 1500; i++)
    logModel.push(
        "log " +
            String(i).padStart(4, "0") +
            ": Привет 🐈 " +
            "Ж".repeat(80) +
            "\n",
    );
const filteredLog = logModel.filter((line) => line.includes("Привет"));
const wholeLog = filteredLog.join("");
const records = {
    Logs: logLines(0, 120),
    SQL: "id\tname\tvalue\n1\tПривет 🐈\tNULL\n2\t東京\t3.14159\n",
    Diff: "--- before.js\n+++ after.js\n@@ -1 +1 @@\n-old('Ж');\n+new('🐈');\n",
    Cells: "NULL\t\t0\t-12.5\ttrue\t2026-12-08\tПривет 🐈\t東京\n",
};
const question = new Element("textview", {
    text: "",
    accessibleName: "Question",
    width: "fill",
    height: 120,
    wrap: true,
});
const output = new Element("textview", {
    text: records.Logs,
    accessibleName: "Output",
    width: "fill",
    height: 180,
    editable: false,
    wrap: true,
});
const entry = new Element("entry", {
    text: "Single line",
    accessibleName: "Single line",
    width: "fill",
    height: 32,
});
const status = new Element("text", {
    text: "Enter: newline; Ctrl+Enter: submit",
    height: 28,
});
const window = new Window({
    title: "Nona desktop acceptance",
    width: 760,
    height: 690,
    onEvent(event) {
        if (event.type === "close") {
            clearInterval(timer);
            clearTimeout(watchdog);
            window.dispose();
        }
    },
});
function inspect(action) {
    trace("selection", {
        action,
        selection: output.getSelection(),
        text: output.properties.text,
    });
}
function show(name) {
    const text = records[name];
    trace("show-start", { name });
    // Keep the current selection and viewport when the requested preview is
    // already showing. The full log is copied separately from the data model.
    if (output.properties.text !== text) output.update({ text });
    trace("show", { name });
}
function batch() {
    trace("batch-start");
    output.appendText(logLines(120, 2));
    trace("batch-first-append");
    output.appendText(logLines(122, 2));
    trace("batch-second-append");
    inspect("batch");
}
function trim() {
    // Remove ten complete old lines; offsets are JavaScript UTF-16 units.
    output.appendText(logLines(124, 2), { trimStart: logLines(0, 10).length });
    output.appendText(logLines(126, 2));
    inspect("trim");
}
function follow() {
    output.appendText("END 🐈\n", { followEnd: true });
    inspect("follow");
}
function capacity() {
    trace("capacity-start");
    const text = "界".repeat(65535);
    output.update({ text });
    let rejected = 0;
    const before = output.properties;
    for (const action of [
        () => output.appendText("x"),
        () => output.appendText("\ud800"),
        () => output.appendText("a\0b"),
        () => output.appendText("", { trimStart: -1 }),
    ]) {
        try {
            action();
        } catch {
            rejected++;
        }
    }
    trace("capacity", {
        rejected,
        unchanged: output.properties === before,
        length: output.properties.text.length,
    });
    question.update({ text });
    trace("capacity-ready");
}
function submit() {
    submissions++;
    trace("submit", { submissions, text: question.properties.text });
    status.update({ text: "Submitted " + submissions + " times" });
}
const url = "https://example.invalid/Ж/🐈?q=東京%20тест";
function clipboardCase(action) {
    trace("clipboard-start", { action });
    let rejected = 0;
    if (action === "whole-log") {
        output.update({ text: filteredLog.slice(0, 40).join("") });
        window.writeClipboardText(wholeLog);
    } else if (action === "empty") window.writeClipboardText("");
    else if (action === "boundary")
        window.writeClipboardText("界".repeat(1048576));
    else if (action === "rejection") {
        for (const value of [
            "界".repeat(1048577),
            "\ud800",
            "\udc00",
            "a\0b",
            42,
        ]) {
            try {
                window.writeClipboardText(value);
            } catch {
                rejected++;
            }
        }
    } else if (action === "closed-writer") {
        // Another open window keeps this process's GTK service loop alive.
        const writer = new Window({ title: "Clipboard writer" }).open();
        writer.writeClipboardText(wholeLog);
        writer.dispose();
    }
    trace("clipboard-case", {
        action,
        rejected,
        lines: filteredLog.length,
        units: wholeLog.length,
        renderedUnits: output.properties.text.length,
    });
}
const finish = button("Finish", () => {
    clearInterval(timer);
    clearTimeout(watchdog);
    window.dispose();
    trace("finished");
});
window.setRoot(
    new Element("column", { padding: 12, gap: 8 }, [
        status,
        question,
        new Element("row", { gap: 6 }, [
            button("Submit", submit),
            button("Copy URL", () => {
                window.writeClipboardText(url);
                trace("clipboard", { text: url });
            }),
            button("Inspect selection", () => inspect("inspect")),
        ]),
        output,
        new Element("row", { gap: 6 }, [
            button("Logs", () => show("Logs")),
            button("SQL", () => show("SQL")),
            button("Diff", () => show("Diff")),
            button("Cells", () => show("Cells")),
        ]),
        new Element("row", { gap: 6 }, [
            button("Batch append", batch),
            button("Trim head", trim),
            button("Follow end", follow),
            button("Capacity", capacity),
        ]),
        new Element("row", { gap: 6 }, [
            button("Copy whole log", () => clipboardCase("whole-log")),
            button("Copy empty", () => clipboardCase("empty")),
            button("Copy boundary", () => clipboardCase("boundary")),
            button("Reject clipboard", () => clipboardCase("rejection")),
            button("Close writer", () => clipboardCase("closed-writer")),
        ]),
        entry,
        finish,
    ]),
);
// Window capture handles focus inside Question and suppresses IM preedit/repeat.
window.addShortcut(65293, 4, submit);
window.addShortcut(98, 4, batch); // Ctrl+B
window.addShortcut(116, 4, trim); // Ctrl+T
window.addShortcut(102, 4, follow); // Ctrl+F
window.addShortcut(105, 4, () => inspect("inspect")); // Ctrl+I
if (acceptance) {
    // Finish the initial live accessibility snapshot before replacing its
    // sibling peers. Subsequent input tests run alongside the real redraws.
    window.addShortcut(103, 4, () => {
        redrawEnabled = true;
        trace("redraw-enabled");
    });
}
for (const [node, name] of [
    [question, "Question"],
    [output, "Output"],
    [entry, "Single line"],
]) {
    for (const type of ["input", "focus", "blur", "keydown", "keyup"])
        node.on(type, (event) =>
            trace(type, {
                name,
                text: event.text,
                keyval: event.keyval,
                modifiers: event.modifiers,
            }),
        );
}
window.open();
const timer = setInterval(() => {
    if (redrawEnabled) {
        ticks++;
        status.update({
            text: "Enter: newline; Ctrl+Enter: submit — tick " + ticks,
        });
    }
    if (acceptance) trace("surface", window.inspectSurface());
}, 500);
const forced = process.env.NONA_GUI_CANONICAL_GC === "linux-x64-forced";
const lifecycleBudgetMs = forced ? 300000 : 80000;
const watchdog = acceptance
    ? setTimeout(() => {
          trace("deadline");
          clearInterval(timer);
          window.dispose();
          process.exitCode = 91;
      }, lifecycleBudgetMs)
    : undefined;
trace("ready", {
    lifecycleMode: forced ? "forced-canonical" : "ordinary",
    lifecycleBudgetMs,
});
