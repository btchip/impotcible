// Proving and verification with ProveKit (Spartan + WHIR, hash-based), in a
// worker: the WASM thread pool waits with Atomics.wait, which browsers only
// allow off the main thread.
//
// Messages: { id, op: 'prove' | 'verify', threads, keys: { pkp, pkv } (URLs
// and SHA-256), inputs | proof }. Replies: { id, step } while proving, then
// { id, result } or { id, error }.

import init, { initThreadPool, Prover, Verifier } from '../provekit/provekit_wasm.js';
import { Noir } from '@noir-lang/noir_js';
import { decompressWitness } from '@noir-lang/acvm_js';

let ready = null;
const keyCache = new Map();
let circuit = null;
let verifier = null;

function setup(threads) {
  ready ??= (async () => {
    await init();
    await initThreadPool(Math.max(1, threads | 0));
  })();
  return ready;
}

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** Fetch a key file and check it against its published SHA-256. */
function fetchKey({ url, sha256 }) {
  if (!keyCache.has(url)) {
    keyCache.set(
      url,
      (async () => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`clé introuvable (${res.status})`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
        if (digest !== sha256) throw new Error('la clé téléchargée ne correspond pas à son empreinte publiée');
        return bytes;
      })(),
    );
    keyCache.get(url).catch(() => keyCache.delete(url));
  }
  return keyCache.get(url);
}

async function prove({ id, keys, inputs }) {
  const pkp = await fetchKey(keys.pkp);
  const prover = new Prover(pkp); // consumed by one proof
  circuit ??= JSON.parse(new TextDecoder().decode(prover.getCircuit()));
  postMessage({ id, step: 'witness' });
  const { witness, returnValue } = await new Noir(circuit).execute(inputs);
  postMessage({ id, step: 'prove' });
  const proof = prover.proveCompact(decompressWitness(witness));
  // Check the proof before handing it out: a browser that computes some
  // WebAssembly instruction differently could produce a proof that nobody
  // can verify (as WebKit did with ProveKit's relaxed-SIMD multiplication).
  const check = await verify({ keys, proof });
  if (!check.valid) {
    throw new Error(
      'ce navigateur a produit une preuve invalide (calcul incorrect). Essayez un autre navigateur, par exemple Chrome ou Firefox, et signalez le problème sur GitHub',
    );
  }
  return { proof, returnValue };
}

async function verify({ keys, proof }) {
  if (!verifier) verifier = new Verifier(await fetchKey(keys.pkv));
  let json;
  try {
    json = verifier.verifyCompact(proof);
  } catch (e) {
    return { valid: false, reason: String(e?.message || e) };
  }
  // Public inputs as little-endian hex (arkworks encoding) -> BigInt strings.
  const publicInputs = JSON.parse(json).map((h) =>
    BigInt('0x' + (h.replace(/^0x/, '').match(/../g) || ['00']).reverse().join('')).toString(),
  );
  return { valid: true, publicInputs };
}

onmessage = async ({ data }) => {
  const { id, op } = data;
  try {
    await setup(data.threads);
    const result = op === 'prove' ? await prove(data) : op === 'verify' ? await verify(data) : op === 'warmup' ? {} : null;
    if (result === null) throw new Error(`opération inconnue : ${op}`);
    postMessage({ id, result }, op === 'prove' ? [result.proof.buffer] : []);
  } catch (e) {
    postMessage({ id, error: String(e?.message || e) });
  }
};
