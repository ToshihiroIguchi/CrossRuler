// Label every pixel of an aligned region as layer phase 1 or 0 by solving one model for the whole region.
import { makeBlur } from './image.js';

const BINS = 64, LIMIT = 4; // LIMIT: strongest evidence one pixel can give (log ratio), so that no spot decides alone

/**
 * Most probable labels on a grid whose rows run along the layers: evidence per node plus a price for every change of
 * label, `across` between rows and `along` between columns. Sequential tree-reweighted message passing; for two
 * labels its bound is tight, so the result does not depend on a starting guess. Returns the belief (positive: label 1).
 */
export function solveField(evidence, w, h, across, along, sweeps = 30, msg = null) {
  const n = w * h, m = msg ?? { l: new Float32Array(n), r: new Float32Array(n), t: new Float32Array(n), b: new Float32Array(n) };
  const { l, r, t, b } = m, belief = new Float32Array(n);
  // Outside the region messages fade towards zero; denormal numbers would slow the loop down many times.
  const clip = (x, c) => (x > c ? c : x < -c ? -c : x < 1e-9 && x > -1e-9 ? 0 : x);
  for (let s = 0; s < sweeps; s++) {
    for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) {
      const q = 0.5 * (evidence[i] + l[i] + r[i] + t[i] + b[i]);
      if (u + 1 < w) l[i + 1] = clip(q - r[i], along);
      if (v + 1 < h) t[i + w] = clip(q - b[i], across);
    }
    for (let v = h - 1, i = n - 1; v >= 0; v--) for (let u = w - 1; u >= 0; u--, i--) {
      const q = 0.5 * (belief[i] = evidence[i] + l[i] + r[i] + t[i] + b[i]);
      if (u > 0) r[i - 1] = clip(q - l[i], along);
      if (v > 0) b[i - w] = clip(q - t[i], across);
    }
  }
  return { belief, msg: m };
}

/** Distance over which pixels carry the same information (grains, pores and blur make neighbours alike). */
function correlationLength(x, label, mask, w, h) {
  const mean = [0, 0], num = [0, 0];
  for (let i = 0; i < x.length; i++) if (mask[i]) { mean[label[i]] += x[i]; num[label[i]]++; }
  const d = new Float32Array(x.length);
  let v0 = 0, n0 = 0;
  for (let i = 0; i < x.length; i++) if (mask[i]) { d[i] = x[i] - mean[label[i]] / num[label[i]]; v0 += d[i] ** 2; n0++; }
  // Residuals that are small beside the contrast of the phases do not matter, however correlated they are.
  v0 = v0 / n0 + (0.25 * (mean[1] / num[1] - mean[0] / num[0])) ** 2 + 1e-9;
  const skip = 2 * Math.floor(x.length / 120000) + 3; // a sample of pixel pairs is enough; odd, so it does not lock to a grid
  const length = (step, limit) => {
    let len = 1;
    for (let lag = 1; lag < limit; lag++) {
      let s = 0, n = 0;
      for (let i = 0; i + lag * step < x.length; i += skip) {
        const j = i + lag * step;
        if (step === 1 && i % w + lag >= w) continue;
        if (mask[i] && mask[j]) { s += d[i] * d[j]; n++; }
      }
      const rho = s / Math.max(1, n) / v0;
      if (rho < 0.1) break;
      len += 2 * rho;
    }
    return len;
  };
  // Misplaced interfaces leave residuals that are long in one direction only; the shorter length is free of them.
  return Math.min(length(1, Math.min(40, w >> 2)), length(w, Math.min(40, h >> 2)));
}

/**
 * Two phases described by their grey-value distributions, not by a threshold: grains or pores inside a phase are part
 * of its distribution. Distributions and labels are estimated in turn from several starting points; the most probable wins.
 */
