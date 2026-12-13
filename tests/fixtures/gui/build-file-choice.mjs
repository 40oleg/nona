import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { compile } from "../../../dist/src/compiler.js";
const [destination, mode] = process.argv.slice(2);
if (!destination || !["off", "on"].includes(mode))
    throw new Error("Usage: build-file-choice.mjs <directory> off|on");
const directory = resolve(destination),
    source = resolve("tests/fixtures/gui/file-choice.mjs");
const result = compile(readFileSync(source, "utf8"), {
    fileName: source,
    target: "linux-x64",
    gcStress: mode === "on",
});
if (!result.ok) throw new Error(JSON.stringify(result));
mkdirSync(directory, { recursive: true });
const file = join(directory, "file-choice");
writeFileSync(file, result.image);
chmodSync(file, 0o755);
writeFileSync(
    join(directory, "compiler.json"),
    JSON.stringify({
        gcStress: mode === "on",
        commit: execFileSync("git", ["rev-parse", "HEAD"], {
            encoding: "utf8",
        }).trim(),
        sha256: createHash("sha256").update(result.image).digest("hex"),
    }),
);
