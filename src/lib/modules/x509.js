// nona:internal/x509: X.509 certificates for the TLS client (issue #301).
// It parses certificates (RFC 5280), builds and verifies the server's chain
// up to a trust anchor, and checks the host name (Node's
// tls.checkServerIdentity, RFC 6125). The signatures are checked with the
// primitives of nona:internal/tls-crypto.
//
// Verification follows what Node.js reports through OpenSSL, so programs see
// the same error codes and messages: chain building (trusted certificates
// first, then the certificates the server sent in any order, then the
// operating system's intermediate CAs), then per certificate the critical
// extensions, the CA flag, the TLS server purpose (extKeyUsage, keyUsage,
// nsCertType) and pathLenConstraint, the key and digest strength, then
// signatures and validity periods from the anchor down, then name
// constraints. Node's verify callback lets OpenSSL continue after an error,
// and the error it reports is the last one; so does verifyChain.
//
// Trust anchors are the ca option or the operating system's store
// (nona:internal/x509-store: a PEM bundle on Linux, the ROOT and CA system
// stores through crypt32.dll on Windows), loaded once. Revocation (CRL,
// OCSP), AIA fetching of missing intermediates and certificate policies are
// not implemented.
import { Buffer } from "node:buffer";
import { isIP } from "node:net";
import * as t from "nona:internal/tls-crypto";
import { loadStore } from "nona:internal/x509-store";

import {
    codedError,
    toHex,
    equalBytes,
    formatTime,
    altNameText,
    parseIPv6Words,
    parseCertificate,
    certificateList,
    toPem,
} from "nona:internal/x509-core";
export { parseCertificate, certificateList, toPem };

const KU_DIGITAL_SIGNATURE = 0x8000,
    KU_KEY_ENCIPHERMENT = 0x2000,
    KU_KEY_AGREEMENT = 0x0800,
    KU_KEY_CERT_SIGN = 0x0400,
    KU_TLS = KU_DIGITAL_SIGNATURE | KU_KEY_ENCIPHERMENT | KU_KEY_AGREEMENT;
const keyUsageNames = [
    "digitalSignature",
    "nonRepudiation",
    "keyEncipherment",
    "dataEncipherment",
    "keyAgreement",
    "keyCertSign",
    "cRLSign",
    "encipherOnly",
    "decipherOnly",
];
const NS_SSL_SERVER = 0x40,
    NS_SSL_CA = 0x04,
    NS_ANY_CA = 0x07;
const EKU_SERVER_AUTH = "1.3.6.1.5.5.7.3.1",
    // Server gated cryptography (Netscape, Microsoft): OpenSSL accepts them as serverAuth.
    EKU_SGC = ["2.16.840.1.113730.4.1", "1.3.6.1.4.1.311.10.3.3"];
// Signature algorithms: [key type, hash]. MD5 and SHA-1 are recognized so
// that they can be refused as too weak, as OpenSSL 3 does at its default
// security level.
const signatureAlgorithms = {
    "1.2.840.10045.4.1": ["ec", "sha1"],
    "1.2.840.10045.4.3.2": ["ec", "sha256"],
    "1.2.840.10045.4.3.3": ["ec", "sha384"],
    "1.2.840.10045.4.3.4": ["ec", "sha512"],
    "1.2.840.113549.1.1.4": ["rsa", "md5"],
    "1.2.840.113549.1.1.5": ["rsa", "sha1"],
    "1.2.840.113549.1.1.11": ["rsa", "sha256"],
    "1.2.840.113549.1.1.12": ["rsa", "sha384"],
    "1.2.840.113549.1.1.13": ["rsa", "sha512"],
    "1.2.840.113549.1.1.10": ["rsa-pss", null],
    "1.3.101.112": ["ed25519", null],
};
// ---- Trust store -------------------------------------------------------------------
/** An index of parsed certificates by subject. */
class CertificatePool {
    constructor(certificates) {
        this.bySubject = new Map();
        this.list = [];
        for (const der of certificates) {
            let certificate;
            try {
                certificate = parseCertificate(der);
            } catch {
                continue; // a store entry that cannot be parsed is skipped
            }
            if (
                this.list.some((other) =>
                    equalBytes(other.raw, certificate.raw),
                )
            )
                continue;
            this.list.push(certificate);
            const key = certificate.subjectName.key;
            const entries = this.bySubject.get(key);
            if (entries) entries.push(certificate);
            else this.bySubject.set(key, [certificate]);
        }
    }
    issuersOf(certificate) {
        return this.bySubject.get(certificate.issuerName.key) || [];
    }
    contains(certificate) {
        return (this.bySubject.get(certificate.subjectName.key) || []).some(
            (entry) => equalBytes(entry.raw, certificate.raw),
        );
    }
}
let systemStore = null;
/** The operating system's store, loaded on first use: { roots, intermediates, rootDer }. */
export function systemTrustStore() {
    if (systemStore === null) {
        let loaded;
        try {
            loaded = loadStore();
        } catch {
            loaded = { roots: [], intermediates: [] };
        }
        const rootDer = certificateList(loaded.roots);
        systemStore = {
            rootDer,
            roots: new CertificatePool(rootDer),
            intermediates: new CertificatePool(
                certificateList(loaded.intermediates),
            ),
        };
    }
    return systemStore;
}
let rootPems = null;
/** tls.rootCertificates: the system roots as PEM strings. */
export function rootCertificates() {
    if (rootPems === null)
        rootPems = Object.freeze(
            systemTrustStore().roots.list.map((certificate) =>
                toPem(certificate.raw),
            ),
        );
    return rootPems;
}
let lastCa = null,
    lastCaPool = null;
