// Find where layers are interrupted, and whether the interruption is a void or filled by another phase.

const median = (a) => { const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const NEAR = 15; // measurements on either side that give the local position and grey levels
const SURE = 4; // a grey level counts as different beyond this many standard deviations
const LOCAL = 2.5; // the same for single places along a layer, where several columns in a row have to agree
const SMOOTHING = [0, 1, 2, 3, 5, 8, 12]; // half widths tried along the layer, in px
const TRACE = 0.25; // share of the contrast that a layer keeps at least where it is much thinner than the blur
const GLOW = 20; // px, the farthest that the glow of a void is expected to reach
const LAYER = 0, FILLED = 1, VOID = 2, UNCLEAR = 3, SKIP = 4, FAINT = 5; // from SKIP on nothing is judged: excluded areas and too little contrast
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
  const own = local(here.map((g, i) => (usual < 0 && step[i] < 1.35 * usual ? NaN : g))), next = local(beside);
  if (!own || !next) return null;
  const cols = centre.length, reach = Math.ceil(median(size) / 4) + 1;
  // The layer may have become thinner or moved to one side, so it is looked for in boxes above and below the centre too.
  const boxes = Array.from({ length: 2 * reach + 1 }, (_, k) => Float64Array.from(centre, (c, i) => mean(from + i, c + k - reach, box(size[i]))));
  const level = Float64Array.from({ length: cols }, (_, i) => own(from + i)), beyond = Float64Array.from({ length: cols }, (_, i) => next(from + i));
  return { layer, from, cols, centre, size, boxes, pixel: (i, k) => mean(from + i, centre[i] + k, 1), middle: boxes[reach], fine: Float64Array.from(centre, (c, i) => mean(from + i, c, Math.min(3, box(size[i])))), level, beyond, sampled: x.map((u) => u - from), bright: median(level) > median(beyond) };
}

/**
 * Robust standard deviation around the local layer level, as a share of the contrast. Interruptions of a bright layer all
 * lie on one side of its level. If that side is clearly wider, only the other one tells the noise.
 */
function spread(parts, r) {
  const width = (d) => (d.length ? 1.4826 * median(d.map(Math.abs)) : Infinity);
  const d = parts.flatMap((p) => { const m = smooth(p.middle, r); return p.sampled.map((i) => (m[i] - p.level[i]) / (p.level[i] - p.beyond[i])).filter(Number.isFinite); });
  const above = width(d.filter((x) => x >= 0)), below = width(d.filter((x) => x < 0));
  return parts.every((p) => p.bright) && below < Infinity && below > 2 * above ? above : width(d);
}

/**
 * Darkness of voids: how far they lie below the darker phase, in grey levels, and how far a pixel has to lie below it to
 * be one. `limit` is a fixed grey level instead. Returns null if a void could not be told from the darker phase.
 */
function voidLevel(parts, limit, dark) {
  if (limit !== null) return { limit };
  const contrast = median(parts.flatMap((p) => p.sampled.map((i) => Math.abs(p.level[i] - p.beyond[i]))));
  // Differences of neighbouring columns give the noise without the slow changes along the layer.
  const d = [];
  for (const p of parts) for (const i of p.sampled) if (i + 1 < p.cols && Number.isFinite(p.fine[i + 1] - p.fine[i])) d.push(Math.abs(p.fine[i + 1] - p.fine[i]));
  const least = Math.max(d.length ? (SURE * 1.4826 * median(d)) / Math.SQRT2 : 0, 0.25 * contrast, 8);
  if (dark < least + 2) return null;
  const deep = [];
  for (const p of parts) for (let i = 0; i < p.cols; i++) { const x = Math.min(p.level[i], p.beyond[i]) - p.fine[i]; if (x > least) deep.push(x); }
  // Taken from few rows, because a void can be thinner than the layer. The upper quartile, because blurred borders of voids are brighter than their middle.
  deep.sort((a, b) => a - b);
  return { depth: deep.length ? Math.max(least, deep[Math.floor(0.75 * deep.length)] / 2) : least, least, limit: null };
}

