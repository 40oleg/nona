import { test } from "node:test";
import assert from "node:assert/strict";
import { runOnHost } from "./helpers/host.js";
import { memoryDiagnosticFields as fields } from "../src/runtime/memory-diagnostics.js";
import { runOracle } from "./helpers/oracle.js";

test("JSON memory diagnostics are absent from ordinary builds", () => {
    const previous = process.env.NONA_MEMORY_DIAGNOSTICS;
    delete process.env.NONA_MEMORY_DIAGNOSTICS;
    try {
        const run = runOnHost(
            "console.log(typeof globalThis.__nonaMemoryDiagnostic)",
            { gcStress: false },
        );
        assert.equal(run.status, 0, run.stderr);
        assert.equal(run.stdout, "undefined\n");
    } finally {
        if (previous === undefined) delete process.env.NONA_MEMORY_DIAGNOSTICS;
        else process.env.NONA_MEMORY_DIAGNOSTICS = previous;
    }
});

test("instrumented JSON preserves Unicode, numeric edges, replacers, revivers, indentation and errors", () => {
    const previous = process.env.NONA_MEMORY_DIAGNOSTICS;
    process.env.NONA_MEMORY_DIAGNOSTICS = "1";
    const source = `
        const data = {unicode:"é😀\\ud800", escape:'"\\\\\\n\\t', numbers:[-0,1e-300,1e30,NaN,Infinity,null]};
        const text = JSON.stringify(data, function(k,v){return k==='escape'?v+'!':v}, '→ ');
        console.log(text);
        console.log(JSON.stringify(JSON.parse(JSON.stringify(data), function(k,v){return k==='unicode'?v+'!':v})));
        console.log(JSON.stringify(data, ['unicode','numbers'], 2));
        for (const kind of ['cycle','bigint','replacer','reviver','syntax']) {
            try {
                if(kind==='cycle'){const x={};x.x=x;JSON.stringify(x)}
                if(kind==='bigint')JSON.stringify({x:1n});
                if(kind==='replacer')JSON.stringify(data,function(){throw new RangeError('user')});
                if(kind==='reviver')JSON.parse('[1]',function(){throw new RangeError('user')});
                if(kind==='syntax')JSON.parse('{"bad":}');
            } catch(e){console.log(kind,e.name)}
        }
    `;
    try {
        const run = runOnHost(source, { gcStress: true });
        assert.equal(run.status, 0, run.stderr);
        assert.equal(run.stdout, runOracle(source).stdout);
    } finally {
        if (previous === undefined) delete process.env.NONA_MEMORY_DIAGNOSTICS;
        else process.env.NONA_MEMORY_DIAGNOSTICS = previous;
    }
});

test("JSON memory census restores GC marks, deduplicates sharing and records synchronous overlap", () => {
    const previous = process.env.NONA_MEMORY_DIAGNOSTICS;
    process.env.NONA_MEMORY_DIAGNOSTICS = "1";
    const index = (name: (typeof fields)[number]) => fields.indexOf(name) * 2;
    try {
        const run = runOnHost(
            `
            const out = new Uint32Array(${fields.length * 2});
            const snap = globalThis.__nonaMemoryDiagnostic;
            function at(i) { return out[i] + out[i+1]*4294967296; }
            let child = {name: "x".repeat(2000), numbers: [1, -0, 1e30]};
            let graph = [child, child]; graph.push(graph);
            snap(out, 2, graph);
            const first = at(${index("graphManaged")});
            snap(out, 2, graph);
            console.log(first > 0, first === at(${index("graphManaged")}), at(${index("graphStrings")}) > 4000);
            const single = [child];
            snap(out, 2, single);
            console.log(first === at(${index("graphManaged")}));
            snap(out, 1);
            const text = JSON.stringify(child, null, 2);
            snap(out, 0);
            console.log(at(${index("builderGrowths")}) > 0, at(${index("builderCopied")}) > 0,
                at(${index("builderFinalOverlapPeak")}) >= text.length*2,
                at(${index("builderCurrent")}) === 0, at(${index("accountedPeak")}) > 0);
            snap(out, 3);
            console.log(at(${index("unreachableRequested")}) < 10000000,
                at(${index("nativePrefixBytes")}) < at(${index("nativeRequested")}));
            snap(out, 2, graph);
            console.log(first === at(${index("graphManaged")}), graph[0] === graph[1], graph[2] === graph,
                JSON.parse(text).name.length === 2000);
        `,
            { gcStress: true },
        );
        assert.equal(run.error, undefined);
        assert.equal(run.status, 0, run.stderr);
        assert.equal(
            run.stdout,
            "true true true\ntrue\ntrue true true true true\ntrue true\ntrue true true true\n",
        );
    } finally {
        if (previous === undefined) delete process.env.NONA_MEMORY_DIAGNOSTICS;
        else process.env.NONA_MEMORY_DIAGNOSTICS = previous;
    }
});