function caPool(ca) {
    if (ca !== lastCa) {
        lastCaPool = new CertificatePool(certificateList(ca));
        lastCa = ca;
    }
    return lastCaPool;
}

// ---- Verification ----------------------------------------------------------------------
const verifyMessages = {
    UNABLE_TO_GET_ISSUER_CERT: "unable to get issuer certificate",
    UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "unable to get local issuer certificate",
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: "unable to verify the first certificate",
    UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY: "unable to decode issuer public key",
    DEPTH_ZERO_SELF_SIGNED_CERT: "self-signed certificate",
    SELF_SIGNED_CERT_IN_CHAIN: "self-signed certificate in certificate chain",
    CERT_SIGNATURE_FAILURE: "certificate signature failure",
    CERT_NOT_YET_VALID: "certificate is not yet valid",
    CERT_HAS_EXPIRED: "certificate has expired",
    CERT_CHAIN_TOO_LONG: "certificate chain too long",
    INVALID_CA: "invalid CA certificate",
    INVALID_PURPOSE: "unsuitable certificate purpose",
    PATH_LENGTH_EXCEEDED: "path length constraint exceeded",
};
/** A verification error as Node reports it (OpenSSL's message; UNSPECIFIED for codes Node does not name). */
function verifyError(code, message) {
    return codedError(
        message === undefined ? code : "UNSPECIFIED",
        message === undefined ? verifyMessages[code] : message,
    );
}
const MAX_DEPTH = 100;