/**
 * Pieces of one layer that were tracked as separate layers, in order along the stack. Two pieces belong together if they
 * share no line, face each other across at most a quarter of the region at depths that differ by less than half the repeat
 * distance of their phase, have no other such piece between them, and are nearest in depth among those that remain.
 */
export function chains(layers, w) {
  const depth = (samples) => median(samples.map((s) => (s.start + s.end) / 2));
  const ends = layers.map((l) => ({ phase: l.phase, first: l.samples[0].u, last: l.samples.at(-1).u, head: depth(l.samples.slice(0, 5)), tail: depth(l.samples.slice(-5)) }));
  // Repeat distance: from one layer to the nearest one of its phase that runs beside it.
  const steps = { A: [], B: [] };
  ends.forEach((a, i) => {
    const beside = ends.filter((b, j) => j !== i && b.phase === a.phase && b.first < a.last && b.last > a.first).map((b) => Math.min(Math.abs(b.head - a.head), Math.abs(b.tail - a.tail)));
    if (beside.length) steps[a.phase].push(Math.min(...beside));
  });
  const off = (a, b) => (a !== b && a.phase === b.phase && b.first > a.last && b.first - a.last <= 0.25 * w ? Math.abs(b.head - a.tail) : Infinity);
  const nearest = (cost) => { let k = -1, best = Infinity; ends.forEach((e, j) => { const c = cost(e); if (c < best) { best = c; k = j; } }); return k; };
  const limit = { A: steps.A.length ? 0.5 * median(steps.A) : 0, B: steps.B.length ? 0.5 * median(steps.B) : 0 };
  const fits = (a, b) => off(a, b) < limit[a.phase];
  const direct = (a, b) => (fits(a, b) && !ends.some((c) => c.first > a.last && c.last < b.first && (fits(a, c) || fits(c, b))) ? off(a, b) : Infinity);
  const next = ends.map((a, i) => { const j = nearest((b) => direct(a, b)); return j >= 0 && nearest((c) => direct(c, ends[j])) === i ? j : -1; });
  return layers.map((_, i) => i).filter((i) => !next.includes(i)).map((i) => { const c = []; for (let k = i; k >= 0; k = next[k]) c.push(k); return c; });
}

function classify(p, r, voids, edge, border) {
  const { cols, level, beyond, bright } = p, boxes = r ? p.boxes.map((b) => smooth(b, r)) : p.boxes, middle = boxes[boxes.length >> 1];
  const state = new Uint8Array(cols), sign = bright ? 1 : -1;
  const noise = 1.4826 * median(p.sampled.map((i) => Math.abs(middle[i] - level[i])).filter(Number.isFinite)); // not empty, or the layer would have been rejected
  const isVoid = (i) => voids && middle[i] < (voids.limit ?? Math.min(level[i], beyond[i]) - voids.depth);
  for (let i = 0; i < cols; i++) {
    if (middle[i] !== middle[i]) { state[i] = SKIP; continue; }
    if (sign * (level[i] - beyond[i]) < 2 * LOCAL * noise) { state[i] = FAINT; continue; } // contrast can fade along a layer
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
    if (k >= SKIP || k === VOID || b - a > edge) return;
    if (k !== LAYER && (left === VOID || right === VOID)) {
      // Beside a layer the void ends halfway between the two grey levels.
      for (let i = a; i < b; i++) {
        const deepest = left === VOID ? middle[Math.max(all[j - 1][1], a - edge)] : middle[Math.min(all[j + 1][2] - 1, b - 1 + edge)];
        const open = left !== LAYER && right !== LAYER;
        state[i] = !open && bright && middle[i] > (level[i] + deepest) / 2 ? LAYER : VOID;
      }
      // Between a void and a brighter filling the grey value also passes the level of a dark layer.
    } else if (k === LAYER && !bright && b - a <= border && ((left === VOID && right > LAYER && right < SKIP) || (right === VOID && left > LAYER && left < SKIP))) state.fill(VOID, a, b);
  });
  return state;
}

/**
 * Interruptions too short for the smoothing r that are nevertheless certain, because they differ from the layer by more than
 * noise does with less smoothing. Adds them to `state` and returns the columns that were changed.
 */
