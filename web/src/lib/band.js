// Data band of the shareable image: arbitrary bytes drawn as a block of
// 1-pixel cells with 4 grey levels (2 bits each) at the bottom of a 2048 px
// wide card.
//
// Measured on X (December 2026): PNG cards come back pixel-identical when X
// keeps them, and this encoding also survives X's JPEG conversion (quality
// 85, 4:2:0) without errors. Reed-Solomon (255, 223) blocks, interleaved
// across the band, absorb the remaining errors (up to 16 bytes per block).
//
// Container (before error correction): "IPB" magic, version, u32 length,
// first 8 bytes of SHA-256(payload), payload, zero padding.

import { rsEncode, rsDecode } from './rs.js';

export const BAND = {
  width: 2048, // image width
  x: 16, // left margin of the band
  cols: 2016, // cells per row
  top: 960, // first row of the band
  bottom: 16, // margin under the band
};
const LEVELS = [0, 85, 170, 255];
const N = 255;
const NSYM = 32;
const K = N - NSYM;
const BYTES_PER_ROW = BAND.cols / 4;
const MAGIC = [0x49, 0x50, 0x42]; // "IPB"
const VERSION = 1;
const HEADER = 3 + 1 + 4 + 8;

async function sha8(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 8);
}

/** Rows needed for a payload, and the number of RS blocks they hold. */
export function bandGeometry(payloadLength) {
  const minBlocks = Math.ceil((HEADER + payloadLength) / K);
  const rows = Math.ceil((minBlocks * N) / BYTES_PER_ROW);
  return { rows, blocks: Math.floor((rows * BYTES_PER_ROW) / N) };
}

/** Payload -> grey cells (Uint8Array of rows x cols values 0..255). */
export async function encodeBand(payload) {
  const { rows, blocks } = bandGeometry(payload.length);
  const data = new Uint8Array(blocks * K);
  data.set(MAGIC);
  data[3] = VERSION;
  new DataView(data.buffer).setUint32(4, payload.length);
  data.set(await sha8(payload), 8);
  data.set(payload, HEADER);
  // Interleave: byte j of block b goes to position j * blocks + b, so a
  // damaged area of the image spreads over many blocks.
  const stream = new Uint8Array(blocks * N);
  for (let b = 0; b < blocks; b++) {
    const code = rsEncode(data.subarray(b * K, (b + 1) * K), NSYM);
    for (let j = 0; j < N; j++) stream[j * blocks + b] = code[j];
  }
  const cells = new Uint8Array(rows * BAND.cols);
  for (let i = 0; i < cells.length; i++) {
    const byte = i >> 2 < stream.length ? stream[i >> 2] : 0x1b; // filler: levels 0, 1, 2, 3
    cells[i] = LEVELS[(byte >> (6 - 2 * (i & 3))) & 3];
  }
  return { cells, rows };
}

/**
 * Grey values of the band (rows x cols) -> payload. Throws with a French
 * message when the band cannot be read.
 */
export async function decodeBand(grey, rows) {
  const blocks = Math.floor((rows * BYTES_PER_ROW) / N);
  if (blocks < 1) throw new Error('aucune bande de données dans cette image');
  const stream = new Uint8Array(blocks * N);
  for (let i = 0; i < stream.length * 4; i++) {
    const level = Math.min(3, Math.max(0, Math.round(grey[i] / 85)));
    stream[i >> 2] |= level << (6 - 2 * (i & 3));
  }
  const data = new Uint8Array(blocks * K);
  const code = new Uint8Array(N);
  let corrected = 0;
  for (let b = 0; b < blocks; b++) {
    for (let j = 0; j < N; j++) code[j] = stream[j * blocks + b];
    const res = rsDecode(code, NSYM);
    if (!res) throw new Error('la bande de données est trop abîmée (image recompressée ou retouchée ?)');
    corrected += res.corrected;
    data.set(res.data, b * K);
  }
  if (data[0] !== MAGIC[0] || data[1] !== MAGIC[1] || data[2] !== MAGIC[2]) throw new Error('aucune preuve impotcible dans cette image');
  if (data[3] !== VERSION) throw new Error('version de bande inconnue');
  const length = new DataView(data.buffer).getUint32(4);
  if (HEADER + length > data.length) throw new Error('bande de données tronquée');
  const payload = data.slice(HEADER, HEADER + length);
  const expected = data.subarray(8, 16);
  const actual = await sha8(payload);
  if (actual.some((v, i) => v !== expected[i])) throw new Error('empreinte de la bande incorrecte');
  return { payload, corrected };
}

/** Extract the band's grey values from a decoded image (ImageData-like). */
export function bandFromImage({ width, height, data }) {
  if (width !== BAND.width) {
    throw new Error(
      `l’image a été redimensionnée (${width} px de large au lieu de ${BAND.width}). Utilisez l’image d’origine, en taille réelle`,
    );
  }
  const rows = height - BAND.top - BAND.bottom;
  if (rows < 1) throw new Error('aucune bande de données dans cette image');
  const grey = new Uint8Array(rows * BAND.cols);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < BAND.cols; c++) {
      const p = ((BAND.top + r) * width + BAND.x + c) * 4;
      grey[r * BAND.cols + c] = (data[p] + data[p + 1] + data[p + 2]) / 3;
    }
  }
  return { grey, rows };
}

/** Write the band into an ImageData-like buffer of the full card. */
export function drawBand(image, cells, rows) {
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < BAND.cols; c++) {
      const v = cells[r * BAND.cols + c];
      const p = ((BAND.top + r) * image.width + BAND.x + c) * 4;
      image.data[p] = image.data[p + 1] = image.data[p + 2] = v;
      image.data[p + 3] = 255;
    }
  }
}
