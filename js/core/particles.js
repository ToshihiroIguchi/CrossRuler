// Outlines of separate, touching or overlapping particles on a background. A network of its own marks boundaries, background
// and lettering. The particles are the parts that are not background, split where a boundary runs through them.
import { BACKGROUND, GRAIN, LETTERING, cutAt, flattenLocal, mergeOrder, sizesFor, watershed } from './grains.js';
import { blur } from './image.js';
import { networkTiles, resample } from './network.js';
import { job } from './steps.js';

const SMALLEST = 28; // pixels; anything smaller is noise
const SHARP = 1.5; // pixels; the network has learned from images with this much blur (standard deviation) at most
const BLIND = 0.2; // part of the particles seen in a smaller size that may be taken for background
const FEW = 30; // pixels at a smaller size; what it sees on less says nothing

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

const quantile = (values, part) => Float32Array.from(values).sort()[Math.floor(part * (values.length - 1))];

/** Standard deviation of the noise from pixel to pixel, from how much pixels differ from a smooth surface through their neighbours. */
function noiseOf(gray, w, h) {
  const off = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1 + y % 3; x < w - 1; x += 3) {
    const i = y * w + x;
    off.push(Math.abs(4 * gray[i] - 2 * (gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w]) + gray[i - w - 1] + gray[i - w + 1] + gray[i + w - 1] + gray[i + w + 1]));
  }
  return off.length ? quantile(off, 0.5) / 0.6745 / 6 : 0; // the weights square to 36
}

/**
 * Blur of an image, as the standard deviation in pixels, from its clearest edges: smoothing flattens a blurred edge less than a sharp one.
 * Edges where `skip` is set do not count. NaN if there are too few edges to tell.
 */
export function blurOf(gray, w, h, skip = null, fine = 1.5, coarse = 3) {
  const a = blur(gray, w, h, fine), b = blur(gray, w, h, coarse), size = new Float32Array(w * h);
  const dx = (p, i) => p[i + 1] - p[i - 1], dy = (p, i) => p[i + w] - p[i - w];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; size[i] = Math.hypot(dx(b, i), dy(b, i)); }
  // The noise of the slopes, from the quietest places. Differences between places too far apart to have noise in common are free of shading.
  const apart = 4 * coarse, off = [], pairs = []; let both = 0, own = 0;
  for (let y = 2; y < h - 2; y += 3) for (let x = 2; x < w - 2 - apart; x += 3) {
    const i = y * w + x, j = i + apart; if (skip && (skip[i] || skip[j])) continue;
    pairs.push(i); off.push(Math.abs(dx(b, i) - dx(b, j)), Math.abs(dy(b, i) - dy(b, j)));
  }
  if (!off.length) return NaN;
  let noise = quantile(off, 0.25) / 0.3186 / Math.SQRT2; const quiet = 2 * quantile(off, 0.5);
  for (const i of pairs) {
    const j = i + apart, u = dx(b, i) - dx(b, j), v = dy(b, i) - dy(b, j); if (Math.hypot(u, v) >= quiet) continue;
    both += u * (dx(a, i) - dx(a, j)) + v * (dy(a, i) - dy(a, j)); own += u * u + v * v;
  }
  const steeper = own ? both / own : 1; // how much less smoothing leaves of the noise, also of noise that neighbouring pixels share
  // Noise loses much by the stronger smoothing. What does not is the structure of crowded particles; then only the noise from pixel to pixel is known.
  if (steeper < 1.5) noise = Math.min(noise, noiseOf(gray, w, h) / (Math.sqrt(2 * Math.PI) * coarse ** 2));
  // Edges are the steepest places around, much steeper than noise, and end within a short distance, unlike shading.
  const least = Math.max(1e-3, 6 * noise), edges = [];
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x; let top = size[i] >= least && !skip?.[i];
    for (let v = -2; top && v <= 2; v++) for (let u = -2; u <= 2; u++) if (size[i + v * w + u] > size[i]) { top = false; break; }
    if (!top) continue;
    const ux = dx(b, i) / size[i], uy = dy(b, i) / size[i], most = size[i] - Math.max(0.3 * size[i], 5 * noise);
    for (const d of [-apart, apart]) {
      const X = Math.round(x + d * ux), Y = Math.round(y + d * uy), j = Y * w + X;
      if (X > 0 && Y > 0 && X < w - 1 && Y < h - 1 && dx(b, j) * ux + dy(b, j) * uy > most) top = false;
    }
    if (top) edges.push(i);
  }
  if (edges.length < 10) return NaN;
  const strong = quantile(edges.map((i) => size[i]), 0.95), ratio = quantile(edges.filter((i) => size[i] >= 0.5 * strong).map((i) => {
    // Noise makes the steepest place steeper, by about twice its standard deviation, and more so with less smoothing.
    const all = (dx(a, i) * dx(b, i) + dy(a, i) * dy(b, i)) / size[i] ** 2, part = 2 * noise / size[i];
    return (all - Math.max(all, steeper) * part) / (1 - part);
  }), 0.5);
  return ratio > 1 ? Math.sqrt(Math.max(0, coarse ** 2 - (ratio * fine) ** 2) / (ratio ** 2 - 1)) : Infinity;
}

/** The sizes of `sizesFor`, and still smaller ones for blurred images: [[width, height]]. `usual` is the number of the former. */
function sizesWithBlur(w, h) {
  const sizes = sizesFor(w, h), usual = sizes.length;
  for (let s = sizes.at(-1)[0] / w / 1.5; s * Math.max(w, h) >= 100; s /= 1.5) sizes.push([Math.max(16, Math.round(w * s)), Math.max(16, Math.round(h * s))]);
  return { sizes, usual };
}

