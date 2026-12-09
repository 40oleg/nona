import { readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { compile } from "../../../dist/src/compiler.js";

const [destination, mode] = process.argv.slice(2);
if (!destination || !["on", "off"].includes(mode))
    throw new Error("Usage: build-password.mjs <output-directory> on|off");
const source = "tests/fixtures/gui/password-entry.mjs";
const result = compile(readFileSync(source, "utf8"), {
    fileName: resolve(source),
    target: "linux-x64",
    gcStress: mode === "on",
});
if (!result.ok) throw new Error(JSON.stringify(result));
mkdirSync(destination, { recursive: true });
const binary = join(destination, "password-entry");
writeFileSync(binary, result.image);
chmodSync(binary, 0o755);
writeFileSync(
    join(destination, "compiler.json"),
    JSON.stringify({
        build: "production",
        target: "linux-x64",
        gcStress: mode === "on",
        sha256: createHash("sha256").update(result.image).digest("hex"),
    }),
);
