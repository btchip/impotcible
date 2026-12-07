// Reed-Solomon error correction over GF(2^8) (primitive polynomial 0x11d,
// generator 2, first consecutive root 0), as in QR codes. Blocks are full
// 255-byte codewords: 255 - nsym data bytes followed by nsym parity bytes;
// up to nsym / 2 byte errors per block are corrected.
// Polynomials are arrays of coefficients, highest degree first.

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a, b) => {
  if (!b) throw new Error('division by zero');
  return a ? EXP[(LOG[a] + 255 - LOG[b]) % 255] : 0;
};
const pow = (x, p) => EXP[(((LOG[x] * p) % 255) + 255) % 255];
const inverse = (x) => EXP[255 - LOG[x]];

const polyScale = (p, x) => p.map((c) => mul(c, x));
function polyAdd(p, q) {
  const r = new Array(Math.max(p.length, q.length)).fill(0);
  for (let i = 0; i < p.length; i++) r[i + r.length - p.length] = p[i];
  for (let i = 0; i < q.length; i++) r[i + r.length - q.length] ^= q[i];
  return r;
}
function polyMul(p, q) {
  const r = new Array(p.length + q.length - 1).fill(0);
  for (let j = 0; j < q.length; j++) for (let i = 0; i < p.length; i++) r[i + j] ^= mul(p[i], q[j]);
  return r;
}
function polyEval(p, x) {
  let y = p[0];
  for (let i = 1; i < p.length; i++) y = mul(y, x) ^ p[i];
  return y;
}
function polyDivRemainder(dividend, divisor) {
  const out = dividend.slice();
  for (let i = 0; i < dividend.length - (divisor.length - 1); i++) {
    const coef = out[i];
    if (coef) for (let j = 1; j < divisor.length; j++) if (divisor[j]) out[i + j] ^= mul(divisor[j], coef);
  }
  return out.slice(out.length - (divisor.length - 1));
}

const generators = new Map();
function generator(nsym) {
  if (!generators.has(nsym)) {
    let g = [1];
    for (let i = 0; i < nsym; i++) g = polyMul(g, [1, pow(2, i)]);
    generators.set(nsym, g);
  }
  return generators.get(nsym);
}

/** Encode data (Uint8Array of 255 - nsym bytes) into a 255-byte codeword. */
export function rsEncode(data, nsym) {
  const gen = generator(nsym);
  const out = new Uint8Array(data.length + nsym);
  out.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = out[i];
    if (coef) for (let j = 1; j < gen.length; j++) out[i + j] ^= mul(gen[j], coef);
  }
  out.set(data);
  return out;
}

function syndromes(msg, nsym) {
  const s = new Array(nsym + 1).fill(0); // s[0] is padding, as in the reference algorithm
  let clean = true;
  for (let i = 0; i < nsym; i++) {
    s[i + 1] = polyEval(msg, pow(2, i));
    if (s[i + 1]) clean = false;
  }
  return { s, clean };
}

// Berlekamp-Massey
function errorLocator(synd, nsym) {
  let errLoc = [1];
  let oldLoc = [1];
  const shift = synd.length - nsym;
  for (let i = 0; i < nsym; i++) {
    const k = i + shift;
    let delta = synd[k];
    for (let j = 1; j < errLoc.length; j++) delta ^= mul(errLoc[errLoc.length - 1 - j], synd[k - j]);
    oldLoc = [...oldLoc, 0];
    if (delta) {
      if (oldLoc.length > errLoc.length) {
        const newLoc = polyScale(oldLoc, delta);
        oldLoc = polyScale(errLoc, inverse(delta));
        errLoc = newLoc;
      }
      errLoc = polyAdd(errLoc, polyScale(oldLoc, delta));
    }
  }
  while (errLoc.length && errLoc[0] === 0) errLoc.shift();
  if ((errLoc.length - 1) * 2 > nsym) return null;
  return errLoc;
}

// Chien search
function errorPositions(errLoc, n) {
  const pos = [];
  for (let i = 0; i < n; i++) if (polyEval(errLoc, pow(2, i)) === 0) pos.push(n - 1 - i);
  return pos.length === errLoc.length - 1 ? pos : null;
}

// Forney
function correct(msg, synd, pos) {
  const coefPos = pos.map((p) => msg.length - 1 - p);
  let loc = [1];
  for (const i of coefPos) loc = polyMul(loc, polyAdd([1], [pow(2, i), 0]));
  const rsynd = synd.slice().reverse();
  const evaluator = polyDivRemainder(polyMul(rsynd, loc), [1, ...new Array(loc.length).fill(0)]);
  const X = coefPos.map((c) => pow(2, -(255 - c)));
  const out = Array.from(msg);
  X.forEach((xi, i) => {
    const xiInv = inverse(xi);
    let prime = 1;
    X.forEach((xj, j) => {
      if (j !== i) prime = mul(prime, 1 ^ mul(xiInv, xj));
    });
    if (!prime) throw new Error('rs: Forney denominator is zero');
    const y = mul(xi, polyEval(evaluator, xiInv));
    out[pos[i]] ^= div(y, prime);
  });
  return out;
}

/**
 * Decode a 255-byte codeword. Returns { data, corrected } or null when the
 * block has more errors than can be corrected.
 */
export function rsDecode(codeword, nsym) {
  const msg = Array.from(codeword);
  const { s, clean } = syndromes(msg, nsym);
  if (clean) return { data: Uint8Array.from(msg.slice(0, msg.length - nsym)), corrected: 0 };
  const loc = errorLocator(s, nsym);
  if (!loc) return null;
  const pos = errorPositions(loc.slice().reverse(), msg.length);
  if (!pos) return null;
  let fixed;
  try {
    fixed = correct(msg, s, pos);
  } catch {
    return null;
  }
  if (!syndromes(fixed, nsym).clean) return null;
  return { data: Uint8Array.from(fixed.slice(0, msg.length - nsym)), corrected: pos.length };
}
