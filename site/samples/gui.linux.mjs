// Build and asset-copy commands: docs/gui.md#acceptance-application.
import { Window, Element } from "nona:gui";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

let sequence = 0,
    ticks = 0,
    jobs = 0,
    lines = 0,
    actions = 0;
let screen = "services",
    disposed = false,
    late = 0,
    session = 1;
let folderCount = 0,
    scrolling = 0,
    exiting = false;
function trace(type, detail = {}) {
    console.log(
        JSON.stringify({
            seq: ++sequence,
            type,
            time: performance.now(),
            pid: process.pid,
            session,
            ticks,
            jobs,
            lines,
            ...detail,
        }),
    );
}
const text = (value, height = 28) =>
    new Element("text", {
        text: value,
        height,
        color: "#203047",
        fontFamily: "Abel",
        font: "gui-assets/Abel-Regular.ttf",
        fontSize: 20,
        lineHeight: 26,
    });
const button = (caption, width = 150) =>
    new Element("button", {
        text: caption,
        accessibleName: caption,
        width,
        height: 36,
    });
const status = text("Actions: 0");
const input = new Element("entry", {
    text: "gateway",
    accessibleName: "Service name",
    width: 260,
    height: 36,
});
const run = button("Run service");
const settings = button("Settings");
const services = button("Services");
const choose = button("Choose folder");
const scroll = button("Scroll log");
const finish = button("Finish demo");
const enabled = new Element("toggle", {
    text: "Start automatically",
    accessibleName: "Start automatically",
    width: 280,
    height: 36,
    checked: false,
});
const folderLabel = text("Workspace: none", 56);
const logText = text("Waiting for child stdout", 780);
const log = new Element(
    "column",
    {
        height: 160,
        width: "fill",
        scroll: true,
        clip: true,
        padding: 8,
        background: "#edf3fa",
        radius: 8,
    },
    [logText],
);
const art = new Element("drawing", {
    height: 64,
    width: "fill",
    commands: [
        {
            op: "fillRect",
            x: 8,
            y: 8,
            width: 180,
            height: 32,
            radius: 6,
            color: "#2367bd",
        },
        { op: "circle", x: 220, y: 24, radius: 16, color: "#e68c32" },
        {
            op: "line",
            x1: 8,
            y1: 52,
            x2: 280,
            y2: 52,
            lineWidth: 2,
            color: "#203047",
        },
    ],
});
const servicePage = new Element("column", { gap: 6, width: "fill" }, [
    text("Services: gateway / scheduler / backup"),
    new Element("row", { gap: 8, height: 36 }, [input, run]),
    log,
    scroll,
    art,
]);
const settingsPage = new Element("column", { gap: 10, width: "fill" }, [
    text("Settings · Ctrl+S changes page · Ctrl+L scrolls the log"),
    enabled,
    choose,
    folderLabel,
]);
const page = new Element("column", { width: "fill", height: "fill" }, [
    servicePage,
]);
const root = new Element(
    "column",
    {
        padding: 16,
        gap: 8,
        align: "stretch",
        background: "#ffffff",
    },
    [
        new Element("row", { gap: 12, height: 48 }, [
            new Element("image", {
                src: "gui-assets/pixels.png",
                width: 40,
                height: 40,
                imageFit: "contain",
            }),
            text("Nona native service console", 40),
        ]),
        new Element("row", { gap: 8, height: 36 }, [
            services,
            settings,
            finish,
        ]),
        status,
        page,
    ],
);
function guard(element, type, listener) {
    element.on(type, (event) => {
        if (disposed || element.disposed) {
            late++;
            trace("late-control", { id: element.id });
            return;
        }
        trace(type, {
            name: element.properties.accessibleName || element.properties.text,
            keyval: event.keyval,
            text: event.text,
            checked: event.checked,
        });
        listener(event);
    });
}
function navigate(next) {
    screen = next;
    page.setChildren([next === "services" ? servicePage : settingsPage]);
    trace("screen", { screen });
}
function activate() {
    actions++;
    status.update({
        text: "Actions: " + actions + " · " + input.properties.text,
    });
    trace("state", { actions, text: status.properties.text });
}
function scrollLog() {
    scrolling = scrolling ? 0 : 104;
    log.update({ scrollY: scrolling });
    trace("scroll", { offset: scrolling, bounds: log.bounds });
}
function traceSurface(surface) {
    trace("surface", {
        ...surface,
        bounds: {
            input: input.bounds,
            run: run.bounds,
            drawing: art.bounds,
            log: log.bounds,
        },
    });
}
let notifiedScale;
const window = new Window({
    title: "Nona desktop acceptance",
    width: 760,
    height: 650,
    onEvent(event) {
        let surface;
        if (event.type === "scale") {
            // Sample the real surface at notification delivery. Periodic
            // sampling can run after the frame clock has stopped advancing.
            if (
                notifiedScale !== undefined &&
                notifiedScale !== event.scaleFactor
            )
                surface = window.inspectSurface();
            notifiedScale = event.scaleFactor;
        }
        trace(event.type, event);
        if (surface) traceSurface(surface);
        if (event.type === "close") {
            notifiedScale = undefined;
            // The old session is already detached; retained controls reopen safely.
            session++;
            setTimeout(() => {
                window.open();
                trace("reopen");
            }, 100);
        }
    },
});
guard(run, "activate", activate);
guard(run, "pointerdown", () => {});
guard(run, "pointerup", () => {});
guard(input, "input", () => {});
for (const element of [input, run, settings, services, enabled]) {
    guard(element, "focus", () => {});
    guard(element, "keydown", () => {});
}
guard(settings, "activate", () => navigate("settings"));
guard(services, "activate", () => navigate("services"));
guard(scroll, "activate", scrollLog);
guard(enabled, "change", (event) => {
    status.update({ text: "Autostart: " + event.checked });
    trace("toggle-state", {
        checked: event.checked,
        text: status.properties.text,
    });
});
guard(choose, "activate", () => {
    const request = ++folderCount;
    trace("chooser-open", { request });
    const before = { ticks, jobs, lines };
    setTimeout(
        () =>
            trace("chooser-progress", {
                request,
                progress:
                    ticks > before.ticks &&
                    jobs > before.jobs &&
                    lines > before.lines,
            }),
        250,
    );
    window
        .chooseFolder({
            title: "Nona workspace",
            initialFolder: process.env.NONA_GUI_FOLDER || "/tmp",
        })
        .then((folder) => {
            if (!disposed)
                folderLabel.update({
                    text: "Workspace: " + (folder || "cancelled"),
                });
            trace("chooser-result", { request, folder });
            const after = { ticks, jobs, lines };
            setTimeout(
                () =>
                    trace("chooser-after", {
                        request,
                        progress:
                            ticks > after.ticks &&
                            jobs > after.jobs &&
                            lines > after.lines,
                    }),
                250,
            );
        });
    if (request === 4 && process.env.NONA_GUI_ACCEPTANCE === "1")
        setTimeout(finishDemo, 500);
});
window.addShortcut(115, 4, () => {
    trace("shortcut");
    navigate(screen === "services" ? "settings" : "services");
});
window.addShortcut(108, 4, () => {
    trace("scroll-shortcut");
    scrollLog();
});
window.addShortcut(114, 4, () => window.resize(820, 700));
function finishDemo() {
    if (exiting) return;
    exiting = true;
    trace("dispose-pending");
    window.dispose();
    disposed = true;
    const before = { ticks, jobs, lines };
    setTimeout(() => {
        trace("drain", {
            progress:
                ticks > before.ticks &&
                jobs > before.jobs &&
                lines > before.lines,
            late,
            rootDisposed: root.disposed,
            inputDisposed: input.disposed,
        });
        clearInterval(timer);
        clearInterval(observations);
        clearTimeout(deadline);
        const lifecycleDisarmedAtMs = performance.now();
        trace("watchdog-disarmed", { lifecycleDisarmedAtMs });
        child.kill();
        Promise.resolve().then(() => trace("normal-exit"));
    }, 400);
}
guard(finish, "activate", finishDemo);
// Finish synchronous GUI setup before adding child streams to the live GC
// graph and before starting progress/lifecycle clocks. Native events are queued
// until module initialization returns to the JavaScript event loop.
window.setRoot(root).open();
// A real child owns its stdout pipe; there are no simulated I/O callbacks.
// Python is a demo dependency only, not part of the GUI runtime.
// The owner stops it after the disposal drain; record count is not a lifetime.
// Passing the owner PID also covers parent loss before Python starts running.
const child = spawn("/usr/bin/python3", [
    "-u",
    "-c",
    `import os, sys, time
owner = int(sys.argv[1])
i = 0
try:
 while os.getppid() == owner:
  print('service stdout %d' % i, flush=True)
  i += 1
  time.sleep(0.1)
except BrokenPipeError:
 os._exit(0)
`,
    String(process.pid),
]);
const logDecoder = new StringDecoder("utf8");
// Only the isolated fault-injection run keeps the painted log stable while
// comparing native allocations. The child and its stdout stay live.
const allocationProbe =
    process.env.NONA_GUI_ACCEPTANCE === "1" &&
    process.env.NONA_GUI_ALLOCATION_PROBE === "1";
