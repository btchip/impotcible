import { Barretenberg } from '@aztec/bb.js';
import { parse, verify, AMOUNT_FIELDS, AMOUNT_FIELD_ORDER, FISCAL_FIELDS, TwoDDocError } from './lib/twoddoc.js';
import { prove, verifyBundle, setApiFactory, getApi, fromBase64 } from './lib/proof.js';
import { decodeFile, startCamera, decodeProofImage } from './scan.js';
import { renderCard } from './card.js';
import { decodeCompact, fromChunks } from './lib/compact.js';
import { euro, frDate, amountClaim, formatStamp } from './wording.js';
import { localStamp } from './lib/timestamp.js';
import circuit from './circuit/impotcible.json';
import vkInfo from './circuit/vk.json';

const $ = (id) => document.getElementById(id);
const vk = fromBase64(vkInfo.vk);
const SRS_POINTS = 2 ** 17;

// Barretenberg with the CRS served next to the page: no third-party request.
setApiFactory(async () => {
  const api = await Barretenberg.new({ threads: navigator.hardwareConcurrency || 4, skipSrsInit: true });
  const base = new URL('crs/', document.baseURI);
  const [g1, g2] = await Promise.all(
    ['g1_compressed.dat', 'g2.dat'].map(async (f) => new Uint8Array(await (await fetch(new URL(f, base))).arrayBuffer())),
  );
  await api.srsInitSrs({ pointsBuf: g1, numPoints: g1.length / 32, g2Point: g2 });
  return api;
});

// ------------------------------------------------------------------ helpers

const parseAmount = (s) => {
  const digits = String(s).replace(/[\s  .€]/g, '');
  return /^\d{1,12}$/.test(digits) ? Number(digits) : null;
};
const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mask = (v) => (v.length <= 2 ? '•'.repeat(v.length) : v[0] + '•'.repeat(v.length - 2) + v.at(-1));

function show(el, html, kind) {
  el.hidden = false;
  el.className = 'status' + (kind ? ' ' + kind : '');
  el.innerHTML = html;
}

// ------------------------------------------------------------------ tabs

function route() {
  const hash = location.hash.slice(1);
  if (hash.startsWith('preuve=')) {
    selectTab('verifier');
    loadProofFromLink(hash.slice(7));
    return;
  }
  selectTab(['creer', 'verifier', 'comment'].includes(hash) ? hash : 'creer');
}
function selectTab(name) {
  for (const t of ['creer', 'verifier', 'comment']) $('tab-' + t).hidden = t !== name;
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
}
addEventListener('hashchange', route);

// ------------------------------------------------------------------ create

const state = { doc: null, key: null };

for (const tag of AMOUNT_FIELD_ORDER) {
  $('field').append(new Option(AMOUNT_FIELDS[tag], tag));
}

function updateFieldNote() {
  const note = $('field-note');
  const tag = $('field').value;
  if (!state.doc) {
    note.textContent = 'L’impôt net figure dans le 2D-Doc des avis depuis 2025 ; le revenu fiscal de référence, sur tous les avis.';
    return;
  }
  const value = state.doc.get(tag);
  note.innerHTML =
    value === undefined
      ? `<span class="bad">Ce montant ne figure pas dans le 2D-Doc de cet avis.</span> Montants disponibles : ${
          AMOUNT_FIELD_ORDER.filter((t) => state.doc.get(t) !== undefined).map((t) => AMOUNT_FIELDS[t].toLowerCase()).join(', ') || 'aucun'
        }.`
      : `Montant présent dans votre avis. Seuil maximal prouvable : <button type="button" class="link reveal" data-v="${escapeHtml(euro(Number(value)))}">afficher</button>`;
  note.querySelector('.reveal')?.addEventListener('click', (e) => (e.target.outerHTML = `<b>${e.target.dataset.v}</b>`));
}

