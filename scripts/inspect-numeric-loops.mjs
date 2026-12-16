// Reproduce the #720 baseline without executing or changing the workloads.
// Run after npm run build; all output stays under the supplied directory.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import {
    capturedCounter,
    flatTypedLoop,
    nestedMatrix,
} from "../dist/tests/helpers/numeric-loop-fixtures.js";

const out = process.argv[2] ?? "work/issue-720/inspection";
// The caller's checkout supplies the compiler as well as the workloads. This
// also lets the hosted paired job inspect the base using the candidate script.
const compilerRoot = resolve(process.argv[3] ?? ".");
const { compile, compileToIR } = await import(
    pathToFileURL(join(compilerRoot, "dist/src/compiler.js"))
);
const { naturalLoops } = await import(
    pathToFileURL(join(compilerRoot, "dist/src/ir/typed-loops.js"))
);
const json = (value) =>
    JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v), 2);
function loopAssembly(assembly, functions) {
    return functions.flatMap((fn) =>
        fn.loops
            .filter((l) => l.blocks.length === 2)
            .map((loop) => {
                const plain = `${fn.id}.block.${loop.header}`;
                const label = assembly.includes(plain + ".r:")
                    ? plain + ".r"
                    : plain;
                const start = assembly.indexOf(label + ":");
                const back = assembly.indexOf("jmp " + label + "\n", start);
                if (start < 0 || back < 0)
                    throw new Error(`Missing loop assembly: ${label}`);
                const body = assembly.slice(start, back + 4 + label.length);
                const count = (pattern) => [...body.matchAll(pattern)].length;
                return {
                    function: fn.id,
                    header: loop.header,
                    register: label.endsWith(".r"),
                    // Static instructions in the header/body through its back edge;
                    // includes conditional safepoint code, excludes cold stubs.
                    cvttsd2si: count(/cvttsd2si/g),
                    cvtsi2sd: count(/cvtsi2sd/g),
                    typedReceiverTests: count(/cmp rax, 0xd\n/g),
                    inlineBoundsTests: count(/cmp rax, r9\n/g),
                    numberTagTestsRax: count(/cmp rax, 3\n/g),
                    frameStores: count(/(?:mov|movsd) (?:qword )?\[rbp/g),
                    lengthCalls: count(/call rt\.getLengthCached/g),
                };
            }),
    );
}
mkdirSync(out, { recursive: true });
const summary = {
    source: execFileSync("git", ["rev-parse", "HEAD"], {
        encoding: "utf8",
    }).trim(),
    node: process.version,
    compilerRoot,
    registerLoops: process.env.NONA_REGISTER_LOOPS ?? "on",
    cases: [],
};
const inputs = [
    ...[
        "bench/08_numeric.js",
        "programs/008-matrix-multiply.js",
        "bench/13_typed.js",
        "bench/17_typed_arrays.js",
    ].map((file) => ({ file, source: readFileSync(file, "utf8") })),
    { file: "fixtures/nested-matrix.js", source: nestedMatrix },
    { file: "fixtures/flat-typed-loop.js", source: flatTypedLoop },
    { file: "fixtures/captured-counter.js", source: capturedCounter },
];
for (const { file, source } of inputs) {
    const ir = compileToIR(source);
    const name = file.replaceAll("/", "_").replace(/\.js$/, "");
    writeFileSync(join(out, name + ".ir.json"), json(ir));
    const functions = ir.functions.map((fn) => ({
        id: fn.id,
        name: fn.name,
        loops: naturalLoops(fn, new Map(fn.blocks.map((b) => [b.id, b]))).map(
            ({ header, blocks }) => ({
                header,
                blocks: [...blocks],
                representations: fn.representations?.find(
                    (r) => r.header === header,
                ),
                operations: fn.blocks
                    .filter((b) => blocks.has(b.id))
                    .flatMap((b) => b.operations),
            }),
        ),
    }));
    // Serial compile only; this records emitted bytes and compile cost, not
    // a performance comparison (one sample on a shared developer machine).
    const targets = [];
    for (const target of ["linux-x64", "win32-x64"]) {
        const start = performance.now();
        const result = compile(source, {
            fileName: "/app.js",
            target,
            printAsm: true,
        });
        const compileMs = performance.now() - start;
        if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
        writeFileSync(join(out, name + "." + target + ".asm"), result.assembly);
        targets.push({
            target,
            compileMs,
            bytes: result.image.length,
            loops: loopAssembly(result.assembly, functions),
        });
    }
    summary.cases.push({ file, functions, targets });
}
writeFileSync(join(out, "summary.json"), json(summary));
console.log(out);
