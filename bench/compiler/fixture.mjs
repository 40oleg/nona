// Original MIT-licensed sources, generated without npm/network dependencies.
import { createHash } from "node:crypto";
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    lstatSync,
    writeFileSync,
} from "node:fs";
import { join, resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";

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
