// Encoding of the circuit inputs. Must match circuits/impotcible/src/main.nr
// and tools/prover_inputs.py.

import { parseStamp } from './timestamp.js';

export const MAX_LEN = 400;
export const NUM_PUBLIC_INPUTS = 32 + 32 + 1 + 1 + 1 + 1 + 1 + 1; // before the 3 return values
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const bigFromBytes = (bytes) => BigInt('0x' + (toHex(bytes) || '0'));
const bytesFromBig = (n, len) => {
  const hex = n.toString(16).padStart(len * 2, '0');
  return Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));
};

/**
 * Canonical form of a domain for the anonymous identifier: lowercase ASCII,
 * internationalised names in their xn-- form (so look-alike letters show), at
 * least two labels. Spaces, zero-width and other invisible characters are
 * refused, so that one domain cannot be written several ways, each giving its
 * own identifier. Returns '' for no domain, null if the text is not a domain.
 */
export function canonicalDomain(text) {
  const s = String(text).normalize('NFC').trim().toLowerCase();
  if (!s) return '';
  if (/[^\p{L}\p{M}\p{N}.-]/u.test(s)) return null;
  let host;
  try {
    host = new URL(`https://${s}/`).hostname;
  } catch {
    return null;
  }
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
  return host.length <= 253 && new RegExp(`^${label}(?:\\.${label})+$`).test(host) ? host : null;
}

/** SHA-256 of the UTF-8 text, truncated to 31 bytes (fits in a BN254 field). 0 for "". */
export async function textToField(text) {
  if (!text) return 0n;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return bigFromBytes(digest.slice(0, 31));
}

/** ECDSA signatures are malleable: use the low-s form (s <= n/2). */
export function lowS(sig) {
  let s = bigFromBytes(sig.slice(32, 64));
  if (s > P256_N / 2n) s = P256_N - s;
  const out = new Uint8Array(64);
  out.set(sig.slice(0, 32));
  out.set(bytesFromBig(s, 32), 32);
  return out;
}

const hexToArray = (hex) => Array.from(hex.match(/../g), (b) => parseInt(b, 16));

/** Public inputs, as the circuit expects them, from the proof's claims. */
/**
 * created_zone binds how the creation time is displayed: "<UTC offset> <zone>",
 * e.g. "+01:00 Europe/Paris".
 */
export async function zoneField(createdAt, timeZone) {
  return textToField(`${createdAt.slice(-6)} ${timeZone || ''}`);
}

export async function publicInputs({ key, statement, field, threshold, domain, createdAt, timeZone }) {
  const stamp = parseStamp(createdAt);
  if (!stamp) throw new Error('date de création absente ou invalide');
  return {
    pubkey_x: hexToArray(key.x),
    pubkey_y: hexToArray(key.y),
    statement_hash: '0x' + (await textToField(statement)).toString(16),
    amount_tag: field.charCodeAt(1),
    threshold: BigInt(threshold).toString(),
    domain_hash: '0x' + (await textToField(domain)).toString(16),
    created_at: String(stamp.unixSeconds),
    created_zone: '0x' + (await zoneField(createdAt, timeZone)).toString(16),
  };
}

/** Full witness inputs for the circuit. */
export async function circuitInputs(doc, key, claims) {
  if (doc.signed.length > MAX_LEN) throw new Error(`Message 2D-Doc trop long pour le circuit (${doc.signed.length} > ${MAX_LEN} octets).`);
  const msg = new Array(MAX_LEN).fill(0);
  doc.signed.forEach((b, i) => (msg[i] = b));
  return {
    msg,
    msg_len: doc.signed.length,
    signature: Array.from(lowS(doc.signature)),
    ...(await publicInputs({ ...claims, key })),
  };
}

/** Flatten public inputs to the field elements order used by the proof. */
export function flattenPublicInputs(pi) {
  const f = (v) => BigInt(v);
  return [
    ...pi.pubkey_x.map(f),
    ...pi.pubkey_y.map(f),
    f(pi.statement_hash),
    f(pi.amount_tag),
    f(pi.threshold),
    f(pi.domain_hash),
    f(pi.created_at),
    f(pi.created_zone),
  ];
}
