// Certificate decoding and display shared by crypto and TLS.
// No networking, trust stores, signature verification or crypto dependencies.
import { Buffer } from "node:buffer";
import * as t from "nona:internal/der";

export function codedError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}
export function toHex(bytes, separator) {
    let text = "";
    for (let i = 0; i < bytes.length; i++) {
        if (separator && i > 0) text += separator;
        text += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
    }
    return text;
}
export function equalBytes(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}
function latin1(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i++)
        text += String.fromCharCode(bytes[i]);
    return text;
}

// ---- Parsing -------------------------------------------------------------------
const nameKeys = {
    "2.5.4.3": "CN",
    "2.5.4.4": "SN",
    "2.5.4.5": "serialNumber",
    "2.5.4.6": "C",
    "2.5.4.7": "L",
    "2.5.4.8": "ST",
    "2.5.4.9": "street",
    "2.5.4.10": "O",
    "2.5.4.11": "OU",
    "2.5.4.12": "title",
    "2.5.4.42": "GN",
    "2.5.4.97": "organizationIdentifier",
    "1.2.840.113549.1.9.1": "emailAddress",
    "0.9.2342.19200300.100.1.1": "UID",
    "0.9.2342.19200300.100.1.25": "DC",
};
const stringTags = [0x0c, 0x13, 0x14, 0x16, 0x1a, 0x1c, 0x1e];
/**
 * A Name as Node's subject/issuer object, its RDNs in canonical form (OpenSSL
 * compares names case-insensitively with whitespace folded) and its key, the
 * canonical text used to match issuers.
 */
function parseName(bytes, node) {
    if (node.tag !== 0x30) throw codedError("ERR_NONA_DER", "bad Name");
    const object = {},
        rdns = [];
    for (const rdn of t.derChildren(bytes, node)) {
        if (rdn.tag !== 0x31) throw codedError("ERR_NONA_DER", "bad RDN");
        const parts = [];
        for (const attribute of t.derChildren(bytes, rdn)) {
            const [type, value] = t.derChildren(bytes, attribute);
            const oid = t.derOid(bytes, type);
            const isString = stringTags.includes(value.tag);
            const text = isString
                ? t.derString(bytes, value)
                : toHex(t.derEncoding(bytes, value));
            const key = nameKeys[oid] || oid;
            if (object[key] === undefined) object[key] = text;
            else if (Array.isArray(object[key])) object[key].push(text);
            else object[key] = [object[key], text];
            parts.push(
                oid +
                    "=" +
                    (isString
                        ? text
                              .trim()
                              .replace(/\s+/g, " ")
                              .replace(/[A-Z]+/g, (s) => s.toLowerCase())
                        : text),
            );
        }
        rdns.push(parts.sort().join("+"));
    }
    return { object, rdns, key: rdns.join(",") };
}
function formatIP(bytes) {
    if (bytes.length === 4) return Array.from(bytes).join(".");
    if (bytes.length !== 16) return "<invalid length=" + bytes.length + ">";
    const groups = [];
    for (let i = 0; i + 1 < bytes.length; i += 2)
        groups.push(
            ((bytes[i] << 8) | bytes[i + 1]).toString(16).toUpperCase(),
        );
    return groups.join(":");
}
/** GeneralNames as [{ type, number, value, bytes }]. */
function parseGeneralNames(bytes, node) {
    const names = [];
    for (const name of t.derChildren(bytes, node)) {
        const data = t.derValue(bytes, name);
        const entry = { number: name.number, bytes: data };
        if (name.cls !== 2) throw codedError("ERR_NONA_DER", "bad GeneralName");
        const text = { 1: "email", 2: "DNS", 6: "URI" }[name.number];
        if (text !== undefined) {
            entry.type = text;
            entry.value = latin1(data);
        } else if (name.number === 7) {
            entry.type = "IP Address";
            entry.value = formatIP(data);
        } else if (name.number === 4) {
            entry.type = "DirName";
            entry.name = parseName(
                bytes,
                t.derRead(bytes, name.start, name.end),
            );
        } else entry.type = "other";
        names.push(entry);
    }
    return names;
}
/** A BIT STRING's first two bytes as a number (bit 0 of the ASN.1 value is 0x80 of the first byte). */
function bitFlags(bytes, node) {
    const bits = t.derBitString(bytes, node).bytes;
    return ((bits[0] || 0) << 8) | (bits[1] || 0);
}
// Extensions OpenSSL knows (X509_supported_extension); any other critical
// extension makes the certificate unusable. Policies are recognized but not
// processed.
const supportedExtensions = [
    "2.16.840.1.113730.1.1", // nsCertType
    "2.5.29.15", // keyUsage
    "2.5.29.17", // subjectAltName
    "2.5.29.19", // basicConstraints
    "2.5.29.32", // certificatePolicies
    "2.5.29.31", // cRLDistributionPoints
    "2.5.29.37", // extKeyUsage
    "1.3.6.1.5.5.7.48.1.5", // OCSP no check
    "2.5.29.36", // policyConstraints
    "2.5.29.30", // nameConstraints
    "2.5.29.33", // policyMappings
    "2.5.29.54", // inhibitAnyPolicy
];
const hashOids = {
    "1.3.14.3.2.26": "sha1",
    "2.16.840.1.101.3.4.2.1": "sha256",
    "2.16.840.1.101.3.4.2.2": "sha384",
    "2.16.840.1.101.3.4.2.3": "sha512",
};
/** RSASSA-PSS-params (RFC 4055): { hash, saltLength }, or null when unsupported. */
function pssParameters(bytes, node) {
    let hash = "sha1",
        mgfHash = "sha1",
        saltLength = 20;
    if (node === undefined || node.tag !== 0x30) return null;
    for (const field of t.derChildren(bytes, node)) {
        const inner = t.derRead(bytes, field.start, field.end);
        if (field.tag === 0xa0)
            hash = hashOids[t.derOid(bytes, t.derChildren(bytes, inner)[0])];
        else if (field.tag === 0xa1) {
            const [oid, parameters] = t.derChildren(bytes, inner);
            if (t.derOid(bytes, oid) !== "1.2.840.113549.1.1.8") return null;
            mgfHash =
                hashOids[t.derOid(bytes, t.derChildren(bytes, parameters)[0])];
        } else if (field.tag === 0xa2)
            saltLength = Number(t.derInteger(bytes, inner));
        else if (field.tag === 0xa3) {
            if (t.derInteger(bytes, inner) !== 1n) return null;
        } else return null;
    }
    if (!hash || hash !== mgfHash || saltLength < 0) return null;
    return { hash, saltLength };
}

