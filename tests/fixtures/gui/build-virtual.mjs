import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { compile } from "../../../dist/src/compiler.js";

const destination = process.argv[2];
if (!destination) throw Error("Usage: build-virtual.mjs <output-directory>");
const source = "site/samples/gui-virtual.linux.mjs";
const result = compile(readFileSync(source, "utf8"), {
    fileName: resolve(source),
    target: "linux-x64",
    gcStress: false,
});
if (!result.ok) throw Error(JSON.stringify(result));
const hash = (value) => createHash("sha256").update(value).digest("hex");
mkdirSync(destination, { recursive: true });
writeFileSync(join(destination, "desktop"), result.image);
chmodSync(join(destination, "desktop"), 0o755);
writeFileSync(
    join(destination, "compiler.json"),
    JSON.stringify(
        {
            source: execFileSync("git", ["rev-parse", "HEAD"], {
                encoding: "utf8",
            }).trim(),
            target: "linux-x64",
            gcStress: false,
            imageSha256: hash(result.image),
            sources: Object.fromEntries(
                [
                    source,
                    "src/lib/modules/gui-virtual.js",
                    "tests/fixtures/gui/virtual_desktop.py",
                ].map((path) => [path, hash(readFileSync(path))]),
            ),
        },
        null,
        2,
    ),
);