/**
 * In a blurred image the network takes particles for background if it looks too closely. Returns the first size, from the largest,
 * at which hardly anything is background that some smaller size is sure to be a particle.
 */
export function firstUseful(runs) {
  return runs.findIndex(({ W, H, small }, z) => runs.slice(z + 1).every((other) => {
    const n = other.W * other.H, back = resample(small.subarray(W * H, 2 * W * H), W, H, other.W, other.H, true);
    let seen = 0, gone = 0;
    for (let i = 0; i < n; i++) if (other.small[n + i] < 0.3) { seen++; if (back[i] > 0.7) gone++; }
    return seen < FEW || gone <= BLIND * seen;
  }));
}

/**
 * Whether `other` only confirms `result`: it finds nearly all of the particles found before again, and hardly any where there was none.
 * What it adds has to be little in area and mostly specks, less than half as wide as the particles usually are.
 */
export function confirms(result, other) {
  const area = (r) => { const a = new Float64Array(r.kind.length); for (const l of r.labels) a[l]++; return a; }, [a, b] = [area(result), area(other)];
  const shared = new Map(), again = new Set(), seen = new Float64Array(b.length); let before = 0, now = 0, both = 0, kept = 0;
  for (let i = 0; i < result.labels.length; i++) {
    const p = result.labels[i], q = other.labels[i], was = result.kind[p] === GRAIN, is = other.kind[q] === GRAIN;
    before += was; now += is;
    if (was && is) { both++; seen[q]++; const pair = p * b.length + q; shared.set(pair, (shared.get(pair) ?? 0) + 1); }
  }
  for (const [pair, n] of shared) { const p = Math.floor(pair / b.length); if (n > 0.5 * (a[p] + b[pair % b.length] - n)) again.add(p); }
  for (const p of again) kept += a[p];
  const added = b.filter((n, q) => other.kind[q] === GRAIN && seen[q] < 0.5 * n), specks = !added.length || quantile(added, 0.5) < Math.PI / 4 * (other.typical / 2) ** 2;
  return now - both < BLIND * now && kept > (1 - BLIND) * before && specks;
}

/** Where the network sees lettering, and its surroundings: 1. Its edges are sharp even if the image is blurred. */
export function nearLettering(runs, w, h) {
  const mean = new Float32Array(w * h);
  for (const { W, H, small } of runs) resample(small.subarray(2 * W * H, 3 * W * H), W, H, w, h, true).forEach((v, i) => { mean[i] += v / runs.length; });
  return Uint8Array.from(blur(mean.map((v) => (v > 0.5 ? 1 : 0)), w, h, 3), (v) => (v > 0.01 ? 1 : 0));
}

/**
 * Outlines from what the network found at all sizes, [{ W, H, small }] from the largest to the smallest; `usual` of them suit a sharp
 * image `img`. Returns also `blur`, that of the image in pixels; NaN if it is not known.
 */
export function* particlesFromSizes(net, runs, usual, w, h, img) {
  const n = w * h;
  const outline = (some) => {
    const planes = new Float32Array(3 * n);
    for (const { W, H, small } of some) for (let p = 0; p < 3; p++) {
      const plane = resample(small.subarray(p * W * H, (p + 1) * W * H), W, H, w, h, true);
      for (let i = 0; i < n; i++) planes[p * n + i] += plane[i] / some.length;
    }
    return job('particles', particleJob, net, { planes, w, h });
  };
  function* average(some) {
    const result = yield outline(some), fine = some.filter((r) => result.typical * r.W / w >= 12);
    return result.typical && fine.length < some.length ? yield outline(fine.length ? fine : some.slice(0, 1)) : result;
  }
  const result = yield* average(runs.slice(0, usual)), sigma = blurOf(img, w, h, result.kind.includes(LETTERING) ? nearLettering(runs.slice(0, usual), w, h) : null);
  const first = sigma > SHARP ? firstUseful(runs) : 0;
  if (!first) return { ...result, blur: sigma };
  const other = yield* average(runs.slice(first, Math.max(usual, first + 3))), found = (r) => r.kind.filter((k) => k === GRAIN).length;
  return { ...(found(other) < found(result) || confirms(result, other) ? result : other), blur: sigma };
}

/**
 * Outlines of the particles in an image. The probabilities found at several sizes of the image are averaged. Sizes in which the
 * particles are less than some 12 pixels wide blur the outlines; they are left out once it is known how large the particles are.
 * If the image itself is blurred, the large sizes in which particles get lost are left out instead, and smaller ones are added.
 * Returns `labels`, the number of the region at every pixel of an image of w x h pixels, and `kind`, what each region is; also
 * `blurred`, whether the image is so blurred that particles may be missed and outlines are less exact.
 */
export function* findParticlesSteps(net, gray, width, height, { longest = 1600 } = {}, onProgress = () => {}) {
  const f = Math.min(1, longest / Math.max(width, height)), w = Math.max(1, Math.round(width * f)), h = Math.max(1, Math.round(height * f));
  const img = resample(gray, width, height, w, h), { sizes, usual } = sizesWithBlur(w, h);
  const runs = sizes.map(([W, H]) => ({ W, H, ...networkTiles(net, flattenLocal(resample(img, w, h, W, H), W, H, Math.max(W, H) / 8), W, H) }));
  const all = runs.reduce((s, r) => s + r.jobs.length, 0); let done = 0;
  yield runs.flatMap((r) => r.jobs);
  for (const r of runs) {
    const tiles = [];
    for (const j of r.jobs) { tiles.push(yield j); onProgress(0.9 * ++done / all); }
    r.small = r.join(tiles);
  }
  onProgress(0.95);
  const result = yield* particlesFromSizes(net, runs, usual, w, h, img);
  return { ...result, blurred: result.blur > SHARP, w, h };
}
