import { parseStamp } from './lib/timestamp.js';

// French wording shared by the result card and the shareable image.

export const euro = (n) => new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(n) + ' €';

export const frDate = (iso) =>
  iso ? new Date(iso + 'T00:00:00Z').toLocaleDateString('fr-FR', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }) : '—';

// [subject with article, verb, agreed comparison]
const PHRASES = {
  41: ['le revenu fiscal de référence', 'est', 'supérieur ou égal'],
  '4V': ['l’impôt sur le revenu net', 'est', 'supérieur ou égal'],
  '4X': ['la retenue à la source', 'est', 'supérieure ou égale'],
  '4Z': ['les prélèvements sociaux nets', 'sont', 'supérieurs ou égaux'],
};

/** Parts of the claim sentence, e.g. ["l’impôt sur le revenu net", "est", "supérieur ou égal à 1 000 €"]. */
export function amountClaim(c) {
  const [subject, verb, cmp] = PHRASES[c.field] || [`le champ ${c.field}`, 'est', 'supérieur ou égal'];
  return { subject, verb, comparison: `${cmp} à ${euro(Number(c.threshold))}` };
}

/** Short form for the image, e.g. "Impôt sur le revenu net ≥ 1 000 €". */
export function amountClaimShort(c) {
  const { subject } = amountClaim(c);
  const s = subject.replace(/^(le |la |les |l’)/, '');
  return `${s[0].toUpperCase()}${s.slice(1)} ≥ ${euro(Number(c.threshold))}`;
}

export const SITE = 'impotcible.gwei.limo';

const INDEFINITE = {
  41: 'un revenu fiscal de référence',
  '4V': 'un impôt sur le revenu net',
  '4X': 'une retenue à la source',
  '4Z': 'des prélèvements sociaux nets',
};

export function tweetText(c) {
  const amount = INDEFINITE[c.field] || `un champ ${c.field}`;
  return `Mon avis d’impôt ${Number(c.year) + 1} indique ${amount} d’au moins ${euro(Number(c.threshold))}\n\nPreuve vérifiable avec ${SITE}`;
}

/**
 * Proof creation time, as it read on the computer that generated the proof,
 * e.g. "6 décembre 2026 à 15:42:10 (UTC+01:00, Europe/Paris)". null if absent
 * or malformed.
 */
export function formatStamp(createdAt, timeZone) {
  const p = parseStamp(createdAt);
  if (!p) return null;
  const text = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'UTC', // p.wall already holds the generator's wall time
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(p.wall);
  const offset = 'UTC' + createdAt.slice(-6);
  const zone = typeof timeZone === 'string' && timeZone !== 'UTC' && /^[A-Za-z0-9_+\-/]{1,64}$/.test(timeZone) ? `, ${timeZone}` : '';
  return `${text} (${offset}${zone})`;
}