function updateProveButton() {
  const threshold = parseAmount($('threshold').value);
  const tag = $('field').value;
  let reason = '';
  if (!$('statement').value.trim()) reason = 'Écrivez votre phrase (étape 1).';
  else if (threshold === null) reason = 'Indiquez un seuil en euros (étape 2).';
  else if (!state.doc) reason = 'Importez ou scannez le 2D-Doc de votre avis (étape 3).';
  else if (state.doc.get(tag) === undefined) reason = 'Ce montant ne figure pas dans votre avis : choisissez-en un autre.';
  else if (Number(state.doc.get(tag)) < threshold) reason = 'Le seuil dépasse le montant de votre avis : la preuve est impossible.';
  $('prove-btn').disabled = !!reason;
  $('prove-hint').textContent = reason || 'Le calcul prend de quelques secondes à une minute selon votre appareil.';
}
['statement', 'threshold', 'field', 'domain'].forEach((id) => $(id).addEventListener('input', () => { updateFieldNote(); updateProveButton(); }));
$('threshold').addEventListener('blur', () => {
  const n = parseAmount($('threshold').value);
  if (n !== null) $('threshold').value = new Intl.NumberFormat('fr-FR').format(n);
});

async function acceptPayload(bytes) {
  state.doc = null;
  state.key = null;
  $('doc-card').hidden = true;
  const status = $('scan-status');
  let doc;
  try {
    doc = parse(bytes);
  } catch (e) {
    show(status, escapeHtml(e instanceof TwoDDocError ? e.message : 'Code illisible.'), 'bad');
    return updateProveButton();
  }
  const v = await verify(doc);
  if (!v.ok) {
    show(status, '<b>Ce 2D-Doc n’est pas valide.</b><ul>' + v.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('') + '</ul>', 'bad');
    return updateProveButton();
  }
  state.doc = doc;
  state.key = v.key;
  show(status, '<b>Avis authentique.</b> Signature de la DGFiP vérifiée localement.', 'good');
  renderDocCard(doc, v.key);
  if (doc.get($('field').value) === undefined) {
    const first = AMOUNT_FIELD_ORDER.find((t) => doc.get(t) !== undefined);
    if (first) $('field').value = first;
  }
  updateFieldNote();
  updateProveButton();
}

function renderDocCard(doc, key) {
  const year = doc.get('45');
  const rows = doc.fields
    .map((f) => {
      const sensitive = !['43', '45', '4A'].includes(f.tag);
      const val = escapeHtml(f.value);
      return `<tr><th>${escapeHtml(FISCAL_FIELDS[f.tag][0])}</th><td>${
        sensitive ? `<span class="masked" data-v="${val}">${escapeHtml(mask(f.value))}</span>` : val
      }</td></tr>`;
    })
    .join('');
  const card = $('doc-card');
  card.hidden = false;
  card.innerHTML = `
    <div class="doc-head">
      <div><span class="tag">Avis d'impôt ${year ? Number(year) + 1 : ''}</span> sur les revenus ${escapeHtml(year ?? '?')}</div>
      <div class="meta">Signé le ${frDate(doc.header.signatureDate)} · certificat ${key.ca}/${key.cert}</div>
    </div>
    <details><summary>Contenu du code (reste sur cet appareil)</summary>
      <table>${rows}</table>
      <button type="button" class="link" id="unmask">Afficher les valeurs masquées</button>
    </details>`;
  $('unmask').addEventListener('click', (e) => {
    card.querySelectorAll('.masked').forEach((m) => (m.textContent = m.dataset.v));
    e.target.remove();
  });
}

