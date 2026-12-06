// 2D-Doc (ANTS / France Titres) parsing and signature verification.
// Isomorphic: runs in the browser and in Node >= 20 (WebCrypto).
// Mirrors tools/twoddoc.py.

import trust from '../trust/dgfip-keys.json' with { type: 'json' };

export const GS = 0x1d;
export const US = 0x1f;
export const RS = 0x1e;
export const HEADER_LEN_V04 = 26;

// Perimeter 01, "Identifiants de données fiscales".
// tag -> [label, fixed length (0 = variable), max length]
export const FISCAL_FIELDS = {
  40: ['Numéro fiscal', 13, 13],
  41: ['Revenu fiscal de référence', 0, 12],
  42: ['Situation du foyer', 0, 38],
  43: ['Nombre de parts', 0, 5],
  44: ["Référence d'avis d'impôt", 13, 13],
  45: ['Année des revenus', 4, 4],
  46: ['Déclarant 1', 0, 38],
  47: ['Numéro fiscal du déclarant 1', 13, 13],
  48: ['Déclarant 2', 0, 38],
  49: ['Numéro fiscal du déclarant 2', 13, 13],
  '4A': ['Date de mise en recouvrement', 8, 8],
  '4B': ['Date de la déclaration', 8, 8],
  '4C': ["Date d'enregistrement", 8, 8],
  '4D': ['Montant du don (en €)', 0, 12],
  '4E': ['Montant des droits payés (en €)', 0, 12],
  '4F': ["Référence d'enregistrement", 15, 15],
  '4G': ['Nom du donataire', 0, 38],
  '4H': ['Nom(s) du(es) donateur(s)', 0, 77],
  '4I': ['Montant taxable (en €)', 0, 12],
  '4J': ['Montant de la cession (en €)', 0, 12],
  '4K': ['Nom du cessionnaire', 0, 38],
  '4L': ['Nom du cédant', 0, 38],
  '4M': ['Taux applicable', 0, 3],
  '4N': ['Nom et prénoms du déclarant', 0, 38],
  '4O': ["Ligne 4 d'adresse du déclarant", 0, 38],
  '4P': ['Code postal du déclarant', 5, 5],
  '4Q': ['Commune du déclarant', 0, 32],
  '4R': ['SIP gestionnaire', 0, 30],
  '4S': ['Millésime', 4, 4],
  '4T': ['Administration cantonale suisse', 0, 30],
  '4U': ["Dénomination sociale de l'employeur", 0, 38],
  '4V': ['Impôt sur le revenu net (IR)', 0, 10],
  '4W': ['Reste à payer', 0, 10],
  '4X': ['Retenue à la source', 0, 10],
  '4Y': ['Adresse complète du domicile', 0, 155],
  '4Z': ['Prélèvements sociaux nets (PS)', 0, 10],
};

// Amount fields a proof may be about (variable-length numeric fields).
// Object key order puts integer-like keys first, so keep an explicit order.
export const AMOUNT_FIELDS = Object.fromEntries([
  ['4V', 'Impôt sur le revenu net'],
  ['41', 'Revenu fiscal de référence'],
  ['4X', 'Retenue à la source'],
  ['4Z', 'Prélèvements sociaux nets'],
]);
export const AMOUNT_FIELD_ORDER = ['4V', '41', '4X', '4Z'];

// Income tax notices: type 04 (up to 2024), type 28 "Avis IR V2" (from 2025).
export const TAX_NOTICE_TYPES = ['04', '28'];

export class TwoDDocError extends Error {}

const ascii = (bytes) => String.fromCharCode(...bytes);

export function hexDaysToDate(hex) {
  if (hex.toUpperCase() === 'FFFF') return null;
  const d = new Date(Date.UTC(2000, 0, 1));
  d.setUTCDate(d.getUTCDate() + parseInt(hex, 16));
  return d.toISOString().slice(0, 10);
}

