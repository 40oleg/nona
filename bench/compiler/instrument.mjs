// Diagnostic builds only: checked edits of emitted JS, never production sources.
import { lex } from "../../dist/src/frontend/lexer.js";
import { parse } from "../../dist/src/frontend/parser.js";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hashTree } from "./fixture.mjs";

export function instrumentSource(source, fileName, targets, runtimeImport) {
    const ast = parse(lex(source, { module: true }), { module: true });
    const edits = [],
        found = new Set();
    function visit(node) {
        if (!node || typeof node !== "object") return;
        const fn =
            node.kind === "Function"
                ? node
                : node.value?.kind === "FunctionExpression" && node.value.method
                  ? node.value
                  : null;
        const name = fn === node ? node.id?.name : node.key?.value;
        if (fn && name && fn.body) {
            const phase = targets[name];
            if (phase) {
                if (found.has(name))
                    throw new Error(
                        "Ambiguous diagnostic hook: " + fileName + ":" + name,
                    );
                found.add(name);
                edits.push({
                    at: fn.body.span.start + 1,
                    text: `\n    const __profileId=__profileEnter(${JSON.stringify(phase)});\n    try {\n`,
                });
                // bootstrap-selfhost replaces compilerFingerprint through its
                // unindented closing brace. Keep injected braces indented.
                edits.push({
                    at: fn.body.span.end - 1,
                    text: "\n    } finally { __profileExit(__profileId); }\n",
                });
            }
        }
        for (const [key, value] of Object.entries(node)) {
            if (key === "span" || key === "source" || key === "sourceSpan")
                continue;
            if (Array.isArray(value)) value.forEach(visit);
            else visit(value);
        }
    }
    visit(ast);
    for (const name of Object.keys(targets))
        if (!found.has(name))
            throw new Error(
                "Diagnostic hook missing: " + fileName + ":" + name,
            );
    for (const edit of edits.sort((a, b) => b.at - a.at))
        source = source.slice(0, edit.at) + edit.text + source.slice(edit.at);
    return {
        source:
            `import {profileEnter as __profileEnter,profileExit as __profileExit} from ${JSON.stringify(runtimeImport)};\n` +
            source,
        hooks: found.size,
    };
}

// Explicit boundaries; a graph's residual time is not labelled parsing or
// resolution. Parsing includes lexer time only through nesting, never twice.
const hooks = {
    "cli.js": { main: "cli" },
    "cache.js": {
        compilerFingerprint: "cache-fingerprint",
        encodeBaseImage: "cache-encode",
        decodeBaseImage: "cache-decode",
        get: "cache-read",
        set: "cache-write",
    },
    "compiler.js": {
        compile: "compile",
        compileToIR: "frontend",
        compileModuleToIR: "module-frontend",
        prunedModuleGraph: "pruning",
    },
    "frontend/node-resolution.js": {
        resolve: "resolution",
        packageEntry: "entry-resolution",
        packageScope: "resolution-scope",
        packageAt: "resolution-package",
    },
    "frontend/commonjs.js": {
        mainSource: "commonjs-entry",
        moduleSource: "commonjs-module",
        program: "commonjs-program",
        analysis: "commonjs-analysis",
        wrapper: "commonjs-wrapper",
    },
    "frontend/modules.js": {
        loadModuleGraph: "module-graph",
        moduleRequests: "reachability-requests",
    },
    "frontend/builtin-pruning.js": {
        pruneBuiltinModules: "builtin-reachability",
    },
    "link.js": { requestLink: "runtime-selection" },
    "frontend/lexer.js": { lex: "lexing" },
    "frontend/parser.js": { parse: "parsing" },
    "frontend/binder.js": { bind: "binding" },
    "ir/lower.js": { lower: "lowering" },
    "backend/x64/codegen.js": { generate: "codegen" },
    "backend/linux/index.js": { linkLinux: "linking" },
    "backend/pe/writer.js": { linkPe: "linking" },
};

export function instrumentBuild(checkout) {
    const root = resolve(checkout, "dist/src");
    const before = hashTree(root);
    const runtime = resolve(
        dirname(fileURLToPath(import.meta.url)),
        "profile-runtime.mjs",
    );
    const destination = resolve(root, "compiler-profile.js");
    if (existsSync(destination))
        throw new Error("Compiler already instrumented");
    const changes = [];
    // Validate all edits before modifying any file.
    for (const [file, targets] of Object.entries(hooks)) {
        const path = resolve(root, file);
        const original = readFileSync(path, "utf8");
        let imported = relative(dirname(path), destination).replaceAll(
            "\\",
            "/",
        );
        if (!imported.startsWith(".")) imported = "./" + imported;
        const result = instrumentSource(original, file, targets, imported);
        changes.push({ path, file, original, ...result });
    }
    cpSync(runtime, destination);
    for (const change of changes) writeFileSync(change.path, change.source);
    const sha = (text) => createHash("sha256").update(text).digest("hex");
    const receipt = {
        before,
        after: hashTree(root),
        runtimeSha256: sha(readFileSync(runtime)),
        changes: changes.map(({ file, original, source, hooks }) => ({
            file,
            hooks,
            beforeSha256: sha(original),
            afterSha256: sha(source),
            original,
            patched: source,
        })),
    };
    writeFileSync(
        resolve(checkout, "diagnostic-patch.json"),
        JSON.stringify(receipt, null, 2),
    );
    return receipt;
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
    instrumentBuild(process.argv[2]);