async function handleFile(file) {
  if (!file) return;
  show($('scan-status'), `<span class="spinner"></span> Lecture de « ${escapeHtml(file.name)} »…`);
  try {
    const { docs, others } = await decodeFile(file);
    if (docs.length) return acceptPayload(docs[0]);
    show(
      $('scan-status'),
      others.length
        ? 'Un code DataMatrix a été trouvé, mais ce n’est pas un 2D-Doc (c’est sans doute le code de paiement, qui n’est pas signé). Utilisez le carré marqué « 2D-Doc ».'
        : 'Aucun 2D-Doc trouvé. Essayez le PDF original de l’avis ou une photo plus nette, prise de face, avec le code entier et une marge blanche autour.',
      'bad',
    );
  } catch (e) {
    console.error(e);
    show($('scan-status'), 'Impossible de lire ce fichier.', 'bad');
  }
  updateProveButton();
}
$('file').addEventListener('change', (e) => handleFile(e.target.files[0]));
$('tab-creer').addEventListener('dragover', (e) => e.preventDefault());
$('tab-creer').addEventListener('drop', (e) => {
  e.preventDefault();
  handleFile(e.dataTransfer.files[0]);
});

let camera = null;
$('camera-btn').addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getUserMedia) {
    return show($('scan-status'), 'La caméra n’est pas disponible dans ce navigateur (une connexion HTTPS est nécessaire).', 'bad');
  }
  $('camera').hidden = false;
  show($('scan-status'), 'Placez le 2D-Doc dans le cadre, bien à plat et éclairé.');
  try {
    camera = await startCamera($('video'), (payload) => {
      $('camera').hidden = true;
      acceptPayload(payload);
    });
  } catch {
    $('camera').hidden = true;
    show($('scan-status'), 'Accès à la caméra refusé ou impossible.', 'bad');
  }
});
$('camera-stop').addEventListener('click', () => {
  camera?.stop();
  $('camera').hidden = true;
  $('scan-status').hidden = true;
});

// ------------------------------------------------------------------ prove

const STEPS = {
  witness: [10, 'Vérification du document dans le circuit…'],
  init: [25, 'Chargement du moteur de preuve…'],
  prove: [45, 'Calcul de la preuve à divulgation nulle de connaissance…'],
};

$('prove-btn').addEventListener('click', async () => {
  const claims = {
    statement: $('statement').value.trim(),
    field: $('field').value,
    threshold: parseAmount($('threshold').value),
    domain: $('domain-box').open ? $('domain').value.trim().toLowerCase() : '',
  };
  const stamp = localStamp(); // when the proof is requested, from this computer's clock
  $('prove-btn').disabled = true;
  $('result').hidden = true;
  $('progress').hidden = false;
  const bar = $('progress').querySelector('.bar > div');
  const t0 = performance.now();
  let creep;
  try {
    const bundle = await prove({
      stamp,
      circuit,
      doc: state.doc,
      key: state.key,
      claims,
      onStep: (s) => {
        const [pct, label] = STEPS[s];
        bar.style.width = pct + '%';
        $('progress-label').textContent = label;
        clearInterval(creep);
        if (s === 'prove') creep = setInterval(() => (bar.style.width = Math.min(95, parseFloat(bar.style.width) + 1) + '%'), 400);
      },
    });
    clearInterval(creep);
    bar.style.width = '100%';
    $('progress-label').textContent = `Preuve générée en ${((performance.now() - t0) / 1000).toFixed(1)} s.`;
    renderResult(bundle);
  } catch (e) {
    clearInterval(creep);
    console.error(e);
    $('progress').hidden = true;
    show($('result'), 'La génération de la preuve a échoué : ' + escapeHtml(e.message || e), 'bad');
  }
  updateProveButton();
});

