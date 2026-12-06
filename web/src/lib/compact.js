// Compact binary form of a proof bundle, split across QR codes.
//
// The JSON bundle carries the public inputs (71 field elements, 2.3 KB), but
// all of them can be recomputed from the claims and the DGFiP key list, so
// the compact form keeps only the claims, the three circuit outputs and the
// proof (14.6 KB). Isomorphic: runs in the browser and in Node.

import { publicInputs, flattenPublicInputs } from './inputs.js';
import { findKey, hexDaysToDate } from './twoddoc.js';
import { FORMAT, FORMAT_VERSION, toBase64, fromBase64 } from './proof.js';
import { parseStamp, stampFromParts } from './timestamp.js';

// v1, v2: older circuit, no longer verifiable. v3: creation time is a public
// input (always present).
const COMPACT_VERSION = 3;
// QR chunk header: "IP" magic, chunk format version, 4-byte set id, index, count.
const MAGIC = [0x49, 0x50];
const CHUNK_VERSION = 1;
const HEADER_LEN = 9;
// Version 40 QR code, error correction L, byte mode: 2953 bytes.
export const QR_CAPACITY = 2953;
export const CHUNK_DATA = QR_CAPACITY - HEADER_LEN;

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const fieldHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const dateToDays = (iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.UTC(2000, 0, 1)) / 86400000);

