import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { compileModuleToIR } from "../src/compiler.js";
import { nativeTargets } from "../src/target.js";
import { runModulesOnHost } from "./helpers/host.js";

const pems: Record<string, string> = {};
for (const name of [
    "ec-cert",
    "rsa-cert",
    "chain/leaf",
    "chain/root",
    "chain/cn-only",
    "chain/expired",
    "chain/future",
    "chain/wrong-host",
])
    pems[name] = readFileSync(
        new URL("../../tests/fixtures/tls/" + name + ".pem", import.meta.url),
        "utf8",
    );

function agree(body: string, extra: Record<string, string> = {}) {
    const source =
        "import crypto, { X509Certificate, createHash } from 'node:crypto';\n" +
        "import { Buffer } from 'node:buffer';\n" +
        `const pems = ${JSON.stringify(pems)};\n` +
        "const leaf = new X509Certificate(pems['chain/leaf']);\n" +
        body;
    // Like the existing X.509 regressions, avoid collecting on every allocation
    // in the certificate parser and hash loops.
    const result = runModulesOnHost(
        { "main.mjs": source, ...extra },
        "main.mjs",
        {
            gcStress: false,
        },
    );
    assert.equal(result.oracleStatus, 0, result.oracleStderr);
    assert.equal(result.native.error, undefined);
    assert.equal(
        result.native.status,
        0,
        result.native.stdout + result.native.stderr,
    );
    assert.equal(result.native.stdout, result.oracle);
}

test("crypto X509Certificate: named, default and CommonJS exports; PEM/DER, dates and fingerprints", () => {
    agree(
        String.raw`
import { X509Certificate as bare } from 'crypto';
import required from './require.cjs';
console.log(X509Certificate === crypto.X509Certificate, X509Certificate === bare,
  required[0] === X509Certificate, required[1] === X509Certificate);
for (const name of Object.keys(pems)) {
  const pem = new X509Certificate(pems[name]);
  const der = new X509Certificate(pem.raw);
  console.log(name, Buffer.isBuffer(pem.raw), pem.raw.equals(der.raw),
    pem.fingerprint256 === der.fingerprint256);
  console.log(pem.validFrom, pem.validTo, pem.validFromDate instanceof Date,
    pem.validToDate instanceof Date, pem.validFromDate.toISOString(), pem.validToDate.toISOString());
  const hash = createHash('sha256').update(pem.raw).digest('hex').toUpperCase().match(/../g).join(':');
  console.log(pem.fingerprint256, hash === pem.fingerprint256, pem.subjectAltName);
}
// The same public key and TBS with a different signature is a different certificate.
const changed = Buffer.from(leaf.raw);
changed[changed.length - 1] ^= 1;
const other = new X509Certificate(changed);
console.log(other.fingerprint256 !== leaf.fingerprint256, other.checkIP('127.0.0.1'));
const withTail = new X509Certificate(Buffer.concat([leaf.raw, Buffer.from('trailing bytes')]));
console.log(withTail.raw.equals(leaf.raw), withTail.fingerprint256 === leaf.fingerprint256);
`,
        {
            "require.cjs":
                "module.exports = [require('crypto').X509Certificate, require('node:crypto').X509Certificate];",
        },
    );
});

test("crypto X509Certificate: Buffer, TypedArray and DataView input bounds and copies", () => {
    agree(String.raw`
const pem = pems['chain/leaf'];
const paddedPem = Buffer.from(pem + '\n'.repeat((8 - pem.length % 8) % 8));
for (const bytes of [leaf.raw, Buffer.concat([leaf.raw, Buffer.from([0])]), new X509Certificate(pems['rsa-cert']).raw,
  new X509Certificate(pems['chain/expired']).raw, paddedPem]) {
  const expected = new X509Certificate(bytes);
  const storage = new Uint8Array(bytes.length + 16).fill(0xa5);
  storage.set(bytes, 8);
  const views = [
    Buffer.from(storage.buffer, 8, bytes.length),
    new Uint8Array(storage.buffer, 8, bytes.length),
    new Int8Array(storage.buffer, 8, bytes.length),
    new DataView(storage.buffer, 8, bytes.length),
  ];
  // An even-sized PEM/DER input also exercises element counts versus byte counts.
  if (bytes.length % 2 === 0) views.push(new Uint16Array(storage.buffer, 8, bytes.length / 2));
  if (bytes.length % 4 === 0) views.push(new Uint32Array(storage.buffer, 8, bytes.length / 4));
  if (bytes.length % 8 === 0) views.push(new BigUint64Array(storage.buffer, 8, bytes.length / 8));
  const certs = views.map(view => new X509Certificate(view));
  storage.fill(0);
  for (const cert of certs) console.log(cert.raw.equals(expected.raw),
    cert.fingerprint256 === expected.fingerprint256, cert.validFrom === expected.validFrom,
    cert.subjectAltName === expected.subjectAltName, cert.checkIP('::1'));
}
// Buffer.slice is a view too; the certificate must own a copy.
const input = Buffer.from(leaf.raw);
const cert = new X509Certificate(input);
input.fill(0);
console.log(cert.raw.equals(leaf.raw), cert.fingerprint256 === leaf.fingerprint256, cert.checkIP('127.0.0.1'));
const output = cert.raw;
output.fill(0);
cert.validFromDate.setTime(0);
console.log(cert.fingerprint256 === leaf.fingerprint256, cert.validFrom === leaf.validFrom, cert.checkIP('::1'));
`);
});

