// Outlines of densely packed grains whose boundaries show as dark or bright lines.
// The image is split into many small regions, which are then merged across their weakest boundaries.
import { blur } from './image.js';

/** Grey values with the local mean removed and divided by the local contrast. */
export function flattenLocal(gray, w, h, sigma) {
  const mean = blur(gray, w, h, sigma), out = new Float32Array(gray.length);
  for (let i = 0; i < out.length; i++) out[i] = (gray[i] - mean[i]) ** 2;
  const variance = blur(out, w, h, sigma);
  let all = 0; for (const v of variance) all += v / variance.length;
  for (let i = 0; i < out.length; i++) out[i] = (gray[i] - mean[i]) / Math.sqrt(variance[i] + 0.1 * all + 1e-6);
  return out;
}

/** How much every pixel looks like a boundary: a dark or a bright line, at the scale sigma. */
export function boundaryCue(img, w, h, sigma, kind) {
  const g = blur(img, w, h, sigma), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const up = y ? -w : 0, down = y < h - 1 ? w : 0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x, l = x ? -1 : 0, r = x < w - 1 ? 1 : 0;
      const xx = g[i + r] - 2 * g[i] + g[i + l], yy = g[i + down] - 2 * g[i] + g[i + up];
      const xy = (g[i + down + r] - g[i + down + l] - g[i + up + r] + g[i + up + l]) / 4;
      const mid = (xx + yy) / 2, rad = Math.hypot((xx - yy) / 2, xy);
      out[i] = Math.max(0, kind === 'dark' ? mid + rad : rad - mid) * sigma * sigma;
    }
  }
  return out;
}

/** Watershed of a landscape: every pixel gets the number of the local minimum it drains to. */
export function watershed(height, w, h, levels = 512) {
  const n = w * h, top = Float32Array.from(height).sort()[Math.floor(0.995 * (n - 1))] || 1;
  const level = new Uint16Array(n); for (let i = 0; i < n; i++) level[i] = Math.min(levels - 1, Math.floor(height[i] / top * levels));
  const labels = new Int32Array(n).fill(-1), stack = new Int32Array(n);
  const each = (i, fn) => { const x = i % w; if (x) fn(i - 1); if (x < w - 1) fn(i + 1); if (i >= w) fn(i - w); if (i < n - w) fn(i + w); };
  // Plateaus without a lower neighbour are the minima.
  let count = 0; const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) if (!seen[s]) {
    let size = 1, low = true; stack[0] = s; seen[s] = 1;
    for (let k = 0; k < size; k++) each(stack[k], (j) => { if (level[j] < level[s]) low = false; else if (level[j] === level[s] && !seen[j]) { seen[j] = 1; stack[size++] = j; } });
    if (low) { for (let k = 0; k < size; k++) labels[stack[k]] = count; count++; }
  }
  const next = new Int32Array(n).fill(-1), first = new Int32Array(levels).fill(-1), last = new Int32Array(levels).fill(-1), queued = new Uint8Array(n);
  let at = 0;
  const push = (i, l) => { queued[i] = 1; next[i] = -1; if (first[l] < 0) first[l] = i; else next[last[l]] = i; last[l] = i; if (l < at) at = l; };
  const minima = Uint8Array.from(labels, (l) => (l >= 0 ? 1 : 0)); queued.set(minima);
  for (let i = 0; i < n; i++) if (minima[i]) each(i, (j) => { if (!queued[j]) { labels[j] = labels[i]; push(j, level[j]); } });
  for (at = 0; at < levels;) {
    const i = first[at];
    if (i < 0) { at++; continue; }
    first[at] = next[i];
    const from = at;
    each(i, (j) => { if (!queued[j]) { labels[j] = labels[i]; push(j, Math.max(from, level[j])); } });
  }
  return { labels, count };
}

/**
 * Merge regions across their weakest boundaries first; the strength of a boundary is the mean of the cue along it.
 * Regions smaller than minArea count as weaker. Returns all merges in order, until one region is left.
 */
export function mergeOrder(cue, labels, count, w, h, { minArea = 1 } = {}) {
  const near = Array.from({ length: count }, () => new Map()), area = new Float64Array(count);
  const add = (a, b, v) => { const e = near[a].get(b); if (e) { e.sum += v; e.length++; } else { const f = { sum: v, length: 1 }; near[a].set(b, f); near[b].set(a, f); } };
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    area[labels[i]]++;
    if (x < w - 1 && labels[i] !== labels[i + 1]) add(labels[i], labels[i + 1], Math.max(cue[i], cue[i + 1]));
    if (y < h - 1 && labels[i] !== labels[i + w]) add(labels[i], labels[i + w], Math.max(cue[i], cue[i + w]));
  }
  const heap = [], cost = (a, b, e) => e.sum / e.length * Math.min(1, Math.min(area[a], area[b]) / minArea);
  const push = (v, a, b, e) => { let i = heap.length; const x = { v, a, b, e, length: e.length }; while (i) { const p = (i - 1) >> 1; if (heap[p].v <= v) break; heap[i] = heap[p]; i = p; } heap[i] = x; };
  const pop = () => {
    const out = heap[0], x = heap.pop(), n = heap.length; let i = 0;
    if (n) { for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && heap[c + 1].v < heap[c].v) c++; if (heap[c].v >= x.v) break; heap[i] = heap[c]; i = c; } heap[i] = x; }
    return out;
  };
  near.forEach((m, a) => m.forEach((e, b) => { if (a < b) push(cost(a, b, e), a, b, e); }));
  const gone = new Uint8Array(count), merges = []; let height = 0;
  while (heap.length) {
    const { v, a, b, e, length } = pop();
    if (gone[a] || gone[b] || near[a].get(b) !== e || e.length !== length) continue;
    const now = cost(a, b, e); if (now > v * 1.0001 + 1e-9) { push(now, a, b, e); continue; }
    const [keep, drop] = near[a].size >= near[b].size ? [a, b] : [b, a];
    height = Math.max(height, v); merges.push({ keep, drop, height });
    gone[drop] = 1; area[keep] += area[drop]; near[keep].delete(drop);
    near[drop].forEach((f, c) => {
      if (c === keep) return;
      near[c].delete(drop); const g = near[keep].get(c);
      if (g) { g.sum += f.sum; g.length += f.length; push(cost(keep, c, g), keep, c, g); } else { near[keep].set(c, f); near[c].set(keep, f); push(cost(keep, c, f), keep, c, f); }
    });
  }
  return merges;
}

