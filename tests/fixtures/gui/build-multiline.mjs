// Identical production compiler path for the public sample, in both GC modes.
import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { compile } from "../../../dist/src/compiler.js";

const [destination, mode] = process.argv.slice(2);
if (!destination || !["on", "off"].includes(mode))
    throw Error("Usage: build-multiline.mjs <output-directory> on|off");
const source = "site/samples/gui-multiline.linux.mjs";
const result = compile(readFileSync(source, "utf8"), {
    fileName: resolve(source),
    target: "linux-x64",
    gcStress: mode === "on",
});
if (!result.ok) throw Error(JSON.stringify(result));
const digest = (value) => createHash("sha256").update(value).digest("hex");
const revision = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
}).trim();
const clean =
    execFileSync("git", ["status", "--porcelain"], {
        encoding: "utf8",
    }).trim() === "";
const sources = Object.fromEntries(
    [
        source,
        "tests/fixtures/gui/build-multiline.mjs",
        "tests/fixtures/gui/multiline_desktop.py",
        "tests/fixtures/gui/multiline_receipts.py",
        "tests/fixtures/gui/clipboard_peer.py",
        "tests/fixtures/gui/desktop.py",
        "tests/fixtures/gui/desktop_accessibility.py",
        "tests/fixtures/gui/weston-input.c",
        "src/lib/modules/gui-elements.js",
        "src/lib/modules/gui.js",
        "src/runtime/gui-input.ts",
        "src/runtime/gui-text.ts",
    ].map((path) => [path, digest(readFileSync(path))]),
);
mkdirSync(destination, { recursive: true });
const image = {
    sha256: digest(result.image),
    build: "production",
    allocation_fault: null,
    source: revision,
};
writeFileSync(join(destination, "desktop"), result.image);
chmodSync(join(destination, "desktop"), 0o755);
writeFileSync(
    join(destination, "compiler.json"),
    JSON.stringify(
        {
            target: "linux-x64",
            gcStress: mode === "on",
            source: revision,
            clean,
            sources,
            images: { desktop: image },
        },
        null,
        2,
    ),
);
