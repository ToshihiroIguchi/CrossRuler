// Outlines of densely packed grains. A trained network (network.js) marks the boundaries; the image is then split into many
// small regions, which are merged across their weakest boundaries.
import { blur } from './image.js';
import { networkTiles, resample } from './network.js';
import { job } from './steps.js';

/** Grey values with the local mean removed and divided by the local contrast. */
export function flattenLocal(gray, w, h, sigma) {
  const mean = blur(gray, w, h, sigma), out = new Float32Array(gray.length);
  for (let i = 0; i < out.length; i++) out[i] = (gray[i] - mean[i]) ** 2;
  const variance = blur(out, w, h, sigma);
  let all = 0; for (const v of variance) all += v / variance.length;
  for (let i = 0; i < out.length; i++) out[i] = (gray[i] - mean[i]) / Math.sqrt(variance[i] + 0.1 * all + 1e-6);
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

/**
 * Join regions without an interior to their neighbours, across their weakest boundary: where the cue nowhere falls to `clear`,
 * a region is a sliver inside a broad boundary and not a grain. Small grains do have an interior, so size does not matter here.
 * `clear` is higher where the network is unsure in most of the area, so that grains stay apart there.
 * Slivers at the edge join only regions that reach the edge, because a whole grain would count as cut with them.
 * Regions that are mostly pore or lettering, pixels for which `other` is not 0, never join another one; slivers may join them.
 */
export function joinSlivers(cue, labels, w, h, other = () => 0) {
  const n = w * h, count = labels.reduce((a, b) => Math.max(a, b), -1) + 1;
  let out = labels, clear = 0;
  for (;;) {
    const low = new Float32Array(count).fill(Infinity), edge = new Uint8Array(count), area = new Float64Array(count), hidden = new Float64Array(count), near = new Map();
    for (let i = 0; i < n; i++) { const r = out[i], x = i % w; area[r]++; if (other(i)) hidden[r]++; low[r] = Math.min(low[r], cue[i]); if (!x || x === w - 1 || i < w || i >= n - w) edge[r] = 1; }
    const apart = hidden.map((v, r) => +(v > 0.5 * area[r]));
    if (!clear) {
      const order = [...low.keys()].filter((r) => area[r] && !apart[r]).sort((a, b) => low[a] - low[b]), half = order.reduce((s, r) => s + area[r], 0) / 2;
      let sum = 0; const middle = order.find((r) => (sum += area[r]) >= half);
      clear = Math.min(0.25, Math.max(0.05, 2 * (low[middle] ?? 0)));
    }
    const add = (a, b, v) => { if (low[a] <= clear || apart[a] || (edge[a] && !edge[b])) return; if (!near.has(a)) near.set(a, new Map()); const e = near.get(a).get(b); if (e) { e.sum += v; e.length++; } else near.get(a).set(b, { sum: v, length: 1 }); };
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) for (const j of [x < w - 1 ? i + 1 : i, y < h - 1 ? i + w : i]) if (out[i] !== out[j]) {
      const v = Math.max(cue[i], cue[j]); add(out[i], out[j], v); add(out[j], out[i], v);
    }
    if (!near.size) return out;
    const to = Int32Array.from({ length: count }, (_, i) => i), find = (i) => { while (to[i] !== i) i = to[i] = to[to[i]]; return i; };
    near.forEach((m, a) => {
      let best = -1, least = Infinity;
      m.forEach((e, b) => { const v = e.sum / e.length; if (v < least) { least = v; best = b; } });
      to[find(a)] = find(best);
    });
    out = out.map(find); // slivers that joined each other may still have no interior
  }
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

/** What a region is. Only grains are counted; separate particles count as grains. Excluded areas are drawn by hand. */
export const GRAIN = 0, PORE = 1, LETTERING = 2, BACKGROUND = 3, EXCLUDED = 4;

/** Pixels in which the network is sure of a pore or of lettering. */
const otherAt = (planes, n, i) => (planes[n + i] > 0.5 ? PORE : planes[2 * n + i] > 0.5 ? LETTERING : GRAIN);

/**
 * Large dark lettering looks like pores close by, and like lettering only from further away. Pores that are mostly lettering
 * in the planes of one smaller size of the image become lettering; `planes` are changed. Specks are left as they are.
 */
export function pickLettering(planes, smaller, w, h, { share = 0.8, least = 30 } = {}) {
  const n = w * h, seen = new Uint8Array(n), stack = new Int32Array(n), pore = Uint8Array.from({ length: n }, (_, i) => +(planes[n + i] > 0.5));
  for (let s = 0; s < n; s++) {
    if (!pore[s] || seen[s]) continue;
    let size = 1; stack[0] = s; seen[s] = 1;
    for (let k = 0; k < size; k++) {
      const i = stack[k], x = i % w;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w < n ? i + w : -1]) if (j >= 0 && pore[j] && !seen[j]) { seen[j] = 1; stack[size++] = j; }
    }
    if (size < least || !smaller.some((p) => { let c = 0; for (let k = 0; k < size; k++) { const v = p[2 * n + stack[k]]; if (v > 0.5 && v > p[n + stack[k]]) c++; } return c >= share * size; })) continue;
    for (let k = 0; k < size; k++) { const i = stack[k]; planes[2 * n + i] = Math.max(planes[2 * n + i], planes[n + i]); planes[n + i] = 0; }
  }
}

