export function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const p = (sorted.length - 1) * q, i = Math.floor(p);
  return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (p - i);
}

export function summarize(values) {
  const v = Float64Array.from(values).sort();
  const n = v.length;
  if (!n) return { n: 0, mean: NaN, sd: NaN, cv: NaN, min: NaN, p5: NaN, median: NaN, p95: NaN, max: NaN };
  let mean = 0;
  for (const x of v) mean += x / n;
  let ss = 0;
  for (const x of v) ss += (x - mean) ** 2;
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : NaN;
  return {
    n, mean, sd, cv: sd / mean, min: v[0], p5: quantile(v, 0.05),
    median: quantile(v, 0.5), p95: quantile(v, 0.95), max: v[n - 1],
  };
}

/**
 * Ids of layers whose median is more than twice, or less than half, the typical median of their phase. The thick outermost
 * layers, given by their ids in `outer`, are always unusual and do not count as typical.
 */
export function unusualLayers(layers, outer = []) {
  return ['A', 'B'].flatMap((phase) => {
    const ls = layers.filter((l) => l.phase === phase), mid = summarize(ls.filter((l) => !outer.includes(l.id)).map((l) => l.median)).median;
    return ls.filter((l) => outer.includes(l.id) || (ls.length >= 4 && (l.median > 2 * mid || l.median < mid / 2))).map((l) => l.id);
  });
}

/**
 * Ids of the outermost layers that are more than twice as thick as is typical of their phase. These usually enclose the
 * stack rather than belong to it. `layers` is ordered across the stack; the layers at both ends do not count as typical.
 */
export function thickOuterLayers(layers) {
  const inner = layers.slice(1, -1);
  return [layers[0], layers.at(-1)].filter((l) => {
    const same = inner.filter((x) => x.phase === l?.phase);
    return same.length >= 2 && l.median > 2 * summarize(same.map((x) => x.median)).median;
  }).map((l) => l.id);
}

export function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

/** Histogram with round bin edges, width from the Freedman-Diaconis rule. */
export function histogram(values, maxBins = 40) {
  if (!values.length) return { start: 0, step: 1, counts: [] };
  const v = Float64Array.from(values).sort();
  const lo = v[0], hi = v[v.length - 1], span = hi - lo;
  if (!(span > 1e-12)) {
    const step = niceStep(Math.abs(lo) / 20 || 1);
    return { start: Math.floor(lo / step) * step, step, counts: [v.length] };
  }
  const iqr = quantile(v, 0.75) - quantile(v, 0.25);
  const raw = Math.max((2 * iqr) / Math.cbrt(v.length), span / maxBins);
  const step = niceStep(Math.min(raw, span / 5));
  const first = Math.floor(lo / step);
  const counts = new Array(Math.floor(hi / step) - first + 1).fill(0);
  for (const x of v) counts[Math.min(counts.length - 1, Math.floor(x / step) - first)]++;
  return { start: first * step, step, counts };
}

/** Standard deviation of the residuals after removing a straight-line fit. */
export function detrendedRms(x, y) {
  const n = x.length;
  if (n < 3) return NaN;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += x[i] / n; my += y[i] / n; }
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (x[i] - mx) ** 2; sxy += (x[i] - mx) * (y[i] - my); }
  const b = sxx > 0 ? sxy / sxx : 0;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (y[i] - my - b * (x[i] - mx)) ** 2;
  return Math.sqrt(ss / n);
}
