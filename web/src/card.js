// Shareable proof image: the sentence, the verified claim and the whole
// proof as QR codes, laid out to survive social-network resizing and JPEG
// recompression (tested down to 680 px wide, JPEG quality 50-70).

import QRCode from 'qrcode';
import { encodeCompact, toChunks } from './lib/compact.js';
import { amountClaimShort, frDate, formatStamp } from './wording.js';

const W = 1200; // logical width; drawn at 2x
const SCALE = 2;
const PAD = 56;
// 2 codes per row: still decodes after downscaling to 680 px wide (JPEG
// q70). With 3 per row the image is less tall but fails below ~1000 px.
const COLS = 2;
const GAP = 28;
const QR_BORDER = 3; // modules of quiet zone drawn inside each tile

const C = {
  navy: '#1f3a5f',
  blue: '#9cc3ea',
  ink: '#18212d',
  muted: '#5b6676',
  line: '#dde2e9',
  good: '#1f7a4d',
  goodBg: '#e8f5ee',
};
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

function wrap(ctx, text, maxWidth, maxLines) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (ctx.measureText(test).width <= maxWidth || !line) {
      line = test;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1];
    while (ctx.measureText(last + ' …').width > maxWidth && last.includes(' ')) last = last.slice(0, last.lastIndexOf(' '));
    lines[maxLines - 1] = last + ' …';
  }
  return lines;
}

function drawLogo(ctx, x, y) {
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, x, y, 44, 44, 10);
  ctx.fill();
  ctx.strokeStyle = C.navy;
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x + 12, y + 23);
  ctx.lineTo(x + 19, y + 30);
  ctx.lineTo(x + 32, y + 14);
  ctx.stroke();
  ctx.font = `750 34px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('impot', x + 60, y + 23);
  ctx.fillStyle = C.blue;
  ctx.fillText('cible', x + 60 + ctx.measureText('impot').width, y + 23);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawQr(ctx, chunk, x, y, size) {
  const qr = QRCode.create([{ data: chunk, mode: 'byte' }], { errorCorrectionLevel: 'L' });
  const n = qr.modules.size;
  const total = n + 2 * QR_BORDER;
  // Module edges snapped to device pixels: crisp, and the code fills the tile.
  const edge = (i) => Math.round(((i + QR_BORDER) * size * SCALE) / total) / SCALE;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x, y, size, size);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) ctx.fillRect(x + edge(c), y + edge(r), edge(c + 1) - edge(c), edge(r + 1) - edge(r));
    }
  }
}

/**
 * Render the shareable image of a proof bundle.
 * siteLabel: where to verify, e.g. "impotcible.fr".
 * Returns { canvas, chunks }.
 */
export async function renderCard(bundle, siteLabel) {
  const chunks = await toChunks(encodeCompact(bundle));
  const c = bundle.claims;

  // Measure the text block first to size the canvas.
  const measure = new OffscreenCanvas(10, 10).getContext('2d');
  measure.font = `italic 600 40px ${FONT}`;
  const textW = W - 2 * PAD - 24;
  const statementLines = wrap(measure, `« ${c.statement} »`, textW, 7);

  const headerH = 112;
  const statementH = statementLines.length * 54;
  const claimLines = [
    `Avis d’impôt authentique (DGFiP) · revenus ${c.year}`,
    amountClaimShort(c),
    `Avis signé le ${frDate(c.signatureDate)} · certificat ${c.ca}/${c.cert}`,
    ...(c.domain ? [`Identifiant anonyme pour ${c.domain} : ${c.identifier.slice(0, 18)}…`] : []),
  ];
  const claimH = 36 + claimLines.length * 40;
  const tile = (W - 2 * PAD - (COLS - 1) * GAP) / COLS;
  const rows = Math.ceil(chunks.length / COLS);
  const stamp = formatStamp(c.createdAt, c.timeZone);
  const gridTop = headerH + 48 + statementH + 32 + claimH + 84 + (stamp ? 46 : 0);
  const H = Math.ceil(gridTop + rows * tile + (rows - 1) * GAP + 116);

  const canvas = new OffscreenCanvas(W * SCALE, H * SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  // Header band
  ctx.fillStyle = C.navy;
  ctx.fillRect(0, 0, W, headerH);
  drawLogo(ctx, PAD, (headerH - 44) / 2);
  ctx.font = `500 22px ${FONT}`;
  ctx.fillStyle = C.blue;
  ctx.textAlign = 'right';
  ctx.fillText('Preuve à divulgation nulle de connaissance', W - PAD, headerH / 2);
  ctx.textAlign = 'left';

  // Statement
  let y = headerH + 48;
  ctx.font = `italic 600 40px ${FONT}`;
  ctx.fillStyle = C.ink;
  ctx.textBaseline = 'top';
  for (const line of statementLines) {
    ctx.fillText(line, PAD, y);
    y += 54;
  }

  // Claim box
  y += 32;
  ctx.fillStyle = C.goodBg;
  roundRect(ctx, PAD, y, W - 2 * PAD, claimH, 12);
  ctx.fill();
  ctx.fillStyle = C.good;
  ctx.fillRect(PAD, y, 8, claimH);
  let ly = y + 20;
  claimLines.forEach((line, i) => {
    ctx.font = i === 1 ? `700 30px ${FONT}` : `500 24px ${FONT}`;
    ctx.fillStyle = i === 1 ? C.ink : i === 0 ? C.good : C.muted;
    ctx.fillText((i === 0 ? '✓ ' : '') + line, PAD + 32, ly + (i === 1 ? -2 : 4));
    ly += 40;
  });
  y += claimH;

  // QR codes
  y += 40;
  ctx.font = `600 22px ${FONT}`;
  ctx.fillStyle = C.ink;
  ctx.fillText(`Vérifiez cette preuve : importez cette image sur ${siteLabel}`, PAD, y);
  ctx.font = `400 18px ${FONT}`;
  ctx.fillStyle = C.muted;
  ctx.fillText(`Les ${chunks.length} QR codes contiennent toute la preuve.`, PAD, y + 28);
  if (stamp) ctx.fillText(`Preuve créée le ${stamp}, selon l’horloge de son auteur.`, PAD, y + 54);
  chunks.forEach((chunk, i) => {
    const x = PAD + (i % COLS) * (tile + GAP);
    const ty = gridTop + Math.floor(i / COLS) * (tile + GAP);
    drawQr(ctx, chunk, x, ty, tile);
  });

  // Footer
  ctx.font = `400 18px ${FONT}`;
  ctx.fillStyle = C.muted;
  ctx.textBaseline = 'middle';
  ctx.fillText('Le contenu de l’avis d’impôt reste privé. La vérification se fait dans le navigateur, sans serveur.', PAD, H - 62);
  ctx.fillStyle = '#a3271f';
  ctx.font = `600 18px ${FONT}`;
  ctx.fillText('Avertissement : preuve fondée sur la courbe BN254, considérée comme non sûre (déc. 2026) ; non fiable.', PAD, H - 34);

  return { canvas, chunks };
}
