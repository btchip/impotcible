// Compact binary form of a proof bundle, carried by the data band of the
// shareable image. Keeps the claims and the proof; the public inputs the
// proof commits to are recomputed from the claims by verifyBundle.
// Isomorphic: runs in the browser and in Node.

import { hexDaysToDate } from './twoddoc.js';
import { FORMAT, FORMAT_VERSION, toBase64, fromBase64 } from './proof.js';
import { parseStamp, stampFromParts } from './timestamp.js';

// v1-v3: QR-code images of BN254 (UltraHonk) proofs, no longer accepted.
// v4: ProveKit proofs.
const COMPACT_VERSION = 4;

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const dateToDays = (iso) => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.UTC(2000, 0, 1)) / 86400000);

class Writer {
  constructor() { this.parts = []; }
  u8(v) { this.parts.push(Uint8Array.of(v)); }
  u16(v) { this.parts.push(Uint8Array.of(v >> 8, v & 0xff)); }
  i16(v) { this.u16(v & 0xffff); }
  u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v); this.parts.push(b); }
  u64(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v)); this.parts.push(b); }
  bytes(b) { this.parts.push(b); }
  ascii(s, n) {
    if (typeof s !== 'string' || s.length !== n || /[^\x20-\x7e]/.test(s)) throw new Error(`champ « ${s} » invalide`);
    this.parts.push(enc.encode(s));
  }
  str16(s) { const b = enc.encode(s); if (b.length > 0xffff) throw new Error('texte trop long'); this.u16(b.length); this.bytes(b); }
  str8(s) { const b = enc.encode(s); if (b.length > 255) throw new Error('texte trop long'); this.u8(b.length); this.bytes(b); }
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
  u32() { this.need(4); const v = this.v.getUint32(this.o); this.o += 4; return v; }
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
  w.u32(proof.length);
  w.bytes(proof);
  return w.out();
}

/** Compact bytes -> bundle (JSON form). */
export function decodeCompact(bytes) {
  const r = new Reader(bytes);
  const version = r.u8();
  if (version >= 1 && version <= 3) {
    throw new Error('cette image provient d’une ancienne version d’impotcible (courbe BN254, considérée comme non sûre) ; la preuve doit être régénérée');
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
  const createdAt = stampFromParts(Number(r.u64()), r.i16());
  const timeZone = r.str8();
  const proof = r.bytes(r.u32());
  return {
    format: FORMAT,
    version: FORMAT_VERSION,
    claims: {
      statement, field, threshold, domain, year,
      signatureDate: hexDaysToDate(sigDays.toString(16).padStart(4, '0')),
      ca, cert, identifier, createdAt, timeZone,
    },
    proof: toBase64(proof),
  };
}