/** OpenSSL's X509_check_akid: may issuer be the certificate the authority key identifier names? */
function akidMatches(issuer, akid) {
    if (akid === undefined) return true;
    if (
        akid.keyId !== undefined &&
        issuer.subjectKeyId !== undefined &&
        !equalBytes(akid.keyId, issuer.subjectKeyId)
    )
        return false;
    if (akid.serial !== undefined && !equalBytes(akid.serial, issuer.serialRaw))
        return false;
    if (akid.issuer !== undefined) {
        const names = akid.issuer.filter((name) => name.type === "DirName");
        if (
            names.length > 0 &&
            !names.some((name) => name.name.key === issuer.issuerName.key)
        )
            return false;
    }
    return true;
}
function keyType(certificate) {
    if (certificate.keyType === undefined) {
        try {
            certificate.publicKey = t.parseSubjectPublicKeyInfo(
                certificate.subjectPublicKeyInfo,
            );
            certificate.keyType = certificate.publicKey.type;
        } catch {
            certificate.publicKey = null;
            certificate.keyType = null;
        }
    }
    return certificate.keyType;
}
/** Does the signature algorithm of certificate fit the key type of issuer? */
function algorithmFitsKey(certificate, issuer) {
    const algorithm = signatureAlgorithms[certificate.signatureAlgorithm];
    const type = keyType(issuer);
    if (!algorithm || type === null) return true; // fails later, with a clearer error
    if (algorithm[0] === "rsa-pss") return type === "rsa" || type === "rsa-pss";
    return algorithm[0] === type;
}
/** ossl_x509_likely_issued plus the keyCertSign check of X509_check_issued. */
export function issuedBy(certificate, issuer) {
    return (
        issuer.subjectName.key === certificate.issuerName.key &&
        akidMatches(issuer, certificate.authorityKeyId) &&
        algorithmFitsKey(certificate, issuer) &&
        (issuer.keyUsage === undefined ||
            (issuer.keyUsage & KU_KEY_CERT_SIGN) !== 0)
    );
}
function selfSigned(certificate) {
    return (
        certificate.selfIssued &&
        akidMatches(certificate, certificate.authorityKeyId) &&
        algorithmFitsKey(certificate, certificate)
    );
}
/** Does issuer's key verify certificate's signature? Cached per pair. */
export function signedBy(certificate, issuer) {
    if (certificate.verifiedBy === undefined)
        certificate.verifiedBy = new Map();
    const cache = certificate.verifiedBy;
    if (cache.has(issuer)) return cache.get(issuer);
    let valid = false;
    try {
        valid = checkSignature(certificate, issuer);
    } catch {}
    cache.set(issuer, valid);
    return valid;
}
function checkSignature(certificate, issuer) {
    if (
        !equalBytes(
            certificate.signatureAlgorithmRaw,
            certificate.signatureAlgorithmInTbs,
        )
    )
        return false;
    const algorithm = signatureAlgorithms[certificate.signatureAlgorithm];
    if (!algorithm || keyType(issuer) === null) return false;
    const key = issuer.publicKey;
    if (algorithm[0] === "ec")
        return (
            key.type === "ec" &&
            (key.curve === "P-256" || key.curve === "P-384") &&
            t.verifyEcdsa(
                key.curve,
                key.key,
                algorithm[1],
                certificate.tbs,
                certificate.signature,
            )
        );
    if (algorithm[0] === "rsa")
        return (
            key.type === "rsa" &&
            t.verifyRsaPkcs1(
                key,
                algorithm[1],
                certificate.tbs,
                certificate.signature,
            )
        );
    if (algorithm[0] === "rsa-pss") {
        const pss = certificate.pss;
        return (
            pss !== null &&
            pss.hash !== "sha1" &&
            (key.type === "rsa" || key.type === "rsa-pss") &&
            t.verifyRsaPss(
                key,
                pss.hash,
                certificate.tbs,
                certificate.signature,
                pss.saltLength,
            )
        );
    }
    return false; // Ed25519 and others are not implemented
}
function timeError(certificate, now) {
    if (now < certificate.notBefore) return verifyError("CERT_NOT_YET_VALID");
    if (now > certificate.notAfter) return verifyError("CERT_HAS_EXPIRED");
    return null;
}
/**
 * OpenSSL's find_issuer: among the certificates that may have issued
 * certificate (and are not in path yet), prefer one whose signature checks
 * out, then one that is currently valid, then the one that expires last.
 */
function findIssuer(certificate, candidates, path, now) {
    let best = null,
        bestScore = -1;
    for (const candidate of candidates) {
        if (!issuedBy(certificate, candidate)) continue;
        if (path.some((entry) => equalBytes(entry.raw, candidate.raw)))
            continue;
        const score =
            (signedBy(certificate, candidate) ? 2 : 0) +
            (timeError(candidate, now) === null ? 1 : 0);
        if (
            score > bestScore ||
            (score === bestScore && candidate.notAfter > best.notAfter)
        ) {
            best = candidate;
            bestScore = score;
        }
    }
    return best;
}
/** OpenSSL's check_ca: 0 when the certificate cannot be a CA. */
function checkCa(certificate) {
    if (
        certificate.keyUsage !== undefined &&
        !(certificate.keyUsage & KU_KEY_CERT_SIGN)
    )
        return 0;
    if (certificate.ca !== undefined) return certificate.ca ? 1 : 0;
    if (certificate.version === 1 && selfSigned(certificate)) return 3;
    if (certificate.keyUsage !== undefined) return 4;
    if (
        certificate.nsCertType !== undefined &&
        certificate.nsCertType & NS_ANY_CA
    )
        return 5;
    return 0;
}
/** OpenSSL's check_purpose_ssl_server. */
function serverPurpose(certificate, nonLeaf) {
    const eku = certificate.extKeyUsage;
    if (
        eku !== undefined &&
        !eku.includes(EKU_SERVER_AUTH) &&
        !eku.some((oid) => EKU_SGC.includes(oid))
    )
        return false;
    const ns = certificate.nsCertType;
    if (nonLeaf)
        return (
            checkCa(certificate) !== 0 &&
            (ns === undefined || (ns & NS_SSL_CA) !== 0)
        );
    if (ns !== undefined && !(ns & NS_SSL_SERVER)) return false;
    if (certificate.keyUsage !== undefined && !(certificate.keyUsage & KU_TLS))
        return false;
    return true;
}
const weakHashes = ["md5", "sha1"];