test("crypto X509Certificate: decoded IP SAN matching without CN or DNS fallback", () => {
    // Replace equal-length names in existing fixtures. Signatures are intentionally
    // unchanged: inspection, like Node's constructor, does not verify signatures.
    const cn = new X509Certificate(pems["chain/cn-only"]!).raw;
    cn.set(Buffer.from("127.0.0.1"), cn.indexOf(Buffer.from("localhost")));
    // Reuse the leaf SAN, changing its IPv4 bytes to a different address and its
    // DNS localhost entry to the queried IP, so DNS cannot satisfy checkIP.
    const dnsCert = new X509Certificate(pems["chain/leaf"]!).raw;
    const san = dnsCert.indexOf(
        Buffer.from([0x82, 9, ...Buffer.from("localhost")]),
    );
    assert.ok(san >= 0);
    dnsCert.set(Buffer.from("127.0.0.1"), san + 2);
    const ip = dnsCert.indexOf(Buffer.from([0x87, 4, 127, 0, 0, 1]));
    assert.ok(ip >= 0);
    dnsCert[ip + 5] = 2;
    const ipv6: string[] = [];
    for (const hex of [
        "20010db8abcd0000000000000000cafe",
        "00000000000000000000ffff7f000001",
    ]) {
        const raw = new X509Certificate(pems["chain/leaf"]!).raw;
        const at = raw.indexOf(Buffer.from([0x87, 16, ...Buffer.alloc(15), 1]));
        assert.ok(at >= 0);
        raw.set(Buffer.from(hex, "hex"), at + 2);
        ipv6.push(raw.toString("base64"));
    }
    agree(String.raw`
for (const ip of ['127.0.0.1', '127.0.0.2', '0.0.0.0', '255.255.255.255',
  '::1', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001',
  '::2', '2001:db8::1', '::ffff:127.0.0.1', '0:0:0:0:0:ffff:7f00:1'])
  console.log(ip, leaf.checkIP(ip));
for (const name of ['chain/root', 'chain/cn-only', 'chain/wrong-host', 'chain/expired']) {
  const cert = new X509Certificate(pems[name]);
  console.log(name, cert.checkIP('127.0.0.1'), cert.checkIP('::1'));
}
for (const encoded of ${JSON.stringify([cn.toString("base64"), dnsCert.toString("base64")])}) {
  const cert = new X509Certificate(Buffer.from(encoded, 'base64'));
  console.log(cert.subjectAltName, cert.checkIP('127.0.0.1'));
}
for (const encoded of ${JSON.stringify(ipv6)}) {
  const cert = new X509Certificate(Buffer.from(encoded, 'base64'));
  console.log(cert.subjectAltName);
  for (const ip of ['2001:db8:abcd::cafe', '2001:0DB8:ABCD:0:0:0:0:CAFE',
    '2001:db8:abcd::caff', '::ffff:127.0.0.1', '::FFFF:7F00:1', '::ffff:127.0.0.2'])
    console.log(ip, cert.checkIP(ip));
}
`);
});

test("crypto X509Certificate: invalid argument types, IP literals and malformed certificates", () => {
    agree(String.raw`
const errorOf = fn => { try { fn(); return 'accepted'; } catch (e) { return e.name + ':' + e.code; } };
for (const value of [undefined, null, 42, true, {}, [], new ArrayBuffer(8)])
  console.log(errorOf(() => new X509Certificate(value)));
for (const value of [undefined, null, 42, {}, [], new String('127.0.0.1')])
  console.log(errorOf(() => leaf.checkIP(value)));
for (const value of ['', 'localhost', '127.1', '127.00.0.1', '256.0.0.1', '1.2.3.4.5',
  '[::1]', '::1%lo', ':1', '1:', '1::2::3', '1:2:3:4:5:6:7:8:9',
  '::ffff:127.00.0.1', '::ffff:256.0.0.1', '::ffff:1.2.3', '::1 ', ' 127.0.0.1'])
  console.log(value, errorOf(() => leaf.checkIP(value)));
const badAlgorithm = Buffer.from(leaf.raw);
badAlgorithm[badAlgorithm.indexOf(Buffer.from([0x30, 0x0a, 0x06, 0x08]))] = 0x31;
for (const value of ['', 'not a certificate', '-----BEGIN CERTIFICATE-----\n!\n-----END CERTIFICATE-----',
  Buffer.alloc(0), Buffer.from([0x30, 0]), Buffer.from([0x30, 0x80, 0, 0]), leaf.raw.subarray(0, 40),
  leaf.raw.subarray(0, leaf.raw.length - 1), badAlgorithm]) {
  try { new X509Certificate(value); console.log('accepted malformed'); }
  catch (e) { console.log(e instanceof Error, typeof e.code === 'string'); }
}
`);
});

test("crypto X509Certificate: crypto-only compilation on targets without networking", () => {
    for (const { target } of nativeTargets) {
        if (target === "linux-x64" || target === "win32-x64") continue;
        assert.doesNotThrow(
            () =>
                compileModuleToIR(
                    `import { X509Certificate } from 'node:crypto';
const cert = new X509Certificate(${JSON.stringify(pems["chain/leaf"])});
console.log(cert.raw.length, cert.validFrom, cert.validTo, cert.validFromDate.getTime(),
  cert.validToDate.getTime(), cert.fingerprint256, cert.subjectAltName, cert.checkIP('::1'));`,
                    "/crypto-x509.mjs",
                    { resolve: () => undefined, read: () => undefined },
                    "",
                    target,
                ),
            target,
        );
    }
});
