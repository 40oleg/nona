import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { compile } from "../../../dist/src/compiler.js";

const [destination, mode] = process.argv.slice(2);
if (!destination || !["off", "on"].includes(mode))
    throw new Error("Usage: build-metadata.mjs <directory> off|on");
const directory = resolve(destination);
mkdirSync(directory, { recursive: true });
const images = {};
for (const name of ["focus", "activation", "confirmation"]) {
    const source =
        "tests/fixtures/gui/" +
        (name === "confirmation" ? name : "window-" + name) +
        ".mjs";
    const result = compile(readFileSync(source, "utf8"), {
        fileName: resolve(source),
        target: "linux-x64",
        gcStress: mode === "on",
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    const file = join(directory, name);
    writeFileSync(file, result.image);
    chmodSync(file, 0o755);
    images[name] = createHash("sha256").update(result.image).digest("hex");
}
writeFileSync(
    join(directory, "compiler.json"),
    JSON.stringify({
        gcStress: mode === "on",
        images,
        commit: execFileSync("git", ["rev-parse", "HEAD"], {
            encoding: "utf8",
        }).trim(),
    }),
);