function addShort(state, p, r, voids, extent, noise, least) {
  const changed = new Uint8Array(state.length);
  for (const q of SMOOTHING.filter((x) => x < r)) {
    const sure = SURE * noise(q), fine = classify(p, q, voids, extent.edge + q, extent.border + q), boxes = p.boxes.map((b) => smooth(b, q)), middle = boxes[boxes.length >> 1];
    for (const [a, b] of missing(fine)) {
      if (b - a < least(q) || changed.subarray(a, b).includes(1)) continue; // known from less smoothing
      let far = 0;
      for (let i = a; i < b; i++) {
        const contrast = p.level[i] - p.beyond[i];
        // Every box has to differ. A void in a dark layer differs the other way, so only the middle one counts there.
        const off = fine[i] === VOID && !p.bright ? (p.level[i] - middle[i]) / Math.abs(contrast) : Math.min(...boxes.map((x) => (x[i] === x[i] ? (p.level[i] - x[i]) / contrast : Infinity)));
        if (off > sure) far++;
      }
      if (far < least(q)) continue;
      for (let i = a; i < b; i++) if (state[i] < SKIP) { state[i] = fine[i]; changed[i] = 1; }
      // More smoothing makes it look longer, by up to r on either side.
      const longer = (i) => state[i] > LAYER && state[i] < SKIP && !changed[i];
      let from = a, to = b;
      while (from > 0 && longer(from - 1)) from--;
      while (to < state.length && longer(to)) to++;
      if (a - from <= r) state.fill(LAYER, from, a);
      if (to - b <= r) state.fill(LAYER, b, to);
    }
  }
  return changed;
}

/**
 * Give back to the layer the columns in which it is only thinner. What is left of it has to reach halfway from the
 * neighbours to the usual level. Blur makes a layer thinner than itself fainter than that, but not wider than the blur. So a
 * fainter line counts too, if it goes on from one side of the interruption to the other. Bright rims of voids look like thin
 * layers, so interruptions with a void in or beside them stay as they are.
 */
function keepThin(state, p, voids, blur) {
  const { pixel, level, beyond, cols } = p;
  const jumps = p.sampled.filter((i) => i + 1 < cols).map((i) => Math.abs((pixel(i + 1, 0) - pixel(i, 0)) / (level[i] - beyond[i]))).filter(Number.isFinite);
  if (!jumps.length) return;
  const noise = (1.4826 * median(jumps)) / Math.SQRT2, enough = (share) => SMOOTHING.find((q) => SURE * noise < share * Math.sqrt(2 * q + 1)) ?? Infinity;
  // A faint line is close to the limit, so more averaging than necessary is used where the interruption is long enough.
  const least = enough(TRACE), wanted = enough(TRACE / 4);
  /** Mean of a few pixels along the layer, k rows from its centre. */
  const grey = (i, k, r) => {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - r); j <= Math.min(cols - 1, i + r); j++) { const g = pixel(j, k); if (g === g) { sum += g; n++; } }
    return n ? sum / n : NaN;
  };
  const widest = 3.3 * Math.max(blur, 0.5) + 0.5; // a thin line blurred by s is 2.5 s wide
  for (const [a, b] of missing(state)) {
    const r = Math.max(least, SMOOTHING.findLast((q) => q <= wanted && 4 * (2 * q + 1) <= b - a) ?? 0);
    if (a === 0 || b === cols || b - a < 2 * r + 1 || state[a - 1] !== LAYER || state[b] !== LAYER) continue;
    let open = false, line = true;
    const thin = new Uint8Array(b - a);
    for (let i = a; i < b && !open; i++) {
      let peak = 0, sum = 0;
      const dark = voids && (voids.limit ?? Math.min(level[i], beyond[i]) - voids.depth);
      const reach = Math.floor(p.size[i] / 2 + 1);
      for (let k = -reach; k <= reach; k++) {
        const g = grey(i, k, r);
        if (g !== g) continue;
        const share = (g - beyond[i]) / (level[i] - beyond[i]);
        if (voids && g < dark) open = true;
        peak = Math.max(peak, share);
        sum += share;
      }
      thin[i - a] = peak >= 0.5 ? 1 : 0;
      // Close to the ends blur mixes in the full height of the layer, so the width is judged further inside.
      const inside = Math.min(i - a, b - 1 - i) >= Math.min(Math.ceil(2.5 * blur) + r, (b - a - 1) >> 1);
      if (!thin[i - a] && !(peak >= TRACE && (!inside || sum <= widest * peak))) line = false;
    }
    if (open) continue;
    if (line) { state.fill(LAYER, a, b); continue; }
    for (let i = a; i < b && thin[i - a]; i++) state[i] = LAYER;
    for (let i = b - 1; i >= a && thin[i - a]; i--) state[i] = LAYER;
  }
}

