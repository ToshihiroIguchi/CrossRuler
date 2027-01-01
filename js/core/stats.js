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
 * Ids of layers whose median is more than twice, or less than half, the typical median of their phase. The outermost
 * layers to leave out, given by their ids in `outer`, are always unusual and do not count as typical.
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
 * One inner layer of the phase is enough, so that a stack of only three layers is separated from its cover too.
 */
export function thickOuterLayers(layers) {
  const inner = layers.slice(1, -1);
  return [layers[0], layers.at(-1)].filter((l) => {
    const same = inner.filter((x) => x.phase === l?.phase);
    return same.length > 0 && l.median > 2 * summarize(same.map((x) => x.median)).median;
  }).map((l) => l.id);
}

/**
 * Ids of all outermost layers to leave out at first: those in `aside`, which are surroundings of the stack, and the thick
 * ones among the layers that remain.
 */
export const outerLayers = (layers, aside = []) => [...aside, ...thickOuterLayers(layers.filter((l) => !aside.includes(l.id)))];

/**
 * Ids of outermost layers that are kept although only one inner layer of their phase shows what is typical. Thickness then
 * hardly tells a cover from a layer of the stack, so somebody has to look.
 */
export function doubtfulOuterLayers(layers, aside = []) {
  const rest = layers.filter((l) => !aside.includes(l.id)), thick = thickOuterLayers(rest), inner = rest.slice(1, -1);
  return (rest.length > 1 ? [rest[0], rest.at(-1)] : []).filter((l) => !thick.includes(l.id) && inner.filter((x) => x.phase === l.phase).length === 1).map((l) => l.id);
}

export function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

/** Round values for a logarithmic axis: 1, 2 and 5 times powers of ten, or evenly spaced ones if the range is too short for these. */
export function logTicks(lo, hi) {
  const out = [];
  for (let e = Math.floor(Math.log10(lo)); 10 ** e <= hi; e++) for (const m of [1, 2, 5]) { const v = +(m * 10 ** e).toPrecision(12); if (v >= lo && v <= hi) out.push(v); }
  if (out.length > 3) return out;
  const step = niceStep((hi - lo) / 5), even = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi * (1 + 1e-9); k++) even.push(+(k * step).toPrecision(12));
  return even;
}

/** Geometric mean and geometric standard deviation (a factor) of positive values. */
export function geometric(values) {
  const { mean, sd } = summarize(Array.from(values, Math.log));
  return { mean: Math.exp(mean), sd: Math.exp(sd) };
}

/**
 * Mean diameter in which every grain counts by its area, so that many tiny ones, real or false, hardly change it. `small` is the
 * share of the number, and `smallArea` that of the area, of those narrower than a quarter of this mean.
 */
export function areaWeighted(diameters) {
  let area = 0, sum = 0; for (const d of diameters) { area += d * d; sum += d ** 3; }
  const mean = sum / area; let few = 0, covered = 0;
  for (const d of diameters) if (d < mean / 4) { few++; covered += d * d; }
  return { mean, small: few / diameters.length, smallArea: covered / area };
}

/**
 * D10, D50, D90 and D100 as [by number, by area]. By number, D10 is the diameter that 10 % of the grains do not exceed; by area,
 * that up to which the grains cover at least 10 % of the area of all. D100 is the largest diameter in both.
 */
export function sizePercentiles(diameters) {
  const v = Float64Array.from(diameters).sort(), shares = [0.1, 0.5, 0.9, 1];
  let all = 0; for (const d of v) all += d * d;
  const byArea = (q) => { let sum = 0; for (const d of v) if ((sum += d * d) >= q * all * (1 - 1e-12)) return d; return NaN; };
  return [shares.map((q) => quantile(v, q)), shares.map(byArea)];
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

/** Quantile of the standard normal distribution for 0 < p < 1 (Acklam's approximation, relative error about 1e-9). */
export function normalQuantile(p) {
  if (p > 0.5) return -normalQuantile(1 - p);
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((-7.784894002430293e-3 * q - 3.223964580411365e-1) * q - 2.400758277161838) * q - 2.549732539343734) * q + 4.374664141464968) * q + 2.938163982698783)
      / ((((7.784695709041462e-3 * q + 3.224671290700398e-1) * q + 2.445134137142996) * q + 3.754408661907416) * q + 1);
  }
  const q = p - 0.5, r = q * q;
  return ((((((-3.969683028665376e1 * r + 2.209460984245205e2) * r - 2.759285104469687e2) * r + 1.383577518672690e2) * r - 3.066479806614716e1) * r + 2.506628277459239) * q)
    / (((((-5.447609879822406e1 * r + 1.615858368580409e2) * r - 1.556989798598866e2) * r + 6.680131188771972e1) * r - 1.328068155288572e1) * r + 1);
}

/**
 * Points of a normal probability plot: value, its `rank` from 0 on among the sorted
 * values, share p of the measurements up to it, and normal quantile z of that share.
 * Every measurement counts. Where points would lie closer than 1 / maxPoints of the z range, only one is returned, so the
 * crowded middle is thinned out while the tails stay complete.
 */
export function normalPlot(values, maxPoints = 120) {
  const v = Float64Array.from(values).sort(), n = v.length;
  if (n < 3 || !(v[n - 1] - v[0] > 1e-12)) return [];
  const gap = (-2 * normalQuantile(0.5 / n)) / maxPoints, points = [];
  for (let i = 0; i < n; i++) {
    const p = (i + 0.5) / n, z = normalQuantile(p);
    if (!i || i === n - 1 || z - points.at(-1).z >= gap) points.push({ value: v[i], rank: i, p, z });
  }
  return points;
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
