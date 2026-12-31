// Outlines of separate, touching or overlapping particles on a background. A network of its own marks boundaries, background
// and lettering. The particles are the parts that are not background, split where a boundary runs through them.
import { BACKGROUND, GRAIN, LETTERING, cutAt, flattenLocal, mergeOrder, sizesFor, watershed } from './grains.js';
import { networkTiles, resample } from './network.js';
import { job } from './steps.js';

const SMALLEST = 28; // pixels; anything smaller is noise

/** The probability of background, averaged over small regions within which nothing changes: single pixels are too uncertain. */
export function evenBackground(edge, back, w, h, limit = 0.5) {
  const n = w * h, cue = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i % w, across = back[x < w - 1 ? i + 1 : i] - back[x ? i - 1 : i], down = back[i + w < n ? i + w : i] - back[i >= w ? i - w : i];
    cue[i] = Math.max(edge[i], Math.min(1, Math.abs(across) + Math.abs(down)));
  }
  const { labels: parts, count } = watershed(cue, w, h), labels = cutAt(parts, count, mergeOrder(cue, parts, count, w, h), limit);
  const sum = new Float64Array(count), area = new Float64Array(count);
  for (let i = 0; i < n; i++) { sum[labels[i]] += back[i]; area[labels[i]]++; }
  return Float32Array.from(labels, (l) => sum[l] / area[l]);
}

/** Connected parts of the regions inside a mask, numbered from 0; -1 outside. */
function connected(regions, inside, w, h) {
  const n = w * h, labels = new Int32Array(n).fill(-1), stack = new Int32Array(n); let count = 0;
  for (let s = 0; s < n; s++) if (inside[s] && labels[s] < 0) {
    let size = 1; stack[0] = s; labels[s] = count;
    for (let k = 0; k < size; k++) {
      const i = stack[k], x = i % w;
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w < n ? i + w : -1]) if (j >= 0 && inside[j] && labels[j] < 0 && regions[j] === regions[i]) { labels[j] = count; stack[size++] = j; }
    }
    count++;
  }
  return { labels, count };
}

const areasOf = (labels, count) => { const out = new Float64Array(count); for (const l of labels) out[l]++; return out; };
/** Diameter that half of the area of the particles exceeds. */
function typicalDiameter(areas) {
  const sorted = areas.filter((a) => a >= SMALLEST).sort(), half = sorted.reduce((s, a) => s + a, 0) / 2; let sum = 0;
  for (const a of sorted) if ((sum += a) >= half) return Math.sqrt((4 * a) / Math.PI);
  return 0;
}

/**
 * Particles from the probabilities of boundary, background and lettering, one plane after the other.
 * Region 0 is the background. A boundary has to be the clearer the larger the particles are, because large ones show their surface.
 */
export function particleJob(_net, { planes, w, h }) {
  const n = w * h, edge = planes.subarray(0, n), back = evenBackground(edge, planes.subarray(n, 2 * n), w, h), inside = Uint8Array.from(back, (v) => (v < 0.6 ? 1 : 0));
  const cue = Float32Array.from(edge, (v, i) => (inside[i] ? v : 1)), { labels: parts, count: ground } = connected(watershed(cue, w, h).labels, inside, w, h);
  const count = ground + 1; // The background is one more part, behind a wall that is never given up
  for (let i = 0; i < n; i++) if (!inside[i]) { parts[i] = ground; cue[i] = 1e4; }
  const cut = (limit, minArea) => cutAt(parts, count, mergeOrder(cue, parts, count, w, h, { minArea }), limit);
  const at = inside.indexOf(0), areas = (labels) => { const out = areasOf(labels, count); if (at >= 0) out[labels[at]] = 0; return out; };
  const typical = typicalDiameter(areas(cut(0.6, 30))), large = typical ? Math.min(1, Math.max(0, Math.log(typical / 25) / Math.log(80 / 25))) : 0;
  const labels = cut(0.6 + 0.2 * large, 60), area = areas(labels), number = new Int32Array(count); let found = 0;
  for (let r = 0; r < count; r++) if (area[r] >= SMALLEST) number[r] = ++found;
  for (let i = 0; i < n; i++) labels[i] = number[labels[i]];
  // How sure the network is that the particles are not background.
  let sum = 0, size = 0;
  for (let i = 0; i < n; i++) if (labels[i]) { sum += 1 - planes[n + i]; size++; }
  return { labels, kind: kindsOf(labels, found + 1, planes.subarray(2 * n), w), clarity: size ? sum / size : 0, typical: typicalDiameter(area) };
}

/**
 * What the regions are. The network also takes small bright particles for lettering. These are round and letters mostly are not,
 * so nothing counts as lettering unless most of the regions that look like it are not round.
 */
export function kindsOf(labels, count, lettering, w) {
  const box = Array.from({ length: count }, () => ({ area: 0, sum: 0, x0: Infinity, x1: -1, y0: Infinity, y1: -1 }));
  labels.forEach((l, i) => {
    const b = box[l], x = i % w, y = Math.floor(i / w); b.area++; b.sum += lettering[i];
    b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
  });
  const isRound = (b) => { const W = b.x1 - b.x0 + 1, H = b.y1 - b.y0 + 1; return b.area > 0.6 * W * H && Math.max(W, H) < 1.6 * Math.min(W, H); };
  const like = new Set(box.filter((b, l) => l && b.sum > 0.5 * b.area)), trust = [...like].filter(isRound).length < 0.5 * like.size;
  return box.map((b, l) => (l === 0 ? BACKGROUND : trust && like.has(b) ? LETTERING : GRAIN));
}

/**
 * Outlines of the particles in an image. The probabilities found at several sizes of the image are averaged. Sizes in which the
 * particles are less than some 12 pixels wide blur the outlines; they are left out once it is known how large the particles are.
 * Returns `labels`, the number of the region at every pixel of an image of w x h pixels, and `kind`, what each region is.
 */
export function* findParticlesSteps(net, gray, width, height, { longest = 1600 } = {}, onProgress = () => {}) {
  const f = Math.min(1, longest / Math.max(width, height)), w = Math.max(1, Math.round(width * f)), h = Math.max(1, Math.round(height * f)), n = w * h;
  const img = resample(gray, width, height, w, h);
  const runs = sizesFor(w, h).map(([W, H]) => ({ W, H, ...networkTiles(net, flattenLocal(resample(img, w, h, W, H), W, H, Math.max(W, H) / 8), W, H) }));
  const all = runs.reduce((s, r) => s + r.jobs.length, 0); let done = 0;
  yield runs.flatMap((r) => r.jobs);
  for (const r of runs) {
    const tiles = [];
    for (const j of r.jobs) { tiles.push(yield j); onProgress(0.9 * ++done / all); }
    r.small = r.join(tiles);
  }
  const outline = (some) => {
    const planes = new Float32Array(3 * n);
    for (const { W, H, small } of some) for (let p = 0; p < 3; p++) {
      const plane = resample(small.subarray(p * W * H, (p + 1) * W * H), W, H, w, h, true);
      for (let i = 0; i < n; i++) planes[p * n + i] += plane[i] / some.length;
    }
    return job('particles', particleJob, net, { planes, w, h });
  };
  let result = yield outline(runs);
  onProgress(0.95);
  const fine = runs.filter((r) => result.typical * r.W / w >= 12);
  if (result.typical && fine.length < runs.length) result = yield outline(fine.length ? fine : runs.slice(0, 1));
  return { ...result, w, h };
}