/**
 * How far the interruption by a void goes in column u of a layer with this centre and thickness: 2 if the void takes up a good
 * part of the thickness, 1 if it reaches into the layer, otherwise 0. `dark` tells the pixels of voids.
 */
function coverage(dark, u, centre, size, h) {
  const from = Math.max(0, Math.round(centre - size / 2)), to = Math.min(h - 1, Math.round(centre + size / 2));
  let count = 0, first = -1, last = -1;
  for (let v = from; v <= to; v++) if (dark(u, v)) { count++; if (first < 0) first = v; last = v; }
  if (count < 0.2 * size) return 0;
  const n = last - first + 1; // from edge to edge, because bright debris can lie in between
  let all = n; // with the parts beyond the layer: a void that mainly lies in the next layer only reaches into this one
  for (let v = from - 1; v >= 0 && dark(u, v); v--) all++;
  for (let v = to + 1; v < h && dark(u, v); v++) all++;
  if (n < 0.5 * all && count < 0.8 * size) return 0;
  return n >= 0.4 * size ? 2 : 1;
}

/** Columns in which a layer is interrupted by a void. Debris inside a void does not divide it. */
function coveredBy(p, map, w, h) {
  const depth = Uint8Array.from({ length: p.cols }, (_, i) => coverage((u, v) => map[v * w + u], p.from + i, p.centre[i], p.size[i], h));
  const out = new Uint8Array(p.cols);
  // A void counts up to where it hardly reaches into the layer any more, if it takes up a good part of it somewhere.
  for (const [k, a, b] of stretches(depth.map((x) => (x ? 1 : 0)))) if (k && depth.subarray(a, b).filter((x) => x === 2).length >= 0.4 * p.size[a]) out.fill(1, a, b);
  const all = stretches(out);
  all.forEach(([k, a, b], j) => { if (!k && j > 0 && j < all.length - 1 && b - a <= 0.5 * p.size[a]) out.fill(1, a, b); });
  for (const [k, a, b] of stretches(out)) if (k && b - a < 0.4 * p.size[a]) out.fill(0, a, b); // only touched by a void
  return out;
}

/**
 * The void in which a layer leaves the region, beyond its first (dir -1) or last measurement (dir 1): { from, to } in
 * columns, or null. Without a void that reaches the border, the layer may simply have ended.
 */
function voidAtBorder(p, dir, dark, mask, w, h) {
  const end = dir < 0 ? 0 : p.cols - 1, near = Array.from({ length: Math.min(NEAR, p.cols) }, (_, k) => end - dir * k);
  const centre = median(near.map((i) => p.centre[i])), size = median(near.map((i) => p.size[i])), row = Math.max(0, Math.min(h - 1, Math.round(centre)));
  const inside = (u) => u >= 0 && u < w && mask[row * w + u];
  let first = null, last = null;
  for (let u = p.from + end + dir; inside(u); u += dir) {
    if (coverage(dark, u, centre, size, h) === 2) { first ??= u; last = u; } else if (Math.abs(u - (last ?? p.from + end)) > (first === null ? 1.5 : 0.5) * size) break;
  }
  if (first === null || Math.abs(last - first) + 1 < Math.max(3, 0.2 * size)) return null;
  let border = last;
  while (inside(border + dir)) border += dir;
  if (Math.abs(border - last) > 0.5 * size) return null;
  return { from: Math.min(first, border), to: Math.max(first, border), centre };
}

