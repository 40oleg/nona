import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { diagnosticSource, sampleProcess, sha256 } from "./lib/json-memory.mjs";

const source = readFileSync(
    new URL("real/json-big.mjs", import.meta.url),
    "utf8",
);
test("JSON diagnostics only insert markers and preserve every fixture byte", () => {
    for (const mode of ["events", "census", "collect", "verify"]) {
        const derived = diagnosticSource(source, mode, []);
        let restored = derived.source.slice(derived.prefix.length);
        // Remove by original position, starting at the beginning to undo shifts.
        for (const edit of [...derived.edits].sort((a, b) => a.at - b.at)) {
            assert.equal(
                restored.slice(edit.at, edit.at + edit.code.length),
                edit.code,
            );
            restored =
                restored.slice(0, edit.at) +
                restored.slice(edit.at + edit.code.length);
        }
        assert.equal(restored, source);
        if (mode === "events")
            assert.doesNotMatch(
                derived.source,
                /__jm\.end\([^;]*, (records|text|read|parsed|pretty)\)/,
            );
    }
    assert.throws(
        () =>
            diagnosticSource(
                source.replace("const records = [];", "let records = [];"),
                "events",
                [],
            ),
        /anchor/,
    );
});
test("same-process sampler retains synchronous-call markers and failures", async () => {
    const script = `console.error('@json-memory '+JSON.stringify({event:'begin',phase:'sync',at:Date.now()}));let end=Date.now()+20;while(Date.now()<end){};console.error('@json-memory '+JSON.stringify({event:'end',phase:'sync',at:Date.now()}));console.log('ok')`;
    const result = await sampleProcess(process.execPath, ["-e", script]);
    assert.equal(result.stdout.trim(), "ok");
    assert.equal(result.markers.length, 2);
    assert.equal(result.markers[1].phase, "sync");
    if (process.platform === "linux") assert.ok(result.samples.length > 0);
    await assert.rejects(
        sampleProcess(process.execPath, ["-e", "process.exit(7)"]),
        /exited 7/,
    );
    await assert.rejects(
        sampleProcess(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
            timeoutMs: 20,
        }),
        /timed out/,
    );
    assert.equal(
        sha256("abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
});
