import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compile } from "../src/compiler.js";

for (const file of [
    "site/samples/gui-metadata.linux.mjs",
    "tests/fixtures/gui/window-focus.mjs",
    "tests/fixtures/gui/window-activation.mjs",
]) {
    test(`GUI metadata sample/hosted fixture compiles: ${file}`, () => {
        const result = compile(readFileSync(file, "utf8"), {
            fileName: resolve(file),
            target: "linux-x64",
        });
        assert.equal(
            result.ok,
            true,
            JSON.stringify(result.ok ? null : result.diagnostics),
        );
    });
}

test("GUI hosted metadata acceptance registers independent X11/Wayland fixtures and receipt validation", () => {
    const workflow = readFileSync(".github/workflows/gui-desktop.yml", "utf8");
    assert.match(workflow, /backend: \[x11, wayland\]/);
    assert.match(workflow, /node tests\/fixtures\/gui\/build-metadata.mjs/);
    assert.match(
        workflow,
        /dbus-run-session -- python3 -B tests\/fixtures\/gui\/window_metadata.py/,
    );
    assert.match(workflow, /test_desktop_metadata.py/);
    const build = readFileSync("tests/fixtures/gui/build-metadata.mjs", "utf8");
    assert.match(build, /\["focus", "activation"\]/);
});