/**
 * Verify a chain (parsed certificates, leaf first, in the order the server
 * sent them) against anchors (a CertificatePool). intermediates is an extra
 * pool of untrusted CA certificates. Returns { error, path }: error is null or
 * the last error OpenSSL would report; path is the chain that was built.
 */
export function verifyChain(chain, anchors, intermediates, now) {
    const errors = [];
    const report = (error) => errors.push(error);
    const leaf = chain[0];
    const path = [leaf];
    const untrusted = chain
        .slice(1)
        .concat(intermediates ? intermediates.list : []);
    let trustedFrom = -1; // index of the first certificate taken from anchors
    // 1. Build the chain: trusted certificates first.
    for (;;) {
        const current = path[path.length - 1];
        if (trustedFrom < 0 && selfSigned(current)) {
            if (anchors.contains(current)) trustedFrom = path.length - 1;
            else
                report(
                    verifyError(
                        path.length === 1
                            ? "DEPTH_ZERO_SELF_SIGNED_CERT"
                            : "SELF_SIGNED_CERT_IN_CHAIN",
                    ),
                );
            break;
        }
        if (trustedFrom >= 0 && selfSigned(current)) break;
        if (path.length > MAX_DEPTH) {
            report(verifyError("CERT_CHAIN_TOO_LONG"));
            break;
        }
        const trusted = findIssuer(
            current,
            anchors.issuersOf(current),
            path,
            now,
        );
        if (trusted) {
            if (trustedFrom < 0) trustedFrom = path.length;
            path.push(trusted);
            continue;
        }
        if (trustedFrom >= 0) {
            // A trusted certificate that is not self-signed: OpenSSL wants its issuer too.
            report(verifyError("UNABLE_TO_GET_ISSUER_CERT"));
            break;
        }
        const next = findIssuer(current, untrusted, path, now);
        if (next) {
            path.push(next);
            continue;
        }
        report(
            verifyError(
                path.length === 1
                    ? "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
                    : "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
            ),
        );
        break;
    }
    const count = path.length;
    // 2. Extensions, CA flags, purpose and path length (check_chain_extensions).
    let pathLength = 0;
    for (let i = 0; i < count; i++) {
        const certificate = path[i];
        if (certificate.invalid)
            report(
                verifyError(
                    "INVALID_EXTENSION",
                    "invalid or inconsistent certificate extension",
                ),
            );
        if (certificate.criticalUnknown)
            report(
                verifyError(
                    "UNHANDLED_CRITICAL_EXTENSION",
                    "unhandled critical extension",
                ),
            );
        if (i > 0) {
            const ca = checkCa(certificate);
            // Intermediates need basicConstraints CA:TRUE; the top may be a v1 root.
            if (ca === 0 || (i + 1 < count && ca !== 1))
                report(verifyError("INVALID_CA"));
        }
        if (!serverPurpose(certificate, i > 0))
            report(verifyError("INVALID_PURPOSE"));
        if (
            i > 1 &&
            certificate.pathLen !== -1 &&
            pathLength > certificate.pathLen
        )
            report(verifyError("PATH_LENGTH_EXCEEDED"));
        if (i > 0 && !certificate.selfIssued) pathLength++;
    }
    // 3. Key sizes and signature digests (check_auth_level, security level 1).
    for (let i = 0; i < count; i++) {
        const certificate = path[i];
        keyType(certificate);
        const key = certificate.publicKey;
        if (
            key &&
            (key.type === "rsa" || key.type === "rsa-pss") &&
            key.bits < 1024
        )
            report(
                i === 0
                    ? verifyError(
                          "EE_KEY_TOO_SMALL",
                          "EE certificate key too weak",
                      )
                    : verifyError(
                          "CA_KEY_TOO_SMALL",
                          "CA certificate key too weak",
                      ),
            );
        if (i < count - 1) {
            const algorithm =
                signatureAlgorithms[certificate.signatureAlgorithm];
            const hash =
                algorithm &&
                (algorithm[1] || (certificate.pss && certificate.pss.hash));
            if (weakHashes.includes(hash))
                report(
                    verifyError(
                        "CA_MD_TOO_WEAK",
                        "CA signature digest algorithm too weak",
                    ),
                );
        }
    }
    // 4. Signatures and validity periods, from the top down (internal_verify).
    let n = count - 1;
    let issuer = path[n],
        subject = issuer;
    let checkTimes = true;
    if (!selfSigned(issuer)) {
        if (n === 0) {
            report(verifyError("UNABLE_TO_VERIFY_LEAF_SIGNATURE"));
            checkTimes = false;
        } else subject = path[--n];
    }
    if (checkTimes)
        for (;;) {
            if (subject !== issuer) {
                if (keyType(issuer) === null)
                    report(verifyError("UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY"));
                else if (!signedBy(subject, issuer))
                    report(verifyError("CERT_SIGNATURE_FAILURE"));
            }
            const invalid = timeError(subject, now);
            if (invalid) report(invalid);
            if (--n < 0) break;
            issuer = subject;
            subject = path[n];
        }
    // 5. Name constraints.
    for (let i = 0; i < count; i++) {
        const certificate = path[i];
        if (i > 0 && i < count - 1 && certificate.selfIssued) continue;
        for (let j = i + 1; j < count; j++) {
            const constraints = path[j].nameConstraints;
            if (constraints === undefined) continue;
            const failure = nameConstraintError(
                certificate,
                constraints,
                i === 0,
            );
            if (failure) {
                report(failure);
                break;
            }
        }
    }
    return {
        error: errors.length > 0 ? errors[errors.length - 1] : null,
        path,
        trusted: trustedFrom >= 0,
    };
}

