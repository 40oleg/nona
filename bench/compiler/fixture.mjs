// Original MIT-licensed sources, generated without npm/network dependencies.
import { createHash } from "node:crypto";
import {
    existsSync,
    copyFileSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    lstatSync,
    writeFileSync,
} from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Exact coordinator-supplied bytes from #672, not a regenerated npm lock.
export const pgFixtureProvenance = {
    sourceRevision: "1565680f4c628ab54c974e06fe559683f721234f",
    sourcePath: "tests/fixtures/postgres",
    sourcePR: "https://github.com/40oleg/nona/pull/672",
    dependencies: { pg: "8.16.3", "pg-copy-streams": "7.0.0" },
    files: {
        "package.json":
            "6a6fbe309763dec7b1ae43f72e306619fa16a2bfa36c74a16003fd97c05614d0",
        "package-lock.json":
            "7bc22fc0db8ad18a793eb9a2e2216dbf0f01215a0888f557ce7270c74b34694f",
        "load.cjs":
            "86085a8b5d295dc783f4996f207c92d0a0af0ba14283d128d3859be89ab3a0c2",
    },
};

export function verifyPgFixture(directory) {
    for (const [name, expected] of Object.entries(pgFixtureProvenance.files)) {
        const actual = createHash("sha256")
            .update(readFileSync(join(directory, name)))
            .digest("hex");
        if (actual !== expected)
            throw new Error("Pinned pg fixture bytes changed: " + name);
    }
}

export function copyPgFixture(directory) {
    if (existsSync(directory))
        throw new Error("pg fixture needs a fresh directory");
    const source = join(
        dirname(fileURLToPath(import.meta.url)),
        "fixtures/pg-load",
    );
    verifyPgFixture(source);
    mkdirSync(directory, { recursive: true });
    for (const name of Object.keys(pgFixtureProvenance.files))
        copyFileSync(join(source, name), join(directory, name));
    verifyPgFixture(directory);
}

export function hashTree(directory) {
    if (lstatSync(directory).isSymbolicLink())
        throw new Error(
            "Input root must be a materialized snapshot: " + directory,
        );
    const files = [];
    function walk(dir) {
        for (const name of readdirSync(dir).sort()) {
            const path = join(dir, name);
            const stat = lstatSync(path);
            if (stat.isSymbolicLink())
                throw new Error(
                    "Input symlinks need an explicit materialized snapshot: " +
                        path,
                );
            if (stat.isDirectory()) walk(path);
            else if (stat.isFile())
                files.push({
                    path: relative(directory, path).replaceAll("\\", "/"),
                    bytes: stat.size,
                    sha256: createHash("sha256")
                        .update(readFileSync(path))
                        .digest("hex"),
                });
        }
    }
    walk(directory);
    return {
        sha256: createHash("sha256")
            .update(JSON.stringify(files))
            .digest("hex"),
        files,
    };
}

export function generateFixture(directory, size = 8) {
    if (!Number.isInteger(size) || size < 1 || size > 1024)
        throw new Error("Invalid graph size (1..1024)");
    if (existsSync(directory))
        throw new Error(
            "Fixture directory already exists; use a new empty path",
        );
    directory = resolve(directory);
    const put = (path, text) => {
        const file = join(directory, path);
        mkdirSync(resolve(file, ".."), { recursive: true });
        writeFileSync(file, text);
    };
    put("package.json", '{"private":true,"type":"commonjs"}\n');
    put("shared.json", '{"value":7}\n');
    put(
        "cycle-a.cjs",
        'exports.value=1;const b=require("./cycle-b.cjs");exports.value+=b.value;\n',
    );
    put(
        "cycle-b.cjs",
        'const a=require("./cycle-a.cjs");exports.value=a.value+1;\n',
    );
    let entry = "let sum=0;\n";
    for (let i = 0; i < size; i++) {
        const pkg = `node_modules/graph-${i}`;
        put(
            pkg + "/package.json",
            JSON.stringify({
                name: `graph-${i}`,
                version: "1.0.0",
                type: "commonjs",
                exports: {
                    ".": { require: "./index.js", default: "./index.js" },
                    "./value": "./value.js",
                },
            }) + "\n",
        );
        put(pkg + "/value.js", `module.exports=${i + 1};\n`);
        // Shared bare/subpath imports, JSON, optional misses and a package ring.
        // The ring is only read from exported functions, after initialization.
        put(
            pkg + "/index.js",
            `const shared=require("../../shared.json");\nconst value=require("graph-${i}/value");\nconst next=require("graph-${(i + 1) % size}/value");\ntry{require("./optional-missing")}catch(e){}\nexports.value=function(){return value+shared.value};\nexports.next=function(){return next};\n`,
        );
        entry += `sum+=require("graph-${i}").value();\n`;
    }
    entry += `sum+=require("./cycle-a.cjs").value;console.log("graph ${size} "+sum);\n`;
    put("main.cjs", entry);
    const inventory = hashTree(directory);
    return {
        ...inventory,
        packages: size,
        entry: join(directory, "main.cjs"),
        sourceBytes: inventory.files.reduce((n, f) => n + f.bytes, 0),
        expectedStdout: `graph ${size} ${(size * (size + 1)) / 2 + size * 7 + 3}\n`,
    };
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
    console.log(
        JSON.stringify(
            generateFixture(process.argv[2], Number(process.argv[3] || 8)),
            null,
            2,
        ),
    );
}
