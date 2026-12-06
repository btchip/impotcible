// Proof generation and verification (Noir + Barretenberg UltraHonk).
// Isomorphic: the app and the Node tests share this module.

import { Noir } from '@noir-lang/noir_js';
import { Barretenberg, UltraHonkBackend, UltraHonkVerifierBackend } from '@aztec/bb.js';
import { circuitInputs, publicInputs, flattenPublicInputs, NUM_PUBLIC_INPUTS } from './inputs.js';
import { findKey, hexDaysToDate } from './twoddoc.js';

export const FORMAT = 'impotcible-preuve';
// v2: the creation time is a public input of the circuit (v1 proofs used
// another circuit and no longer verify).
export const FORMAT_VERSION = 2;

let apiPromise = null;
let apiFactory = (options) => Barretenberg.new(options);
/** Replace how the Barretenberg instance is created (e.g. to load a self-hosted CRS). */
export function setApiFactory(factory) {
  apiFactory = factory;
}
/** One Barretenberg instance per page, created on first use. */
export function getApi(options = {}) {
  if (!apiPromise) apiPromise = apiFactory(options);
  return apiPromise;
}

const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const fieldHex = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');

/**
 * Prove a claim about a verified 2D-Doc.
 * claims: { statement, field: '41' | '4V' | ..., threshold, domain }
 * stamp: { createdAt, timeZone } from localStamp(), taken when the proof is
 * requested. It comes from the prover's clock, so the prover can pick any
 * time, but it is a public input: nobody can change it afterwards.
 * onStep(label) is called before each slow step.
 */
export async function prove({ circuit, doc, key, claims, stamp, onStep = () => {}, bbOptions }) {
  if (!stamp) throw new Error('date de création manquante');
  const inputs = await circuitInputs(doc, key, { ...claims, ...stamp });
  onStep('witness');
  const noir = new Noir(circuit);
  const { witness, returnValue } = await noir.execute(inputs);
  onStep('init');
  const api = await getApi(bbOptions);
  const backend = new UltraHonkBackend(circuit.bytecode, api);
  onStep('prove');
  const { proof, publicInputs: pis } = await backend.generateProof(witness);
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
    publicInputs: pis.map(fieldHex),
    proof: toBase64(proof),
  };
}

/**
 * Check a proof bundle. Every claim shown to the user is recomputed from the
 * proof's public inputs; the cryptographic check uses the shipped
 * verification key. Returns { ok, errors[], claims }.
 */
export async function verifyBundle(bundle, { vk, bbOptions } = {}) {
  const errors = [];
  if (bundle?.format === FORMAT && bundle.version < FORMAT_VERSION) {
    return { ok: false, errors: ['Cette preuve a été produite par une ancienne version d’impotcible et ne peut plus être vérifiée : il faut la régénérer.'] };
  }
  if (bundle?.format !== FORMAT || bundle.version !== FORMAT_VERSION) {
    return { ok: false, errors: ["Ce fichier n'est pas une preuve impotcible (format ou version inconnus)."] };
  }
  const c = bundle.claims;
  const key = findKey(c.ca, c.cert);
  if (!key) errors.push(`Le certificat ${c.ca}/${c.cert} n'est pas un certificat DGFiP de la liste de confiance.`);
  const pis = bundle.publicInputs.map((h) => BigInt(h));
  if (pis.length !== NUM_PUBLIC_INPUTS + 3) errors.push('Nombre d’entrées publiques inattendu.');
  if (key && errors.length === 0) {
    let expected;
    try {
      expected = flattenPublicInputs(await publicInputs({ key, ...c }));
    } catch {
      return { ok: false, errors: ['Revendications illisibles (champ, seuil, date de création…).'], claims: c };
    }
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
    const expectedId = c.domain ? c.identifier && BigInt(c.identifier) : 0n;
    if (c.domain ? expectedId !== identifier : identifier !== 0n) {
      errors.push("L'identifiant anonyme annoncé ne correspond pas à la preuve.");
    }
  }
  if (errors.length) return { ok: false, errors, claims: c };

  const api = await getApi(bbOptions);
  let valid = false;
  try {
    valid = await new UltraHonkVerifierBackend(api).verifyProof({
      proof: fromBase64(bundle.proof),
      publicInputs: bundle.publicInputs,
      verificationKey: vk,
    });
  } catch (e) {
    errors.push(`Preuve mal formée : ${e.message || e}`);
  }
  if (!valid && !errors.length) errors.push('La preuve cryptographique est invalide.');
  return { ok: valid && !errors.length, errors, claims: c };
}

export { toBase64, fromBase64 };
