import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { X509Certificate } from "node:crypto";
import { runModulesOnHost } from "./helpers/host.js";

// #668: no network services or certificate generation. As in https.test.ts,
// signature verification runs without GC stress on both native x64 targets.
const fixtures = fileURLToPath(
    new URL("../../tests/fixtures/tls/", import.meta.url),
);
const read = (name: string) => readFileSync(fixtures + name, "utf8");
const certs = {
    accepted: read("ec-cert.pem"),
    different: read("rsa-cert.pem"),
    expired: read("chain/expired.pem"),
    wrongIP: read("chain/wrong-host.pem"),
    untrusted: read("chain/untrusted.pem"),
    badSignature: read("chain/bad-signature.pem"),
};
const pins = Object.fromEntries(
    Object.entries(certs).map(([name, pem]) => [
        name,
        new X509Certificate(pem).fingerprint256,
    ]),
);
const ca = [read("ca.pem"), read("chain/root.pem")];
const serverScript = String.raw`
const https = require('node:https'), fs = require('node:fs'), path = require('node:path');
const read = (name) => fs.readFileSync(path.join(process.env.NONA_TLS_FIXTURES, name));
const configs = {
  accepted: { key: read('ec-key.pem'), cert: read('ec-cert.pem') },
  different: { key: read('rsa-key.pem'), cert: read('rsa-cert.pem') },
};
for (const [name, file] of Object.entries({ expired: 'expired', wrongIP: 'wrong-host', untrusted: 'untrusted', badSignature: 'bad-signature' })) {
  const issuer = name === 'untrusted' ? 'untrusted-ca' : 'inter';
  configs[name] = { key: read('chain/leaf-key.pem'), cert: Buffer.concat([read('chain/' + file + '.pem'), read('chain/' + issuer + '.pem')]) };
}
const ports = {}, servers = [];
let pending = Object.keys(configs).length;
for (const [name, config] of Object.entries(configs)) {
  const server = https.createServer({ ...config, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }, (req, res) => res.end('trusted body'));
  server.on('tlsClientError', () => {});
  server.listen(0, '127.0.0.1', () => {
    ports[name] = server.address().port;
    if (--pending === 0) console.log(JSON.stringify(ports));
  });
  servers.push(server);
}
process.stdin.resume();
process.stdin.on('end', () => { for (const server of servers) { server.closeAllConnections(); server.close(); } });
`;