/** Whether a void of `map` lies above or below the columns a to b - 1 of a layer, closer than the layer is thick and within reach of its glow. */
function besideVoid(p, a, b, map, w, h) {
  for (let i = a; i < b; i++) {
    const far = p.size[i] / 2 + Math.min(p.size[i], GLOW), from = Math.max(0, Math.round(p.centre[i] - far)), to = Math.min(h - 1, Math.round(p.centre[i] + far));
    for (let v = from; v <= to; v++) if (map[v * w + p.from + i]) return true;
  }
  return false;
}

/** Stretches in which the layer is missing, whatever is there instead: [first, last + 1]. */
const missing = (state) => stretches(state.map((k) => (k > LAYER && k < SKIP ? 1 : 0))).filter(([k]) => k).map(([, a, b]) => [a, b]);

/**
 * Interruptions of every layer between its first and its last measurement. Beyond them the layer may simply have ended, so
 * only a void that lies there at the border of the region counts.
 * @param limit grey level below which something is a void, or null to find it from the image
 * @param relative the same as a place on the scale from the darker phase (0) to the brighter one (1), or null
 * @param around map of voids. Their glow can make a darker layer beside them look interrupted, so nothing is judged there
 * @returns one entry per layer, or null where the contrast is too low: { length, faint, resolution, gaps: [{ start, end, parts: [{ kind, start,
 * end, v0, v1 }] }], ... }. Lengths and positions are working-frame pixels; `length` leaves out excluded areas and
 * the `faint` length on which the contrast is too low.
 * `onlyVoids` marks layers in which nothing but voids from the map could be recognised, because their contrast is too low.
 * `resolution` is the length below which interruptions can be missed, for each layer and typically, `voids` whether voids could be told apart,
 * `levels` the typical grey levels of the two phases. Where one layer was tracked as several pieces, the space between two
 * pieces is checked too and counts for the first of them.
 */
