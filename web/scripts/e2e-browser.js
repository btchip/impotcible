// End-to-end checks run inside the browser (loaded by scripts/test-e2e.mjs
// from the Vite dev server). Logs one line per check: "ok ..." or "FAIL ...".
import { parse, verify } from '../src/lib/twoddoc.js';
import { prove, verifyBundle, fromBase64, toBase64 } from '../src/lib/proof.js';
import { textToField } from '../src/lib/inputs.js';
import { localStamp, parseStamp, stampFromParts } from '../src/lib/timestamp.js';
import { formatStamp } from '../src/wording.js';
import { encodeCompact, decodeCompact } from '../src/lib/compact.js';
import { renderCard } from '../src/card.js';
import { decodeProofImage } from '../src/scan.js';

const lines = [];
let failures = 0;
const log = (s) => lines.push(s);
const check = (cond, msg) => {
  log(`${cond ? '  ok ' : '  FAIL'} ${msg}`);
  if (!cond) failures++;
};
const fromHex = (h) => Uint8Array.from(h.match(/../g), (b) => parseInt(b, 16));
const leBytes = (n) => Uint8Array.from({ length: 32 }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
function indexOf(hay, needle) {
  outer: for (let i = 0; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

async function imageRoundTrip(label, blob, bundle) {
  try {
    const bytes = await decodeProofImage(new File([blob], 'preuve.' + blob.type.split('/')[1], { type: blob.type }));
    const back = decodeCompact(bytes);
    check(JSON.stringify(back) === JSON.stringify(bundle), `${label}: proof read back from the image is identical`);
    const r = await verifyBundle(back);
    check(r.ok, `${label}: verifies (${r.errors.join('; ')})`);
  } catch (e) {
    check(false, `${label}: ${e.message}`);
  }
}

export async function run(samples) {
  const bundles = [];
  for (const { name, hex } of samples) {
    log(name);
    const doc = parse(fromHex(hex));
    const v = await verify(doc);
    check(v.ok, `2D-Doc ${doc.header.ca}/${doc.header.cert} signature (${v.errors.join('; ')})`);
    const field = doc.get('4V') !== undefined ? '4V' : '41';
    const amount = Number(doc.get(field));
    log(`  type ${doc.header.docType}, ${doc.signed.length} signed bytes, proving on field ${field}`);

    let t0 = performance.now();
    const stamp = localStamp();
    const bundle = await prove({ doc, key: v.key, stamp, claims: { statement: 'Il ne se passe jamais rien', field, threshold: amount, domain: 'exemple.fr' } });
    const proofBytes = fromBase64(bundle.proof);
    log(`  proof generated in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${proofBytes.length} bytes`);
    check(bundle.claims.year === Number(doc.get('45')), `year output = ${bundle.claims.year}`);
    check(bundle.claims.signatureDate === doc.header.signatureDate, `signature date output = ${bundle.claims.signatureDate}`);
    check(bundle.claims.createdAt === stamp.createdAt && bundle.claims.timeZone === stamp.timeZone, `timestamp ${formatStamp(bundle.claims.createdAt, bundle.claims.timeZone)}`);
    t0 = performance.now();
    const res = await verifyBundle(bundle);
    check(res.ok, `bundle verifies in ${((performance.now() - t0) / 1000).toFixed(1)} s (${res.errors.join('; ')})`);

    const compact = encodeCompact(bundle);
    check(JSON.stringify(decodeCompact(compact)) === JSON.stringify(bundle), `compact form (${compact.length} bytes) round trip is lossless`);

    // Shareable image
    t0 = performance.now();
    const { canvas } = await renderCard(bundle, 'impotcible.example');
    const png = await canvas.convertToBlob({ type: 'image/png' });
    log(`  image ${canvas.width}x${canvas.height}, PNG ${(png.size / 1e6).toFixed(2)} MB, drawn in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    await imageRoundTrip('PNG image', png, bundle);
    await imageRoundTrip('JPEG quality 85 (X conversion)', await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 }), bundle);
    const half = new OffscreenCanvas(canvas.width / 2, Math.round(canvas.height / 2));
    half.getContext('2d').drawImage(canvas, 0, 0, half.width, half.height);
    try {
      await decodeProofImage(new File([await half.convertToBlob({ type: 'image/png' })], 'small.png', { type: 'image/png' }));
      check(false, 'resized image is refused');
    } catch (e) {
      check(/redimensionnée/.test(e.message), `resized image is refused: ${e.message}`);
    }

    const tamper = async (label, f) => {
      const b = structuredClone(bundle);
      await f(b);
      const r = await verifyBundle(b);
      check(!r.ok, `rejects ${label}: ${r.errors[0]}`);
    };
    await tamper('changed statement', (b) => (b.claims.statement = 'Autre phrase'));
    await tamper('higher threshold', (b) => (b.claims.threshold = String(amount + 1)));
    await tamper('other field', (b) => (b.claims.field = field === '41' ? '4V' : '41'));
    await tamper('other year', (b) => (b.claims.year += 1));
    await tamper('other identifier', (b) => (b.claims.identifier = '0x01'));
    await tamper('earlier creation time', (b) => (b.claims.createdAt = '2001-01-01T00:00:00+00:00'));
    await tamper('other time zone (same instant, other wall time)', (b) => {
      b.claims.createdAt = stampFromParts(parseStamp(b.claims.createdAt).unixSeconds, 540);
      b.claims.timeZone = 'Asia/Tokyo';
    });
    await tamper('previous format version (keys before the ProveKit fix)', (b) => (b.version = 1));
    await tamper('unknown format version', (b) => (b.version = 99));
    {
      const old = encodeCompact(bundle);
      old[0] = 1; // image band of a version 1 proof
      let message = '';
      try {
        decodeCompact(old);
      } catch (e) {
        message = e.message;
      }
      check(/régénérer/.test(message), `image of a previous version is reported as outdated: ${message}`);
    }
    await tamper('flipped proof byte', (b) => {
      const p = fromBase64(b.proof);
      p[p.length >> 1] ^= 1;
      b.proof = toBase64(p);
    });
    // The public inputs travel inside the proof: rewrite the statement hash
    // there too, consistently with the claims. The proof must not verify.
    const oldHash = leBytes(await textToField(bundle.claims.statement));
    const pos = indexOf(proofBytes, oldHash);
    check(pos >= 0, `statement hash found in the proof at byte ${pos}`);
    await tamper('statement changed in the claims and inside the proof', async (b) => {
      b.claims.statement = 'Autre phrase';
      const p = fromBase64(b.proof);
      p.set(leBytes(await textToField('Autre phrase')), pos);
      b.proof = toBase64(p);
    });
    if (bundles.length) {
      const other = bundles[0];
      await tamper('proof of another notice with these claims', (b) => (b.proof = other.proof));
    }

    // Forgery: a notice signed with the attacker's own P-256 key, proven
    // against that key, presented as signed by a real DGFiP certificate.
    // Verification must use the trust list's key, whatever the file says.
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
    const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const b64urlHex = (s) => Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    const fakeKey = { ...v.key, x: b64urlHex(jwk.x), y: b64urlHex(jwk.y) };
    const fakeDoc = Object.create(doc);
    fakeDoc.signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, doc.signed));
    const forged = await prove({ doc: fakeDoc, key: fakeKey, stamp, claims: { statement: 'Faux', field, threshold: amount, domain: '' } });
    for (const [label, extra] of [
      ['forged proof (own key) under a DGFiP certificate', {}],
      ['forged proof with the attacker key in claims.key', { key: { x: fakeKey.x, y: fakeKey.y } }],
      ['forged proof with the attacker key in claims.key (full key object)', { key: fakeKey }],
    ]) {
      const b = structuredClone(forged);
      Object.assign(b.claims, extra);
      const r = await verifyBundle(b);
      check(!r.ok, `rejects ${label}: ${r.errors[0]}`);
    }
    await tamper('unexpected claim field', (b) => (b.claims.extra = 1));
    // Reported by molly.sh: loose bindings around a valid proof.
    await tamper('field with extra text (only its 2nd character is bound)', (b) => (b.claims.field = `${field} (impôt sur le revenu net)`));
    await tamper('field the site does not offer', (b) => (b.claims.field = field[0] + 'W'));
    await tamper('identifier in uppercase hex', (b) => (b.claims.identifier = '0x' + b.claims.identifier.slice(2).toUpperCase()));
    await tamper('identifier in decimal', (b) => (b.claims.identifier = BigInt(b.claims.identifier).toString()));
    await tamper('identifier with a leading space', (b) => (b.claims.identifier = ' ' + b.claims.identifier));
    for (const [label, domain] of [['zero-width space', 'exemple.fr\u200b'], ['uppercase', 'Exemple.fr']]) {
      const odd = await prove({ doc, key: v.key, stamp, claims: { statement: 'x', field, threshold: amount, domain } });
      const r = await verifyBundle(odd);
      check(!r.ok, `rejects a genuine proof for a non-canonical domain (${label}): ${r.errors[0]}`);
    }

    let threw = false;
    try {
      await prove({ doc, key: v.key, stamp, claims: { statement: 'x', field, threshold: amount + 1, domain: '' } });
    } catch {
      threw = true;
    }
    check(threw, 'cannot prove a threshold above the real amount');
    bundles.push(bundle);
  }
  return { lines, failures };
}