// ---- Name constraints -------------------------------------------------------------------
function ipBytes(text) {
    if (isIP(text) === 4) return new Uint8Array(text.split(".").map(Number));
    const words = parseIPv6Words(text);
    if (words === null) return null;
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 8; i++) {
        bytes[2 * i] = words[i] >> 8;
        bytes[2 * i + 1] = words[i] & 255;
    }
    return bytes;
}
function lowerAscii(text) {
    return text.replace(/[A-Z]+/g, (s) => s.toLowerCase());
}
/** nc_dns, nc_email, nc_ip and nc_dn of OpenSSL: does name lie in base? */
function nameInSubtree(name, base) {
    switch (base.number) {
        case 2: {
            const dns = lowerAscii(name),
                pattern = lowerAscii(base.value);
            if (pattern === "") return true;
            if (dns.length < pattern.length) return false;
            if (
                dns.length > pattern.length &&
                pattern[0] !== "." &&
                dns[dns.length - pattern.length - 1] !== "."
            )
                return false;
            return dns.endsWith(pattern);
        }
        case 1: {
            const pattern = base.value;
            const at = name.lastIndexOf("@");
            if (pattern.includes("@"))
                return (
                    name.slice(0, at) ===
                        pattern.slice(0, pattern.lastIndexOf("@")) &&
                    lowerAscii(name.slice(at + 1)) ===
                        lowerAscii(pattern.slice(pattern.lastIndexOf("@") + 1))
                );
            const domain = lowerAscii(name.slice(at + 1)),
                wanted = lowerAscii(pattern);
            if (wanted[0] === ".") return domain.endsWith(wanted);
            return domain === wanted;
        }
        case 7: {
            const address = name,
                range = base.bytes;
            if (range.length !== address.length * 2) return false;
            for (let i = 0; i < address.length; i++)
                if (
                    (address[i] & range[address.length + i]) !==
                    (range[i] & range[address.length + i])
                )
                    return false;
            return true;
        }
        case 4: {
            const want = base.name.rdns;
            if (want.length > name.rdns.length) return false;
            for (let i = 0; i < want.length; i++)
                if (want[i] !== name.rdns[i]) return false;
            return true;
        }
    }
    return null; // a constraint type that is not implemented
}
/** nc_match: one name against the constraints. */
function matchConstraints(number, name, constraints) {
    let match = 0;
    for (const base of constraints.permitted) {
        if (base.number !== number) continue;
        if (base.minMax)
            return verifyError(
                "SUBTREE_MINMAX",
                "unsupported or invalid name constraint syntax",
            );
        if (match === 2) continue;
        match = 1;
        const inside = nameInSubtree(name, base);
        if (inside === null)
            return verifyError(
                "UNSUPPORTED_CONSTRAINT_TYPE",
                "unsupported name constraint type",
            );
        if (inside) match = 2;
    }
    if (match === 1)
        return verifyError(
            "PERMITTED_VIOLATION",
            "permitted subtree violation",
        );
    for (const base of constraints.excluded) {
        if (base.number !== number) continue;
        if (base.minMax)
            return verifyError(
                "SUBTREE_MINMAX",
                "unsupported or invalid name constraint syntax",
            );
        const inside = nameInSubtree(name, base);
        if (inside === null)
            return verifyError(
                "UNSUPPORTED_CONSTRAINT_TYPE",
                "unsupported name constraint type",
            );
        if (inside)
            return verifyError(
                "EXCLUDED_VIOLATION",
                "excluded subtree violation",
            );
    }
    return null;
}
/** NAME_CONSTRAINTS_check (and NAME_CONSTRAINTS_check_CN for the leaf). */
function nameConstraintError(certificate, constraints, leaf) {
    if (certificate.subjectName.rdns.length > 0) {
        const failure = matchConstraints(
            4,
            certificate.subjectName,
            constraints,
        );
        if (failure) return failure;
        let emails = certificate.subject.emailAddress;
        if (emails !== undefined)
            for (const email of [].concat(emails)) {
                const emailFailure = matchConstraints(1, email, constraints);
                if (emailFailure) return emailFailure;
            }
    }
    for (const name of certificate.altNames) {
        const value =
            name.number === 7
                ? name.bytes
                : name.number === 4
                  ? name.name
                  : name.value;
        const failure = matchConstraints(name.number, value, constraints);
        if (failure) return failure;
    }
    if (leaf && !certificate.altNames.some((name) => name.number === 2)) {
        const cn = certificate.subject.CN;
        if (cn !== undefined)
            for (const name of [].concat(cn)) {
                // A CN that looks like a host name is checked as one.
                if (!/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+\.?$/.test(name))
                    continue;
                const failure = matchConstraints(2, name, constraints);
                if (failure) return failure;
            }
    }
    return null;
}

