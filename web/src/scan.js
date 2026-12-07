// DataMatrix acquisition (image files, PDF tax notices, the camera) with
// zxing-cpp compiled to WebAssembly, and reading of shared proof images.
// Everything is decoded locally.

import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import zxingWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { bandFromImage, decodeBand } from './lib/band.js';

prepareZXingModule({
  overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? zxingWasmUrl : prefix + path) },
});

const BASE_OPTIONS = { formats: ['DataMatrix'], tryHarder: true, tryRotate: true, tryInvert: true, maxNumberOfSymbols: 8 };
const is2DDoc = (bytes) => bytes.length > 2 && bytes[0] === 0x44 && bytes[1] === 0x43; // "DC"

function canvasFrom(source, scale, smoothing) {
  const w = Math.round((source.naturalWidth || source.videoWidth || source.width) * scale);
  const h = Math.round((source.naturalHeight || source.videoHeight || source.height) * scale);
  const pad = Math.max(8, Math.round(0.05 * Math.max(w, h))); // quiet zone for tight crops
  const canvas = new OffscreenCanvas(w + 2 * pad, h + 2 * pad);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = smoothing !== 'none';
  if (smoothing !== 'none') ctx.imageSmoothingQuality = smoothing;
  ctx.drawImage(source, pad, pad, w, h);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Look for DataMatrix symbols in a drawable source. Small or screenshot-cropped
 * codes often need upscaling, so try a few scales and binarizers.
 * Returns { docs: Uint8Array[] (2D-Doc payloads), others: Uint8Array[] }.
 */
export async function decodeSource(source, { quick = false } = {}) {
  const size = Math.max(source.naturalWidth || source.videoWidth || source.width, 1);
  const scales = quick ? [1] : [1, 2, 3, 4, 6, 8].filter((s) => size * s <= 2400);
  const binarizers = quick ? ['LocalAverage'] : ['LocalAverage', 'FixedThreshold', 'GlobalHistogram'];
  const others = [];
  for (const scale of scales.length ? scales : [1]) {
    for (const smoothing of quick ? ['high'] : ['high', 'low', 'none']) {
      const img = canvasFrom(source, scale, smoothing);
      for (const binarizer of binarizers) {
        const results = await readBarcodes(img, { ...BASE_OPTIONS, binarizer, tryDenoise: !quick });
        const valid = results.filter((r) => r.isValid).map((r) => r.bytes);
        const docs = valid.filter(is2DDoc);
        if (docs.length) return { docs, others };
        others.push(...valid);
      }
    }
  }
  return { docs: [], others };
}

async function decodeImageFile(file) {
  const bitmap = await createImageBitmap(file);
  try {
    return await decodeSource(bitmap);
  } finally {
    bitmap.close();
  }
}

// Tax notice PDFs do not embed the 2D-Doc as an image: it is typeset with the
// "CodeDatamatrix" font, one text line per pair of module rows, each glyph
// A..P drawing a 2x2 block of modules (value = letter - 'A'; bit 0 top-left,
// bit 1 top-right, bit 2 bottom-left, bit 3 bottom-right). Rasterising those
// glyphs leaves 1-pixel seams between lines at many zoom levels, which breaks
// decoding. Rebuilding the module matrix from the text is exact.
const GLYPH_ROW = /^[A-P]{8,}$/;

function matrixFromTextLines(lines) {
  const rows = lines.length * 2;
  const cols = lines[0].length * 2;
  const quiet = 4;
  const px = 6;
  const canvas = new OffscreenCanvas((cols + 2 * quiet) * px, (rows + 2 * quiet) * px);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  lines.forEach((line, r) => {
    [...line].forEach((ch, c) => {
      const v = ch.charCodeAt(0) - 65;
      for (let bit = 0; bit < 4; bit++) {
        if (v & (1 << bit)) {
          const x = 2 * c + (bit & 1);
          const y = 2 * r + (bit >> 1);
          ctx.fillRect((x + quiet) * px, (y + quiet) * px, px, px);
        }
      }
    });
  });
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Find DataMatrix symbols typeset with a barcode font and rebuild them. */
async function decodePdfTextSymbols(page) {
  const { items } = await page.getTextContent();
  // Group candidate lines by x position and string length: one group per symbol.
  const groups = new Map();
  for (const it of items) {
    const s = it.str.trim();
    if (!GLYPH_ROW.test(s)) continue;
    const key = `${Math.round(it.transform[4])}:${s.length}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ y: it.transform[5], s });
  }
  const docs = [];
  const others = [];
  for (const lines of groups.values()) {
    if (lines.length < 5) continue;
    lines.sort((a, b) => b.y - a.y); // PDF y grows upwards: top line first
    const results = await readBarcodes(matrixFromTextLines(lines.map((l) => l.s)), { formats: ['DataMatrix'], isPure: true });
    for (const r of results.filter((x) => x.isValid)) (is2DDoc(r.bytes) ? docs : others).push(r.bytes);
  }
  return { docs, others };
}

async function decodePdf(file) {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  const pdf = await task.promise;
  const others = [];
  try {
    // The 2D-Doc is on the first page of the notice; still look at the next ones.
    for (let p = 1; p <= Math.min(pdf.numPages, 4); p++) {
      const page = await pdf.getPage(p);
      const fromText = await decodePdfTextSymbols(page);
      if (fromText.docs.length) return fromText;
      others.push(...fromText.others);
    }
    // Fallback for scanned or image-based PDFs. Several zoom levels, because
    // font-drawn codes only rasterise cleanly at some of them.
    for (let p = 1; p <= Math.min(pdf.numPages, 4); p++) {
      const page = await pdf.getPage(p);
      for (const scale of [4, 5, 3.5, 6, 3]) {
        const viewport = page.getViewport({ scale });
        const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        await page.render({ canvas, viewport }).promise;
        const res = await decodeSource(canvas);
        if (res.docs.length) return res;
        others.push(...res.others);
      }
    }
  } finally {
    await task.destroy();
  }
  return { docs: [], others };
}

/** Decode an image or PDF file chosen by the user. */
export function decodeFile(file) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  return isPdf ? decodePdf(file) : decodeImageFile(file);
}

/**
 * Scan with the camera until a 2D-Doc is found. Returns a controller
 * { stop() } and calls onFound(payload) once.
 */
export async function startCamera(video, onFound, onError) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
  let running = true;
  const stop = () => {
    running = false;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  (async function loop() {
    while (running) {
      try {
        if (video.readyState >= 2) {
          const { docs } = await decodeSource(video, { quick: true });
          if (docs.length && running) {
            stop();
            onFound(docs[0]);
            return;
          }
        }
      } catch (e) {
        onError?.(e);
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  })();
  return { stop };
}

/**
 * Read the proof carried by a shared image's data band (lib/band.js).
 * Returns the compact proof bytes; throws with a French message otherwise.
 */
export async function decodeProofImage(file) {
  // No colour conversion: the band's grey levels must come back as drawn.
  const bitmap = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    try {
      const { grey, rows } = bandFromImage(image);
      return (await decodeBand(grey, rows)).payload;
    } catch (e) {
      if (await hasOldProofQrCodes(image)) {
        throw new Error('cette image provient d’une ancienne version d’impotcible (QR codes, courbe BN254 considérée comme non sûre) ; la preuve doit être régénérée');
      }
      throw e;
    }
  } finally {
    bitmap.close();
  }
}

/** Images of the previous version carried the proof in QR codes ("IP" chunks). */
async function hasOldProofQrCodes(image) {
  const results = await readBarcodes(image, { formats: ['QRCode'], tryHarder: false, maxNumberOfSymbols: 8 });
  return results.some((r) => r.isValid && r.bytes.length > 9 && r.bytes[0] === 0x49 && r.bytes[1] === 0x50);
}
