// Proof generation and verification with ProveKit (Spartan + WHIR): a
// hash-based proof system, no elliptic curve and no trusted setup. The work
// runs in a worker (provekit.worker.js); this module builds the inputs and
// checks every displayed claim against the public inputs the proof commits to.

import { circuitInputs, publicInputs, flattenPublicInputs, canonicalDomain, NUM_PUBLIC_INPUTS } from './inputs.js';
import { findKey, hexDaysToDate, AMOUNT_FIELD_ORDER } from './twoddoc.js';
import keyInfo from '../../public/provekit/keys.json';

export const FORMAT = 'impotcible-preuve';
// v2: keys regenerated after the ProveKit LogUp fix (PR #523); v1 proofs
// used keys open to forged range checks.
export const FORMAT_VERSION = 2;
export const OUTDATED =
  'Cette preuve a été créée avec une version précédente d’impotcible, qui n’est plus acceptée. Demandez à la personne qui vous l’a envoyée de la régénérer.';
export const ENGINE = 'ProveKit (Spartan + WHIR, SHA-256)';
export const VERIFIER_KEY_SHA256 = keyInfo['impotcible.pkv'].sha256;

const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const fieldHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');

// ------------------------------------------------------------------ worker

let worker = null;
let nextId = 0;
const pending = new Map();

function keys() {
  const base = new URL('provekit/', globalThis.document?.baseURI ?? location.href);
  const entry = (f) => ({ url: new URL(f, base).href, sha256: keyInfo[f].sha256 });
  return { pkp: entry('impotcible.pkp'), pkv: entry('impotcible.pkv') };
}

function call(op, args, onStep = () => {}, transfer = []) {
  // ProveKit's WebAssembly uses shared memory, only available when the page
  // is cross-origin isolated (COOP/COEP headers, or public/coi-sw.js).
  if (!globalThis.crossOriginIsolated) {
    return Promise.reject(
      new Error('Ce navigateur n’a pas pu isoler la page (en-têtes COOP/COEP ou service worker), ce que le moteur de preuve exige. Essayez un navigateur récent, hors navigation privée.'),
    );
  }
  if (!worker) {
    worker = new Worker(new URL('./provekit.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const p = pending.get(data.id);
      if (!p) return;
      if (data.step) return p.onStep(data.step);
      pending.delete(data.id);
      data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'erreur du moteur de preuve'));
      pending.clear();
      worker = null;
    };
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onStep });
    worker.postMessage({ id, op, threads: navigator.hardwareConcurrency || 4, keys: keys(), ...args }, transfer);
  });
}

// ------------------------------------------------------------------ prove

/**
 * Prove a claim about a verified 2D-Doc.
 * claims: { statement, field: '41' | '4V' | ..., threshold, domain }
 * stamp: { createdAt, timeZone } from localStamp(), taken when the proof is
 * requested. It comes from the prover's clock, so the prover can pick any
 * time, but it is a public input: nobody can change it afterwards.
 * onStep(label) is called before each slow step: 'init', 'witness', 'prove'.
 */
export async function prove({ doc, key, claims, stamp, onStep = () => {} }) {
  if (!stamp) throw new Error('date de création manquante');
  const inputs = await circuitInputs(doc, key, { ...claims, ...stamp });
  onStep('init');
  const { proof, returnValue } = await call('prove', { inputs }, onStep);
  const [year, sigDays, identifier] = returnValue.map((v) => BigInt(v));
  return {
    format: FORMAT,
    version: FORMAT_VERSION,
    claims: {
      statement: claims.statement,
      field: claims.field,
      threshold: String(claims.threshold),
      domain: claims.domain || '',
      year: Number(year),
      signatureDate: hexDaysToDate(sigDays.toString(16).padStart(4, '0')),
      ca: key.ca,
      cert: key.cert,
      identifier: claims.domain ? fieldHex(identifier) : null,
      createdAt: stamp.createdAt,
      timeZone: stamp.timeZone,
    },
    proof: toBase64(proof),
  };
}

// ------------------------------------------------------------------ verify

const BUNDLE_FIELDS = ['format', 'version', 'claims', 'proof'];
const isStr = (v) => typeof v === 'string';
const CLAIM_TYPES = {
  statement: isStr,
  // The circuit binds only the second character of the tag: the full tag
  // must be one of the amounts the site offers.
  field: (v) => AMOUNT_FIELD_ORDER.includes(v),
  threshold: (v) => isStr(v) && /^\d{1,20}$/.test(v),
  domain: (v) => isStr(v) && canonicalDomain(v) === v,
  year: Number.isSafeInteger,
  signatureDate: isStr,
  ca: isStr,
  cert: isStr,
  // One spelling only: 0x and 64 lowercase hex digits, or null without a domain.
  identifier: (v) => v === null || (isStr(v) && /^0x[0-9a-f]{64}$/.test(v)),
  createdAt: isStr,
  timeZone: isStr,
};

