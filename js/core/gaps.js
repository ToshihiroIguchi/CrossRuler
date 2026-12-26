// Find where layers are interrupted, and whether the interruption is a void or filled by another phase.

const median = (a) => { const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const NEAR = 15; // measurements on either side that give the local position and grey levels
const SURE = 4; // a grey level counts as different beyond this many standard deviations
const SMOOTHING = [0, 1, 2, 3, 5, 8, 12]; // half widths tried along the layer, in px
const LAYER = 0, FILLED = 1, VOID = 2, UNCLEAR = 3, SKIP = 4;
const KIND = { [FILLED]: 'filled', [VOID]: 'void', [UNCLEAR]: 'unclear' };

/** Straight lines between points; x ascending. Returns a value for every integer from x[0] to the last x. */
function interpolate(x, y) {
  const out = new Float64Array(x.at(-1) - x[0] + 1);
  for (let i = 0, k = 0; i < out.length; i++) {
    while (k < x.length - 2 && x[k + 1] <= x[0] + i) k++;
    const t = x.length > 1 ? (x[0] + i - x[k]) / (x[k + 1] - x[k]) : 0;
    out[i] = y[k] + (x.length > 1 ? t * (y[k + 1] - y[k]) : 0);
  }
  return out;
}

/** Running mean that leaves out columns without a value. */
function smooth(a, r) {
  if (!r) return a;
  const out = new Float64Array(a.length).fill(NaN);
  let sum = 0, n = 0;
  for (let i = -r; i < a.length; i++) {
    if (i + r < a.length && a[i + r] === a[i + r]) { sum += a[i + r]; n++; }
    if (i - r - 1 >= 0 && a[i - r - 1] === a[i - r - 1]) { sum -= a[i - r - 1]; n--; }
    if (i >= 0 && a[i] === a[i]) out[i] = sum / n;
  }
  return out;
}

/** Stretches of equal state: [state, first, last + 1]. */
function stretches(state) {
  const out = [];
  for (let i = 0, s = 0; i <= state.length; i++) if (i === state.length || state[i] !== state[s]) { if (i > s) out.push([state[s], s, i]); s = i; }
  return out;
}

/** Local geometry and grey levels of one layer between its first and its last measurement. */
function prepare(layer, sums, w, h, other) {
  const s = layer.samples.map((q) => ({ u: q.u, c: (q.start + q.end) / 2, t: q.end - q.start })), n = s.length;
  if (n < 5) return null;
  const near = (get, r) => s.map((_, i) => median(s.slice(Math.max(0, i - r), i + r + 1).map(get)));
  const x = s.map((q) => q.u), centre = interpolate(x, near((q) => q.c, 1)), size = interpolate(x, near((q) => q.t, NEAR)), from = x[0];
  /** Mean over `box` rows around row c of a column; NaN where a pixel is excluded. */
  const mean = (u, c, box) => {
    const a = Math.round(c - (box - 1) / 2), b = a + box;
    if (a < 0 || b > h || sums.bad[b * w + u] !== sums.bad[a * w + u]) return NaN;
    return (sums.grey[b * w + u] - sums.grey[a * w + u]) / box;
  };
  const box = (t) => Math.max(1, Math.round(t / 2));
  const beside = s.map((q) => {
    const d = q.t / 2 + Math.max(1, Math.min(other / 2, 1.5 * q.t + 2)), v = [q.c - d, q.c + d].map((c) => mean(q.u, c, box(Math.min(other, q.t)))).filter((g) => g === g);
    return v.length ? v.reduce((a, b) => a + b) / v.length : NaN;
  });
  const local = (values) => {
    const ok = values.map((g, i) => [x[i], g]).filter(([, g]) => g === g);
    if (ok.length < 5) return null;
    const all = ok.map(([, g]) => g);
    const y = interpolate(ok.map(([u]) => u), all.map((_, i) => median(all.slice(Math.max(0, i - NEAR), i + NEAR + 1))));
    return (u) => y[Math.max(0, Math.min(y.length - 1, u - ok[0][0]))];
  };
  // A void in a dark layer was measured as if it were the layer. Compared with the neighbours, it is darker than the rest.
  const here = s.map((q) => mean(q.u, centre[q.u - from], box(size[q.u - from]))), step = here.map((g, i) => g - beside[i]), known = step.filter((g) => g === g);
  const usual = known.length ? median(known) : NaN;
  const own = local(here.map((g, i) => (step[i] < usual - 0.35 * Math.abs(usual) ? NaN : g))), next = local(beside);
  if (!own || !next) return null;
  const cols = centre.length, reach = Math.ceil(median(size) / 4) + 1;
  // The layer may have become thinner or moved to one side, so it is looked for in boxes above and below the centre too.
  const boxes = Array.from({ length: 2 * reach + 1 }, (_, k) => Float64Array.from(centre, (c, i) => mean(from + i, c + k - reach, box(size[i]))));
  const level = Float64Array.from({ length: cols }, (_, i) => own(from + i)), beyond = Float64Array.from({ length: cols }, (_, i) => next(from + i));
  return { layer, from, cols, centre, size, boxes, middle: boxes[reach], fine: Float64Array.from(centre, (c, i) => mean(from + i, c, Math.min(3, box(size[i])))), level, beyond, sampled: x.map((u) => u - from), bright: median(level) > median(beyond) };
}

/** Robust standard deviation around the local layer level, as a share of the contrast. */
function spread(parts, r) {
  const d = parts.flatMap((p) => { const m = smooth(p.middle, r); return p.sampled.map((i) => Math.abs((m[i] - p.level[i]) / (p.level[i] - p.beyond[i]))).filter(Number.isFinite); });
  return d.length ? 1.4826 * median(d) : Infinity;
}

/**
 * Darkness of voids: how far they lie below the darker phase, in grey levels, and how far a pixel has to lie below it to
 * be one. `limit` is a fixed grey level instead. Returns null if a void could not be told from the darker phase.
 */
function voidLevel(parts, limit) {
  const dark = parts.flatMap((p) => p.sampled.map((i) => Math.min(p.level[i], p.beyond[i]))), contrast = median(parts.flatMap((p) => p.sampled.map((i) => Math.abs(p.level[i] - p.beyond[i]))));
  if (limit !== null) return { limit };
  // Differences of neighbouring columns give the noise without the slow changes along the layer.
  const d = [];
  for (const p of parts) for (const i of p.sampled) if (i + 1 < p.cols && Number.isFinite(p.fine[i + 1] - p.fine[i])) d.push(Math.abs(p.fine[i + 1] - p.fine[i]));
  const least = Math.max(d.length ? (SURE * 1.4826 * median(d)) / Math.SQRT2 : 0, 0.25 * contrast, 8);
  if (median(dark) < least + 2) return null;
  const deep = [];
  for (const p of parts) for (let i = 0; i < p.cols; i++) { const x = Math.min(p.level[i], p.beyond[i]) - p.fine[i]; if (x > least) deep.push(x); }
  // Taken from few rows, because a void can be thinner than the layer. The upper quartile, because blurred borders of voids are brighter than their middle.
  deep.sort((a, b) => a - b);
  return { depth: deep.length ? Math.max(least, deep[Math.floor(0.75 * deep.length)] / 2) : least, least, limit: null };
}

function classify(p, r, voids, edge) {
  const { cols, level, beyond, bright } = p, boxes = r ? p.boxes.map((b) => smooth(b, r)) : p.boxes, middle = boxes[boxes.length >> 1];
  const state = new Uint8Array(cols), sign = bright ? 1 : -1;
  const isVoid = (i) => voids && middle[i] < (voids.limit ?? Math.min(level[i], beyond[i]) - voids.depth);
  for (let i = 0; i < cols; i++) {
    if (middle[i] !== middle[i]) { state[i] = SKIP; continue; }
    let best = -Infinity;
    for (const b of boxes) if (b[i] === b[i]) best = Math.max(best, sign * b[i]);
    const present = best >= (sign * (level[i] + beyond[i])) / 2;
    // In a dark layer a void looks even more like the layer, so voids are ruled out first.
    if (!bright && isVoid(i)) state[i] = VOID;
    else if (present) state[i] = LAYER;
    else if (!voids) state[i] = UNCLEAR;
    else if (isVoid(i)) state[i] = VOID;
    // Darker than either phase, but not as dark as the voids: partly a void, or something else.
    else state[i] = voids.limit === null && Math.min(level[i], beyond[i]) - middle[i] > voids.least ? UNCLEAR : FILLED;
  }
  // The border of a void passes through the grey levels in between, which mean nothing by themselves.
  const before = stretches(state);
  before.forEach(([k, a, b], j) => { if (k === UNCLEAR && b - a <= edge && (before[j - 1]?.[0] === VOID || before[j + 1]?.[0] === VOID)) state.fill(FILLED, a, b); });
  const all = stretches(state);
  all.forEach(([k, a, b], j) => {
    const left = all[j - 1]?.[0], right = all[j + 1]?.[0];
    if (k === SKIP || k === VOID || b - a > edge) return;
    if (k !== LAYER && (left === VOID || right === VOID)) {
      // Beside a layer the void ends halfway between the two grey levels.
      for (let i = a; i < b; i++) {
        const deepest = left === VOID ? middle[Math.max(all[j - 1][1], a - edge)] : middle[Math.min(all[j + 1][2] - 1, b - 1 + edge)];
        const open = left !== LAYER && right !== LAYER;
        state[i] = !open && bright && middle[i] > (level[i] + deepest) / 2 ? LAYER : VOID;
      }
    } else if (k === LAYER && ((left === VOID && right > LAYER && right < SKIP) || (right === VOID && left > LAYER && left < SKIP))) state.fill(VOID, a, b);
  });
  return state;
}

/**
 * Interruptions of every layer between its first and its last measurement; beyond them the layer may simply have ended.
 * @param limit grey level below which something is a void, or null to find it from the image
 * @returns one entry per layer, or null where the contrast is too low: { length, gaps: [{ start, end, parts: [{ kind, start,
 * end, v0, v1 }] }], ... }. Lengths and positions are working-frame pixels; `length` leaves out excluded areas.
 * `resolution` is the length below which interruptions can be missed, `voids` whether voids could be told apart.
 */
export function findGaps(layers, data, mask, { w, h }, { blurSigma = 0, limit = null } = {}) {
  const grey = new Float64Array(w * (h + 1)), bad = new Int32Array(w * (h + 1));
  for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) { grey[i + w] = grey[i] + data[i]; bad[i + w] = bad[i] + (mask[i] ? 0 : 1); }
  const typical = (phase) => { const t = layers.filter((l) => l.phase === phase).map((l) => l.stats.median); return t.length ? median(t) : null; };
  const size = { A: typical('A'), B: typical('B') };
  const parts = layers.map((l) => prepare(l, { grey, bad }, w, h, size[l.phase === 'A' ? 'B' : 'A'] ?? l.stats.median)), good = parts.filter(Boolean);
  if (!good.length) return { layers: layers.map(() => null), voids: false, resolution: null };
  const voids = voidLevel(good, limit), edge = Math.max(2, Math.ceil(2.5 * (blurSigma ?? 0)) + 1), width = {};
  for (const phase of ['A', 'B']) {
    const own = good.filter((p) => p.layer.phase === phase);
    width[phase] = own.length ? SMOOTHING.find((r) => SURE * spread(own, r) < 0.5) : undefined;
  }
  const least = (r) => Math.max(3, 2 * r + 1);
  const found = parts.map((p) => {
    const r = p && width[p.layer.phase];
    if (r === undefined || r === null) return null;
    const state = classify(p, r, voids, edge + r);
    // Shorter pieces are noise: first islands inside an interruption, then interruptions.
    for (const [k, a, b] of stretches(state)) if (k === LAYER && a > 0 && b < p.cols && b - a < least(r) && state[a - 1] !== SKIP && state[b] !== SKIP) state.fill(state[a - 1], a, b);
    const gaps = [];
    let open = null, length = 0;
    for (const [k, a, b] of stretches(state)) {
      if (k !== SKIP) length += b - a;
      if (k === LAYER || k === SKIP) { open = null; continue; }
      if (!open) gaps.push(open = { start: p.from + a - 0.5, end: 0, parts: [] });
      open.end = p.from + b - 0.5;
      open.parts.push({ kind: KIND[k], start: p.from + a - 0.5, end: open.end, v0: p.centre[a], v1: p.centre[b - 1] });
    }
    return { length, gaps: gaps.filter((g) => g.end - g.start >= least(r)) };
  });
  const used = Object.values(width).filter((r) => r !== undefined);
  return { layers: found, voids: !!voids, resolution: used.length ? Math.max(least(Math.max(...used)), Math.ceil(3 * (blurSigma ?? 0))) : null };
}

const SUMS = ['layers', 'length', 'count', 'gap', 'void', 'filled', 'unclear'];

/** Combine totals; the shares follow from the summed lengths, so long layers weigh more. */
export function addGaps(all) {
  const t = Object.fromEntries(SUMS.map((key) => [key, all.reduce((sum, g) => sum + (g?.[key] ?? 0), 0)])), share = (a, b) => (b > 0 ? a / b : NaN);
  return { ...t, rate: share(t.gap, t.length), meanLength: share(t.gap, t.count), voidShare: share(t.void, t.gap), filledShare: share(t.filled, t.gap), unclearShare: share(t.unclear, t.gap) };
}

/** Totals over layers that carry the `interruptions` of findGaps. Lengths are multiplied by k. */
export const gapStats = (layers, k = 1) => addGaps(layers.map((l) => l.interruptions).filter(Boolean).map((x) => {
  const t = { layers: 1, length: x.length * k, count: x.gaps.length, gap: 0, void: 0, filled: 0, unclear: 0 };
  for (const g of x.gaps) for (const p of g.parts) { const d = (p.end - p.start) * k; t.gap += d; t[p.kind] += d; }
  return t;
}));
