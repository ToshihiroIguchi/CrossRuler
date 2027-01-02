// Layers whose middle has another brightness than their edges, so that one layer looks like two.

const median = (a) => { const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const other = (phase) => (phase === 'A' ? 'B' : 'A');
const NEAR = 40; // columns on either side that are averaged for the brightness inside a layer
const THINNER = 1.3; // a middle is this much thinner than the layers between the double ones,
const BARELY = 1.1; // or this much, if the two kinds take turns without exception
const DIP = 0.3; // share of the contrast by which the middle has to differ from the edges to be reported

/**
 * Tell the middles of double layers of `phase` from the layers between them: both belong to the other phase, and the
 * middles are the thinner ones. `layers` are in their order across the stack. `pairs` holds [edge, middle, edge],
 * `loose` the parts of double layers that the region cuts off, and `regular` says whether both kinds alternate.
 */
export function findPairs(layers, phase) {
  const between = layers.map((l, i) => ({ l, i, t: l.stats.median })).filter((x) => x.l.phase === other(phase));
  const none = { pairs: [], loose: [], regular: false, ratio: 1, count: between.length };
  if (!between.length) return none;
  let thin, ratio = Infinity;
  if (between.length === 1) {
    const edges = [layers[between[0].i - 1], layers[between[0].i + 1]].filter(Boolean);
    thin = new Set(edges.length === 2 && between[0].t < 3 * Math.max(...edges.map((l) => l.stats.median)) ? between : []);
  } else {
    // Two groups of thickness with the largest variance between them on a logarithmic scale.
    const s = [...between].sort((a, b) => a.t - b.t), x = s.map((q) => Math.log(q.t));
    let cut = 1, top = -1;
    for (let k = 1; k < s.length; k++) {
      const mean = (a) => a.reduce((p, q) => p + q, 0) / a.length, v = k * (s.length - k) * (mean(x.slice(k)) - mean(x.slice(0, k))) ** 2;
      if (v > top) { top = v; cut = k; }
    }
    ratio = median(s.slice(cut).map((q) => q.t)) / median(s.slice(0, cut).map((q) => q.t));
    thin = new Set(s.slice(0, cut));
    if (ratio < (between.every((q, k) => !k || thin.has(q) !== thin.has(between[k - 1])) ? BARELY : THINNER)) return none;
  }
  const pairs = [], used = new Set(), loose = [];
  for (const { l, i } of between.filter((q) => thin.has(q))) {
    const a = layers[i - 1], b = layers[i + 1];
    if (a?.phase === phase && b?.phase === phase && !used.has(a) && !used.has(b)) { pairs.push([a, l, b]); used.add(a).add(b); }
    // At the ends of the stack the region can cut off one edge. What is left is no layer.
    else if (i === 0 || i === layers.length - 1) { loose.push(l); const rim = a ?? b; if (rim && !used.has(rim)) { loose.push(rim); used.add(rim); } }
  }
  const edge = pairs.length ? median(pairs.flatMap(([a, , b]) => [a.stats.median, b.stats.median])) : 0;
  for (const l of [layers.find((q) => q.phase === phase), layers.findLast((q) => q.phase === phase)]) {
    if (l && pairs.length && !used.has(l) && l.stats.median < 1.5 * edge) { loose.push(l); used.add(l); }
  }
  let turns = 0;
  for (let k = 1; k < between.length; k++) if (thin.has(between[k]) !== thin.has(between[k - 1])) turns++;
  const sizes = (yes) => between.filter((q) => thin.has(q) === yes).map((q) => q.t);
  const apart = between.length > 2 && Math.min(...sizes(false)) > Math.max(...sizes(true));
  return { pairs, loose, regular: apart && pairs.length > 1 && turns >= 0.8 * (between.length - 1), ratio, count: between.length };
}

/** Calls fn(u, f, i) for the columns from sample i of `samples` to the next one, unless more than `gap` columns lie between them. */
function columns(samples, gap, fn) {
  samples.forEach((s, i) => {
    const q = samples[i + 1];
    fn(s.u, 0, i);
    if (q && q.u - s.u <= gap) for (let u = s.u + 1; u < q.u; u++) fn(u, (u - s.u) / (q.u - s.u), i);
  });
}

const spacing = (lines) => 3 * Math.max(1, lines.length > 1 ? median(lines.slice(1).map((u, i) => u - lines[i])) : 1);

/** Label the middles of the pairs like their edges, wherever both edges are there. */
export function joinLabels(prob, { w }, pairs, phase, lines) {
  const out = Float32Array.from(prob), value = phase === 'A' ? 1 : 0, gap = spacing(lines);
  const inside = (u, v) => (prob[Math.round(v) * w + u] >= 0.5) === (value === 1);
  for (const [a, , b] of pairs) {
    const at = new Map(b.samples.map((s) => [s.u, s]));
    const both = a.samples.filter((s) => at.has(s.u)).map((s) => ({ u: s.u, a: s, b: at.get(s.u) }));
    columns(both, gap, (u, f, i) => {
      const p = both[i], q = both[i + 1] ?? p, mix = (get) => get(p) * (1 - f) + get(q) * f;
      const top = mix((s) => (s.a.start + s.a.end) / 2), low = mix((s) => (s.b.start + s.b.end) / 2);
      if (!inside(u, top) || !inside(u, low)) return; // interrupted here
      for (let v = Math.ceil(top); v <= low; v++) out[v * w + u] = value;
    });
  }
  return out;
}

/**
 * Brightness inside a layer, by the distance from either interface and averaged along the layer. For every column the
 * brightest place (for a dark layer the darkest) of the upper and of the lower half is taken for the edge of the layer. Without `exact` narrow edges come out a
 * little too faint, which is enough to recognise uneven layers and keeps noise from looking like an edge.
 */
function inner(layer, data, mask, { w, h }, gap, exact = true) {
  const { samples } = layer, from = samples[0].u, n = samples.at(-1).u - from + 1;
  const start = new Float64Array(n).fill(NaN), end = new Float64Array(n).fill(NaN);
  columns(samples, gap, (u, f, i) => {
    const p = samples[i], q = samples[i + 1] ?? p;
    start[u - from] = p.start * (1 - f) + q.start * f; end[u - from] = p.end * (1 - f) + q.end * f;
  });
  const deep = Math.ceil(layer.stats.max / 2) + 1, out = 3;
  /** Grey value between rows y and y + 1, by a cubic (Catmull-Rom): straight lines would cut off the top of a narrow edge. */
  const between = (y, u, f) => {
    const i = y * w + u, b = data[i], c = data[i + w];
    if (!exact) return b * (1 - f) + c * f;
    const a = y > 0 && mask[i - w] ? data[i - w] : 2 * b - c, d = y + 2 < h && mask[i + 2 * w] ? data[i + 2 * w] : 2 * c - b;
    return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
  };
  /** Running mean of the brightness at distance d behind the interface of one side. */
  const means = (side) => Array.from({ length: deep + out + 1 }, (_, k) => {
    const d = k - out, sum = new Float64Array(n + 1), num = new Float64Array(n + 1);
    for (let j = 0; j < n; j++) {
      const v = side ? end[j] - d : start[j] + d, y = Math.floor(v), u = from + j;
      const ok = y >= 0 && y + 1 < h && d <= (end[j] - start[j]) / 2 + 1 && mask[y * w + u] && mask[(y + 1) * w + u];
      sum[j + 1] = sum[j] + (ok ? between(y, u, v - y) : 0);
      num[j + 1] = num[j] + (ok ? 1 : 0);
    }
    return Float64Array.from({ length: n }, (_, j) => { const a = Math.max(0, j - NEAR), b = Math.min(n, j + NEAR + 1); return (sum[b] - sum[a]) / (num[b] - num[a]); });
  });
  return { from, n, start, end, out, exact, sides: [means(0), means(1)] };
}

/** Brightness at distance d in column j, between the whole distances of the table. */
function look({ out }, side, d, j) {
  const x = Math.max(0, Math.min(side.length - 1.001, d + out)), k = Math.floor(x), a = side[k][j], b = side[k + 1][j];
  return b === b ? a * (1 - x + k) + b * (x - k) : a;
}

function edgeOf(p, side, half, sign, j) {
  let d = 0, level = -Infinity;
  for (let k = 0; k <= half; k++) { const g = sign * look(p, side, k, j); if (g > level) { level = g; d = k; } }
  // The brightest place lies between whole distances: take the top of a parabola.
  const p0 = sign * look(p, side, d - 1, j), p1 = sign * look(p, side, d + 1, j), bend = p0 + p1 - 2 * level;
  if (p.exact && d > 0 && d < half && bend < 0) { const x = Math.max(-0.5, Math.min(0.5, (p0 - p1) / (2 * bend))); level -= ((p0 - p1) ** 2) / (8 * bend); d += x; }
  return { d, level: sign * level };
}

// Share of a blurred step that reaches beyond a distance of x standard deviations (Zelen and Severo).
function tail(x) {
  const t = 1 / (1 + 0.2316419 * x);
  return 0.3989423 * Math.exp((-x * x) / 2) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
}

/** Level of an edge without blur, which mixes a narrow edge with the middle and with what lies beside the layer. */
function sharpLevel(p, side, half, edge, blur, sign, j) {
  const middle = look(p, side, half, j), beside = look(p, side, -p.out, j), level = sign * edge.level;
  let width = edge.d;
  while (width < half && sign * look(p, side, width, j) > (level + sign * middle) / 2) width += 0.25;
  if (!(blur > 0) || width >= half) return edge.level;
  const q = Math.min(0.2, tail(width / 2 / blur)); // the limit keeps noise in very narrow edges from growing
  return (edge.level - q * (middle + beside)) / (1 - 2 * q);
}

/** 1 if the layers of a phase are brighter than what is beside them, otherwise -1. */
function signOf(parts) {
  let s = 0;
  for (const p of parts) for (const side of p.sides) { const j = p.n >> 1, d = look(p, side, 2, j) - look(p, side, -2, j); if (d === d) s += Math.sign(d); }
  return s < 0 ? -1 : 1;
}

/**
 * Lift the middle of every layer of `phase` to the brightness that its edges have without the blur (standard deviation
 * `blur`, in px). Noise and interruptions stay as they are.
 */
export function evenOut(layers, data, mask, frame, phase, lines, blur = 0) {
  const { w } = frame, gap = spacing(lines), parts = layers.filter((l) => l.phase === phase).map((l) => inner(l, data, mask, frame, gap));
  const sign = signOf(parts), result = Float32Array.from(data);
  for (const p of parts) for (let j = 0; j < p.n; j++) {
    const { start, end, from, sides: [top, low] } = p, size = end[j] - start[j], u = from + j;
    if (!(size > 2)) continue;
    const a = edgeOf(p, top, size / 2, sign, j), b = edgeOf(p, low, size / 2, sign, j), y0 = start[j] + a.d, y1 = end[j] - b.d;
    if (!(y1 - y0 > 1)) continue;
    // Where the edges are missing in this column, the layer is interrupted.
    const here = (v) => { let s = 0, k = 0; for (let x = Math.max(0, u - 1); x <= Math.min(w - 1, u + 1); x++) { s += data[Math.round(v) * w + x]; k++; } return s / k; };
    const gone = (v, edge, side) => sign * (here(v) - (edge.level + look(p, side, -p.out, j)) / 2) < 0;
    if (gone(y0, a, top) && gone(y1, b, low)) continue;
    const level0 = sharpLevel(p, top, size / 2, a, blur, sign, j), level1 = sharpLevel(p, low, size / 2, b, blur, sign, j);
    for (let v = Math.ceil(y0); v <= y1; v++) {
      const f = (v - y0) / (y1 - y0), upper = v - start[j] <= size / 2;
      const lift = level0 * (1 - f) + level1 * f - (upper ? look(p, top, v - start[j], j) : look(p, low, end[j] - v, j));
      if (lift === lift) result[v * w + u] += lift;
    }
  }
  return result;
}

/** Share of the contrast by which the middle of a typical layer of `phase` lies below its edges. */
export function middleDip(layers, data, mask, frame, phase, lines) {
  const parts = layers.filter((l) => l.phase === phase && l.stats.median >= 6).map((l) => inner(l, data, mask, frame, spacing(lines), false));
  if (!parts.length) return 0;
  const sign = signOf(parts);
  return median(parts.map((p) => {
    const dips = [];
    for (let j = 0; j < p.n; j += 8) {
      const half = (p.end[j] - p.start[j]) / 2;
      if (!(half > 1)) continue;
      const [a, b] = p.sides.map((side) => edgeOf(p, side, half, sign, j)), [top, low] = p.sides;
      const beside = (look(p, top, -p.out, j) + look(p, low, -p.out, j)) / 2, level = (a.level + b.level) / 2;
      const middle = (look(p, top, half, j) + look(p, low, half, j)) / 2, dip = (level - middle) / (level - beside);
      if (dip === dip) dips.push(dip);
    }
    return dips.length ? median(dips) : 0;
  }));
}

/**
 * Whether the layers of one phase seem to be single layers that look like two: { phase, split }. They are either found
 * as pairs (split) or as one layer whose middle has another brightness, which moves its interfaces outwards.
 */
export function suspectDouble(layers, data, mask, frame, lines) {
  const found = ['A', 'B'].map((phase) => ({ phase, ...findPairs(layers, phase) })).filter((f) => f.regular && f.ratio >= (f.count > 4 ? 1.2 : 1.5));
  if (found.length) return { phase: found.sort((a, b) => b.ratio - a.ratio)[0].phase, split: true };
  const phase = ['A', 'B'].find((q) => middleDip(layers, data, mask, frame, q, lines) > DIP);
  return phase ? { phase, split: false } : null;
}