function base32Decode(str) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of str.replace(/=+$/, '')) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new TwoDDocError(`signature : caractère base32 invalide « ${ch} »`);
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** Parse a raw 2D-Doc payload (Uint8Array, as decoded from the DataMatrix). */
export function parse(raw) {
  const head = ascii(raw.slice(0, 26));
  if (!head.startsWith('DC')) throw new TwoDDocError("Ce code n'est pas un 2D-Doc (pas de marqueur « DC »).");
  const version = parseInt(head.slice(2, 4), 10);
  if (version !== 4) throw new TwoDDocError(`Version de 2D-Doc non prise en charge : ${head.slice(2, 4)} (attendu : 04).`);
  const header = {
    version,
    ca: head.slice(4, 8),
    cert: head.slice(8, 12),
    emissionDate: hexDaysToDate(head.slice(12, 16)),
    signatureDate: hexDaysToDate(head.slice(16, 20)),
    docType: head.slice(20, 22),
    perimeter: head.slice(22, 24),
    country: head.slice(24, 26),
  };
  const us = raw.indexOf(US);
  if (us < 0) throw new TwoDDocError('Signature absente du 2D-Doc.');
  const signed = raw.slice(0, us);
  let tail = raw.slice(us + 1);
  const rs = tail.indexOf(RS);
  if (rs >= 0) tail = tail.slice(0, rs);
  const signature = base32Decode(ascii(tail));

  const fields = [];
  let i = HEADER_LEN_V04;
  while (i < signed.length) {
    const tag = ascii(signed.slice(i, i + 2));
    const def = FISCAL_FIELDS[tag];
    if (!def) throw new TwoDDocError(`Champ inconnu « ${tag} » à la position ${i}.`);
    const [, fixed, max] = def;
    i += 2;
    let value;
    if (fixed) {
      value = signed.slice(i, i + fixed);
      if (value.length !== fixed) throw new TwoDDocError(`Champ ${tag} tronqué.`);
      i += fixed;
    } else {
      let j = i;
      while (j < signed.length && j - i < max && signed[j] !== GS) j++;
      value = signed.slice(i, j);
      i = j < signed.length && signed[j] === GS ? j + 1 : j;
    }
    fields.push({ tag, label: def[0], value: new TextDecoder('latin1').decode(value) });
  }
  return { raw, header, fields, signed, signature, get: (t) => fields.find((f) => f.tag === t)?.value };
}

export function trustedKeys() {
  return trust.keys;
}

export function findKey(ca, cert) {
  return trust.keys.find((k) => k.ca === ca && k.cert === cert) || null;
}

export function findKeyByXY(xHex, yHex) {
  return trust.keys.find((k) => k.x === xHex && k.y === yHex) || null;
}

const hexToBytes = (hex) => Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)));

async function importKey(key) {
  const raw = new Uint8Array(65);
  raw[0] = 4;
  raw.set(hexToBytes(key.x), 1);
  raw.set(hexToBytes(key.y), 33);
  return crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}

/**
 * Check a parsed 2D-Doc: DGFiP key from the ANTS trust list, signature date
 * within the certificate's validity, valid ECDSA P-256 signature.
 * Returns { ok, key, errors[] }.
 */
export async function verify(doc) {
  const errors = [];
  const { header } = doc;
  if (!TAX_NOTICE_TYPES.includes(header.docType)) {
    errors.push(`Type de document ${header.docType} : ce n'est pas un avis d'impôt sur le revenu (types 04 ou 28).`);
  }
  if (header.perimeter !== '01') errors.push(`Périmètre ${header.perimeter} inattendu.`);
  const key = findKey(header.ca, header.cert);
  if (!key) {
    errors.push(`Le certificat ${header.ca}/${header.cert} n'est pas un certificat DGFiP de la liste de confiance ANTS.`);
    return { ok: false, key: null, errors };
  }
  if (header.signatureDate && (header.signatureDate < key.notBefore || header.signatureDate > key.notAfter)) {
    errors.push(`Date de signature (${header.signatureDate}) hors de la période de validité du certificat.`);
  }
  if (doc.signature.length !== 64) {
    errors.push(`Signature de taille inattendue (${doc.signature.length} octets).`);
  } else {
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await importKey(key), doc.signature, doc.signed);
    if (!ok) errors.push('Signature ECDSA invalide : le document a été modifié ou ne provient pas de la DGFiP.');
  }
  return { ok: errors.length === 0, key, errors };
}
