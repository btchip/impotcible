// End-to-end test of the JS pipeline in Node: parse + verify a 2D-Doc,
// prove, verify the proof bundle, then check that tampered bundles fail.
// Payloads come from the Python decoder:  node scripts/test-e2e.mjs ../samples/2024_1.png ...
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse, verify } from '../src/lib/twoddoc.js';
import { prove, verifyBundle, getApi } from '../src/lib/proof.js';
import { textToField } from '../src/lib/inputs.js';
import { localStamp, parseStamp, stampFromParts } from '../src/lib/timestamp.js';
import { formatStamp } from '../src/wording.js';
import { encodeCompact, decodeCompact, toChunks, fromChunks, QR_CAPACITY } from '../src/lib/compact.js';

const circuit = JSON.parse(readFileSync(new URL('../src/circuit/impotcible.json', import.meta.url)));
const vk = Buffer.from(JSON.parse(readFileSync(new URL('../src/circuit/vk.json', import.meta.url))).vk, 'base64');
const py = new URL('../../.venv/bin/python', import.meta.url).pathname;
const tools = new URL('../../tools', import.meta.url).pathname;

let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? '  ok ' : '  FAIL'} ${msg}`); if (!cond) failures++; };

for (const img of process.argv.slice(2)) {
  console.log(img);
  const hex = execFileSync(py, ['-c', `import sys; sys.path.insert(0, ${JSON.stringify(tools)}); import twoddoc; print(twoddoc.decode_image(sys.argv[1])[0].hex())`, img]).toString().trim();
  const doc = parse(Uint8Array.from(Buffer.from(hex, 'hex')));
  const v = await verify(doc);
  check(v.ok, `2D-Doc ${doc.header.ca}/${doc.header.cert} signature (${v.errors.join('; ')})`);
  const field = doc.get('4V') !== undefined ? '4V' : '41';
  const rfr = Number(doc.get(field));
  console.log(`  type ${doc.header.docType}, ${doc.signed.length} signed bytes, proving on field ${field}`);

  const t0 = performance.now();
  const stamp = localStamp();
  const bundle = await prove({ circuit, doc, key: v.key, stamp, claims: { statement: 'Je contribue', field, threshold: rfr, domain: 'exemple.fr' } });
  console.log(`  proof generated in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${bundle.proof.length} base64 chars`);
  check(bundle.claims.year === Number(doc.get('45')), `year output = ${bundle.claims.year}`);
  check(bundle.claims.signatureDate === doc.header.signatureDate, `signature date output = ${bundle.claims.signatureDate}`);
  check(bundle.claims.createdAt === stamp.createdAt && bundle.claims.timeZone === stamp.timeZone, `timestamp ${formatStamp(bundle.claims.createdAt, bundle.claims.timeZone)}`);
  const res = await verifyBundle(bundle, { vk });
  check(res.ok, `bundle verifies (${res.errors.join('; ')})`);

  // Compact / QR form: chunk, shuffle, duplicate, reassemble, verify.
  const compact = encodeCompact(bundle);
  const chunks = await toChunks(compact);
  check(chunks.every((c) => c.length <= QR_CAPACITY), `compact form ${compact.length} bytes in ${chunks.length} QR codes`);
  const shuffled = [...chunks].reverse().concat([chunks[0]], [Uint8Array.of(1, 2, 3)]);
  check(!(await fromChunks(chunks.slice(1))).bytes, 'incomplete QR set is reported');
  const rebuilt = await decodeCompact((await fromChunks(shuffled)).bytes);
  check(JSON.stringify(rebuilt) === JSON.stringify(bundle), 'compact round trip is lossless');
  check((await verifyBundle(rebuilt, { vk })).ok, 'bundle rebuilt from QR codes verifies');

  const tamper = async (label, f) => {
    const b = structuredClone(bundle); f(b);
    const r = await verifyBundle(b, { vk });
    check(!r.ok, `rejects ${label}: ${r.errors[0]}`);
  };
  await tamper('changed statement', (b) => (b.claims.statement = 'Autre phrase'));
  await tamper('higher threshold', (b) => (b.claims.threshold = String(rfr + 1)));
  await tamper('other field', (b) => (b.claims.field = field === '41' ? '4V' : '41'));
  await tamper('other year', (b) => (b.claims.year += 1));
  await tamper('other identifier', (b) => (b.claims.identifier = '0x01'));
  const xHash = '0x' + (await textToField('Autre phrase')).toString(16).padStart(64, '0');
  await tamper('statement with consistent public inputs', (b) => {
    b.claims.statement = 'Autre phrase';
    b.publicInputs[64] = xHash;
  });
  await tamper('earlier creation time', (b) => (b.claims.createdAt = '2001-01-01T00:00:00+00:00'));
  await tamper('other time zone (same instant, other wall time)', (b) => {
    b.claims.createdAt = stampFromParts(parseStamp(b.claims.createdAt).unixSeconds, 540);
    b.claims.timeZone = 'Asia/Tokyo';
  });
  await tamper('creation time with consistent public input', (b) => {
    b.claims.createdAt = stampFromParts(parseStamp(b.claims.createdAt).unixSeconds - 86400, parseStamp(b.claims.createdAt).offsetMinutes);
    b.publicInputs[68] = '0x' + (BigInt(b.publicInputs[68]) - 86400n).toString(16).padStart(64, '0');
  });
  await tamper('old format version', (b) => (b.version = 1));
  await tamper('proof bytes', (b) => {
    const p = Buffer.from(b.proof, 'base64'); p[100] ^= 1; b.proof = p.toString('base64');
  });

  let threw = false;
  try { await prove({ circuit, doc, key: v.key, claims: { statement: 'x', field, threshold: rfr + 1, domain: '' } }); } catch { threw = true; }
  check(threw, 'cannot prove a threshold above the real amount');
}
await (await getApi()).destroy();
console.log(failures ? `${failures} FAILURE(S)` : 'all good');
process.exit(failures ? 1 : 0);