/**
 * Parse a DER certificate. The result has the raw parts (raw, tbs,
 * signature, subjectPublicKeyInfo, issuerRaw, subjectRaw), the decoded
 * fields (version, serialNumber, issuer, subject, notBefore, notAfter in
 * ms), the signature algorithm, and the extensions: altNames, ca, pathLen,
 * keyUsage, extKeyUsage, nsCertType, subjectKeyId, authorityKeyId,
 * nameConstraints, infoAccess, plus criticalUnknown and invalid. Public
 * inspection requests strict ASN.1 field shapes; the TLS verifier retains
 * its existing parsing and deferred verification errors by default.
 */
export function parseCertificate(raw, strict = false) {
    raw = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const certificate = t.derRead(raw);
    // Node's public constructor reads the first DER certificate, excluding
    // trailing input bytes from raw and the fingerprint. TLS still requires
    // an exact Certificate encoding as before.
    if (strict && certificate.end < raw.length)
        raw = raw.subarray(0, certificate.end);
    if (certificate.tag !== 0x30 || certificate.end !== raw.length)
        throw codedError("ERR_NONA_DER", "Invalid DER: not a certificate");
    const certificateFields = t.derChildren(raw, certificate);
    const [tbsNode, algorithmNode, signatureNode] = certificateFields;
    if (
        (strict && certificateFields.length !== 3) ||
        tbsNode?.tag !== 0x30 ||
        algorithmNode?.tag !== 0x30 ||
        signatureNode?.tag !== 0x03
    )
        throw codedError("ERR_NONA_DER", "Invalid DER: not a certificate");
    const fields = t.derChildren(raw, tbsNode);
    let i = 0,
        version = 1;
    if (fields[0].tag === 0xa0) {
        version =
            Number(
                t.derInteger(
                    raw,
                    t.derRead(raw, fields[0].start, fields[0].end),
                ),
            ) + 1;
        i = 1;
    }
    const serial = fields[i++],
        signatureInTbs = fields[i++],
        issuer = fields[i++],
        validity = fields[i++],
        subject = fields[i++],
        spki = fields[i++];
    if (serial?.tag !== 2 || validity?.tag !== 0x30 || spki?.tag !== 0x30)
        throw codedError("ERR_NONA_DER", "Invalid DER: bad TBSCertificate");
    const times = t.derChildren(raw, validity);
    const [notBefore, notAfter] = times;
    const algorithm = t.derChildren(raw, algorithmNode);
    if (strict) {
        if (version < 1 || version > 3 || times.length !== 2)
            throw codedError("ERR_NONA_DER", "Invalid DER: bad TBSCertificate");
        t.derInteger(raw, serial);
        // Inspect the SPKI envelope without importing key or signature code.
        const key = t.derChildren(raw, spki);
        if (key.length !== 2 || key[0].tag !== 0x30 || key[1].tag !== 0x03)
            throw codedError(
                "ERR_NONA_DER",
                "Invalid DER: bad SubjectPublicKeyInfo",
            );
        t.derBitString(raw, key[1]);
        for (const identifier of [signatureInTbs, algorithmNode, key[0]]) {
            const parts = t.derChildren(raw, identifier);
            if (
                identifier.tag !== 0x30 ||
                parts.length < 1 ||
                parts.length > 2 ||
                parts[0].tag !== 0x06
            )
                throw codedError(
                    "ERR_NONA_DER",
                    "Invalid DER: bad AlgorithmIdentifier",
                );
            t.derOid(raw, parts[0]);
        }
    }
    const issuerName = parseName(raw, issuer),
        subjectName = parseName(raw, subject);
    const result = {
        raw,
        tbs: t.derEncoding(raw, tbsNode),
        version,
        signatureAlgorithm: t.derOid(raw, algorithm[0]),
        signatureAlgorithmRaw: t.derEncoding(raw, algorithmNode),
        signatureAlgorithmInTbs: t.derEncoding(raw, signatureInTbs),
        pss: null,
        signature: t.derBitString(raw, signatureNode).bytes,
        serialNumber: toHex(t.derUnsigned(raw, serial)).toUpperCase(),
        serialRaw: t.derValue(raw, serial),
        issuer: issuerName.object,
        issuerRaw: t.derEncoding(raw, issuer),
        issuerName,
        subject: subjectName.object,
        subjectRaw: t.derEncoding(raw, subject),
        subjectName,
        notBefore: t.derTime(raw, notBefore),
        notAfter: t.derTime(raw, notAfter),
        subjectPublicKeyInfo: t.derEncoding(raw, spki),
        altNames: [],
        ca: undefined,
        pathLen: -1,
        keyUsage: undefined,
        extKeyUsage: undefined,
        nsCertType: undefined,
        subjectKeyId: undefined,
        authorityKeyId: undefined,
        nameConstraints: undefined,
        infoAccess: undefined,
        criticalUnknown: false,
        invalid: false,
        selfIssued: issuerName.key === subjectName.key,
    };
    if (result.signatureAlgorithm === "1.2.840.113549.1.1.10")
        try {
            result.pss = pssParameters(raw, algorithm[1]);
        } catch {}
    for (; i < fields.length; i++) {
        if (fields[i].tag !== 0xa3 || version !== 3) continue;
        const list = t.derRead(raw, fields[i].start, fields[i].end);
        const seen = new Set();
        for (const extension of t.derChildren(raw, list)) {
            const parts = t.derChildren(raw, extension);
            const oid = t.derOid(raw, parts[0]);
            const critical = parts.length === 3 && t.derBoolean(raw, parts[1]);
            const value = parts[parts.length - 1];
            if (seen.has(oid)) result.invalid = true;
            seen.add(oid);
            if (critical && !supportedExtensions.includes(oid))
                result.criticalUnknown = true;
            try {
                parseExtension(result, oid, raw, value);
            } catch {
                result.invalid = true;
            }
        }
    }
    return result;
}
function parseExtension(result, oid, raw, value) {
    if (value.tag !== 0x04) throw codedError("ERR_NONA_DER", "bad extension");
    const inner = t.derRead(raw, value.start, value.end);
    if (inner.end !== value.end)
        throw codedError("ERR_NONA_DER", "bad extension");
    switch (oid) {
        case "2.5.29.17":
            result.altNames = parseGeneralNames(raw, inner);
            break;
        case "2.5.29.19": {
            const items = t.derChildren(raw, inner);
            let at = 0;
            result.ca = false;
            if (items[at]?.tag === 0x01)
                result.ca = t.derBoolean(raw, items[at++]);
            if (items[at]?.tag === 0x02) {
                const pathLen = t.derInteger(raw, items[at]);
                if (pathLen < 0n || !result.ca) {
                    result.invalid = true;
                    result.pathLen = 0;
                } else result.pathLen = Number(pathLen);
            }
            break;
        }
        case "2.5.29.15":
            result.keyUsage = bitFlags(raw, inner);
            break;
        case "2.5.29.37":
            result.extKeyUsage = t
                .derChildren(raw, inner)
                .map((node) => t.derOid(raw, node));
            break;
        case "2.16.840.1.113730.1.1":
            result.nsCertType = bitFlags(raw, inner) >> 8;
            break;
        case "2.5.29.14":
            result.subjectKeyId = t.derValue(raw, inner);
            break;
        case "2.5.29.35": {
            const akid = {};
            for (const field of t.derChildren(raw, inner)) {
                if (field.tag === 0x80) akid.keyId = t.derValue(raw, field);
                else if (field.tag === 0xa1)
                    akid.issuer = parseGeneralNames(raw, field);
                else if (field.tag === 0x82)
                    akid.serial = t.derValue(raw, field);
            }
            result.authorityKeyId = akid;
            break;
        }
        case "2.5.29.30": {
            const constraints = { permitted: [], excluded: [] };
            for (const field of t.derChildren(raw, inner)) {
                const target =
                    field.tag === 0xa0
                        ? constraints.permitted
                        : field.tag === 0xa1
                          ? constraints.excluded
                          : null;
                if (target === null)
                    throw codedError("ERR_NONA_DER", "bad NameConstraints");
                for (const subtree of t.derChildren(raw, field)) {
                    const [base, ...rest] = t.derChildren(raw, subtree);
                    const wrapper = {
                        start: subtree.start,
                        end: base.end,
                    };
                    const name = parseGeneralNames(raw, wrapper)[0];
                    // minimum/maximum must be absent (RFC 5280 §4.2.1.10).
                    name.minMax = rest.length > 0;
                    target.push(name);
                }
            }
            result.nameConstraints = constraints;
            break;
        }
        case "1.3.6.1.5.5.7.1.1": {
            const access = {};
            for (const description of t.derChildren(raw, inner)) {
                const [method, location] = t.derChildren(raw, description);
                const methodOid = t.derOid(raw, method);
                const label =
                    methodOid === "1.3.6.1.5.5.7.48.1"
                        ? "OCSP - URI"
                        : methodOid === "1.3.6.1.5.5.7.48.2"
                          ? "CA Issuers - URI"
                          : null;
                if (label === null || location.number !== 6) continue;
                if (access[label] === undefined) access[label] = [];
                access[label].push(latin1(t.derValue(raw, location)));
            }
            result.infoAccess = access;
            break;
        }
    }
}

