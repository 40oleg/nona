import { test } from "node:test";
import assert from "node:assert/strict";
import { compileToIR } from "../src/compiler.js";
import { diagnoseScalarReplacement } from "../src/ir/scalar-replacement.js";
import { replaceScalars } from "../src/ir/scalar-replacement.js";

function inspect(source: string, inline = true) {
    const ir = compileToIR(source, undefined, undefined, undefined, { inline });
    const before = structuredClone(ir);
    const sites = ir.functions.flatMap(diagnoseScalarReplacement);
    assert.deepEqual(ir, before, "diagnostics must not mutate IR");
    return { ir, sites };
}

test("scalar diagnostics classify surviving sites and preserve default compilation", () => {
    const cases = [
        [
            "mapped-arguments",
            "function f(x) { const o={x}; arguments[0]=2; return o.x; }",
        ],
        [
            "unknown-call",
            "function f(g) { const o = {x:1}; g(o); return o.x; }",
        ],
        ["capture", "function f() { const o = {x:1}; return () => o.x; }"],
        [
            "identity-observation",
            "function f(p) { const o = {x:1}; return o === p; }",
        ],
        [
            "missing-own-key",
            "function f() { const o = {x:1}; return o.missing; }",
        ],
        ["dynamic-key", "function f(k) { const o = {x:1}; return o[k]; }"],
        [
            "unsupported-literal-metadata",
            "function f() { const o = {get x(){return 1}}; return o.x; }",
        ],
        [
            "mutation-or-escape",
            "function f() { const o = {x:1}; const a=o; a.x=2; return o.x; }",
        ],
        [
            "conflicting-definition",
            "function f(c) { let o={x:1}; if(c)o={x:2}; return o.x; }",
        ],
        [
            "stale-loop-alias",
            "function f(n) { let keep,s=0; for(let i=0;i<n;i++){ const o={x:i}; if(i===0)keep=o; s+=keep.x; } return s; }",
        ],
        ["exceptional-path", "function f() { const o={x:1}; throw o; }"],
    ];
    for (const [cause, source] of cases) {
        const { sites } = inspect(source!);
        assert.ok(
            sites.some((s) => s.rejections.some((r) => r.cause === cause)),
            cause!,
        );
        for (const s of sites) {
            assert.equal(typeof s.function, "string");
            assert.ok(s.block >= 0 && s.operation >= 0);
        }
    }
    assert.equal(
        inspect("function f(x){const o={x};return o.x;}").sites.length,
        0,
    );
});

test("scalar diagnostics inspect inlined caller, fallback and join definitions", () => {
    const source = `function pair(x){return {x,y:x+1};}
function work(n){let s=0;for(let i=0;i<n;i++){const p=pair(i);s+=p.x+p.y;}return s;}
console.log(work(20));`;
    const disabled = inspect(source, false),
        enabled = inspect(source, true);
    assert.equal(disabled.sites.filter((s) => s.name === "work").length, 0);
    const caller = enabled.ir.functions.find((f) => f.name === "work")!;
    const site = enabled.sites.find((s) => s.name === "work")!;
    assert.ok(
        site,
        "inlined allocation must be inspected in the optimized caller",
    );
    assert.ok(
        site.rejections.some(
            (r) =>
                r.cause === "conflicting-definition" &&
                r.detail.includes("invoke"),
        ),
    );
    const operations = caller.blocks.flatMap((b) => b.operations);
    assert.ok(operations.some((op) => op.kind === "isFunctionCode"));
    assert.ok(operations.some((op) => op.kind === "invoke"));
    assert.equal(
        replaceScalars(caller),
        caller,
        "diagnosis agrees with production rejection",
    );
});

test("scalar diagnostics include handler flow without blanket rejection of try", () => {
    const { sites } = inspect(
        `function f(n){let keep,s=0;for(let i=0;i<n;i++){try{const o={x:i};if(i===0)keep=o;s+=keep.x;}catch(e){s++;}}return s;}`,
    );
    assert.ok(
        sites.some((s) =>
            s.rejections.some((r) => r.cause === "exceptional-path"),
        ),
    );
    assert.equal(
        inspect(
            "function f(x){try{const o={x};return o.x;}catch(e){return 0;}}",
        ).sites.length,
        0,
    );
});