export function findGaps(layers, data, mask, { w, h }, { blurSigma = 0, limit = null, relative = null, around = null } = {}) {
  const grey = new Float64Array(w * (h + 1)), bad = new Int32Array(w * (h + 1));
  for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) { grey[i + w] = grey[i] + data[i]; bad[i + w] = bad[i] + (mask[i] ? 0 : 1); }
  const typical = (phase) => { const t = layers.filter((l) => l.phase === phase).map((l) => l.stats.median); return t.length ? median(t) : null; };
  const size = { A: typical('A'), B: typical('B') };
  const groups = chains(layers, w), joined = groups.map((g) => ({ ...layers[g[0]], samples: g.flatMap((k) => layers[k].samples) }));
  const parts = joined.map((l) => prepare(l, { grey, bad }, w, h, size[l.phase === 'A' ? 'B' : 'A'] ?? l.stats.median)), good = parts.filter(Boolean);
  if (!good.length) return { layers: layers.map(() => null), voids: false, resolution: null, levels: null };
  const typicalLevel = (pick) => median(good.flatMap((p) => p.sampled.map((i) => pick(p.level[i], p.beyond[i]))));
  const levels = { dark: typicalLevel(Math.min), bright: typicalLevel(Math.max) };
  const carried = relative === null ? limit : levels.dark + relative * (levels.bright - levels.dark);
  // A level carried over from another image can end up at black or below, where nothing could be recognised as a void.
  const voids = relative !== null && !(carried >= 2) ? null : voidLevel(good, carried, levels.dark);
  const blur = blurSigma ?? 0, edge = Math.max(2, Math.ceil(2.5 * blur) + 1), border = Math.ceil(1.5 * blur) + 1;
  const smoothing = (own) => SMOOTHING.find((r) => SURE * spread(own, r) < 0.5), width = {}, phases = {};
  for (const phase of ['A', 'B']) { phases[phase] = good.filter((p) => p.layer.phase === phase); width[phase] = smoothing(phases[phase]); }
  const least = (r) => Math.max(3, 2 * r + 1), sure = (r) => Math.max(least(r), Math.ceil(3 * blur));
  const found = layers.map(() => null);
  const resolutions = [];
  parts.forEach((p, n) => {
    // A layer can be fainter than the others of its phase, so it has to pass the test by itself as well.
    const own = p ? smoothing([p]) : undefined, judged = own !== undefined && width[p.layer.phase] !== undefined, r = judged ? Math.max(own, width[p.layer.phase]) : 1;
    const known = p && around ? coveredBy(p, around, w, h) : null; // voids found beforehand count even where the contrast is too low for the rest
    if (!judged && !known) return;
    resolutions.push(sure(r));
    const state = judged ? classify(p, r, voids, edge + r, border + r) : new Uint8Array(p.cols);
    const added = !judged ? new Uint8Array(p.cols) : addShort(state, p, r, voids, { edge, border }, (q) => Math.max(spread([p], q), spread(phases[p.layer.phase], q)), least);
    // Shorter pieces are noise: first islands inside an interruption, then interruptions.
    for (const [k, a, b] of stretches(state)) if (k === LAYER && a > 0 && b < p.cols && b - a < least(added[a - 1] || added[b] ? 0 : r) && state[a - 1] < SKIP && state[b] < SKIP) state.fill(state[a - 1], a, b);
    if (judged) keepThin(state, p, voids, blur);
    if (known) for (let i = 0; i < p.cols; i++) if (known[i] && state[i] !== SKIP) state[i] = VOID;
    if (around && !p.bright) for (const [a, b] of missing(state)) if (!state.subarray(a, b).includes(VOID) && besideVoid(p, a, b, around, w, h)) state.fill(SKIP, a, b);
    const gaps = [];
    let open = null;
    for (const [k, a, b] of stretches(state)) {
      if (k === LAYER || k === FAINT) open = null;
      if (k === LAYER || k >= SKIP) continue; // an interruption goes on behind an excluded area
      if (!open) gaps.push(open = { start: p.from + a - 0.5, end: 0, parts: [] });
      open.end = p.from + b - 0.5;
      if (added.subarray(a, b).includes(1) || known?.subarray(a, b).includes(1)) open.certain = true;
      open.parts.push({ kind: KIND[k], start: p.from + a - 0.5, end: open.end, v0: p.centre[a], v1: p.centre[b - 1] });
    }
    const size = (g) => g.parts.reduce((t, x) => t + x.end - x.start, 0), kept = gaps.filter((g) => size(g) >= least(g.certain ? 0 : r));
    // Blur makes a short void look like the other phase.
    for (const g of kept) if (size(g) < sure(g.certain ? 0 : r) && g.parts.every((x) => x.kind !== 'void')) for (const x of g.parts) x.kind = 'unclear';
    const ends = [-1, 1].map((dir) => {
      if (around) return voidAtBorder(p, dir, (u, v) => around[v * w + u], mask, w, h);
      if (!voids) return null;
      const i = dir < 0 ? 0 : p.cols - 1, level = voids.limit ?? Math.min(p.level[i], p.beyond[i]) - voids.depth; // as bright as the layers are at this end
      return voidAtBorder(p, dir, (u, v) => data[v * w + u] < level, mask, w, h);
    });
    groups[n].forEach((k, i) => {
      const from = layers[k].samples[0].u, next = groups[n][i + 1], to = next === undefined ? p.from + p.cols : layers[next].samples[0].u;
      let length = 0, faint = 0;
      for (let u = from; u < to; u++) { const s = state[u - p.from]; if (s < SKIP) length++; else if (s === FAINT) faint++; }
      const gaps = kept.filter((g) => g.start >= from - 0.5 && g.start < to - 0.5);
      ends.forEach((e, side) => {
        if (!e || i !== (side ? groups[n].length - 1 : 0)) return;
        const gap = { start: e.from - 0.5, end: e.to + 0.5, certain: true, parts: [{ kind: 'void', start: e.from - 0.5, end: e.to + 0.5, v0: e.centre, v1: e.centre }] };
        if (side) { gaps.push(gap); length += e.to - (p.from + p.cols - 1); } else { gaps.unshift(gap); length += p.from - e.from; }
      });
      found[k] = { length, faint, resolution: sure(r), ...(!judged && { onlyVoids: true }), gaps };
    });
  });
  return { layers: found, voids: !!voids || !!around, resolution: resolutions.length ? median(resolutions) : null, levels };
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