// ---- PEM -------------------------------------------------------------------------
const pemBegin = /-----BEGIN (?:X509 |TRUSTED )?CERTIFICATE-----/;
/** DER certificates in PEM text (no regular expressions over large bundles). */
function pemCertificates(text, out) {
    let at = 0;
    for (;;) {
        const begin = text.indexOf("-----BEGIN ", at);
        if (begin < 0) return out;
        const headerEnd = text.indexOf("-----", begin + 11);
        if (headerEnd < 0) return out;
        const label = text.slice(begin + 11, headerEnd);
        const end = text.indexOf("-----END " + label + "-----", headerEnd);
        if (end < 0) return out;
        if (pemBegin.test(text.slice(begin, headerEnd + 5)))
            out.push(
                new Uint8Array(
                    Buffer.from(
                        text.slice(headerEnd + 5, end).replace(/\s+/g, ""),
                        "base64",
                    ),
                ),
            );
        at = end + 14 + label.length;
    }
}
/** Certificates in a ca-style value (PEM text or DER, alone or in arrays) as DER. */
export function certificateList(value) {
    const out = [];
    const add = (item) => {
        if (item === undefined || item === null) return;
        if (Array.isArray(item)) {
            for (const entry of item) add(entry);
            return;
        }
        if (typeof item !== "string") {
            const bytes = new Uint8Array(
                item.buffer || item,
                item.byteOffset || 0,
                item.byteLength,
            );
            if (bytes[0] === 0x30) {
                out.push(bytes.slice());
                return;
            }
            item = latin1(bytes);
        }
        pemCertificates(item, out);
    };
    add(value);
    return out;
}
/** A DER certificate as PEM text, in the format of tls.rootCertificates. */
export function toPem(der) {
    const base64 = Buffer.from(der).toString("base64");
    let text = "-----BEGIN CERTIFICATE-----\n";
    for (let i = 0; i < base64.length; i += 64)
        text += base64.slice(i, i + 64) + "\n";
    return text + "-----END CERTIFICATE-----";
}

