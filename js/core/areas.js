// Areas of differently coloured parts of an image. What is painted by hand is certain, and teaches a classifier that colours the rest.
import { makeBlur } from './image.js';
import { removeTrend } from './segment.js';
import { predictClasses, trainClasses } from './forest.js';
import { job } from './steps.js';

export const NONE = 0, MAX_CLASSES = 8, EXCLUDED = 9; // classes are numbered from 1 to MAX_CLASSES
const TILE = 512, AHEAD = 12, SAMPLES = 2000; // px along a tile, tiles prepared at a time, painted pixels used of each class
const CLOSE = 0.2; // lead of the most probable class over the next one, below which a pixel counts as unsure

// ---------- painting ----------
/** Call fn with the index of every pixel within r of the line from a to b. */
export function brushPixels([xa, ya], [xb, yb], r, w, h, fn) {
  const x0 = Math.max(0, Math.ceil(Math.min(xa, xb) - r)), x1 = Math.min(w - 1, Math.floor(Math.max(xa, xb) + r));
  const y0 = Math.max(0, Math.ceil(Math.min(ya, yb) - r)), y1 = Math.min(h - 1, Math.floor(Math.max(ya, yb) + r));
  const dx = xb - xa, dy = yb - ya, l2 = dx * dx + dy * dy || 1;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const t = Math.min(1, Math.max(0, ((x - xa) * dx + (y - ya) * dy) / l2));
    if ((x - xa - t * dx) ** 2 + (y - ya - t * dy) ** 2 <= r * r) fn(y * w + x);
  }
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Call fn with the index of every pixel whose centre lies inside a closed outline. */
export function outlinePixels(points, w, h, fn) {
  let top = Infinity, bottom = -Infinity;
  for (const [, y] of points) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
  for (let y = Math.max(0, Math.ceil(top)); y <= Math.min(h - 1, bottom); y++) {
    const cuts = [];
    points.forEach(([xa, ya], i) => { const [xb, yb] = points[(i + 1) % points.length]; if ((ya <= y) !== (yb <= y)) cuts.push(xa + ((y - ya) * (xb - xa)) / (yb - ya)); });
    cuts.sort((a, b) => a - b);
    for (let k = 0; k + 1 < cuts.length; k += 2) for (let x = Math.max(0, Math.ceil(cuts[k])); x < Math.min(w, cuts[k + 1]); x++) fn(y * w + x);
  }
}

// ---------- colouring the rest ----------
/** Brightness, or the three colours, at three sizes, and how much the brightness varies nearby. No direction is preferred. */
function features(planes, w, h, s) {
  const [fine, middle, coarse] = [s / 2, s, 2 * s].map((sigma) => makeBlur(null, w, h, sigma));
  const out = planes.flatMap((p) => [fine(p), middle(p), coarse(p)]), square = new Float32Array(w * h);
  planes.forEach((p, k) => { const mean = out[3 * k + 1]; for (let i = 0; i < square.length; i++) square[i] += (p[i] - mean[i]) ** 2; });
  return [...out, middle(square).map(Math.sqrt)];
}

/** Features of single pixels of a tile. */
export function areaSamplesJob({ smoothing }, { planes, w, h, at }) {
  return features(planes, w, h, smoothing).map((f) => Float32Array.from(at, (i) => f[i]));
}

/** Class of every pixel of a tile, numbered from 0, without the margin around it. Where `skip` is set, pixels do not count as unsure. */
export function areaTileJob({ smoothing, forest, count }, { planes, w, h, inner, skip }) {
  const soft = makeBlur(null, w, h, smoothing / 2), share = predictClasses(forest, features(planes, w, h, smoothing), w * h, count).map((p) => soft(p));
  const out = new Uint8Array(inner.w * inner.h); let unsure = 0;
  for (let y = 0, k = 0; y < inner.h; y++) for (let x = 0; x < inner.w; x++, k++) {
    const i = (y + inner.y) * w + x + inner.x; let best = -1, next = -1;
    for (let c = 0; c < count; c++) { const v = share[c][i]; if (v > best) { next = best; best = v; out[k] = c; } else if (v > next) next = v; }
    if (best - next < CLOSE && !skip[k]) unsure++;
  }
  return { labels: out, unsure };
}