/** Labels that remain when all merges up to the given strength are carried out. */
export function cutAt(labels, count, merges, limit) {
  const to = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i) => { while (to[i] !== i) i = to[i] = to[to[i]]; return i; };
  for (const m of merges) { if (m.height > limit) break; to[find(m.drop)] = find(m.keep); }
  return labels.map((l) => find(l));
}

/** The value that best divides a list into two normal distributions (minimum error method of Kittler and Illingworth). */
export function divide(values, bins = 200) {
  let lo = Infinity, hi = -Infinity; for (const v of values) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!(hi > lo)) return hi;
  const hist = new Float64Array(bins); for (const v of values) hist[Math.min(bins - 1, Math.floor((v - lo) / (hi - lo) * bins))]++;
  let n = 0, sum = 0, squares = 0; hist.forEach((c, k) => { n += c; sum += c * k; squares += c * k * k; });
  let a = 0, m = 0, q = 0, best = Infinity, at = bins - 1;
  for (let k = 0; k < bins - 1; k++) {
    a += hist[k]; m += hist[k] * k; q += hist[k] * k * k; const b = n - a;
    if (a < 0.002 * n || b < 0.002 * n) continue;
    const va = Math.max(0.1, q / a - (m / a) ** 2), vb = Math.max(0.1, (squares - q) / b - ((sum - m) / b) ** 2);
    const error = (a * Math.log(va / (a / n) ** 2) + b * Math.log(vb / (b / n) ** 2)) / n;
    if (error < best) { best = error; at = k; }
  }
  return lo + (at + 1) * (hi - lo) / bins;
}

/** Area in pixels of every region, and whether the edge of the image cuts it. */
export function regionsOf(labels, w, h) {
  const regions = new Map();
  for (let i = 0; i < labels.length; i++) {
    const x = i % w; let r = regions.get(labels[i]);
    if (!r) regions.set(labels[i], r = { label: labels[i], area: 0, border: false });
    r.area++; if (!x || x === w - 1 || i < w || i >= labels.length - w) r.border = true;
  }
  return [...regions.values()];
}

/**
 * How well outlines explain a cue: its share close to the outlines minus the share of the area there. Outlines that miss
 * boundaries and outlines that run through grains both lower it.
 */
export function explained(cue, labels, w, h, reach) {
  const near = new Float32Array(w * h);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if ((x < w - 1 && labels[i] !== labels[i + 1]) || (y < h - 1 && labels[i] !== labels[i + w])) near[i] = 1;
  const R = Math.max(1, Math.round(reach)), rows = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0, last = -1e9; x < w + R; x++) { if (x < w && near[y * w + x]) last = x; if (x >= R && x - last <= 2 * R) rows[y * w + x - R] = 1; }
  let all = 0, close = 0, area = 0;
  for (let x = 0; x < w; x++) for (let y = 0, last = -1e9; y < h + R; y++) {
    if (y < h && rows[y * w + x]) last = y;
    if (y >= R) { const c = cue[(y - R) * w + x]; all += c; if (y - last <= 2 * R) { close += c; area++; } }
  }
  return all ? close / all - area / (w * h) : 0;
}

/** Outlines from one kind of boundary at one scale. */
export function outline(img, w, h, sigma, kind) {
  const cue = boundaryCue(img, w, h, sigma, kind), { labels: parts, count } = watershed(cue, w, h);
  const merges = mergeOrder(cue, parts, count, w, h, { minArea: 20 * sigma }), limit = divide(merges.map((m) => m.height));
  const labels = cutAt(parts, count, merges, limit), regions = regionsOf(labels, w, h);
  return { kind, sigma, labels, regions, score: regions.length > 2 ? explained(cue, labels, w, h, sigma) : 0, parts, count, merges, limit };
}

/**
 * Outlines of the grains in an image. The kind of boundary and the scale are those whose outlines explain the image best.
 * Another limit for cutAt(parts, count, merges, limit) gives coarser or finer outlines without a new calculation.
 */
export function findGrains(gray, w, h, { kinds = ['dark', 'bright'], scales = [1, 1.5, 2.2, 3.2, 4.8, 7] } = {}) {
  const img = flattenLocal(gray, w, h, Math.max(w, h) / 8);
  let best = null;
  for (const kind of kinds) for (const sigma of scales) { const r = outline(img, w, h, sigma, kind); if (!best || r.score > best.score) best = r; }
  return best;
}