/** Split and merge at the given planes: probabilities of boundary, pore and lettering. A limit on the strength of the boundaries that are given up. */
export function outlineJob(_net, { planes, w, h, limit }) {
  const n = w * h, cue = new Float32Array(n);
  // A pore is a wall: the grains around it share it out, which keeps them apart.
  for (let i = 0; i < n; i++) cue[i] = planes[n + i] > 0.5 ? Math.max(planes[i], planes[n + i]) : planes[i];
  const { labels: parts, count } = watershed(cue, w, h), merges = mergeOrder(cue, parts, count, w, h, { minArea: 20 });
  const split = cutAt(parts, count, merges, limit), labels = joinSlivers(cue, split, w, h, (i) => otherAt(planes, n, i));
  // How sure the network is of the boundaries that were drawn.
  let sum = 0, length = 0;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) for (const j of [x < w - 1 ? i + 1 : i, y < h - 1 ? i + w : i]) if (labels[i] !== labels[j]) { sum += Math.max(cue[i], cue[j]); length++; }
  return { ...setApart(labels, planes, w, h), score: explained(cue, split, w, h, 1), clarity: length ? sum / length : 0 };
}

/**
 * Lay pores and lettering over the outlines. Those inside one grain stay part of it; others become regions of their own.
 * Regions are numbered from 0; kind says what each of them is.
 */
export function setApart(labels, planes, w, h) {
  const n = w * h, count = labels.reduce((a, b) => Math.max(a, b), -1) + 1, area = new Float64Array(count), hidden = new Float64Array(count);
  const out = Int32Array.from(labels), kind = new Array(count).fill(GRAIN), seen = new Uint8Array(n), stack = new Int32Array(n);
  for (let i = 0; i < n; i++) { area[labels[i]]++; if (otherAt(planes, n, i)) hidden[labels[i]]++; }
  for (let s = 0; s < n; s++) {
    const what = otherAt(planes, n, s);
    if (!what || seen[s]) continue;
    const near = new Map(); let size = 1, touching = 0; stack[0] = s; seen[s] = 1;
    for (let k = 0; k < size; k++) {
      const i = stack[k], x = i % w;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w < n ? i + w : -1]) {
        if (j < 0) continue;
        if (otherAt(planes, n, j) === what) { if (!seen[j]) { seen[j] = 1; stack[size++] = j; } } else if (hidden[labels[j]] < 0.5 * area[labels[j]]) { near.set(labels[j], (near.get(labels[j]) ?? 0) + 1); touching++; }
      }
    }
    const [host, contact] = [...near].reduce((a, b) => (b[1] > a[1] ? b : a), [-1, 0]);
    let to = -1;
    if (host >= 0 && contact >= 0.9 * touching && area[host] > 2 * size) to = host;
    else if (size >= 12) { to = kind.length; kind.push(what); }
    if (to >= 0) for (let k = 0; k < size; k++) out[stack[k]] = to;
  }
  for (let r = 0; r < count; r++) if (hidden[r] > 0.5 * area[r]) kind[r] = PORE; // slivers between such pixels
  const number = new Map(), kinds = [];
  for (let i = 0; i < n; i++) { let to = number.get(out[i]); if (to === undefined) { number.set(out[i], to = kinds.length); kinds.push(kind[out[i]]); } out[i] = to; }
  return { labels: out, kind: kinds };
}

/** Sizes at which the network looks at an image: grains should be some 10 to 100 pixels wide in one of them. */
export function sizesFor(w, h, most = 2.4e6) {
  const long = Math.max(w, h), out = [];
  for (let s = Math.min(1.5, Math.sqrt(most / (w * h))); !out.length || s * long >= 250; s /= 1.5) out.push([Math.max(16, Math.round(w * s)), Math.max(16, Math.round(h * s))]);
  return out;
}

/**
 * Outlines of the grains in an image, from the size of the image whose outlines explain its boundaries best.
 * Returns `labels`, the number of the region at every pixel of an image of w x h pixels, and `kind`, what each region is.
 */
export function* findGrainsSteps(net, gray, width, height, { limit = 0.5, longest = 1600 } = {}, onProgress = () => {}) {
  const f = Math.min(1, longest / Math.max(width, height)), w = Math.max(1, Math.round(width * f)), h = Math.max(1, Math.round(height * f));
  const img = resample(gray, width, height, w, h);
  // The smallest size comes first, because the larger ones need its lettering.
  const runs = sizesFor(w, h).reverse().map(([W, H]) => ({ W, H, ...networkTiles(net, flattenLocal(resample(img, w, h, W, H), W, H, Math.max(W, H) / 8), W, H) }));
  const all = runs.reduce((s, r) => s + r.jobs.length, 0); let done = 0, best = null;
  yield runs.flatMap((r) => r.jobs);
  const outlines = [];
  for (const { W, H, jobs, join } of runs) {
    const tiles = [];
    for (const j of jobs) { tiles.push(yield j); onProgress(0.9 * ++done / all); }
    const small = join(tiles), planes = new Float32Array(3 * w * h);
    for (let p = 0; p < 3; p++) planes.set(resample(small.subarray(p * W * H, (p + 1) * W * H), W, H, w, h, true), p * w * h);
    pickLettering(planes, outlines.map((o) => o.args.planes), w, h);
    const next = job('outline', outlineJob, net, { planes, w, h, limit });
    outlines.push(next); yield [next];
  }
  for (const o of outlines) { const r = yield o; if (!best || r.score > best.score) best = r; onProgress(0.9 + 0.1 * (outlines.indexOf(o) + 1) / outlines.length); }
  return { ...best, w, h };
}