const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
];
/** OpenSSL's time format, as in Node's valid_from: "Oct  5 19:50:26 2026 GMT". */
export function formatTime(ms) {
    const date = new Date(ms),
        two = (n) => (n < 10 ? "0" : "") + n,
        day = date.getUTCDate();
    return (
        months[date.getUTCMonth()] +
        " " +
        (day < 10 ? " " : "") +
        day +
        " " +
        two(date.getUTCHours()) +
        ":" +
        two(date.getUTCMinutes()) +
        ":" +
        two(date.getUTCSeconds()) +
        " " +
        date.getUTCFullYear() +
        " GMT"
    );
}
/** Node's IsSafeAltName: may the name appear unquoted in subjectaltname? */
function safeAltName(value) {
    for (let i = 0; i < value.length; i++) {
        const c = value.charCodeAt(i);
        if (c === 0x22 || c === 0x5c || c === 0x2c || c === 0x27) return false;
        if (c < 0x20 || c > 0x7e) return false;
    }
    return true;
}
export function altNameText(name) {
    if (name.type === "IP Address") return name.type + ":" + name.value;
    if (name.type === "DirName" || name.type === "other") return null;
    return (
        name.type +
        ":" +
        (safeAltName(name.value) ? name.value : JSON.stringify(name.value))
    );
}
function parseIPv4(text) {
    const parts = text.split(".");
    if (parts.length !== 4) return null;
    const bytes = [];
    for (const part of parts) {
        if (!/^(0|[1-9][0-9]{0,2})$/.test(part) || Number(part) > 255)
            return null;
        bytes.push(Number(part));
    }
    return bytes;
}
export function parseIPv6Words(text) {
    if (typeof text !== "string" || text.indexOf("%") >= 0) return null;
    const lastColon = text.lastIndexOf(":");
    if (lastColon < 0) return null;
    if (text.indexOf(".") > lastColon) {
        const four = text.slice(lastColon + 1);
        if (parseIPv4(four) === null) return null;
        const parts = four.split(".").map(Number);
        text =
            text.slice(0, lastColon + 1) +
            ((parts[0] << 8) | parts[1]).toString(16) +
            ":" +
            ((parts[2] << 8) | parts[3]).toString(16);
    }
    const halves = text.split("::");
    if (halves.length > 2) return null;
    const parse = (part) =>
        part === ""
            ? []
            : part
                  .split(":")
                  .map((g) =>
                      /^[0-9a-fA-F]{1,4}$/.test(g) ? parseInt(g, 16) : NaN,
                  );
    const head = parse(halves[0]),
        rest = halves.length === 2 ? parse(halves[1]) : [];
    if (head.some((n) => n !== n) || rest.some((n) => n !== n)) return null;
    const total = head.length + rest.length;
    if (halves.length === 1 ? total !== 8 : total > 7) return null;
    return head.concat(new Array(8 - total).fill(0), rest);
}
/** Decode an unscoped IP literal, without DNS or textual SAN matching. */
export function parseIP(text) {
    const four = parseIPv4(text);
    if (four !== null) return new Uint8Array(four);
    const words = parseIPv6Words(text);
    if (words === null) return null;
    const bytes = new Uint8Array(16);
    for (let i = 0; i < words.length; i++) {
        bytes[i * 2] = words[i] >> 8;
        bytes[i * 2 + 1] = words[i] & 255;
    }
    return bytes;
}