class Writer {
  constructor() { this.parts = []; }
  u8(v) { this.parts.push(Uint8Array.of(v)); }
  u16(v) { this.parts.push(Uint8Array.of(v >> 8, v & 0xff)); }
  i16(v) { this.u16(v & 0xffff); }
  u64(v) {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(v));
    this.parts.push(b);
  }
  bytes(b) { this.parts.push(b); }
  ascii(s, n) {
    if (s.length !== n || /[^\x20-\x7e]/.test(s)) throw new Error(`champ « ${s} » invalide`);
    this.parts.push(enc.encode(s));
  }
  str16(s) { const b = enc.encode(s); this.u16(b.length); this.bytes(b); }
  str8(s) {
    const b = enc.encode(s);
    if (b.length > 255) throw new Error('texte trop long');
    this.u8(b.length);
    this.bytes(b);
  }
  out() {
    const out = new Uint8Array(this.parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

class Reader {
  constructor(b) { this.b = b; this.o = 0; this.v = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  need(n) { if (this.o + n > this.b.length) throw new Error('données tronquées'); }
  u8() { this.need(1); return this.b[this.o++]; }
  u16() { this.need(2); const v = this.v.getUint16(this.o); this.o += 2; return v; }
  i16() { this.need(2); const v = this.v.getInt16(this.o); this.o += 2; return v; }
  u64() { this.need(8); const v = this.v.getBigUint64(this.o); this.o += 8; return v; }
  bytes(n) { this.need(n); const s = this.b.subarray(this.o, this.o + n); this.o += n; return s; }
  ascii(n) { return String.fromCharCode(...this.bytes(n)); }
  str16() { return dec.decode(this.bytes(this.u16())); }
  str8() { return dec.decode(this.bytes(this.u8())); }
}

/** Bundle (JSON form) -> compact bytes. */
export function encodeCompact(bundle) {
  const c = bundle.claims;
  const w = new Writer();
  w.u8(COMPACT_VERSION);
  w.ascii(c.field, 2);
  w.u64(c.threshold);
  w.u16(c.year);
  w.u16(dateToDays(c.signatureDate));
  w.ascii(c.ca, 4);
  w.ascii(c.cert, 4);
  w.str16(c.statement);
  w.str16(c.domain || '');
  if (c.domain) w.bytes(Uint8Array.from(c.identifier.slice(2).padStart(64, '0').match(/../g), (h) => parseInt(h, 16)));
  const stamp = parseStamp(c.createdAt);
  if (!stamp) throw new Error('date de création invalide');
  w.u64(stamp.unixSeconds);
  w.i16(stamp.offsetMinutes);
  w.str8(c.timeZone || '');
  const proof = fromBase64(bundle.proof);
  w.u16(proof.length);
  w.bytes(proof);
  return w.out();
}

/** Compact bytes -> bundle (JSON form), public inputs recomputed from the claims. */
export async function decodeCompact(bytes) {
  const r = new Reader(bytes);
  const version = r.u8();
  if (version === 1 || version === 2) {
    throw new Error('cette image provient d’une ancienne version d’impotcible ; la preuve doit être régénérée');
  }
  if (version !== COMPACT_VERSION) throw new Error('version de preuve compacte inconnue');
  const field = r.ascii(2);
  const threshold = r.u64().toString();
  const year = r.u16();
  const sigDays = r.u16();
  const ca = r.ascii(4);
  const cert = r.ascii(4);
  const statement = r.str16();
  const domain = r.str16();
  const identifier = domain ? '0x' + Array.from(r.bytes(32), (b) => b.toString(16).padStart(2, '0')).join('') : null;
  const unixSeconds = Number(r.u64());
  const offsetMinutes = r.i16();
  const createdAt = stampFromParts(unixSeconds, offsetMinutes);
  const timeZone = r.str8();
  const proof = r.bytes(r.u16());
  const claims = {
    statement, field, threshold, domain, year,
    signatureDate: hexDaysToDate(sigDays.toString(16).padStart(4, '0')),
    ca, cert, identifier, createdAt, timeZone,
  };
  // An unknown key cannot be turned into public inputs; verifyBundle reports it.
  const key = findKey(ca, cert);
  const pis = key
    ? [...flattenPublicInputs(await publicInputs({ key, ...claims })), BigInt(year), BigInt(sigDays), identifier ? BigInt(identifier) : 0n].map(fieldHex)
    : [];
  return { format: FORMAT, version: FORMAT_VERSION, claims, publicInputs: pis, proof: toBase64(proof) };
}

async function setId(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 4);
}

/** Split compact bytes into QR payloads (each at most QR_CAPACITY bytes). */
export async function toChunks(bytes) {
  const count = Math.ceil(bytes.length / CHUNK_DATA);
  if (count > 255) throw new Error('preuve trop grande');
  // Same amount of data in every code: same QR version, same module size.
  const per = Math.ceil(bytes.length / count);
  const id = await setId(bytes);
  return Array.from({ length: count }, (_, i) => {
    const data = bytes.subarray(i * per, (i + 1) * per);
    const chunk = new Uint8Array(HEADER_LEN + data.length);
    chunk.set([...MAGIC, CHUNK_VERSION, ...id, i, count]);
    chunk.set(data, HEADER_LEN);
    return chunk;
  });
}

const isChunk = (b) => b.length > HEADER_LEN && b[0] === MAGIC[0] && b[1] === MAGIC[1] && b[2] === CHUNK_VERSION;
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Reassemble QR payloads (any order, duplicates allowed, other codes
 * ignored). Returns { bytes } when a full, consistent set is present, else
 * { found, count } to report what is missing.
 */
export async function fromChunks(payloads) {
  const sets = new Map();
  for (const p of payloads) {
    if (!isChunk(p)) continue;
    const id = hex(p.subarray(3, 7));
    const [index, count] = [p[7], p[8]];
    if (!sets.has(id)) sets.set(id, { count, parts: new Map() });
    sets.get(id).parts.set(index, p.subarray(HEADER_LEN));
  }
  if (!sets.size) return { found: 0, count: 0 };
  // Prefer the most complete set if an image somehow holds several.
  const [id, set] = [...sets.entries()].sort((a, b) => b[1].parts.size - a[1].parts.size)[0];
  if (set.parts.size < set.count) return { found: set.parts.size, count: set.count };
  const parts = Array.from({ length: set.count }, (_, i) => set.parts.get(i));
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  if (hex(await setId(bytes)) !== id) throw new Error('Les QR codes sont incohérents (empreinte invalide).');
  return { bytes };
}
