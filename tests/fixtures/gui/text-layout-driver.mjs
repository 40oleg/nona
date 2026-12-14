// Runs inside the launcher's owned X11/Wayland display and process group.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    mkdirSync,
    readFileSync,
    writeFileSync,
    readdirSync,
    renameSync,
    copyFileSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
const [binary, destination, backend, requested] = process.argv.slice(2);
assert.ok(binary && destination && ["x11", "wayland"].includes(backend));
const output = resolve(destination),
    scale = Number(requested);
mkdirSync(output, { recursive: true });
const run = (cmd, args, options = {}) => {
    const r = spawnSync(cmd, args, {
        encoding: "utf8",
        timeout: 10000,
        windowsHide: true,
        ...options,
    });
    assert.equal(r.error, undefined);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
};
const app = spawn(resolve(binary), [], { stdio: ["pipe", "pipe", "pipe"] });
let stderr = "",
    stdout = "",
    failure;
const records = [],
    captures = [];
const deadline = setTimeout(() => {
    failure = new Error("mapped text deadline");
    app.kill("SIGKILL");
}, 90000);
app.stderr.on("data", (chunk) => {
    stderr += chunk;
});
app.stdout.on("data", (chunk) => {
    stdout += chunk;
});
const lines = createInterface({ input: app.stdout });
try {
    for await (const line of lines) {
        const receipt = JSON.parse(line),
            s = receipt.surface,
            m = receipt.measured;
        assert.equal(receipt.pid, app.pid);
        assert.equal(receipt.phase, records.length);
        assert.equal(
            s.backend,
            backend === "x11" ? "GdkX11Display" : "GdkWaylandDisplay",
        );
        assert.equal(s.scaleFactor, scale);
        assert.ok(s.mapped);
        if (backend === "wayland") {
            assert.ok(s.complete && s.presentationTime > 0);
            assert.ok(Number.isSafeInteger(s.frame) && s.frame >= 0);
            if (records.length) {
                const first = records[0].surface;
                assert.ok(s.frame > first.frame);
                assert.ok(s.presentationTime > first.presentationTime);
            }
        }
        if (records.length) {
            assert.equal(s.surface, records[0].surface.surface);
            assert.equal(s.session, records[0].surface.session);
            assert.ok(receipt.bounds.width < records[0].bounds.width);
            assert.ok(m.lineCount > records[0].measured.lineCount);
        }
        assert.equal(receipt.bounds.height, m.lineCount * 24);
        assert.ok(m.ink.width > 0 && m.baseline > 0 && m.baseline < 24);
        const picture = join(output, "phase-" + receipt.phase + ".png");
        let colors;
        if (backend === "x11") {
            const wid = run("xdotool", [
                "search",
                "--all",
                "--pid",
                String(app.pid),
                "--name",
                "^Nona text geometry$",
            ])
                .split("\n")
                .at(-1);
            assert.equal(
                run("xdotool", ["getwindowpid", wid]),
                String(app.pid),
            );
            run("import", ["-window", wid, picture]);
        } else {
            // Weston can report app presentation while its startup output
            // is still black. Keep the app in this phase until real pixels
            // are visible, and retain the first blank image for diagnosis.
            const until = performance.now() + 6000;
            const remaining = () =>
                Math.max(1, Math.ceil(until - performance.now()));
            const firstBlank = picture.replace(".png", "-before-visible.png");
            let savedBlank = false;
            do {
                const before = new Set(readdirSync(output));
                run("weston-screenshooter", [], {
                    cwd: output,
                    env: { ...process.env, XDG_PICTURES_DIR: output },
                    timeout: remaining(),
                });
                const fresh = readdirSync(output).filter(
                    (p) =>
                        !before.has(p) &&
                        /^wayland-screenshot-.*\.png$/.test(p),
                );
                assert.equal(fresh.length, 1);
                renameSync(join(output, fresh[0]), picture);
                colors = Number(
                    run("identify", ["-format", "%k", picture], {
                        timeout: remaining(),
                    }),
                );
                if (colors > 8) break;
                if (!savedBlank) {
                    copyFileSync(picture, firstBlank);
                    savedBlank = true;
                }
                await delay(Math.min(200, remaining()));
            } while (performance.now() < until);
        }
        const bytes = readFileSync(picture);
        assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
        assert.ok(
            bytes.readUInt32BE(16) >= s.width * scale &&
                bytes.readUInt32BE(20) >= s.height * scale,
        );
        if (colors === undefined)
            colors = Number(run("identify", ["-format", "%k", picture]));
        assert.ok(colors > 8, "desktop capture did not contain visible pixels");
        captures.push({
            phase: receipt.phase,
            surface: s.surface,
            scale: s.scaleFactor,
            bytes: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
        });
        records.push(receipt);
        app.stdin.write(records.length === 1 ? "resize\n" : "dispose\n");
        if (records.length === 2) app.stdin.end();
    }
    const status = await new Promise((resolveExit) => {
        if (app.exitCode !== null || app.signalCode !== null)
            resolveExit(app.exitCode);
        else app.once("exit", resolveExit);
    });
    if (failure) throw failure;
    assert.equal(status, 0, stderr);
    assert.equal(records.length, 2);
    writeFileSync(
        join(output, "receipt.json"),
        JSON.stringify(
            {
                revision: run("git", ["rev-parse", "HEAD"]),
                imageSha256: createHash("sha256")
                    .update(readFileSync(binary))
                    .digest("hex"),
                backend,
                scale,
                records,
                captures,
                status,
            },
            null,
            2,
        ),
    );
} finally {
    clearTimeout(deadline);
    lines.close();
    if (app.exitCode === null) app.kill("SIGKILL");
    writeFileSync(join(output, "stdout.jsonl"), stdout);
    writeFileSync(join(output, "stderr.txt"), stderr);
}