export function layerField(raw, flat, mask, w, h, { sigma = Math.max(w, h) / 2, shading = true, across = 1, along = 3, cost = 1, columns = 300, starts = [['flat', 4], ['flat', 16], ['raw', 12], ['raw', 36]] } = {}) {
  const n = w * h, k = Math.max(1, Math.round(w / columns)), gw = Math.ceil(w / k);
  const bin = new Uint8Array(n);
  const makeBins = (img) => {
    const vals = [];
    for (let i = 0; i < n; i += Math.max(1, n >> 16)) if (mask[i]) vals.push(img[i]);
    vals.sort((a, b) => a - b);
    // Equal steps of grey: a faint difference stays faint however little noise the image has.
    const lo = vals[Math.floor(vals.length * 0.005)], hi = vals[Math.floor(vals.length * 0.995)], f = BINS / (hi - lo + 1e-6);
    for (let i = 0; i < n; i++) bin[i] = Math.max(0, Math.min(BINS - 1, (img[i] - lo) * f));
  };
  const smooth = makeBlur(mask, w, h, sigma), img = new Float32Array(n);
  // Shading is what remains after the mean of each phase is taken out, so bright layers do not darken their surroundings.
  const unshade = (label) => {
    if (!shading) return;
    const mean = [0, 0], num = [0, 0];
    for (let i = 0; i < n; i++) if (mask[i]) { mean[label[i]] += img[i]; num[label[i]]++; }
    const shade = smooth(raw.map((x, i) => (mask[i] ? x - mean[label[i]] / num[label[i]] : 0)));
    for (let i = 0; i < n; i++) img[i] = raw[i] - shade[i];
  };
  const llr = new Float32Array(n), ev = new Float32Array(gw * h);
  const run = (start, rounds, cost) => {
    const label = Uint8Array.from(start.label);
    img.set(raw);
    unshade(label);
    makeBins(img);
    let sol = start.sol, len = 1;
    for (let it = 0; it < rounds; it++) {
      const count = [new Float64Array(BINS), new Float64Array(BINS)], num = [0, 0];
      for (let i = 0; i < n; i++) if (mask[i]) { count[label[i]][bin[i]]++; num[label[i]]++; }
      if (Math.min(...num) < 0.005 * (num[0] + num[1])) return null;
      const p = count.map((a, q) => a.map((_, j) => { let s = 0, m = 0; for (let d = -2; d <= 2; d++) if (j + d >= 0 && j + d < BINS) { const g = 3 - Math.abs(d); s += g * a[j + d]; m += g; } return (s / m + 1e-3 * num[q]) / num[q]; }));
      const table = p[1].map((x, j) => Math.max(-LIMIT, Math.min(LIMIT, Math.log(x / p[0][j]))));
      for (let i = 0; i < n; i++) llr[i] = mask[i] ? table[bin[i]] : 0;
      len = correlationLength(llr, label, mask, w, h);
      ev.fill(0);
      for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) ev[v * gw + ((u / k) | 0)] += llr[i];
      // Evidence counts once per len² pixels and an interface once per len of its length, hence the factor len.
      const c = len * cost;
      sol = solveField(ev, gw, h, across * k * c, along * c, 15, sol?.msg);
      let moved = 0;
      for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) { const l = sol.belief[v * gw + ((u / k) | 0)] > 0 ? 1 : 0; if (l !== label[i]) { moved++; label[i] = l; } }
      if (moved < 1e-3 * n || it === rounds - 1) break;
      if (!label.includes(0) || !label.includes(1)) return null;
      unshade(label);
      makeBins(img);
    }
    if (!label.includes(0) || !label.includes(1)) return null;
    // How much better two distributions explain the region than one, minus the price of the interfaces.
    const c = [new Float64Array(BINS), new Float64Array(BINS)], tot = [0, 0];
    for (let i = 0; i < n; i++) if (mask[i]) { c[label[i]][bin[i]]++; tot[label[i]]++; }
    let info = 0;
    for (let j = 0; j < BINS; j++) for (const q of [0, 1]) if (c[q][j]) info += c[q][j] * Math.log((c[q][j] / tot[q]) / ((c[0][j] + c[1][j]) / (tot[0] + tot[1])));
    let price = 0;
    for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < gw; u++, i++) {
      if (u + 1 < gw && (sol.belief[i] > 0) !== (sol.belief[i + 1] > 0)) price += along * len * cost;
      if (v + 1 < h && (sol.belief[i] > 0) !== (sol.belief[i + gw] > 0)) price += across * k * len * cost;
    }
    return { label, sol, gain: info, price, margin: 1 - price / info, len, info: info / (tot[0] + tot[1]) };
  };
  // A few rounds from every starting point, then the most probable one is carried through. The period used for flattening
  // may be wrong, for example that of grains, so the unflattened image provides starting points as well.
  const first = starts.map(([src, s]) => {
    const b = makeBlur(mask, w, h, s, 0.8)(src === 'flat' ? flat : raw), order = [];
    for (let i = 0; i < n; i += Math.max(1, n >> 14)) if (mask[i]) order.push(b[i]);
    // Two-means split of the smoothed image.
    order.sort((a, c) => a - c);
    let t = order[order.length >> 1];
    for (let r = 0; r < 20; r++) { let a = 0, na = 0, c = 0, nc = 0; for (const x of order) if (x < t) { a += x; na++; } else { c += x; nc++; } if (!na || !nc) break; t = (a / na + c / nc) / 2; }
    return { label: b.map((x) => (x >= t ? 1 : 0)), sol: null };
  });
  // Starting points that agree lead to the same solution.
  const alike = (a, b) => { let d = 0, c = 0; for (let i = 0; i < n; i += 7) { c++; if (a.label[i] !== b.label[i]) d++; } return d < 0.03 * c; };
  const different = first.filter((a, i) => !first.slice(0, i).some((b) => alike(a, b)));
  const found = different.map((start) => run(start, 3, cost)).filter(Boolean);
  if (!found.length) return null;
  // One correlation length for all, otherwise their prices could not be compared.
  const len = Math.max(...found.map((f) => f.len)), score = (f) => f.gain - (f.price * len) / f.len;
  const best = run(found.sort((a, b) => score(b) - score(a))[0], 9, cost);
  return best && { ...best, cost, k, gw };
}
