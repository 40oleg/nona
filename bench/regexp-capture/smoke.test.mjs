// Tiny correctness probes only. Full measurements remain hosted at SCALE=1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { regexpVmDiagnosticSource } from "../../dist/src/runtime/regexp-vm-source.js";
import { focusedSource, pikeSource } from "./workload.mjs";
import { lastJson } from "../lib/stats.mjs";

const checkout = resolve(import.meta.dirname, "../..");
const output = join(checkout, "bench/results/regexp-capture-smoke");
mkdirSync(output, { recursive: true });
const subject =
    "const log='took 12ms took 0ms took 345ms';\nlet check = log.length;";
const tiny = (vm) =>
    focusedSource(subject, vm)
        .replace("!==99480900", "!==357")
        .replace("!==200000", "!==3");
const sources = {
    focused: tiny(null),
    diagnostics: tiny(regexpVmDiagnosticSource),
    // A small pathological subject still switches with the explicit zero budget.
    pike: pikeSource(regexpVmDiagnosticSource).replace(
        "a".repeat(28) + "!",
        "a".repeat(8) + "!",
    ),
};
function execute(command, args) {
    const result = spawnSync(command, args, {
        cwd: checkout,
        env: { ...process.env, SCALE: "1" },
        encoding: "utf8",
        timeout: 90000,
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
}
function verify(kind, data, native) {
    if (kind === "pike") {
        assert.ok(data.pike.every((r) => r.oracleAgreement));
        assert.ok(
            data.pike
                .filter((r) => r.eligible)
                .every(
                    (r) =>
                        r.agreement && r.forcedProfile.counts.pikeEntries === 1,
                ),
        );
        assert.ok(data.pike.some((r) => r.switched.counts.pikeSwitches > 0));
        assert.equal(data.pike[0].switched.counts.pikeEntries, 0);
    } else {
        assert.ok(
            data.records.every(
                (r) =>
                    r.result.total === 357 &&
                    r.result.matches === 3 &&
                    r.result.lastIndex === 0,
            ),
        );
        if (kind === "diagnostics") {
            assert.equal(data.nativeFirstUnit, native);
            assert.equal(data.nativeAppend, native);
            assert.ok(
                data.records.every((r) => r.profile.counts.publicResults === 3),
            );
        }
    }
}
for (const [kind, source] of Object.entries(sources)) {
    const input = join(output, kind + ".js");
    writeFileSync(input, source);
    test("generated " + kind + " probe agrees with Node", () => {
        verify(kind, lastJson(execute(process.execPath, [input])), false);
    });
    test("native " + kind + " probe builds and preserves diagnostics", () => {
        const binary = join(
            output,
            kind + (process.platform === "win32" ? ".exe" : ""),
        );
        execute(process.execPath, [
            join(import.meta.dirname, "build.mjs"),
            checkout,
            input,
            binary,
            kind === "focused"
                ? "counted"
                : kind === "diagnostics"
                  ? "scanner-gc"
                  : "scanner",
        ]);
        const data = lastJson(execute(binary, []));
        verify(kind, data, true);
        if (kind === "focused")
            assert.ok(
                data.records.every(
                    (r) =>
                        Number.isSafeInteger(r.allocations) &&
                        r.allocations > 0,
                ),
            );
    });
}
