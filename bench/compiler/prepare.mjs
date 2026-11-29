// Construct manifests only after the caller has verified/downloaded the release.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
    generateFixture,
    copyPgFixture,
    pgFixtureProvenance,
} from "./fixture.mjs";

export const revision = "1eaeb279fdd7305f6dff21299be4e395a6a970ac";
export const archiveSha256 =
    "f3c69612788e6ac1c7cd577d651aec6569845b1b3e700f0032195ae7c9d8d75d";

export function prepare(
    directory,
    { long = false, diagnostics = false, pgLoad = false } = {},
) {
    directory = resolve(directory);
    const source = join(directory, "release-source");
    const native = join(directory, "release-tools", "nona");
    if (!existsSync(native) || !existsSync(join(source, "dist/cli.js")))
        throw new Error("Prepare both matching release compilers first");
    mkdirSync(join(directory, "inputs"), { recursive: true });
    const cases = [];
    for (const size of pgLoad ? [] : long ? [8, 256] : [8]) {
        const root = join(directory, "inputs", "graph-" + size);
        const fixture = generateFixture(root, size);
        writeFileSync(
            join(directory, "inputs", `graph-${size}.manifest.json`),
            JSON.stringify(fixture, null, 2),
        );
        cases.push({
            name: "graph-" + size,
            root,
            cwd: root,
            entry: fixture.entry,
            oracle: [process.execPath, fixture.entry],
            expectedStdout: fixture.expectedStdout,
            flags: ["--target", "linux-x64"],
        });
    }
    if (pgLoad) {
        const root = join(directory, "inputs", "pg-load");
        copyPgFixture(root);
        cases.push({
            name: "pg-load",
            root,
            cwd: root,
            entry: join(root, "load.cjs"),
            oracle: [process.execPath, join(root, "load.cjs")],
            expectedStdout: "PASS load dns pg.Client pg-copy-streams.from\n",
            flags: ["--target", "linux-x64"],
        });
    }
    const compilers = [
        {
            name: "release-native",
            command: [native],
            hashRoot: join(directory, "release-tools"),
            revision,
            kind: "untouched-release",
        },
        {
            name: "release-source",
            command: [process.execPath, join(source, "dist/cli.js")],
            hashRoot: join(source, "dist"),
            revision,
            kind: "untouched-release-source",
        },
    ];
    if (diagnostics) {
        const diagnostic = join(directory, "diagnostic-source");
        const patch = JSON.parse(
            readFileSync(join(diagnostic, "diagnostic-patch.json"), "utf8"),
        );
        for (const host of ["source", "native"]) {
            const command =
                host === "source"
                    ? [process.execPath, join(diagnostic, "dist/cli.js")]
                    : [join(directory, "diagnostic-native", "nona")];
            for (const profile of [false, true])
                compilers.push({
                    name: `diagnostic-${host}-${profile ? "on" : "off"}`,
                    command,
                    hashRoot:
                        host === "source"
                            ? join(diagnostic, "dist")
                            : join(directory, "diagnostic-native"),
                    revision,
                    kind: "diagnostic",
                    patch: {
                        source: revision,
                        before: patch.before.sha256,
                        after: patch.after.sha256,
                        runtime: patch.runtimeSha256,
                    },
                    profile,
                    baseline: profile
                        ? `diagnostic-${host}-off`
                        : `release-${host}`,
                });
        }
    }
    const config = {
        schemaVersion: 1,
        provenance: {
            release: "v0.36.0",
            revision,
            archiveSha256,
            originalReport: "https://github.com/40oleg/nona/issues/670",
            observation:
                "Native pg/submodules/main exceeded 90s on the reporter's Linux x64 machine; source CLI completed. Machine/dependencies/revision of VI Toolkit not yet available; this is not a reproduced measurement.",
            fixtureScope: pgLoad
                ? "Public pg/pg-copy-streams full load entry from #672; no database connection. This is not the missing original VI Toolkit graph."
                : "Original synthetic CommonJS graph; 256 packages is a provisional scaling workload, not a calibrated VI Toolkit equivalent.",
            ...(pgLoad ? { fixture: pgFixtureProvenance } : {}),
        },
        compilers,
        cases,
        budgets: long || pgLoad ? [90, 300] : [90],
        repetitions: long || pgLoad ? 2 : 1,
        ...(pgLoad
            ? {
                  observation: {
                      kind: "v0.36.0-pg-load",
                      compilerPairs: [
                          ["release-native", "release-source"],
                          ...(diagnostics
                              ? [
                                    [
                                        "diagnostic-native-off",
                                        "diagnostic-source-off",
                                    ],
                                    [
                                        "diagnostic-native-on",
                                        "diagnostic-source-on",
                                    ],
                                ]
                              : []),
                      ],
                  },
              }
            : {}),
    };
    writeFileSync(
        join(directory, pgLoad ? "pg-config.json" : "config.json"),
        JSON.stringify(config, null, 2),
    );
    return config;
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
    prepare(process.argv[2], {
        long: process.argv.includes("--long"),
        diagnostics: process.argv.includes("--diagnostics"),
        pgLoad: process.argv.includes("--pg-load"),
    });