function cutTile(planes, w, h, x, y, margin) {
  const x0 = Math.max(0, x - margin), y0 = Math.max(0, y - margin), inner = { x: x - x0, y: y - y0, w: Math.min(TILE, w - x), h: Math.min(TILE, h - y) };
  const tw = Math.min(w, x + TILE + margin) - x0, th = Math.min(h, y + TILE + margin) - y0;
  return { x0, y0, inner, w: tw, h: th, planes: planes.map((p) => { const t = new Float32Array(tw * th); for (let v = 0; v < th; v++) t.set(p.subarray((y0 + v) * w + x0, (y0 + v) * w + x0 + tw), v * tw); return t; }) };
}

/** Run a job on every tile, preparing only a few at a time. */
function* overTiles(tiles, make, done) {
  for (let k = 0; k < tiles.length; k += AHEAD) {
    const jobs = tiles.slice(k, k + AHEAD).map(make);
    yield jobs;
    for (let j = 0; j < jobs.length; j++) done(yield jobs[j], tiles[k + j], k + j);
  }
}

/**
 * Colour a region like its painted pixels.
 * @param planes the brightness, or red, green and blue, of the region
 * @param paint class of every painted pixel, NONE or EXCLUDED
 * @param smoothing size in px over which pixels are looked at together
 * @returns labels, NONE only where pixels are excluded, and unsure, the share of the pixels not excluded for which two classes are about equally probable
 */
export function* colourAreasSteps({ planes, w, h, paint, smoothing = 1, flatten = false }, onProgress = null) {
  const painted = Array.from({ length: MAX_CLASSES + 1 }, () => 0);
  for (const v of paint) if (v && v !== EXCLUDED) painted[v]++;
  const classes = painted.flatMap((n, v) => (n ? [v] : []));
  if (classes.length < 2) throw new Error('Paint a few strokes with at least two colours inside the region first.');
  if (flatten) { const mask = Uint8Array.from(paint, (v) => (v === EXCLUDED ? 0 : 1)); planes = planes.map((p) => removeTrend(p, mask, w, h)); }
  const margin = Math.ceil(8 * smoothing) + 8, tiles = [], number = new Map(classes.map((v, c) => [v, c]));
  const across = Math.ceil(w / TILE);
  for (let y = 0; y < h; y += TILE) for (let x = 0; x < w; x += TILE) tiles.push({ x, y, at: [], y0: [] });
  // Painted pixels spread evenly over all of each class.
  const seen = new Float64Array(MAX_CLASSES + 1);
  paint.forEach((v, i) => {
    if (!v || v === EXCLUDED) return;
    const step = Math.max(1, painted[v] / SAMPLES), k = seen[v]++;
    if (Math.floor(k / step) === Math.floor((k - 1) / step)) return;
    const x = i % w, y = (i / w) | 0, t = tiles[Math.floor(y / TILE) * across + Math.floor(x / TILE)];
    t.at.push([x, y]); t.y0.push(number.get(v));
  });
  const parts = [], y = [];
  const look = { smoothing };
  yield* overTiles(tiles.filter((t) => t.at.length), (t) => {
    const cut = cutTile(planes, w, h, t.x, t.y, margin);
    return job('areaSamples', areaSamplesJob, look, { planes: cut.planes, w: cut.w, h: cut.h, at: Int32Array.from(t.at, ([px, py]) => (py - cut.y0) * cut.w + px - cut.x0) });
  }, (r, t) => { parts.push(r); y.push(...t.y0); });
  const X = parts[0].map((_, f) => { const out = new Float32Array(y.length); let at = 0; for (const p of parts) { out.set(p[f], at); at += p[f].length; } return out; });
  const shared = { smoothing, forest: trainClasses(X, Uint8Array.from(y), classes.length), count: classes.length };
  onProgress?.(0.2);
  const labels = new Uint8Array(w * h); let unsure = 0;
  yield* overTiles(tiles, (t) => { const { planes: p, w: tw, h: th, inner } = cutTile(planes, w, h, t.x, t.y, margin); return job('areaTile', areaTileJob, shared, { planes: p, w: tw, h: th, inner, skip: Uint8Array.from({ length: inner.w * inner.h }, (_, i) => (paint[(t.y + ((i / inner.w) | 0)) * w + t.x + (i % inner.w)] === EXCLUDED ? 1 : 0)) }); }, (r, t, k) => {
    const tw = Math.min(TILE, w - t.x);
    r.labels.forEach((c, i) => { const j = (t.y + ((i / tw) | 0)) * w + t.x + (i % tw); if (paint[j] !== EXCLUDED) labels[j] = classes[c]; });
    unsure += r.unsure; onProgress?.(0.2 + (0.8 * (k + 1)) / tiles.length);
  });
  return { labels, unsure: unsure / paint.reduce((n, v) => n + (v !== EXCLUDED), 0) };
}