/**
 * Check a proof bundle: the proof must verify with the shipped verifier key,
 * and every claim shown to the user must match the public inputs it commits
 * to. Returns { ok, errors[], claims }.
 */
export async function verifyBundle(bundle) {
  if (bundle?.format === FORMAT && Number.isInteger(bundle.version) && bundle.version >= 1 && bundle.version < FORMAT_VERSION) {
    return { ok: false, errors: [OUTDATED] };
  }
  if (bundle?.format !== FORMAT || bundle.version !== FORMAT_VERSION || typeof bundle.proof !== 'string') {
    return { ok: false, errors: ["Ce fichier n'est pas une preuve impotcible (format ou version inconnus)."] };
  }
  const c = bundle.claims;
  // Only known fields, with their expected types: a file can carry anything,
  // and no field of it may stand in for what the verifier decides itself
  // (above all the DGFiP public key, which comes from the trust list only).
  if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(bundle).some((k) => !BUNDLE_FIELDS.includes(k))) {
    return { ok: false, errors: ["Ce fichier n'est pas une preuve impotcible (format ou version inconnus)."] };
  }
  const badField = Object.keys(c).find((k) => !(k in CLAIM_TYPES)) ?? Object.keys(CLAIM_TYPES).find((k) => !CLAIM_TYPES[k](c[k]));
  if (badField !== undefined) {
    return { ok: false, errors: [`Revendications mal formées (champ « ${badField} »).`] };
  }
  const errors = [];
  const key = findKey(c.ca, c.cert);
  if (!key) return { ok: false, errors: [`Le certificat ${c.ca}/${c.cert} n'est pas un certificat DGFiP de la liste de confiance.`], claims: c };
  let expected;
  try {
    // The key is the trust list's; every other input is named explicitly.
    expected = flattenPublicInputs(
      await publicInputs({
        key,
        statement: c.statement,
        field: c.field,
        threshold: c.threshold,
        domain: c.domain,
        createdAt: c.createdAt,
        timeZone: c.timeZone,
      }),
    );
  } catch {
    return { ok: false, errors: ['Revendications illisibles (champ, seuil, date de création…).'], claims: c };
  }
  let proof;
  try {
    proof = fromBase64(bundle.proof);
  } catch {
    return { ok: false, errors: ['Preuve mal formée.'], claims: c };
  }

  const res = await call('verify', { proof }, undefined, [proof.buffer]);
  if (!res.valid) return { ok: false, errors: ['La preuve cryptographique est invalide.'], claims: c, detail: res.reason };
  const pis = res.publicInputs.map((v) => BigInt(v));
  if (pis.length !== NUM_PUBLIC_INPUTS + 3) return { ok: false, errors: ['Nombre d’entrées publiques inattendu.'], claims: c };

  if (expected.some((v, i) => v !== pis[i])) {
    errors.push('Les revendications affichées (phrase, champ, seuil, domaine, date de création ou clé) ne correspondent pas à la preuve.');
  }
  const [year, sigDays, identifier] = pis.slice(NUM_PUBLIC_INPUTS);
  if (Number(year) !== c.year) errors.push("L'année annoncée ne correspond pas à la preuve.");
  const sigDate = hexDaysToDate(sigDays.toString(16).padStart(4, '0'));
  if (sigDate !== c.signatureDate) errors.push('La date de signature annoncée ne correspond pas à la preuve.');
  if (sigDate && (sigDate < key.notBefore || sigDate > key.notAfter)) {
    errors.push(`Le 2D-Doc a été signé (${sigDate}) hors de la période de validité du certificat ${c.ca}/${c.cert}.`);
  }
  if (c.domain ? c.identifier !== fieldHex(identifier) : c.identifier !== null || identifier !== 0n) {
    errors.push("L'identifiant anonyme annoncé ne correspond pas à la preuve.");
  }
  return { ok: !errors.length, errors, claims: c };
}

/** Start the engine early (loads the WASM module and its threads). */
export function warmUp() {
  return call('warmup', {}).catch(() => {});
}

export { toBase64, fromBase64 };
