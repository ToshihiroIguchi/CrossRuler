// Classify the pixels of an aligned region into phase A and phase B.
import { makeBlur } from './image.js';
import { layerFieldSteps } from './field.js';
import { trainForest, predictForest, rng } from './forest.js';

export const LABEL = { NONE: 0, A: 1, B: 2, IGNORE: 3 };

/** Dominant repeat distance across the layers, in working pixels (null when there is none). */
export function estimatePeriod(data, mask, w, h) {
  const p = new Float64Array(h), ok = new Uint8Array(h);
  for (let v = 0; v < h; v++) {
    let s = 0, n = 0;
    for (let u = 0; u < w; u++) if (mask[v * w + u]) { s += data[v * w + u]; n++; }
    if (n > w * 0.2) { p[v] = s / n; ok[v] = 1; }
  }
  const rows = [];
  for (let v = 0; v < h; v++) if (ok[v]) rows.push(p[v]);
  const n = rows.length;
  if (n < 16) return null;
  // Differencing removes slow shading without assuming its shape.
  const d = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) d[i] = rows[i + 1] - rows[i];
  const ac = (lag) => {
    let s = 0, a = 0, b = 0;
    for (let i = 0; i + lag < d.length; i++) { s += d[i] * d[i + lag]; a += d[i] ** 2; b += d[i + lag] ** 2; }
    return s / Math.sqrt(a * b + 1e-12);
  };
  const max = Math.floor(n / 2), r = new Float64Array(max + 1);
  for (let l = 1; l <= max; l++) r[l] = ac(l);
  let best = 0;
  for (let l = 4; l < max; l++) if (r[l] > best && r[l] >= r[l - 1] && r[l] >= r[l + 1]) best = r[l];
  if (best < 0.12) return null;
  for (let l = 4; l < max; l++) if (r[l] >= 0.5 * best && r[l] >= r[l - 1] && r[l] >= r[l + 1]) return l;
  return null;
}

/** Subtract a quadratic surface fitted to the region; the local mean alone is biased near the borders. */
export function removeTrend(data, mask, w, h) {
  const N = 6, M = Array.from({ length: N }, () => new Float64Array(N + 1));
  const basis = (u, v) => { const x = (2 * u) / w - 1, y = (2 * v) / h - 1; return [1, x, y, x * x, x * y, y * y]; };
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 40000)));
  for (let v = 0; v < h; v += step) for (let u = 0; u < w; u += step) {
    if (!mask[v * w + u]) continue;
    const b = basis(u, v), g = data[v * w + u];
    for (let i = 0; i < N; i++) { for (let j = 0; j < N; j++) M[i][j] += b[i] * b[j]; M[i][N] += b[i] * g; }
  }
  for (let i = 0; i < N; i++) {
    M[i][i] += 1e-6 * (M[0][0] + 1);
    for (let k = 0; k < N; k++) {
      if (k === i) continue;
      const f = M[k][i] / M[i][i];
      for (let j = i; j <= N; j++) M[k][j] -= f * M[i][j];
    }
  }
  const c = M.map((r, i) => r[N] / r[i]), out = new Float32Array(data.length);
  for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) {
    if (mask[i]) out[i] = data[i] - basis(u, v).reduce((t, x, k) => t + x * c[k], 0);
  }
  return out;
}

/** Remove slow shading: subtract the local mean and divide by the local spread. */
export function flatten(data, mask, w, h, sigma) {
  const b = makeBlur(mask, w, h, sigma);
  const mean = b(data), sq = new Float32Array(data.length);
  for (let i = 0; i < sq.length; i++) sq[i] = (data[i] - mean[i]) ** 2;
  const vr = b(sq);
  let avg = 0, n = 0;
  for (let i = 0; i < sq.length; i++) if (mask[i]) { avg += vr[i]; n++; }
  const floor = 0.05 * (avg / Math.max(1, n)) + 1e-6;
  const out = new Float32Array(data.length);
  for (let i = 0; i < out.length; i++) if (mask[i]) out[i] = (data[i] - mean[i]) / Math.sqrt(vr[i] + floor);
  return out;
}

export function buildFeatures(img, mask, w, h, along) {
  const f = [
    makeBlur(mask, w, h, 1)(img),
    makeBlur(mask, w, h, along, 0.7)(img),
    makeBlur(mask, w, h, along, 2)(img),
    makeBlur(mask, w, h, along * 2, 1)(img),
    makeBlur(mask, w, h, 3)(img),
  ];
  const s = f[2], grad = new Float32Array(img.length), sq = new Float32Array(img.length);
  for (let v = 0; v < h; v++) {
    for (let u = 0; u < w; u++) {
      const i = v * w + u;
      grad[i] = Math.abs(s[v < h - 1 ? i + w : i] - s[v > 0 ? i - w : i]);
      sq[i] = (img[i] - f[4][i]) ** 2;
    }
  }
  f.push(grad, makeBlur(mask, w, h, along, 1.5)(sq)); // interface strength, local texture
  return f;
}