// ---- getPeerCertificate() ----------------------------------------------------------------
function nullPrototype(object) {
    return Object.assign(Object.create(null), object);
}
/** The object of getPeerCertificate() for chain[index] (DER certificates, leaf first). */
export function peerCertificate(chain, index, detailed, seen) {
    const parsed = parseCertificate(chain[index]);
    const names = parsed.altNames
        .map(altNameText)
        .filter((text) => text !== null);
    const result = {
        subject: nullPrototype(parsed.subject),
        issuer: nullPrototype(parsed.issuer),
        subjectaltname: names.length > 0 ? names.join(", ") : undefined,
        infoAccess: parsed.infoAccess
            ? nullPrototype(parsed.infoAccess)
            : undefined,
        ca: parsed.ca === true,
        valid_from: formatTime(parsed.notBefore),
        valid_to: formatTime(parsed.notAfter),
        serialNumber: parsed.serialNumber,
        fingerprint: toHex(t.digest("sha1", parsed.raw), ":").toUpperCase(),
        fingerprint256: toHex(
            t.digest("sha256", parsed.raw),
            ":",
        ).toUpperCase(),
        fingerprint512: toHex(
            t.digest("sha512", parsed.raw),
            ":",
        ).toUpperCase(),
        raw: Buffer.from(parsed.raw),
    };
    if (result.subjectaltname === undefined) delete result.subjectaltname;
    if (result.infoAccess === undefined) delete result.infoAccess;
    try {
        const key = t.parseSubjectPublicKeyInfo(parsed.subjectPublicKeyInfo);
        if (key.type === "rsa") {
            result.bits = key.bits;
            result.modulus = toHex(key.n).toUpperCase();
            result.exponent = "0x" + toHex(key.e).replace(/^0+/, "");
            result.pubkey = Buffer.from(key.key);
        } else if (key.type === "ec") {
            result.bits =
                key.curve === "P-384" ? 384 : key.curve === "P-521" ? 521 : 256;
            result.asn1Curve = {
                "P-256": "prime256v1",
                "P-384": "secp384r1",
                "P-521": "secp521r1",
            }[key.curve];
            result.nistCurve = key.curve;
            result.pubkey = Buffer.from(key.key);
        }
    } catch {}
    if (parsed.extKeyUsage !== undefined)
        result.ext_key_usage = parsed.extKeyUsage;
    if (detailed) {
        seen.push(result);
        let issuerIndex = -1;
        if (selfSigned(parsed)) result.issuerCertificate = result;
        else
            for (let j = 0; j < chain.length && issuerIndex < 0; j++)
                if (j !== index && issuedBy(parsed, parseCertificate(chain[j])))
                    issuerIndex = j;
        if (issuerIndex >= 0 && seen.length < chain.length)
            result.issuerCertificate = peerCertificate(
                chain,
                issuerIndex,
                true,
                seen,
            );
    }
    return result;
}
/** The key usage names of a parsed certificate (for tests and diagnostics). */
export function keyUsageList(certificate) {
    if (certificate.keyUsage === undefined) return undefined;
    return keyUsageNames.filter(
        (_, bit) => certificate.keyUsage & (0x8000 >> bit),
    );
}

