// Hosted acceptance builds the identical application with explicit compiler GC
// instrumentation. The documented CLI command remains the normal user build.
import {
    mkdirSync,
    readFileSync,
    writeFileSync,
    cpSync,
    chmodSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { compile } from "../../../dist/src/compiler.js";
import {
    allocationFaults,
    guiAllocationFault,
} from "../../../dist/tests/helpers/gui-allocation-fault.js";

const [destination, mode = "off", negatives] = process.argv.slice(2);
if (
    !destination ||
    !["on", "off"].includes(mode) ||
    (negatives && negatives !== "--allocation-negatives")
)
    throw new Error(
        "Usage: build-desktop.mjs <output-directory> on|off [--allocation-negatives]",
    );
const directory = resolve(destination);
mkdirSync(directory, { recursive: true });
const images = {};
for (const [source, name] of [
    ["site/samples/gui.linux.mjs", "desktop"],
    ["site/samples/gui-scroll.linux.mjs", "scroll"],
    ["tests/fixtures/gui/selection.mjs", "selection"],
    ["tests/fixtures/gui/no-display.mjs", "no-display"],
    ["tests/fixtures/gui/text-layout.mjs", "text-layout"],
    ["tests/fixtures/gui/interaction.mjs", "interaction"],
]) {
    const result = compile(readFileSync(source, "utf8"), {
        fileName: resolve(source),
        target: "linux-x64",
        gcStress: mode === "on",
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    writeFileSync(join(directory, name), result.image);
    chmodSync(join(directory, name), 0o755);
    images[name] = {
        sha256: createHash("sha256").update(result.image).digest("hex"),
        build: "production",
        allocation_fault: null,
    };
}
if (negatives)
    for (const fault of allocationFaults) {
        const file = join(directory, "desktop-" + fault);
        writeFileSync(file, guiAllocationFault(mode === "on", fault));
        chmodSync(file, 0o755);
    }
cpSync("site/samples/gui-assets", join(directory, "gui-assets"), {
    recursive: true,
});
writeFileSync(
    join(directory, "compiler.json"),
    JSON.stringify({
        target: "linux-x64",
        gcStress: mode === "on",
        allocationFaults: negatives ? allocationFaults : [],
        images,
    }),
);