let logs = [],
    pendingLog = "";
function appendLog(value, final = false) {
    value = pendingLog + value;
    let retained, completed, finalLine;
    if (value.length <= 4096) {
        // The total length proves the limit for every line, including history
        // we discard and the partial tail. One bounded builtin split replaces
        // managed searches/validation for each ordinary child record.
        retained = value.split("\n");
        pendingLog = retained.pop();
        finalLine = final && pendingLog.length > 0;
        if (finalLine) {
            retained.push(pendingLog);
            pendingLog = "";
        }
        completed = retained.length;
        if (completed > 28) retained = retained.slice(-28);
    } else {
        let start = 0;
        completed = 0;
        // Large chunks validate even discarded history, but construct strings
        // only for the retained tail. The pipe read is bounded to 65536 bytes.
        while (start < value.length) {
            const end = value.indexOf("\n", start),
                stop = end < 0 ? value.length : end;
            if (stop - start > 4096)
                throw new RangeError(
                    "Child stdout line exceeds 4096 characters",
                );
            if (end < 0) break;
            completed++;
            start = end + 1;
        }
        pendingLog = value.slice(start);
        finalLine = final && pendingLog.length > 0;
        if (finalLine) {
            completed++;
            start = value.length + 1;
            pendingLog = "";
        }
        if (!completed) return;
        let tail = -1;
        if (completed > 28) {
            tail = start - 1;
            for (let i = 0; i < 28; i++)
                tail = value.lastIndexOf("\n", tail - 1);
        }
        retained = value.slice(tail + 1, start - 1).split("\n");
    }
    if (!completed) return;
    // A final unterminated line keeps its trailing CR; only CRLF removes it.
    if (value.includes("\r"))
        for (let i = 0; i < retained.length; i++)
            if (
                !(finalLine && i === retained.length - 1) &&
                retained[i].endsWith("\r")
            )
                retained[i] = retained[i].slice(0, -1);
    logs =
        completed >= 28
            ? retained
            : logs
                  .slice(Math.max(0, logs.length + completed - 28))
                  .concat(retained);
    lines += completed;
    if (!disposed && !allocationProbe)
        logText.update({ text: logs.join("\n") });
}
child.stdout.on("data", (chunk) => {
    appendLog(logDecoder.write(chunk));
    trace("stdout", { disposed });
});
child.stdout.on("end", () => appendLog(logDecoder.end(), true));
child.on("error", (error) => {
    trace("child-error", { message: error.message });
    process.exitCode = 1;
    finishDemo();
});
child.on("close", () => trace("child-reaped"));
const timer = setInterval(() => {
    ticks++;
    trace("timer", { disposed });
    Promise.resolve().then(() => {
        jobs++;
        trace("promise", { disposed });
    });
}, 100);
let inspectedControls = false;
const observations = setInterval(() => {
    if (window.isOpen) {
        const surface = window.inspectSurface();
        traceSurface(surface);
        if (!inspectedControls && surface.mapped) {
            trace("control-allocation", {
                slot: surface.slot,
                surface: surface.surface,
                scaleFactor: surface.scaleFactor,
                controls: {
                    input: window.inspectControl(input),
                    run: window.inspectControl(run),
                },
            });
            inspectedControls = true;
        }
    }
}, 150);
// The driver clears inherited mode tokens and verifies compiler/image metadata
// before selecting forced canonical acceptance. Public/ordinary builds use 80 s.
let lifecycleMode = "ordinary";
if (process.env.NONA_GUI_ACCEPTANCE === "1") {
    if (process.env.NONA_GUI_LIFECYCLE_DIAGNOSTIC === "x11-1-forced")
        lifecycleMode = "lifecycle-diagnostic";
    else if (process.env.NONA_GUI_SERVICE_LIFETIME === "instrumented")
        lifecycleMode = "service-diagnostic";
    else if (process.env.NONA_GUI_CANONICAL_GC === "linux-x64-forced")
        lifecycleMode = "forced-canonical";
}
const lifecycleBudgetMs =
    lifecycleMode === "lifecycle-diagnostic" ||
    lifecycleMode === "service-diagnostic"
        ? 240000
        : lifecycleMode === "forced-canonical"
          ? 180000
          : 80000;
const lifecycleArmedAtMs = performance.now();
const deadline = setTimeout(() => {
    trace("deadline");
    process.exitCode = 91;
    finishDemo();
}, lifecycleBudgetMs);
trace("ready", {
    child: child.pid,
    allocationProbe,
    lifecycleMode,
    lifecycleBudgetMs,
    lifecycleArmedAtMs,
});