const bundleJson = (b) => JSON.stringify(b);
async function bundleToLink(bundle) {
  const stream = new Blob([bundleJson(bundle)]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const b64 = btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return new URL('#preuve=' + b64, location.href.split('#')[0]).href;
}
async function linkToBundle(b64) {
  const bytes = fromBase64(b64.replace(/-/g, '+').replace(/_/g, '/'));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

async function renderResult(bundle) {
  const link = await bundleToLink(bundle);
  const el = $('result');
  el.hidden = false;
  el.className = 'result';
  el.innerHTML = `
    <p class="status warn">Cette preuve repose sur la courbe BN254, considérée comme non sûre depuis le 6 décembre 2026 : ceux qui la vérifient ne devraient pas s'y fier. Une nouvelle version sera nécessaire.</p>
    ${claimsCard(bundle.claims, true)}
    <div class="share-image">
      <h3>Image à partager</h3>
      <p class="hint">L'image contient la phrase et toute la preuve sous forme de QR codes. Publiez-la telle quelle :
        on la vérifie en l'important dans l'onglet « Vérifier une preuve ».</p>
      <div class="card-preview"><span class="spinner"></span> Création de l'image…</div>
      <div class="actions">
        <button class="btn primary" id="dl-png" type="button" disabled>Télécharger l'image (.png)</button>
        <button class="btn secondary" id="share-png" type="button" hidden>Partager…</button>
      </div>
    </div>
    <h3>Autres formats</h3>
    <div class="actions">
      <button class="btn secondary" id="dl" type="button">Télécharger la preuve (.json)</button>
      <button class="btn secondary" id="copy-link" type="button">Copier le lien de vérification</button>
      <button class="btn ghost" id="copy-json" type="button">Copier le JSON</button>
    </div>
    <p class="hint">Le lien contient toute la preuve (${Math.round(link.length / 1024)} Ko) : n'importe qui peut la vérifier sans serveur.</p>`;
  $('dl').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 1)], { type: 'application/json' }));
    a.download = `preuve-impotcible-${bundle.claims.year}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  const copy = (id, text) =>
    $(id).addEventListener('click', async (e) => {
      await navigator.clipboard.writeText(text);
      const old = e.target.textContent;
      e.target.textContent = 'Copié ✓';
      setTimeout(() => (e.target.textContent = old), 1500);
    });
  copy('copy-link', link);
  copy('copy-json', bundleJson(bundle));
  renderShareImage(bundle);
}

function siteLabel() {
  return (location.host + location.pathname).replace(/\/(index\.html)?$/, '');
}

async function renderShareImage(bundle) {
  const preview = document.querySelector('.card-preview');
  try {
    const { canvas } = await renderCard(bundle, siteLabel());
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    const name = `preuve-impotcible-${bundle.claims.year}.png`;
    const url = URL.createObjectURL(blob);
    preview.innerHTML = `<img src="${url}" alt="Image de la preuve : ${escapeHtml(bundle.claims.statement)}" />`;
    $('dl-png').disabled = false;
    $('dl-png').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
    });
    const file = new File([blob], name, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      $('share-png').hidden = false;
      $('share-png').addEventListener('click', () => navigator.share({ files: [file], text: bundle.claims.statement }).catch(() => {}));
    }
  } catch (e) {
    console.error(e);
    preview.innerHTML = `<p class="status bad">Impossible de créer l'image : ${escapeHtml(e.message || e)}</p>`;
  }
}

function claimsCard(c, ok) {
  const stamp = formatStamp(c.createdAt, c.timeZone);
  const { subject, verb, comparison } = amountClaim(c);
  return `
    <div class="proof-card ${ok ? 'ok' : 'ko'}">
      <blockquote>${escapeHtml(c.statement || '(phrase vide)')}</blockquote>
      <p class="claim">La personne qui a produit cette preuve dispose d'un avis d'impôt authentique de la DGFiP sur les
        <b>revenus ${escapeHtml(c.year)}</b> dont <b>${escapeHtml(subject)}</b> ${verb}
        <b>${comparison}</b>.</p>
      <dl>
        <dt>Avis signé le</dt><dd>${frDate(c.signatureDate)}</dd>
        <dt>Certificat</dt><dd>DGFiP ${escapeHtml(c.ca)}/${escapeHtml(c.cert)}</dd>
        ${stamp ? `<dt>Preuve créée le</dt><dd>${escapeHtml(stamp)} <span class="unverified" title="Heure de l’ordinateur qui a produit la preuve. Elle est scellée dans la preuve et ne peut plus être modifiée, mais l’auteur a pu régler son horloge à sa guise.">horloge de l’auteur</span></dd>` : ''}
        ${c.domain ? `<dt>Domaine</dt><dd>${escapeHtml(c.domain)}</dd><dt>Identifiant anonyme</dt><dd><code class="id">${escapeHtml(c.identifier)}</code></dd>` : ''}
      </dl>
    </div>`;
}

