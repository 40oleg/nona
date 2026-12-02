// Explicit separate replay of the unchanged desktop application. Never use
// this image as canonical acceptance evidence.
import {
    mkdirSync,
    readFileSync,
    writeFileSync,
    cpSync,
    chmodSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { guiServiceProbe } from "../../../dist/tests/helpers/gui-service-trace.js";

const [destination, mode] = process.argv.slice(2);
if (!destination || !["on", "off"].includes(mode) || process.argv.length !== 4)
    throw new Error(
        "Usage: build-service-diagnostic.mjs <output-directory> on|off",
    );
const directory = resolve(destination);
mkdirSync(directory, { recursive: true });
const probe = guiServiceProbe(
    mode === "on",
    join(directory, "desktop.service.bin"),
    "desktop",
);
writeFileSync(join(directory, "desktop"), probe.image);
chmodSync(join(directory, "desktop"), 0o755);
writeFileSync(
    join(directory, "fixture.mjs"),
    readFileSync("site/samples/gui.linux.mjs"),
);
writeFileSync(
    join(directory, "desktop.service-schema.json"),
    JSON.stringify({
        build: "service-diagnostic",
        gcStress: mode === "on",
        phases: probe.phases,
        costs: probe.costs,
        bytes: probe.bytes,
        capacity: probe.capacity,
    }),
);
cpSync("site/samples/gui-assets", join(directory, "gui-assets"), {
    recursive: true,
});
