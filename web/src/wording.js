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
