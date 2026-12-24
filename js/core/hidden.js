// Find layers that were missed: a stripe pattern inside a measured layer that continues along the stack.

const BLOCK = 20, APART = 2; // columns averaged into one profile, and the distance in blocks of compared profiles
const MAX_LAG = 6;

/** Ids of the layers that hold a pattern of at least three stripes, so that they are probably several layers. */
export const stripedLayers = (layers, data, mask, w) => layers.filter((l) => {
  const { r, z, count } = stripes(l.samples, data, mask, w);
  return r > 0.3 && z > 5 && count >= 3;
}).map((l) => l.id);

/** Straight line through the centres of a layer, and how far the centres stray from it. */
function centreLine(samples) {
  const n = samples.length, y = samples.map((s) => (s.start + s.end) / 2);
  let mu = 0, my = 0, uu = 0, uy = 0;
  samples.forEach((s, i) => { mu += s.u / n; my += y[i] / n; });
  samples.forEach((s, i) => { uu += (s.u - mu) ** 2; uy += (s.u - mu) * (y[i] - my); });
  const slope = uu > 0 ? uy / uu : 0, at = (u) => my + slope * (u - mu);
  const off = Float64Array.from(samples, (s, i) => Math.abs(y[i] - at(s.u))).sort();
  return { at, stray: off[Math.floor(0.9 * (n - 1))] };
}

/**
 * Stripes inside one layer. The interior is cut into blocks along the layer and the profiles of separate blocks are
 * compared: noise, grains and pores differ from block to block, whereas a missed layer is found in all of them.
 * The common lag allows for stripes that run at a slight angle to the layer.
 * @returns correlation of the profiles, its significance in standard deviations, and the number of stripes
 */
export function stripes(samples, data, mask, w) {
  const none = { r: 0, z: 0, count: 0 };
  if (samples.length < 3) return none;
  const size = Float64Array.from(samples, (s) => s.thickness).sort(), thick = size[size.length >> 2];
  const { at, stray } = centreLine(samples);
  const half = Math.floor(thick / 2 - Math.max(2, 0.1 * thick) - stray), n = 2 * half; // edges and their blur stay outside
  if (half < 5) return none;
  const slopes = new Map(), last = data.length - w;
  const near = Math.max(3, (2 * (samples.at(-1).u - samples[0].u)) / samples.length);
  for (let b = 0; (b + 1) * BLOCK <= w; b++) {
    const mid = (b + 0.5) * BLOCK;
    if (!samples.some((s) => Math.abs(s.u - mid) <= near)) continue;
    const sum = new Float64Array(n + 1), num = new Uint16Array(n + 1);
    for (let u = b * BLOCK; u < (b + 1) * BLOCK; u++) {
      const top = at(u) - half, y0 = Math.floor(top), f = top - y0;
      for (let k = 0; k <= n; k++) {
        const i = (y0 + k) * w + u;
        if (i < 0 || i >= last || !mask[i] || !mask[i + w]) continue;
        sum[k] += data[i] * (1 - f) + data[i + w] * f; num[k]++;
      }
    }
    // Differences between rows remove slow changes of brightness.
    if (num.every((c) => c >= BLOCK / 2)) slopes.set(b, Float64Array.from({ length: n }, (_, k) => sum[k + 1] / num[k + 1] - sum[k] / num[k]));
  }
  const pairs = [...slopes].filter(([b]) => slopes.has(b + APART)).map(([b, p]) => [p, slopes.get(b + APART)]);
  if (pairs.length < 3) return none;
  let best = none;
  const reach = Math.min(MAX_LAG, half >> 1);
  for (let lag = -reach; lag <= reach; lag++) {
    const a = Math.max(0, -lag), b = Math.min(n, n - lag), common = new Float64Array(b - a);
    let xy = 0, xx = 0, yy = 0;
    for (const [p, q] of pairs) for (let k = a; k < b; k++) { xy += p[k] * q[k + lag]; xx += p[k] ** 2; yy += q[k + lag] ** 2; common[k - a] += p[k] * q[k + lag]; }
    const r = xy / Math.sqrt(xx * yy + 1e-9);
    if (r > best.r) best = { r, z: r * Math.sqrt((pairs.length * (b - a)) / 2), lag };
  }
  if (!best.r) return none;
  // Stack the blocks along the stripes and count the bright and dark stripes.
  const total = new Float64Array(n);
  for (const [b, p] of slopes) {
    const shift = Math.round(((b - [...slopes.keys()][slopes.size >> 1]) * best.lag) / APART);
    for (let k = 0; k < n; k++) total[k] += p[k + shift] ?? 0;
  }
  const limit = 0.5 * Math.sqrt(total.reduce((t, x) => t + x * x, 0) / n);
  let count = 0, sign = 0;
  for (const x of total) if (Math.abs(x) > limit && Math.sign(x) !== sign) { sign = Math.sign(x); count++; }
  return { r: best.r, z: best.z, count: count / 2 };
}