// ---- Host names ----------------------------------------------------------------------
/** Node's canonicalizeIP (inet_pton then libuv's inet_ntop). */
function canonicalizeIP(text) {
    if (isIP(text) === 4) return text;
    const words = parseIPv6Words(text);
    if (words === null) return undefined;
    let best = { base: -1, len: 0 },
        current = { base: -1, len: 0 };
    for (let i = 0; i < 8; i++) {
        if (words[i] === 0) {
            if (current.base === -1) current = { base: i, len: 1 };
            else current.len++;
        } else if (current.base !== -1) {
            if (best.base === -1 || current.len > best.len) best = current;
            current = { base: -1, len: 0 };
        }
    }
    if (current.base !== -1 && (best.base === -1 || current.len > best.len))
        best = current;
    if (best.base !== -1 && best.len < 2) best = { base: -1, len: 0 };
    let out = "";
    for (let i = 0; i < 8; i++) {
        if (best.base !== -1 && i >= best.base && i < best.base + best.len) {
            if (i === best.base) out += ":";
            continue;
        }
        if (i !== 0) out += ":";
        if (
            i === 6 &&
            best.base === 0 &&
            (best.len === 6 ||
                (best.len === 7 && words[7] !== 0x0001) ||
                (best.len === 5 && words[5] === 0xffff))
        ) {
            out +=
                (words[6] >> 8) +
                "." +
                (words[6] & 255) +
                "." +
                (words[7] >> 8) +
                "." +
                (words[7] & 255);
            break;
        }
        out += words[i].toString(16);
    }
    if (best.base !== -1 && best.base + best.len === 8) out += ":";
    return out;
}
function splitHost(host) {
    return lowerAscii(host.replace(/[.]$/, "")).split(".");
}
/** Node's check(): does the DNS pattern (at most one wildcard, in the left-most label) match? */
function hostMatches(hostParts, pattern) {
    if (!pattern) return false;
    const patternParts = splitHost(pattern);
    if (hostParts.length !== patternParts.length) return false;
    if (patternParts.includes("")) return false;
    // IDNA U-labels, blanks and control characters never match.
    if (patternParts.some((part) => /[^!-\u007F]/.test(part))) return false;
    for (let i = hostParts.length - 1; i > 0; i--)
        if (hostParts[i] !== patternParts[i]) return false;
    const host = hostParts[0],
        first = patternParts[0];
    const pieces = first.split("*", 3);
    if (pieces.length === 1 || first.includes("xn--")) return host === first;
    if (pieces.length > 2) return false;
    // *.tld wildcards are not allowed.
    if (patternParts.length <= 2) return false;
    const [prefix, suffix] = pieces;
    if (prefix.length + suffix.length > host.length) return false;
    return host.startsWith(prefix) && host.endsWith(suffix);
}
/** Node's splitEscapedAltNames: subjectaltname with JSON-quoted entries. */
function splitAltNames(altNames) {
    if (!altNames.includes('"')) return altNames.split(", ");
    const result = [];
    let current = "";
    for (let at = 0; at < altNames.length;) {
        const quote = altNames.indexOf('"', at),
            comma = altNames.indexOf(",", at);
        if (comma !== -1 && (quote === -1 || comma < quote)) {
            current += altNames.slice(at, comma);
            result.push(current);
            current = "";
            at = comma + 2;
        } else if (quote !== -1) {
            current += altNames.slice(at, quote);
            const match =
                /^"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/.exec(
                    altNames.slice(quote),
                );
            if (!match)
                throw codedError(
                    "ERR_TLS_CERT_ALTNAME_FORMAT",
                    "Invalid subject alternative name string",
                );
            current += JSON.parse(match[0]);
            at = quote + match[0].length;
        } else {
            current += altNames.slice(at);
            at = altNames.length;
        }
    }
    result.push(current);
    return result;
}
/** Punycode (RFC 3492) of one label. */
function punycode(input) {
    const codes = Array.from(input, (c) => c.codePointAt(0));
    const digit = (d) => String.fromCharCode(d + 22 + (d < 26 ? 75 : 0));
    const adapt = (delta, points, first) => {
        delta = first ? Math.floor(delta / 700) : delta >> 1;
        delta += Math.floor(delta / points);
        let k = 0;
        for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
        return k + Math.floor((36 * delta) / (delta + 38));
    };
    let output = "";
    for (const c of codes) if (c < 128) output += String.fromCharCode(c);
    const basic = output.length;
    let handled = basic;
    if (basic > 0) output += "-";
    let n = 128,
        delta = 0,
        bias = 72;
    while (handled < codes.length) {
        let m = Infinity;
        for (const c of codes) if (c >= n && c < m) m = c;
        delta += (m - n) * (handled + 1);
        n = m;
        for (const c of codes) {
            if (c < n) delta++;
            if (c !== n) continue;
            let q = delta;
            for (let k = 36; ; k += 36) {
                const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
                if (q < t) break;
                output += digit(t + ((q - t) % (36 - t)));
                q = Math.floor((q - t) / (36 - t));
            }
            output += digit(q);
            bias = adapt(delta, handled + 1, handled === basic);
            delta = 0;
            handled++;
        }
        delta++;
        n++;
    }
    return output;
}
/**
 * The host name in ASCII, as Node maps it with url.domainToASCII before the
 * match: labels with other characters are lower-cased and Punycode-encoded
 * (without the full UTS #46 mapping). IP literals stay as they are.
 */