// ------------------------------------------------------------------ verify

async function runVerification(bundle) {
  const out = $('verify-result');
  out.innerHTML = '<p class="status"><span class="spinner"></span> Vérification en cours…</p>';
  let res;
  try {
    res = await verifyBundle(bundle, { vk });
  } catch (e) {
    console.error(e);
    res = { ok: false, errors: ['Vérification impossible : ' + (e.message || e)] };
  }
  out.innerHTML = res.ok
    ? `<p class="status warn"><b>Preuve mathématiquement valide, mais non fiable.</b> Elle repose sur la courbe BN254, considérée comme non sûre : elle a pu être falsifiée.</p>${claimsCard(res.claims, true)}
       <p class="hint">Une preuve valide atteste qu'un avis d'impôt remplit la condition. Elle n'établit pas que la personne qui vous la présente est le contribuable.</p>`
    : `<p class="status bad"><b>✗ Preuve invalide.</b></p><ul class="errors">${res.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`;
}

function parseBundleText(text) {
  try {
    return JSON.parse(text);
  } catch {
    $('verify-result').innerHTML = '<p class="status bad">Le texte collé n’est pas un JSON valide.</p>';
    return null;
  }
}
$('verify-btn').addEventListener('click', () => {
  const b = parseBundleText($('verify-text').value);
  if (b) runVerification(b);
});
async function verifyFile(f) {
  if (!f) return;
  if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic)$/i.test(f.name)) return verifyImage(f);
  const text = await f.text();
  $('verify-text').value = text;
  const b = parseBundleText(text);
  if (b) runVerification(b);
}

async function verifyImage(f) {
  const out = $('verify-result');
  out.innerHTML = '<p class="status"><span class="spinner"></span> Lecture des QR codes de l’image…</p>';
  try {
    const res = await decodeProofImage(f, fromChunks);
    if (!res.bytes) {
      out.innerHTML = `<p class="status bad">${
        res.count
          ? `Seuls ${res.found} QR codes sur ${res.count} ont pu être lus. Utilisez l’image d’origine, ou une version moins réduite.`
          : 'Aucun QR code de preuve impotcible trouvé dans cette image.'
      }</p>`;
      return;
    }
    const bundle = await decodeCompact(res.bytes);
    $('verify-text').value = JSON.stringify(bundle);
    runVerification(bundle);
  } catch (e) {
    console.error(e);
    out.innerHTML = `<p class="status bad">Image illisible : ${escapeHtml(e.message || e)}</p>`;
  }
}

$('verify-file').addEventListener('change', (e) => verifyFile(e.target.files[0]));
$('tab-verifier').addEventListener('dragover', (e) => e.preventDefault());
$('tab-verifier').addEventListener('drop', (e) => {
  e.preventDefault();
  verifyFile(e.dataTransfer.files[0]);
});
async function loadProofFromLink(b64) {
  try {
    const bundle = await linkToBundle(b64);
    $('verify-text').value = JSON.stringify(bundle);
    runVerification(bundle);
  } catch {
    $('verify-result').innerHTML = '<p class="status bad">Le lien de preuve est incomplet ou abîmé.</p>';
  }
}

// ------------------------------------------------------------------ init

$('vk-info').textContent = `Circuit Noir ${circuit.noir_version.split('+')[0]} · empreinte de la clé de vérification (SHA-256) : ${vkInfo.sha256}`;
updateFieldNote();
updateProveButton();
route();
// Warm up the prover in the background once the page is idle.
(window.requestIdleCallback || setTimeout)(() => getApi().catch((e) => console.warn('Barretenberg', e)));
