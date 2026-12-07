// Unit tests for the Reed-Solomon codec and the image data band (Node).
import { rsEncode, rsDecode } from '../src/lib/rs.js';
import { encodeBand, decodeBand, bandGeometry, BAND } from '../src/lib/band.js';

let failed = 0;
const check = (cond, label) => {
  console.log(`  ${cond ? 'ok ' : 'FAIL'} ${label}`);
  if (!cond) failed++;
};
let seed = 1;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const randBytes = (n) => Uint8Array.from({ length: n }, () => (rand() * 256) | 0);
const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

console.log('Reed-Solomon (255, 223)');
for (const errors of [0, 1, 5, 16]) {
  let ok = true;
  for (let t = 0; t < 50; t++) {
    const data = randBytes(223);
    const code = rsEncode(data, 32);
    const bad = code.slice();
    const pos = new Set();
    while (pos.size < errors) pos.add((rand() * 255) | 0);
    for (const p of pos) bad[p] ^= 1 + ((rand() * 255) | 0);
    const res = rsDecode(bad, 32);
    ok &&= !!res && equal(res.data, data) && res.corrected === errors;
  }
  check(ok, `${errors} byte errors per block corrected (50 blocks)`);
}
{
  let detected = 0;
  for (let t = 0; t < 50; t++) {
    const data = randBytes(223);
    const bad = rsEncode(data, 32);
    const pos = new Set();
    while (pos.size < 40) pos.add((rand() * 255) | 0);
    for (const p of pos) bad[p] ^= 1 + ((rand() * 255) | 0);
    const res = rsDecode(bad, 32);
    if (!res || !equal(res.data, data)) detected++;
  }
  check(detected === 50, '40 byte errors per block are not silently accepted');
}

console.log('Data band');
const payload = randBytes(335_000);
const { cells, rows } = await encodeBand(payload);
const geo = bandGeometry(payload.length);
check(rows === geo.rows && cells.length === rows * BAND.cols, `335 KB payload -> ${rows} rows of ${BAND.cols} cells (${geo.blocks} RS blocks)`);
const clean = await decodeBand(cells, rows);
check(equal(clean.payload, payload) && clean.corrected === 0, 'clean round trip');

const noisy = cells.slice();
for (let i = 0; i < noisy.length; i++) if (rand() < 2e-3) noisy[i] = Math.max(0, Math.min(255, noisy[i] + (rand() < 0.5 ? -60 : 60)));
for (let i = 0; i < noisy.length; i++) noisy[i] = Math.max(0, Math.min(255, noisy[i] + Math.round((rand() - 0.5) * 60)));
const res = await decodeBand(noisy, rows);
check(equal(res.payload, payload), `grey noise (±30) and 0.2% wrong cells corrected (${res.corrected} byte errors fixed)`);

const burst = cells.slice();
burst.fill(128, 200 * BAND.cols, 210 * BAND.cols); // 10 damaged rows
const res2 = await decodeBand(burst, rows);
check(equal(res2.payload, payload), `10 destroyed rows corrected thanks to interleaving (${res2.corrected} byte errors fixed)`);

const ruined = cells.slice();
for (let i = 0; i < ruined.length; i++) if (rand() < 0.2) ruined[i] = 255 - ruined[i];
let threw = '';
try { await decodeBand(ruined, rows); } catch (e) { threw = e.message; }
check(!!threw, `heavily damaged band is reported: « ${threw} »`);

console.log(failed ? `${failed} FAILED` : 'all good');
process.exit(failed ? 1 : 0);
