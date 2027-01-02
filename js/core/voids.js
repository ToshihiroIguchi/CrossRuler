// Voids and printed frames: what lies in the image but belongs to neither phase.
import { commonLevel } from './legend.js';

const LONGEST = 0.35; // a void is shorter than this share of the longer side of the image; layers are longer
const SMALLEST = 8, MOST = 0.3; // px of a void; share of the image that voids and their margins can cover
const RIM = 3; // px, the widest blurred rim of a void
const MARGIN = 2; // px around a void that are blurred or glow most

/** Connected parts of the pixels for which test(i) holds: [[pixel, ...], ...]. */
function partsOf(test, w, h) {
  const seen = new Uint8Array(w * h), out = [];
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || !test(i)) continue;
    const part = [i];
    seen[i] = 1;
    for (let k = 0; k < part.length; k++) {
      const p = part[k], x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < w * h && !seen[q] && test(q)) { seen[q] = 1; part.push(q); }
    }
    out.push(part);
  }
  return out;
}

const spanOf = (part, w) => {
  let x0 = Infinity, x1 = -1;
  for (const p of part) { x0 = Math.min(x0, p % w); x1 = Math.max(x1, p % w); }
  const y0 = Math.floor(part.reduce((a, b) => Math.min(a, b)) / w), y1 = Math.floor(part.reduce((a, b) => Math.max(a, b)) / w);
  return { x0, y0, x1, y1 };
};

/**
 * Compact places far darker than the rest: as a map with 1 for voids, or null if there are none. Dark layers are as dark
 * as that only if they are long, and then they do not count. Pixels with mask 0 are left out.
 */
export function findVoids(data, mask, w, h) {
  const some = [], step = Math.max(1, Math.floor((w * h) / 50000));
  for (let i = 0; i < w * h; i += step) if (!mask || mask[i]) some.push(data[i]);
  if (some.length < 100) return null;
  const s = Float32Array.from(some).sort(), mid = s[s.length >> 1], high = s[Math.floor(0.95 * s.length)];
  const limit = Math.min(mid - 2 * (high - mid), 0.6 * mid);
  if (limit <= 0) return null;
  const map = new Uint8Array(w * h);
  let count = 0;
  for (const part of partsOf((i) => (!mask || mask[i]) && data[i] < limit, w, h)) {
    if (part.length < SMALLEST) continue;
    const { x0, y0, x1, y1 } = spanOf(part, w);
    if (Math.max(x1 - x0, y1 - y0) + 1 > LONGEST * Math.max(w, h)) return null; // something else is as dark as the voids
    if (!isSharp(part, data, mask, w, limit + (mid - limit) / 2)) continue;
    for (const p of part) map[p] = 1;
    count += part.length;
  }
  if (!count) return null;
  addRims(map, data, mask, w, h, s, limit);
  // Dark specks all over the image are its texture.
  return widen(map, w, h).reduce((a, b) => a + b, 0) < MOST * s.length * step ? map : null;
}

/** Whether the image is brighter than `level` a few pixels to the left and right of a part. In a shaded corner it fades instead. */
function isSharp(part, data, mask, w, level) {
  const own = new Set(part), beside = [];
  for (const p of part) for (const dir of [-1, 1]) {
    if (own.has(p + dir)) continue;
    const x = (p % w) + dir * (RIM + 1), q = p + dir * (RIM + 1);
    if (x >= 0 && x < w && (!mask || mask[q]) && !own.has(q)) beside.push(data[q]);
  }
  return !beside.length || beside.filter((g) => g > level).length >= 0.5 * beside.length;
}

/**
 * Blur makes the rim of a void brighter than its middle. The void ends halfway between its own level and that of the darker
 * phase, so connected pixels up to there are added, a few pixels deep at most. `sorted` holds grey levels of the region.
 */
function addRims(map, data, mask, w, h, sorted, limit) {
  const rest = sorted.findIndex((g) => g >= limit), dark = sorted[rest + Math.floor(0.1 * (sorted.length - rest))], inner = [];
  for (let i = 0; i < w * h; i++) if (map[i]) inner.push(data[i]);
  const half = (Float32Array.from(inner).sort()[inner.length >> 1] + dark) / 2;
  for (let k = 0; k < RIM; k++) {
    const add = [];
    for (let i = 0; i < w * h; i++) {
      if (map[i] || data[i] >= half || (mask && !mask[i])) continue;
      const x = i % w;
      if ((x > 0 && map[i - 1]) || (x < w - 1 && map[i + 1]) || map[i - w] || map[i + w]) add.push(i);
    }
    for (const i of add) map[i] = 1;
  }
}

