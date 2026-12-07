// Shareable proof image: the sentence and the verified claim on top, the whole
// proof in a data band at the bottom (lib/band.js). The image is drawn at its
// final size, one canvas pixel per image pixel, so the band's cells are exact.
// Tested on X (December 2026): PNGs come back pixel-identical, and the band
// also survives X's JPEG conversion.

import { encodeCompact } from './lib/compact.js';
import { encodeBand, drawBand, BAND } from './lib/band.js';
import { amountClaimShort, frDate, formatStamp } from './wording.js';

const W = BAND.width;
const PAD = 110;

const C = {
  navy: '#1f3a5f',
  blue: '#9cc3ea',
  ink: '#18212d',
  muted: '#5b6676',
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
  // A single word longer than the line: cut it.
  return lines.map((l) => {
    if (ctx.measureText(l).width <= maxWidth) return l;
    while (l.length > 1 && ctx.measureText(l + '…').width > maxWidth) l = l.slice(0, -1);
    return l + '…';
  });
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

function drawLogo(ctx, x, y) {
  ctx.fillStyle = '#ffffff';
  roundRect(ctx, x, y, 80, 80, 18);
  ctx.fill();
  ctx.strokeStyle = C.navy;
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x + 21, y + 42);
  ctx.lineTo(x + 35, y + 56);
  ctx.lineTo(x + 60, y + 25);
  ctx.stroke();
  ctx.font = `750 64px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('impot', x + 110, y + 42);
  ctx.fillStyle = C.blue;
  ctx.fillText('cible', x + 110 + ctx.measureText('impot').width, y + 42);
}

/**
 * Render the shareable image of a proof bundle.
 * siteLabel: where to verify, e.g. "impotcible.fr".
 * Returns { canvas, payloadBytes }.
 */
export async function renderCard(bundle, siteLabel) {
  const payload = encodeCompact(bundle);
  const { cells, rows } = await encodeBand(payload);
  const H = BAND.top + rows + BAND.bottom;
  const c = bundle.claims;

  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  // Header band
  ctx.fillStyle = C.navy;
  ctx.fillRect(0, 0, W, 170);
  drawLogo(ctx, 90, 45);
  ctx.font = `500 36px ${FONT}`;
  ctx.fillStyle = C.blue;
  ctx.textAlign = 'right';
  ctx.fillText('Preuve à divulgation nulle de connaissance', W - 90, 87);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  // Content between the header and the band (whose position is fixed),
  // vertically centred: statement (at most 3 lines; the full text is in the
  // proof), claim box, creation time, how to verify.
  ctx.font = `italic 600 60px ${FONT}`;
  const statementLines = wrap(ctx, `« ${c.statement} »`, W - 2 * PAD, 3);
  const lines = [
    [`✓ Avis d’impôt ${Number(c.year) + 1} sur les revenus ${c.year} · authentique (DGFiP)`, `500 40px ${FONT}`, C.good],
    [amountClaimShort(c), `700 54px ${FONT}`, C.ink],
    [`Avis signé le ${frDate(c.signatureDate)} · certificat ${c.ca}/${c.cert}`, `400 38px ${FONT}`, C.muted],
    ...(c.domain ? [[`Identifiant anonyme pour ${c.domain} : ${c.identifier.slice(0, 18)}…`, `400 38px ${FONT}`, C.muted]] : []),
  ];
  const boxH = 46 + lines.length * 60;
  const contentH = statementLines.length * 76 + 36 + boxH + 40 + 34 + 20 + 34;
  let y = Math.round(170 + (BAND.top - 20 - 170 - contentH) / 2);

  ctx.fillStyle = C.ink;
  for (const line of statementLines) {
    ctx.fillText(line, PAD, y);
    y += 76;
  }
  y += 36;
  ctx.fillStyle = C.goodBg;
  roundRect(ctx, PAD, y, W - 2 * PAD, boxH, 22);
  ctx.fill();
  ctx.fillStyle = C.good;
  ctx.fillRect(PAD, y, 14, boxH);
  lines.forEach(([text, font, color], i) => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.fillText(wrap(ctx, text, W - 2 * PAD - 100, 1)[0], PAD + 56, y + 28 + i * 60);
  });
  y += boxH + 40;

  const stamp = formatStamp(c.createdAt, c.timeZone);
  ctx.font = `400 34px ${FONT}`;
  ctx.fillStyle = C.muted;
  if (stamp) ctx.fillText(`Preuve créée le ${stamp}, selon l’horloge de son auteur.`, PAD, y);
  y += 34 + 20;
  ctx.font = `600 34px ${FONT}`;
  ctx.fillStyle = C.ink;
  ctx.fillText(wrap(ctx, `Vérifiez-la : importez cette image, en taille réelle, sur ${siteLabel}`, W - 2 * PAD, 1)[0], PAD, y);

  // Data band
  const image = ctx.getImageData(0, 0, W, H);
  drawBand(image, cells, rows);
  ctx.putImageData(image, 0, 0);

  return { canvas, payloadBytes: payload.length };
}