export function otsu(values) {
  let lo = Infinity, hi = -Infinity;
  for (const x of values) { if (x < lo) lo = x; if (x > hi) hi = x; }
  if (!(hi > lo)) return { threshold: lo, spread: 1 };
  const N = 256, hist = new Float64Array(N), k = (N - 1) / (hi - lo);
  let total = 0;
  for (const x of values) { const b = ((x - lo) * k) | 0; hist[b]++; total += b; }
  let w0 = 0, s0 = 0, best = -1, first = 0, last = 0, sep = 1;
  for (let i = 0; i < N - 1; i++) {
    w0 += hist[i]; s0 += i * hist[i];
    const w1 = values.length - w0;
    if (!w0 || !w1) continue;
    const m0 = s0 / w0, m1 = (total - s0) / w1, b = w0 * w1 * (m1 - m0) ** 2;
    if (b > best * (1 + 1e-9)) { best = b; first = last = i; sep = m1 - m0; } else if (b >= best * (1 - 1e-9)) last = i;
  }
  return { threshold: lo + ((first + last) / 2 + 1) / k, spread: sep / k };
}

/**
 * Returns the probability of phase A per pixel. With strokes of both phases a classifier is trained;
 * opts.forest reuses a classifier trained on another image;
 * without either, one model labels the whole region (field.js), or with opts.field.simple a threshold splits the
 * flattened brightness; phase A is the brighter part.
 */
export function* segmentSteps(al, opts = {}, onProgress = null) {
  const { frame, data, labels } = al;
  const { w, h } = frame, n = w * h;
  const mask = Uint8Array.from(al.mask);
  if (labels) for (let i = 0; i < n; i++) if (labels[i] === LABEL.IGNORE) mask[i] = 0;
  const period = estimatePeriod(data, mask, w, h);
  const sigma = opts.flattenSigma > 0 ? opts.flattenSigma / frame.scale : period ? 1.2 * period : Math.max(w, h) / 4;
  const along = Math.max(0.3, (opts.smoothAlong ?? 8) / frame.scale);
  const level = opts.flatten === false ? data : removeTrend(data, mask, w, h);
  const img = opts.flatten === false ? data : flatten(level, mask, w, h, sigma);
  if (onProgress) onProgress(0.2, 'Computing features');

  const ids = [[], []];
  if (labels) for (let i = 0; i < n; i++) if (mask[i]) { if (labels[i] === LABEL.B) ids[0].push(i); else if (labels[i] === LABEL.A) ids[1].push(i); }
  const trained = ids[0].length > 0 && ids[1].length > 0;
  let forest = opts.forest ?? null;
  if (!trained && (ids[0].length || ids[1].length)) {
    throw new Error('Paint at least one stroke for each phase, or clear all strokes to use automatic mode.');
  }

  let prob, field = null, threshold = false;
  if (trained || forest) {
    const F = buildFeatures(img, mask, w, h, along);
    if (trained) {
      const rand = rng(3), pick = [];
      ids.forEach((list, c) => {
        const m = Math.min(4000, list.length);
        for (let k = 0; k < m; k++) pick.push([list.length <= 4000 ? list[k] : list[(rand() * list.length) | 0], c]);
      });
      const X = F.map((p) => Float32Array.from(pick, ([i]) => p[i]));
      forest = trainForest(X, Uint8Array.from(pick, ([, c]) => c));
    }
    if (onProgress) onProgress(0.35, 'Classifying pixels');
    prob = predictForest(forest, F, n, mask, (p) => onProgress && onProgress(0.35 + 0.45 * p, 'Classifying pixels'));
    prob = makeBlur(mask, w, h, along / 2, 0.6)(prob);
    if (trained) for (let i = 0; i < n; i++) if (labels[i] === LABEL.A) prob[i] = 1; else if (labels[i] === LABEL.B) prob[i] = 0;
  } else {
    const { patchy, simple, ...how } = opts.field ?? {}; // patchy: brightness varies over distances as short as the stack repeats
    prob = new Float32Array(n);
    if (simple) {
      const s = makeBlur(mask, w, h, along, 0.8)(img), vals = [];
      for (let i = 0; i < n; i++) if (mask[i]) vals.push(s[i]);
      const cut = otsu(Float32Array.from(vals)), k = 6 / (cut.spread || 1);
      for (let i = 0; i < n; i++) if (mask[i]) prob[i] = 1 / (1 + Math.exp(-k * (s[i] - cut.threshold)));
      threshold = true;
    } else {
      field = yield* layerFieldSteps(patchy ? img : level, img, mask, w, h, { ...(patchy && { starts: [['flat', 4], ['flat', 16]] }), along: (3 * (opts.smoothAlong ?? 8)) / 8, ...(opts.flattenSigma > 0 && { sigma }), shading: opts.flatten !== false, ...how });
      if (field) {
        const mean = [0, 0], num = [0, 0];
        for (let i = 0; i < n; i++) if (mask[i]) { mean[field.label[i]] += img[i]; num[field.label[i]]++; }
        const bright = mean[1] / num[1] >= mean[0] / num[0] ? 1 : 0;
        for (let i = 0; i < n; i++) prob[i] = field.label[i] === bright ? 1 : 0;
      }
    }
    if (opts.brightIsA === false) for (let i = 0; i < n; i++) prob[i] = 1 - prob[i];
  }
  return { prob, mask, field, simple: threshold, trained, forest, period: period ? period * frame.scale : null, flattenSigma: sigma * frame.scale };
}