/** The map with every marked pixel widened by r px. */
export function widen(map, w, h, r = MARGIN) {
  const row = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (map[i]) row.fill(1, i - Math.min(x, r), i + Math.min(w - 1 - x, r) + 1);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (row[i]) for (let v = Math.max(0, y - r); v <= Math.min(h - 1, y + r); v++) out[v * w + x] = 1;
  return out;
}

/** Aligned data in which voids have the brightness of the same row on either side, as if the layer went on. */
export function fillVoids(data, mask, voids, w, h) {
  const out = Float32Array.from(data), wide = widen(voids, w, h);
  const mean = (row, x, dir) => { // of the first pixels beside the void
    let sum = 0, n = 0;
    for (let k = 0; k < 4 && x >= 0 && x < w && mask[row + x] && !wide[row + x]; k++, x += dir) { sum += data[row + x]; n++; }
    return n ? sum / n : NaN;
  };
  for (let y = 0; y < h; y++) for (let x = 0, row = y * w; x < w; x++) {
    if (!wide[row + x]) continue;
    let end = x;
    while (end < w && wide[row + end]) end++;
    const a = mean(row, x - 1, -1), b = mean(row, end, 1), left = a === a ? a : b, right = b === b ? b : a;
    if (left === left) for (let k = x; k < end; k++) { const f = (k - x + 1) / (end - x + 1); out[row + k] = left * (1 - f) + right * f; }
    x = end;
  }
  return out;
}

/**
 * The image without voids and frame inside the region `roi`, to estimate directions: both get the typical grey level of the
 * region. What lies around it, such as a white page, tells nothing about the brightness of voids.
 */
export function plainImage(gray, w, h, roi, frame = null) {
  const mask = new Uint8Array(w * h), x0 = Math.max(0, Math.floor(roi.x)), x1 = Math.min(w, Math.ceil(roi.x + roi.w));
  for (let y = Math.max(0, Math.floor(roi.y)); y < Math.min(h, Math.ceil(roi.y + roi.h)); y++) mask.fill(1, y * w + x0, y * w + x1);
  const inside = (x, y) => frame && x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h;
  for (let i = 0; frame && i < w * h; i++) if (inside(i % w, Math.floor(i / w))) mask[i] = 0;
  const voids = findVoids(gray, mask, w, h);
  if (!voids && !frame) return gray;
  const wide = voids && widen(voids, w, h), rest = gray.filter((_, i) => mask[i] && !wide?.[i]).sort(), middle = rest[rest.length >> 1];
  return gray.map((g, i) => (wide?.[i] || inside(i % w, Math.floor(i / w)) ? middle : g));
}

/**
 * Frame with a background of one grey level that is printed on the image around a scale bar: { x, y, w, h }, or null.
 * `bars` come from detectScaleBars. A bar across the full width is an information bar instead, see legend.js.
 */
export function findFrame(gray, w, h, bars) {
  const bar = bars.find((b) => !b.unsure);
  if (!bar) return null;
  const xm = Math.round((bar.x1 + bar.x2) / 2), from = Math.max(0, Math.round(bar.x1)), to = Math.min(w, Math.round(bar.x2) + 1);
  for (const dir of [-1, 1]) { // the background above or below the bar
    const on = gray[Math.round(bar.y1) * w + xm];
    let y = Math.round(bar.y1);
    while (y > 0 && y < h - 1 && Math.abs(gray[y * w + xm] - on) < 60) y += dir;
    y += dir;
    if (y < 1 || y > h - 2) continue;
    const strip = gray.slice(y * w + from, y * w + to), level = commonLevel(strip, strip.length, 0, 1);
    const part = partsOf((i) => Math.abs(gray[i] - level) <= 4, w, h).find((p) => p.includes(y * w + xm));
    if (!part) continue;
    const { x0, y0, x1, y1 } = spanOf(part, w), bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (x0 > bar.x1 || x1 < bar.x2 || bar.y1 < y0 || bar.y1 > y1 || bw > 0.7 * w || bh > 0.5 * h || part.length < 0.5 * bw * bh) continue;
    const edge = Math.max(3, Math.round(0.015 * w)), x = Math.max(0, x0 - edge), top = Math.max(0, y0 - edge);
    return { x, y: top, w: Math.min(w, x1 + 1 + edge) - x, h: Math.min(h, y1 + 1 + edge) - top };
  }
  return null;
}
