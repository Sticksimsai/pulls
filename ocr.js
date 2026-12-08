// Reads the collector number (e.g. 028/086) from a photo, on the server.
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');

let workerP = null;
function worker() {
  if (!workerP) {
    workerP = (async () => {
      const w = await createWorker('eng', 1, { langPath, gzip: true, cachePath: '/tmp/tess-cache' });
      await w.setParameters({ tessedit_pageseg_mode: '11', tessedit_char_whitelist: '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' });
      return w;
    })();
    workerP.catch(() => { workerP = null; });
  }
  return workerP;
}
// one image at a time through the single worker
let queue = Promise.resolve();
const run = fn => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

export function findNumber(text) {
  const raw = String(text);
  const t = raw.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/\\/g, '/');
  const m = [...t.matchAll(/(\d{1,3})\s*\/\s*(\d{2,3})/g)].map(x => ({ number: x[1], total: x[2] }))
    .filter(x => +x.total >= 20 && +x.number > 0);
  const up = raw.toUpperCase();
  const codes = [...new Set([...(up.match(/\b[A-Z]{3}(?=EN|JP|\b)/g) || []), ...(up.match(/[A-Z]{3}(?=EN)/g) || [])])];
  if (m.length) return { ...m.sort((a, b) => b.total.length - a.total.length)[0], codes };
  const promo = t.match(/\b(SVP|SWSH|SM|XY|BW|MEP)\s?(\d{2,3})\b/i);
  return promo ? { number: promo[1].toUpperCase() + promo[2], total: null, codes } : null;
}

async function prep(buf, invert) {
  const img = sharp(buf).rotate();
  const meta = await img.metadata();
  const k = Math.max(1, Math.min(3, 1400 / (meta.width || 1400)));
  const { data, info } = await img.resize(Math.round((meta.width || 1400) * k)).greyscale().raw().toBuffer({ resolveWithObject: true });
  let lo = 255, hi = 0;
  for (const g of data) { if (g < lo) lo = g; if (g > hi) hi = g; }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < data.length; i++) {
    let g = (data[i] - lo) / span * 255;
    g = g > 135 ? 255 : g < 90 ? 0 : g;
    data[i] = invert ? 255 - g : g;
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 1 } }).png().toBuffer();
}

// whole: a photo of the full card, so read only its bottom strip
export async function readNumber(buf, { whole = false } = {}) {
  let srcs = [buf];
  if (whole) {
    const { width, height } = await sharp(buf).rotate().metadata();
    const h = Math.round(height * 0.14), top = height - h;
    const cut = (left, w) => sharp(buf).rotate().extract({ left, top, width: w, height: h }).jpeg({ quality: 95 }).toBuffer();
    // modern cards print the number bottom-left, older ones bottom-right
    srcs = [await cut(0, Math.round(width * 0.55)), await cut(Math.round(width * 0.45), width - Math.round(width * 0.45))];
  }
  const w = await worker();
  return run(async () => {
    for (const src of srcs) for (const inv of [false, true]) {
      const { data } = await w.recognize(await prep(src, inv));
      const f = findNumber(data.text);
      if (f) return { ...f, text: data.text.slice(0, 200) };
    }
    return null;
  });
}
export const warmOcr = () => worker().catch(() => {});