// ---------- result ----------
/** Connected parts of equal class; pixels that only touch at a corner are not connected. With `open`, those beside NONE are cut as well. */
export function patchesOf(map, w, h, open = false) {
  const ids = new Int32Array(w * h).fill(-1), stack = new Int32Array(w * h), patches = [];
  for (let s = 0; s < ids.length; s++) {
    if (ids[s] >= 0) continue;
    const id = patches.length, value = map[s], p = { id, value, area: 0, x: 0, y: 0, cut: false };
    let size = 1; stack[0] = s; ids[s] = id;
    while (size) {
      const i = stack[--size], x = i % w, y = (i / w) | 0;
      p.area++; p.x += x; p.y += y;
      if (!x || !y || x === w - 1 || y === h - 1) p.cut = true;
      for (const j of [x ? i - 1 : i, x < w - 1 ? i + 1 : i, y ? i - w : i, y < h - 1 ? i + w : i]) {
        if (ids[j] < 0 && map[j] === value) { ids[j] = id; stack[size++] = j; } else if (map[j] === EXCLUDED || (open && map[j] === NONE)) p.cut = true;
      }
    }
    p.x /= p.area; p.y /= p.area; patches.push(p);
  }
  return { ids, patches };
}

/**
 * The colours of a region: what is painted counts, everything else is as coloured automatically. Parts of the latter
 * smaller than `least` px go to the neighbour with which they share the longest border, the smallest first.
 */
export function composeAreas(paint, auto, w, h, least = 0) {
  const map = Uint8Array.from(paint, (v, i) => v || (auto ? auto[i] : NONE));
  if (!auto || least < 2) return map;
  const { ids, patches } = patchesOf(map, w, h), fixed = new Uint8Array(patches.length), near = patches.map(() => null), into = patches.map((p) => p.id);
  paint.forEach((v, i) => { if (v) fixed[ids[i]] = 1; });
  const small = patches.filter((p) => p.area < least && !fixed[p.id] && p.value !== NONE).sort((a, b) => a.area - b.area || a.id - b.id);
  if (!small.length) return map;
  for (const p of small) near[p.id] = new Map();
  const touch = (a, b) => { if (a !== b) { near[a]?.set(b, (near[a].get(b) ?? 0) + 1); near[b]?.set(a, (near[b].get(a) ?? 0) + 1); } };
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) { if (x < w - 1) touch(ids[i], ids[i + 1]); if (y < h - 1) touch(ids[i], ids[i + w]); }
  const root = (k) => { while (into[k] !== k) k = into[k] = into[into[k]]; return k; };
  const area = patches.map((p) => p.area), value = patches.map((p) => p.value);
  for (const p of small) {
    const a = root(p.id);
    if (a !== p.id || area[a] >= least) continue; // has become part of something else, or has grown enough
    const border = new Map(); let to = -1;
    for (const [k, n] of near[a]) { const b = root(k); if (b !== a && value[b] !== EXCLUDED && value[b] !== NONE) border.set(b, (border.get(b) ?? 0) + n); }
    for (const [b, n] of border) if (to < 0 || n > border.get(to) || (n === border.get(to) && b < to)) to = b;
    if (to < 0) continue;
    into[a] = to; area[to] += area[a];
    if (near[to]) for (const [k, n] of near[a]) near[to].set(k, (near[to].get(k) ?? 0) + n);
  }
  for (let i = 0; i < map.length; i++) map[i] = value[root(ids[i])];
  return map;
}

/**
 * Areas in pixels. `total` leaves out what is excluded, `none` is the part without a colour. Every class has its `area`,
 * and its `patches` with area, centre and whether they are cut by the edge or by something excluded, so that their size is unknown.
 * With `open`, the parts without a colour are still to be coloured, so that patches beside them are cut too.
 */
export function measureAreas(map, w, h, open = false) {
  const { patches } = patchesOf(map, w, h, open), sum = (list) => list.reduce((s, p) => s + p.area, 0), of = (v) => patches.filter((p) => p.value === v);
  return {
    total: w * h - sum(of(EXCLUDED)), none: sum(of(NONE)),
    classes: new Map(Array.from({ length: MAX_CLASSES }, (_, k) => { const list = of(k + 1); return [k + 1, { area: sum(list), patches: list }]; })),
  };
}
