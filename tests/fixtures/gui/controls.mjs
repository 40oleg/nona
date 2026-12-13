// Stage 3 input/chooser probe. The complete application belongs to stage 4.
import { Window, Element } from "nona:gui";
import { spawn } from "node:child_process";

const started = performance.now();
function stage(name, detail = null) {
    log(
        "stage",
        JSON.stringify({
            name,
            unix_ms: Date.now(),
            elapsed_ms: performance.now() - started,
            detail,
        }),
    );
}
stage("construct-start");
let ticks = 0,
    jobs = 0,
    lines = 0,
    selections = 0,
    parentDisposed = false,
    lateEvents = 0,
    finished = false;
const entry = new Element("entry", {
    text: "initial",
    accessibleName: "Service name",
    width: 300,
});
const run = new Element("button", { text: "Run service", width: 180 });
const toggle = new Element("toggle", { text: "Enabled", width: 180 });
const choose = new Element("button", { text: "Choose folder", width: 180 });
const finish = new Element("button", { text: "Finish probe", width: 180 });
const label = new Element("text", { text: "Background progress", height: 24 });
const window = new Window({
    title: "Nona controls probe",
    width: 400,
    height: 340,
    onEvent(event) {
        stage("native-" + event.type);
        if (event.type === "resize" || event.type === "scale")
            stage("surface", window.inspectSurface());
    },
});
stage("open-start");
window
    .setRoot(
        new Element("column", { padding: 12, gap: 8 }, [
            entry,
            run,
            toggle,
            choose,
            finish,
            label,
        ]),
    )
    .open();
stage("open-end");
function log(...args) {
    console.log(...args);
}
stage("listeners-start");
let registrations = 1;
entry.on("input", (e) => {
    redrawEnabled = true;
    log("input", e.text);
});
for (const control of [entry, run, toggle, choose, finish]) {
    for (const type of [
        "activate",
        "input",
        "change",
        "focus",
        "blur",
        "keydown",
        "keyup",
        "pointerdown",
        "pointerup",
    ])
        control.on(type, () => {
            if (parentDisposed) lateEvents++;
        });
    control.on("focus", () => log("focus", control.kind));
    control.on("keydown", (e) => log("keydown", e.keyval, e.modifiers));
    control.on("pointerdown", (e) => log("pointer", control.kind, e.button));
    registrations += 12;
    stage("listeners-control-end", registrations);
}
run.on("activate", () => log("activated"));
toggle.on("change", () => log("checked", toggle.properties.checked));
stage("listeners-end", registrations + 2);
stage("shortcut-start");
window.addShortcut(115, 4, () => log("shortcut")); // Control+s, consumed at capture
stage("shortcut-end");
// This is the first lazy process access on the post-open path. Measure it
// separately from env-pair normalization, POSIX encoding and stream creation.
stage("process-start");
const inheritedEnvironment = process.env;
stage("process-end", Object.keys(inheritedEnvironment).length);
// Fixture-boundary timing only: never run observers inside native ownership.
stage("spawn-start");
const child = spawn(
    "/bin/sh",
    [
        "-c",
        // Progress belongs to the owned application's lifetime, including slow
        // forced-GC input/IME work before the chooser. stop() and the driver's
        // process-group cleanup reap it; the 80 s application deadline stays.
        "while :; do printf 'tick\\n'; sleep 0.05; done",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
);
stage("spawn-end");
child.stdout.on("data", () => {
    lines++;
    if (lines === 1) stage("child-first-data");
});
child.on("error", (e) => {
    console.error(e.message);
    stop(92);
});
// Schedule from completion: forced GC can make one redraw exceed 50 ms.
// An always-overdue interval otherwise leaves no idle dispatch window for
// GTK's accessibility bus. Keep real redraws during IM preedit in both modes.
// The hosted driver reads the whole accessible tree before editing the
// entry. Keep its scene stable until that first edit while background
// timer, Promise and child-output progress continue.
let redrawEnabled =
    inheritedEnvironment.NONA_GUI_CONTROLS_STARTUP_SNAPSHOT !== "1";
let redrawCount = 0;
stage("background-timer-start");
let timer = setTimeout(background, 50);
stage("background-timer-end");
function background() {
    ticks++;
    Promise.resolve().then(() => {
        jobs++;
        if (ticks % 5 === 0) log("background", ticks, jobs, lines);
    });
    if (redrawEnabled && !finished && !parentDisposed) {
        if (++redrawCount <= 3) log("redraw-start", ticks, Date.now());
        const before = performance.now();
        label.update({ text: "Background " + ticks });
        // The driver observes every real completion during IM preedit. Keep
        // that marker; avoid JSON/wall-clock formatting on each redraw.
        log("redraw-end", ticks, performance.now() - before);
    }
    if (!finished) timer = setTimeout(background, 50);
}
stage("lifecycle-listeners-start");
choose.on("activate", () => {
    const index = ++selections,
        before = lines,
        beforeTicks = ticks,
        beforeJobs = jobs;
    let completed = false;
    log("choosing", index);
    window
        .chooseFolder({
            title: "Nona folder selection",
            initialFolder: process.env.NONA_GUI_FOLDER || "/tmp",
        })
        .then(
            (path) => {
                completed = true;
                log("folder", index, path === null ? "null" : path);
                setTimeout(() => {
                    log(
                        "after-folder",
                        index,
                        lines > before,
                        ticks > beforeTicks,
                        jobs > beforeJobs,
                    );
                    if (index === 4) {
                        log("disposed-events", lateEvents);
                        log(
                            "progress",
                            ticks > beforeTicks,
                            jobs > beforeJobs,
                            lines > before,
                        );
                        stop(0);
                    }
                }, 150);
            },
            (error) => {
                console.error(error.message);
                stop(93);
            },
        );
    if (index <= 2)
        setTimeout(() => {
            if (!completed)
                log(
                    "modal-progress",
                    index,
                    lines > before,
                    ticks > beforeTicks,
                    jobs > beforeJobs,
                );
        }, 250);
    if (index === 3)
        setTimeout(() => {
            window.close();
            window.open();
            log("reopened");
        }, 100);
    if (index === 4)
        setTimeout(() => {
            parentDisposed = true;
            window.dispose();
            log("parent-disposed");
        }, 100);
});
finish.on("activate", () => {
    log("progress", ticks > 0, jobs > 0, lines > 0);
    stop(0);
});
stage("lifecycle-listeners-end", registrations + 4);
function stop(status) {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    clearTimeout(timer);
    window.dispose();
    child.kill();
    if (status) process.exit(status);
    Promise.resolve().then(() => log("normal exit"));
}
stage("deadline-timer-start");
const deadline = setTimeout(() => {
    console.error("controls deadline");
    stop(91);
}, 80000);
stage("deadline-timer-end");
log(
    "ready",
    process.env.GDK_BACKEND || "default",
    process.env.GDK_SCALE || "default",
);
