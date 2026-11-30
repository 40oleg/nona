import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const coreUrl = new URL("../src/lib/modules/x509-core.js", import.meta.url)
    .href;
const x509Url = new URL("../src/lib/modules/x509.js", import.meta.url).href;
const observedCoreUrl = "nona-test:observed-x509-core";
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (
            specifier === "nona:internal/x509-core" &&
            context.parentURL === x509Url
        )
            return { url: observedCoreUrl, shortCircuit: true };
        if (specifier.startsWith("nona:internal/")) {
            const name = specifier.slice("nona:internal/".length);
            // Every verification below supplies ca; the host store is never read.
            return nextResolve(
                new URL(
                    "../src/lib/modules/" +
                        (name === "x509-store" ? "x509-store-linux" : name) +
                        ".js",
                    import.meta.url,
                ).href,
                context,
            );
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url !== observedCoreUrl) return nextLoad(url, context);
        return {
            format: "module",
            shortCircuit: true,
            source: `
                export * from ${JSON.stringify(coreUrl)};
                import { parseCertificate as parse } from ${JSON.stringify(coreUrl)};
                export const calls = [];
                export function parseCertificate(...args) {
                    calls.push(args);
                    return parse(...args);
                }
            `,
        };
    },
});
let x: any, calls: unknown[][];
try {
    x = await import(x509Url);
    ({ calls } = await import(observedCoreUrl));
} finally {
    hooks.deregister();
}

test("TLS certificate parsing passes each fixture with explicit TLS mode at every chain position", () => {
    const pem = (name: string) =>
        readFileSync("tests/fixtures/tls/chain/" + name + ".pem", "utf8");
    const leaf = x.certificateList(pem("leaf"))[0];
    const inter = x.certificateList(pem("inter"))[0];
    const root = x.certificateList(pem("root"))[0];
    for (const chain of [
        [leaf, inter, root],
        [leaf, root, inter],
    ]) {
        calls.length = 0;
        const result = x.verifyPeer(
            chain,
            { ca: pem("root") },
            "localhost",
            Date.UTC(2027, 0, 1),
        );
        assert.equal(result.authorized, true, result.error?.message);
        assert.equal(result.error, null);
        assert.deepEqual(result.path, [leaf, inter, root]);
        assert.ok(calls.length >= chain.length);
        for (const [index, certificate] of chain.entries()) {
            const args = calls[index]!;
            assert.equal(args[0], certificate);
            assert.equal(args.length, 2);
            assert.equal(args[1], false);
        }
    }
});