function hostToASCII(host) {
    if (isIP(host.replace(/[.]$/, ""))) return host;
    return host
        .split(".")
        .map((label) =>
            /^[\x00-\x7f]*$/.test(label)
                ? lowerAscii(label)
                : "xn--" + punycode(label.toLowerCase()),
        )
        .join(".");
}
/** Node's tls.checkServerIdentity: undefined when cert is for hostname, else the error. */
export function checkServerIdentity(hostname, cert) {
    const subject = cert.subject,
        altNames = cert.subjectaltname;
    const dnsNames = [],
        ips = [];
    hostname = "" + hostname;
    if (altNames)
        for (const name of splitAltNames(altNames)) {
            if (name.startsWith("DNS:")) dnsNames.push(name.slice(4));
            else if (name.startsWith("IP Address:"))
                ips.push(canonicalizeIP(name.slice(11)));
        }
    let valid = false,
        reason = "Unknown reason";
    const ascii = hostToASCII(hostname).replace(/[.]$/, "");
    hostname = hostname.replace(/[.]$/, "");
    if (isIP(ascii)) {
        valid = ips.includes(canonicalizeIP(ascii));
        if (!valid)
            reason =
                "IP: " +
                hostname +
                " is not in the cert's list: " +
                ips.join(", ");
    } else if (dnsNames.length > 0 || (subject && subject.CN)) {
        const hostParts = splitHost(ascii);
        const wildcard = (pattern) => hostMatches(hostParts, pattern);
        if (dnsNames.length > 0) {
            valid = dnsNames.some(wildcard);
            if (!valid)
                reason =
                    "Host: " +
                    hostname +
                    ". is not in the cert's altnames: " +
                    altNames;
        } else {
            const cn = subject.CN;
            if (Array.isArray(cn)) valid = cn.some(wildcard);
            else if (cn) valid = wildcard(cn);
            if (!valid)
                reason = "Host: " + hostname + ". is not cert's CN: " + cn;
        }
    } else reason = "Cert does not contain a DNS name";
    if (valid) return undefined;
    const error = codedError(
        "ERR_TLS_CERT_ALTNAME_INVALID",
        "Hostname/IP does not match certificate's altnames: " + reason,
    );
    error.reason = reason;
    error.host = hostname;
    error.cert = cert;
    return error;
}

// ---- The TLS client's hook ------------------------------------------------------------
/**
 * Verify the server's certificates (DER, leaf first) for a TLS client with
 * options (ca, secureContext, checkServerIdentity) connecting to hostname.
 * Returns { authorized, error, path } where path holds the DER certificates
 * of the verified chain, anchor included.
 */
export function verifyPeer(chain, options, hostname, now = Date.now()) {
    let certificates;
    try {
        certificates = chain.map((raw) => parseCertificate(raw, false));
    } catch {
        return {
            authorized: false,
            error: codedError(
                "UNSPECIFIED",
                "unable to decode the certificate",
            ),
            path: chain,
        };
    }
    const ca =
        options.ca !== undefined
            ? options.ca
            : options.secureContext?.context?.ca;
    let anchors, intermediates;
    if (ca !== undefined && ca !== null) anchors = caPool(ca);
    else {
        const store = systemTrustStore();
        anchors = store.roots;
        intermediates = store.intermediates;
    }
    const result = verifyChain(certificates, anchors, intermediates, now);
    const path = result.path.map((certificate) => certificate.raw);
    if (result.error) return { authorized: false, error: result.error, path };
    const check =
        typeof options.checkServerIdentity === "function"
            ? options.checkServerIdentity
            : checkServerIdentity;
    const identityError = check(hostname, peerCertificate(path, 0, true, []));
    if (identityError) return { authorized: false, error: identityError, path };
    return { authorized: true, error: null, path };
}