let server: ChildProcess;
let ports: Record<string, number>;
before(async () => {
    server = spawn(process.execPath, ["-e", serverScript], {
        env: { ...process.env, NONA_TLS_FIXTURES: fixtures },
        stdio: ["pipe", "pipe", "inherit"],
        windowsHide: true,
    });
    ports = await new Promise((resolve, reject) => {
        let output = "";
        const timer = setTimeout(() => {
            server.kill();
            reject(new Error("HTTPS pinning server startup timed out"));
        }, 10_000);
        server.stdout!.setEncoding("utf8");
        server.stdout!.on("data", (chunk: string) => {
            output += chunk;
            if (output.includes("\n")) {
                clearTimeout(timer);
                resolve(JSON.parse(output));
            }
        });
        server.on("error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
        server.on("exit", (code) => {
            clearTimeout(timer);
            reject(new Error("HTTPS pinning server exited with " + code));
        });
    });
});
after(async () => {
    if (!server || server.exitCode !== null || server.signalCode !== null)
        return;
    const exited = new Promise((resolve) => server.once("close", resolve));
    server.stdin!.end();
    const timer = setTimeout(() => server.kill(), 10_000);
    await exited;
    clearTimeout(timer);
});

const application = String.raw`
function failure(code, reason) {
  const error = new Error(reason);
  error.code = code;
  error.reason = reason;
  return error;
}
function pinPeer(expectedIP, expectedPin, state) {
  return (hostname, peer) => {
    state.calls++;
    state.raw = Buffer.from(peer.raw);
    state.callbackLeaf = peer.raw.equals(state.socket.getPeerCertificate().raw);
    const cert = new X509Certificate(peer.raw);
    const now = Date.now();
    let error;
    if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo))
      error = failure('ERR_TLS_PIN_VALIDITY', 'peer certificate is outside its validity period');
    else if (cert.checkIP(expectedIP) !== expectedIP)
      error = failure('ERR_TLS_PIN_IP', 'peer certificate does not contain the expected IP SAN');
    else error = tls.checkServerIdentity(hostname, peer);
    if (!error && cert.fingerprint256 !== expectedPin)
      error = failure('ERR_TLS_PIN_SHA256', 'peer certificate SHA-256 fingerprint does not match the pin');
    state.error = error;
    return error;
  };
}
function requestPeer(port, checkServerIdentity, state, agent = false, servername = '') {
  return new Promise((resolve) => {
    let responses = 0, body = '', error = null, secure = 0, sameLeaf = false, authorized = false, protocol = null;
    const req = https.get({ host: '127.0.0.1', port, ca, rejectUnauthorized: true, checkServerIdentity, agent, servername }, (res) => {
      responses++;
      sameLeaf = !!state.raw && state.raw.equals(res.socket.getPeerCertificate().raw);
      res.on('data', (chunk) => { body += chunk.toString(); });
    });
    req.on('socket', (socket) => {
      state.socket = socket;
      socket.once('secureConnect', () => {
        secure++;
        authorized = socket.authorized;
        protocol = socket.getProtocol();
      });
    });
    req.on('error', (err) => { error = err; });
    req.setTimeout(30000, () => req.destroy(failure('TEST_TIMEOUT', 'request timed out')));
    // Resolve only on close, so a rejection cannot hide later response/body events.
    req.on('close', () => resolve({
      code: error ? error.code : null, reason: error ? error.reason || error.message : null,
      sameError: error !== null && error === state.error,
      calls: state.calls, callbackLeaf: state.callbackLeaf === true,
      responses, body, secure, sameLeaf, authorized, protocol, reused: req.reusedSocket
    }));
  });
}
`;

function runClient(body: string, oracleBody = body): string[] {
    const prelude =
        "import https from 'node:https';\n" +
        "import tls from 'node:tls';\n" +
        "import { X509Certificate } from 'node:crypto';\n" +
        `const ca = ${JSON.stringify(ca)};\n` +
        `const ports = ${JSON.stringify(ports)};\n` +
        `const pins = ${JSON.stringify(pins)};\n` +
        application;
    const { native, oracle, oracleStatus, oracleStderr } = runModulesOnHost(
        { "main.mjs": prelude + body },
        "main.mjs",
        { gcStress: false, oracleSource: prelude + oracleBody },
    );
    assert.equal(oracleStatus, 0, oracleStderr);
    assert.equal(native.error, undefined);
    assert.equal(native.status, 0, native.stdout + native.stderr);
    assert.equal(native.stderr, "");
    const lines = native.stdout.trim().split("\n");
    // As in tls.test.ts, newer Node versions append a system-store hint.
    const expected = oracle
        .trim()
        .split("\n")
        .map((line) =>
            line.replace(/; if the root CA is installed locally[^"]*/g, ""),
        );
    assert.deepEqual(lines, expected);
    return lines;
}

test("node:https: pins the live leaf before response delivery and preserves CA, signature and identity checks", () => {
    // Check that each negative control isolates its intended condition.
    const now = Date.now();
    for (const name of ["accepted", "different", "wrongIP"] as const) {
        const cert = new X509Certificate(certs[name]);
        assert.ok(now >= Date.parse(cert.validFrom));
        assert.ok(now <= Date.parse(cert.validTo));
        assert.equal(
            cert.checkIP("127.0.0.1"),
            name === "wrongIP" ? undefined : "127.0.0.1",
        );
    }
    assert.notEqual(pins.accepted, pins.different);
    const expired = new X509Certificate(certs.expired);
    assert.ok(now > Date.parse(expired.validTo));
    assert.equal(expired.checkIP("127.0.0.1"), "127.0.0.1");
    const lines = runClient(String.raw`
(async () => {
  for (const name of ['accepted', 'different', 'expired', 'wrongIP', 'untrusted', 'badSignature', 'wrongName']) {
    const state = { calls: 0 };
    const pin = name === 'different' ? pins.accepted : name === 'wrongName' ? pins.accepted : pins[name];
    const check = pinPeer('127.0.0.1', pin, state);
    const result = await requestPeer(ports[name === 'wrongName' ? 'accepted' : name], check, state, false, name === 'wrongName' ? 'other.example' : '');
    console.log(JSON.stringify({ name, ...result }));
  }
})();
`);
    const results = lines.map((line) => JSON.parse(line));
    assert.equal(results.length, 7);
    const accepted = results[0]!;
    assert.equal(accepted.code, null);
    assert.equal(accepted.reason, null);
    assert.equal(accepted.responses, 1);
    assert.equal(accepted.body, "trusted body");
    assert.equal(accepted.calls, 1);
    assert.equal(accepted.callbackLeaf, true);
    assert.equal(accepted.sameLeaf, true);
    assert.equal(accepted.authorized, true);
    assert.equal(accepted.secure, 1);
    assert.equal(accepted.protocol, "TLSv1.3");
    const errors = [
        ["different", "ERR_TLS_PIN_SHA256", /fingerprint does not match/, 1],
        ["expired", "CERT_HAS_EXPIRED", /certificate has expired/, 0],
        ["wrongIP", "ERR_TLS_PIN_IP", /expected IP SAN/, 1],
        [
            "untrusted",
            "SELF_SIGNED_CERT_IN_CHAIN",
            /self-signed certificate in certificate chain/,
            0,
        ],
        [
            "badSignature",
            "CERT_SIGNATURE_FAILURE",
            /certificate signature failure/,
            0,
        ],
        [
            "wrongName",
            "ERR_TLS_CERT_ALTNAME_INVALID",
            /not in the cert's altnames/,
            1,
        ],
    ] as const;
    for (let i = 0; i < errors.length; i++) {
        const [name, code, reason, calls] = errors[i]!;
        const result = results[i + 1]!;
        assert.equal(result.name, name);
        assert.equal(result.code, code, name);
        assert.match(result.reason, reason, name);
        assert.equal(result.calls, calls, name);
        assert.equal(result.sameError, calls === 1, name);
        assert.equal(result.callbackLeaf, calls === 1, name);
        assert.equal(result.responses, 0, name);
        assert.equal(result.body, "", name);
        assert.equal(result.secure, 0, name);
    }
});

test("node:https: keep-alive sockets cannot cross distinct pin callback policies", () => {
    const body = String.raw`
(async () => {
  const allowed = { calls: 0 }, denied = { calls: 0 };
  // Same function source, different closed-over pins: stringifying is unsafe.
  const allow = pinPeer('127.0.0.1', pins.accepted, allowed);
  const deny = pinPeer('127.0.0.1', pins.different, denied);
  const agent = new https.Agent({ keepAlive: true, maxCachedSessions: 0 });
  const deniedAgent = agent;
  try {
    const first = await requestPeer(ports.accepted, allow, allowed, agent);
    await new Promise((resolve) => setImmediate(resolve));
    const second = await requestPeer(ports.accepted, allow, allowed, agent);
    await new Promise((resolve) => setImmediate(resolve));
    const third = await requestPeer(ports.accepted, deny, denied, deniedAgent);
    console.log(first.body, first.calls, first.reused, first.callbackLeaf, first.sameLeaf);
    console.log(second.body, second.calls, second.reused, second.sameLeaf);
    console.log(third.code, third.reason, third.calls, third.sameError, third.reused, third.responses, third.body.length, third.secure);
  } finally { agent.destroy(); deniedAgent.destroy(); }
})();
`;
    // Node 26 suppresses reuse for per-request callbacks. Its reference uses
    // one Agent per immutable policy, with the callback on the Agent; Nona must
    // provide the same trust outcome with distinct callbacks in ONE Agent.
    const oracleBody = body
        .replace(
            "const agent = new https.Agent({ keepAlive: true, maxCachedSessions: 0 });",
            "const agent = new https.Agent({ keepAlive: true, maxCachedSessions: 0, checkServerIdentity: allow });",
        )
        .replace(
            "const deniedAgent = agent;",
            "const deniedAgent = new https.Agent({ keepAlive: true, maxCachedSessions: 0, checkServerIdentity: deny });",
        );
    assert.deepEqual(runClient(body, oracleBody), [
        "trusted body 1 false true true",
        "trusted body 1 true true",
        "ERR_TLS_PIN_SHA256 peer certificate SHA-256 fingerprint does not match the pin 1 true false 0 0 0",
    ]);
});

test("node:https: the documented pinning client is executable under Nona and Node", () => {
    const network = readFileSync(
        new URL("../../docs/network.md", import.meta.url),
        "utf8",
    );
    const section = network.split("### HTTPS peer pinning")[1];
    const example = section?.match(/```js\r?\n([\s\S]*?)\r?\n```/)?.[1];
    assert.ok(
        example,
        "docs/network.md must contain the executable pinning client",
    );
    const { native, oracle, oracleStatus, oracleStderr } = runModulesOnHost(
        {
            "main.mjs":
                `process.env.PIN_PORT = '${ports.accepted}';\n` + example,
            "lan-ca.pem": ca[0]!,
            "trusted-leaf.pem": certs.accepted,
        },
        "main.mjs",
        { gcStress: false },
    );
    assert.equal(native.error, undefined);
    assert.equal(native.status, 0, native.stdout + native.stderr);
    assert.equal(native.stderr, "");
    assert.equal(oracleStatus, 0, oracleStderr);
    assert.equal(native.stdout, "trusted body");
    assert.equal(native.stdout, oracle);
});
