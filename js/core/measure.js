// Turn a phase probability map into layer thickness measurements.
import { findHosts, withProfiles } from './kernels.js';
import { summarize, detrendedRms } from './stats.js';

const median = (a) => { const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Consecutive runs of equal state: 1 phase A, 2 phase B, 0 not measurable. */
function runsOf(state) {
  const runs = [];
  for (let v = 0, s = 0; v <= state.length; v++) {
    if (v === state.length || state[v] !== state[s]) { runs.push({ phase: state[s], a: s, b: v - 1 }); s = v; }
  }
  return runs;
}

function removeShortRuns(state, minLen) {
  for (;;) {
    const runs = runsOf(state);
    let k = -1, len = minLen;
    runs.forEach((r, i) => {
      if (r.phase === 0 || i === 0 || i === runs.length - 1) return;
      if (!runs[i - 1].phase || !runs[i + 1].phase) return;
      const l = r.b - r.a + 1;
      if (l < len) { len = l; k = i; }
    });
    if (k < 0) return runs;
    state.fill(runs[k - 1].phase, runs[k].a, runs[k].b + 1);
  }
}

// Error function (Abramowitz and Stegun 7.1.26).
function erf(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x < 0 ? -y : y;
}

const CORE = 0.4; // central share of a layer that defines its grey level

/** Crossing of a grey level nearest to a position, searched within [lo, hi]. */
function crossing(g, level, sign, near, lo, hi) {
  let best = NaN;
  for (let v = lo; v < hi; v++) {
    const d0 = (g[v] - level) * sign, d1 = (g[v + 1] - level) * sign;
    if (d0 <= 0 && d1 > 0) {
      const x = v + d0 / (d0 - d1);
      if (!(Math.abs(x - near) >= Math.abs(best - near))) best = x;
    }
  }
  return best;
}

/**
 * Interface position from the length of profile below the level inside a window centred on the interface.
 * With a single crossing this is that crossing; with noise it averages the competing crossings without bias.
 */
function centredCrossing(g, level, sign, start, half, m1, m2) {
  let e = start;
  for (let k = 0; k < 4; k++) {
    const lo = Math.max(m1, Math.floor(e - half)), hi = Math.min(m2, Math.ceil(e + half));
    let x = lo;
    for (let v = lo; v < hi; v++) {
      const d0 = (g[v] - level) * sign, d1 = (g[v + 1] - level) * sign;
      x += d0 <= 0 && d1 <= 0 ? 1 : d0 > 0 && d1 > 0 ? 0 : d0 <= 0 ? d0 / (d0 - d1) : d1 / (d1 - d0);
    }
    if (Math.abs(x - e) < 0.01) return x;
    e = x;
  }
  return e;
}

/** One line across the layers. profileAt averages planes over a band of columns. */
function scanLine(profileAt, prob, img, h, u, o) {
  const { out: [p, g], ok } = profileAt([prob, img], u, o.halfBand);
  const state = new Uint8Array(h);
  for (let v = 0; v < h; v++) state[v] = ok[v] ? (p[v] >= 0.5 ? 1 : 2) : 0;
  let runs = removeShortRuns(state, o.minThickness);
  for (const [a, b] of o.fill?.get(u) ?? []) {
    const k = runs.findIndex((r) => r.a === a && r.b === b);
    if (k > 0 && k < runs.length - 1 && runs[k].phase && runs[k - 1].phase && runs[k + 1].phase) { state.fill(runs[k - 1].phase, a, b + 1); runs = runsOf(state); }
  }
  runs = runs.filter((r, i, all) => r.phase || (i > 0 && i < all.length - 1));
  runs.forEach((r, i) => {
    const q = runs[i + 1], l = r.b - r.a + 1, c = Math.floor((l * (1 - CORE)) / 2);
    r.c0 = r.a + c;
    r.c1 = r.b - c;
    r.complete = i > 0 && i < runs.length - 1 && runs[i - 1].phase > 0 && runs[i + 1].phase > 0;
    if (i === 0) r.start = r.a - 0.5;
    r.end = r.b + 0.5;
    if (q) q.start = r.end;
    if (q && r.phase && q.phase) {
      const d0 = p[r.b] - 0.5, d1 = p[q.a] - 0.5;
      r.end = q.start = r.coarse = r.b + (d0 * d1 < 0 ? d0 / (d0 - d1) : 0.5);
    }
  });
  // An excluded area inside a layer leaves two halves. They are no layers of their own and are not followed.
  runs.forEach((r, i) => {
    const a = runs[i - 1], b = runs[i + 1];
    if (!r.phase && a?.phase && a.phase === b?.phase && r.b - r.a < a.b - a.a + b.b - b.a) a.skip = b.skip = true;
  });
  // A layer cut off by the region border may not show its plateau: borrow the level of its nearest sibling.
  runs.forEach((r, i) => {
    if (r.complete || !r.phase) return;
    const near = [i + 2, i - 2].find((j) => runs[j]?.phase === r.phase && runs[(i + j) / 2].phase);
    if (near !== undefined && r.b - r.a < 0.7 * (runs[near].b - runs[near].a)) r.borrowed = near;
  });
  // The blur width is fitted to a wider average, which carries less noise.
  const wide = o.halfBand >= 10 ? g : profileAt([img], u, 10).out[0];
  const holes = runs.filter((r) => !r.phase).map((r) => [r.a, r.b]); // excluded areas
  return { u, g, wide, runs, holes, lo: ok.indexOf(1), hi: ok.lastIndexOf(1) };
}

/**
 * Recover the unblurred level of every layer. Each core average is a mix of the layer and its neighbours whose
 * weights follow from the interface positions and the blur width; the mix is inverted by Gauss-Seidel sweeps.
 */
function trueLevels(runs, core, sigma) {
  const lev = core.slice();
  if (sigma > 0) {
    const k = 1 / (Math.SQRT2 * sigma), reach = 4 * sigma;
    // Share of the signal at the core of run i that comes from beyond the interface at x.
    const beyond = (r, x, side) => {
      let s = 0;
      for (let v = r.c0; v <= r.c1; v++) s += 0.5 * (1 - erf(side * (x - v) * k));
      return s / (r.c1 - r.c0 + 1);
    };
    const mix = runs.map((r, i) => {
      if (!r.phase || r.borrowed) return null;
      const w = [];
      let outer = 0;
      for (let j = i + 1, prev = beyond(r, r.end, 1); j < runs.length && runs[j].phase; j++) {
        const far = j + 1 < runs.length && runs[j + 1].phase && runs[j].end - r.c1 < reach ? beyond(r, runs[j].end, 1) : 0;
        w.push([j, prev - far]); outer += prev - far; prev = far;
        if (!far) break;
      }
      for (let j = i - 1, prev = beyond(r, r.start, -1); j >= 0 && runs[j].phase; j--) {
        const far = j > 0 && runs[j - 1].phase && r.c0 - runs[j].start < reach ? beyond(r, runs[j].start, -1) : 0;
        w.push([j, prev - far]); outer += prev - far; prev = far;
        if (!far) break;
      }
      return { w, own: Math.max(0.5, 1 - outer), outer }; // the floor limits noise amplification in very thin layers
    });
    for (let sweep = 0; sweep < 12; sweep++) {
      let moved = 0;
      mix.forEach((m, i) => {
        if (!m || !m.w.length || m.outer < 1e-6) return;
        let nb = 0;
        for (const [j, w] of m.w) nb += (w / m.outer) * lev[j];
        const next = nb + (core[i] - nb) / m.own;
        moved = Math.max(moved, Math.abs(next - lev[i]));
        lev[i] = next;
      });
      if (moved < 0.01) break;
    }
  }
  runs.forEach((r, i) => { if (r.borrowed !== undefined) lev[i] = lev[r.borrowed]; });
  return lev;
}

/** Grey value predicted at v, a position in or at the end of run i: constant levels joined by blurred steps. */
function modelAt(runs, lev, sigma, i, v) {
  const k = 1 / (Math.SQRT2 * Math.max(0.2, sigma)), reach = 4 * Math.max(0.5, sigma);
  let m = lev[i];
  for (let j = i; j + 1 < runs.length && runs[j + 1].phase && runs[j].end - v < reach; j++) {
    m += (lev[j + 1] - lev[j]) * 0.5 * (1 - erf((runs[j].end - v) * k));
  }
  for (let j = i; j > 0 && runs[j - 1].phase && v - runs[j].start < reach; j--) {
    m += (lev[j - 1] - lev[j]) * 0.5 * (1 - erf((v - runs[j].start) * k));
  }
  return m;
}

/** Move every interface of a line to where the profile meets the level expected at the interface
 * (midway between the two layers, plus the tails of nearby interfaces). */
function refineLine(line, g, sigma, minReach) {
  const { runs } = line, reach = Math.max(minReach, 1.5 * sigma);
  const place = (ends) => runs.forEach((r, i) => { if (runs[i + 1]) { r.end = ends[i]; runs[i + 1].start = ends[i]; } });
  place(runs.map((r) => r.coarse ?? r.end));
  const core = runs.map((r) => {
    let sum = 0;
    for (let v = r.c0; v <= r.c1; v++) sum += g[v];
    return sum / (r.c1 - r.c0 + 1);
  });
  let lev;
  for (let k = 0; k < (sigma > 0 ? 12 : 1); k++) {
    lev = trueLevels(runs, core, sigma);
    const ends = runs.map((r) => r.end);
    let moved = 0;
    for (let i = 0; i + 1 < runs.length; i++) {
      const r = runs[i], q = runs[i + 1];
      if (!r.phase || !q.phase) continue;
      const level = modelAt(runs, lev, sigma, i, r.end), sign = lev[i + 1] > lev[i] ? 1 : -1;
      const m1 = (r.a + r.b) >> 1, m2 = (q.a + q.b + 1) >> 1;
      const e = crossing(g, level, sign, r.coarse, Math.max(m1, Math.floor(r.coarse - reach)), Math.min(m2, Math.ceil(r.coarse + reach)));
      const next = Number.isNaN(e) ? r.coarse : centredCrossing(g, level, sign, e, Math.max(2, 1.5 * sigma), m1, m2);
      moved = Math.max(moved, Math.abs(next - ends[i]));
      ends[i] = next;
    }
    place(ends);
    if (moved < 0.01) break;
  }
  return lev;
}

/** Squared difference between a line and its model, over layers that lie fully inside the region. */
function modelResidual({ runs }, g, lev, sigma) {
  let ss = 0, n = 0;
  runs.forEach((r, i) => {
    if (!r.complete) return;
    for (let v = r.a; v <= r.b; v++) { ss += (g[v] - modelAt(runs, lev, sigma, i, v)) ** 2; n++; }
  });
  return [ss, n];
}

/** One blur width for the whole region: the value whose forward model reproduces the profiles best. */
function estimateBlur(lines, minReach) {
  const step = Math.max(1, Math.floor(lines.length / 40));
  const some = lines.filter((l, i) => i % step === step >> 1 && l.runs.some((r) => r.complete));
  const sizes = some.flatMap((l) => l.runs.filter((r) => r.complete).map((r) => r.end - r.start));
  if (!sizes.length) return 0;
  // Beyond this blur the thinner layers no longer carry enough information.
  const max = Math.max(0.6, 0.45 * Float64Array.from(sizes).sort()[Math.floor(sizes.length / 4)]);
  const cost = (sigma) => {
    let ss = 0, n = 0;
    for (const l of some) {
      const [a, b] = modelResidual(l, l.wide, refineLine(l, l.wide, sigma, minReach), sigma);
      ss += a; n += b;
    }
    return ss / n;
  };
  const N = 12, grid = Array.from({ length: N }, (_, i) => 0.3 * (max / 0.3) ** (i / (N - 1)));
  const c = grid.map(cost), k = c.indexOf(Math.min(...c));
  let lo = grid[Math.max(0, k - 1)], hi = grid[Math.min(N - 1, k + 1)];
  const phi = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - phi * (hi - lo), x2 = lo + phi * (hi - lo), f1 = cost(x1), f2 = cost(x2);
  while (hi - lo > 0.03) {
    if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - phi * (hi - lo); f1 = cost(x1); } else { lo = x1; x1 = x2; f1 = f2; x2 = lo + phi * (hi - lo); f2 = cost(x2); }
  }
  return (lo + hi) / 2;
}

/**
 * Blur width that follows from the steepness of the interfaces alone. It is rougher than estimateBlur, but patterns inside
 * the layers, which the model takes for the tails of a wide blur, do not affect it. Returns null without interfaces.
 */
function edgeWidth(lines) {
  const rise = [];
  for (const { g, runs } of lines) for (let i = 0; i + 1 < runs.length; i++) {
    const r = runs[i], q = runs[i + 1], v = Math.round(r.end);
    if (!r.phase || !q.phase || v < 1 || v + 1 >= g.length) continue;
    const mean = (x) => { let s = 0; for (let k = x.c0; k <= x.c1; k++) s += g[k]; return s / (x.c1 - x.c0 + 1); }, step = mean(q) - mean(r);
    if (step) rise.push((g[v + 1] - g[v - 1]) / step);
  }
  if (!rise.length) return null;
  // A step blurred by sigma rises by erf(1 / (sigma * sqrt(2))) between 1 px before and 1 px behind its middle.
  const share = median(rise);
  let lo = 0.1, hi = 1000;
  for (let k = 0; k < 40; k++) { const mid = Math.sqrt(lo * hi); if (erf(1 / (mid * Math.SQRT2)) > share) lo = mid; else hi = mid; }
  return lo;
}

/** `clean` are the lines that tell the blur. */
function refineAll(lines, o, clean = lines) {
  const blur = estimateBlur(clean, o.reach);
  for (const l of lines) refineLine(l, l.g, 0, o.reach);
  // If the interfaces are clearly steeper than the blur allows, or hardly show at all, something else was taken for blur.
  const edge = edgeWidth(lines), sure = edge === null || (blur <= 2 * edge + 2 && edge <= 10 * blur + 2), sigma = o.blurCorrection && sure ? blur : 0;
  for (const l of lines) {
    if (sigma > 0) {
      refineLine(l, l.g, sigma, o.reach);
      for (const r of l.runs) { r.start1 = r.start; r.end1 = r.end; }
    }
    refineLine(l, l.g, 0, o.reach);
    for (const r of l.runs) {
      r.shiftStart = sigma > 0 ? r.start1 - r.start : 0;
      r.shiftEnd = sigma > 0 ? r.end1 - r.end : 0;
    }
  }
  return { blur, blurSure: sure };
}

/**
 * Apply the blur correction to one layer. The bias caused by blur changes slowly along a layer, whereas the
 * correction found on a single line amplifies noise, so its running median is used.
 */
function applyShift(samples, window = 15) {
  const at = (key, i) => median(samples.slice(Math.max(0, i - window), i + window + 1).map((s) => s[key] ?? 0)); // no shift when interfaces were not refined
  return samples.map((s, i) => ({ ...s, start: s.start + at('shiftStart', i), end: s.end + at('shiftEnd', i) }))
    .filter((s) => s.end > s.start);
}

const overlap = (r, s) => Math.min(r.end, s.end) - Math.max(r.start, s.start);

/** Follow runs from line to line, starting at the most typical line and moving outwards. */
function track(lines, maxGap) {
  lines = lines.map((l) => ({ runs: l.runs.filter((r) => !r.skip) }));
  const freq = new Map();
  lines.forEach((l) => freq.set(l.runs.length, (freq.get(l.runs.length) || 0) + 1));
  const typical = [...freq].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const mid = (lines.length - 1) / 2;
  let seed = -1;
  lines.forEach((l, i) => { if (l.runs.length === typical && (seed < 0 || Math.abs(i - mid) < Math.abs(seed - mid))) seed = i; });
  const tracks = lines[seed].runs.map((r) => ({ phase: r.phase, lines: new Set([seed]), samples: [{ line: seed, ...r }] }));
  for (const dir of [1, -1]) {
    const last = new Map(tracks.filter((t) => t.samples.some((s) => s.line === seed)).map((t) => [t, { line: seed, start: t.samples[0].start, end: t.samples[0].end }]));
    for (let i = seed + dir; i >= 0 && i < lines.length; i += dir) {
      const live = [...last].filter(([, s]) => Math.abs(i - s.line) <= maxGap);
      const pairs = [];
      for (const r of lines[i].runs) {
        const hits = live.filter(([t, s]) => t.phase === r.phase && overlap(r, s) > 0.5 * Math.min(r.end - r.start, s.end - s.start));
        // One run covering several known layers means the layer between them is interrupted here.
        // Pieces that never shared a line are parts of one layer, not two layers.
        hits.sort((a, b) => b[0].lines.size - a[0].lines.size);
        if (hits.some(([t]) => [...t.lines].some((x) => t !== hits[0][0] && hits[0][0].lines.has(x)))) { r.merged = true; continue; }
        if (hits.length) pairs.push([overlap(r, hits[0][1]), r, hits[0][0]]); else pairs.push([0, r, null]);
      }
      const taken = new Set();
      pairs.sort((a, b) => b[0] - a[0]);
      for (const [, r, hit] of pairs) {
        let t = hit;
        if (!t || taken.has(t)) { t = { phase: r.phase, lines: new Set(), samples: [] }; tracks.push(t); }
        taken.add(t);
        t.samples.push({ line: i, ...r });
        t.lines.add(i);
        last.set(t, { line: i, start: r.start, end: r.end });
      }
    }
  }
  tracks.forEach((t) => t.samples.sort((a, b) => a.line - b.line));
  return joinTracks(tracks, maxGap);
}

/**
 * Join pieces of one layer that an interruption has separated: same phase, no shared line, same depth where they face.
 * Across more than maxGap lines the stack may have shifted, so another layer must span the gap and show by how much.
 */
export function joinTracks(tracks, maxGap) {
  const hosts = findHosts(tracks, 1 + Math.max(...tracks.map((t) => t.samples.at(-1).line)), maxGap);
  // Longer pieces come first and take in the shorter ones.
  const order = tracks.map((t, i) => ({ t, host: tracks[hosts[i]] })).sort((a, b) => b.t.samples.length - a.t.samples.length);
  for (const { t, host } of order) if (host) host.samples = [...host.samples, ...t.samples];
  const done = order.filter((x) => !x.host).map((x) => x.t);
  for (const t of done) t.samples.sort((a, b) => a.line - b.line);
  return done;
}

/**
 * Where a layer is interrupted, the run at its depth joins its two neighbours. Such runs belong to neither of them, and
 * they can outnumber the lines on which the layer is present, so they are taken out before the final tracking.
 */
function skipBridges(lines, layers, maxGap) {
  for (const { phase, samples } of layers) {
    for (let i = 0, j = 0; i < lines.length; i++) {
      while (j < samples.length - 1 && Math.abs(samples[j + 1].line - i) <= Math.abs(samples[j].line - i)) j++;
      const s = samples[j];
      if (s.line === i || Math.abs(s.line - i) > maxGap) continue;
      const r = lines[i].runs.find((x) => x.start < s.start && x.end > s.end);
      if (r?.phase && r.phase !== phase) r.skip = r.merged = true;
    }
  }
}

/**
 * Median thickness of every thin run that persists along the stack. Noise and pores also produce thin runs, but
 * those do not continue from line to line, whereas a real thin layer is found at the same depth on most lines.
 */
function persistentThin(lines, limit, maxGap) {
  const out = [];
  for (const t of track(lines, maxGap)) {
    const size = t.samples.filter((s) => s.complete).map((s) => s.end - s.start);
    if (size.length < 0.5 * lines.length) continue;
    const m = median(size);
    if (m < limit) out.push(m);
  }
  return out;
}

/** Pieces of an interrupted layer continue at the same depth and thickness, whereas scattered spots jump about. */
function aligned(samples) {
  const pieces = [];
  for (const s of samples) if (pieces.length && s.line - pieces.at(-1).at(-1).line <= 1) pieces.at(-1).push(s); else pieces.push([s]);
  if (pieces.length < 3) return false;
  const depth = (p) => median(p.map((s) => (s.start + s.end) / 2)), size = pieces.map((p) => median(p.map((s) => s.end - s.start)));
  const jumps = pieces.slice(1).map((p, i) => Math.abs(depth(p.slice(0, 5)) - depth(pieces[i].slice(-5)))), typical = median(size);
  return median(jumps) < 0.1 * typical + 0.25 && median(size.map((x) => Math.abs(x - typical))) < 0.1 * typical + 0.25;
}

const PIECE = 0.1; // share of the lines on which the other end of a layer is found at least

/** Whether an excluded area hides a part of the layer on a line, where `near` is its closest sample. */
const hidden = (line, near) => line.holes.some(([a, b]) => a < near.end && b > near.start);

/** A layer is found on a fair share of all lines, and on many of the lines between its ends or in aligned pieces. */
function isLayer(samples, lines, share) {
  if (samples.length < share * lines.length) return false;
  let open = samples.length; // lines between its ends on which no excluded area hides it
  for (let k = 1; k < samples.length; k++) for (let i = samples[k - 1].line + 1; i < samples[k].line; i++) if (!hidden(lines[i], samples[k - 1])) open++;
  return samples.length >= 0.4 * open || aligned(samples);
}

/**
 * Leave out measurements that the bright glow around a void has displaced. In the glow the darker phase passes the level
 * midway between the phases on a gentle slope, away from the real interface. So a measurement is dropped if a void is near and one of
 * its interfaces is both much less steep than usual and shifted into the darker phase, compared with sound places beside it.
 * A layer that really becomes thicker beside a void keeps its steep interfaces and stays. `voids` is a map of voids that were
 * filled in `data`; measurements across them are left out as well.
 */
function withoutGlow(samples, lines, { data, mask, frame: { w, h }, voids }, width) {
  if (voids) { // known and filled: only what reaches around them counts
    const inside = ({ line, start, end }) => { for (let v = Math.ceil(start) + 1; v < end - 1; v++) if (voids[v * w + lines[line].u]) return true; return false; };
    samples = samples.filter((s) => !inside(s));
    if (!samples.length) return samples;
  }
  const n = samples.length, near = (a, i) => median(a.slice(Math.max(0, i - 15), i + 16)), d = Math.max(1.5, 1.5 * width);
  const core = (g, r) => { let sum = 0; for (let v = r.c0; v <= r.c1; v++) sum += g[v]; return sum / (r.c1 - r.c0 + 1); };
  const own = [], next = [];
  for (const s of samples) {
    const { g, runs } = lines[s.line], k = runs.findIndex((r) => r.a === s.a && r.b === s.b), beside = [runs[k - 1], runs[k + 1]].filter(Boolean);
    own.push(core(g, s));
    next.push(beside.length ? beside.reduce((t, r) => t + core(g, r), 0) / beside.length : own.at(-1));
  }
  const bright = median(own) > median(next) ? 1 : -1, size = median(samples.map((s) => s.end - s.start)), limit = Math.max(1, 0.1 * size);
  const doubtful = new Uint8Array(n), inVoid = new Uint8Array(n);
  /** Grey level of voids: as far below the darker phase as the brighter one is above it. */
  const darkAt = (i) => { const a = near(own, i), b = near(next, i); return Math.min(a, b) - Math.max(8, Math.abs(a - b)); };
  for (const [key, side] of [['start', -1], ['end', 1]]) {
    const at = (g, x) => { const c = Math.max(0, Math.min(h - 1, x)), v = Math.min(h - 2, Math.floor(c)); return g[v] + (c - v) * (g[v + 1] - g[v]); };
    const rise = samples.map((s) => { const { g } = lines[s.line]; return bright * side * (at(g, s[key] - d) - at(g, s[key] + d)); }), usual = median(rise);
    const place = samples.map((s) => s[key]), steep = samples.map((_, i) => i).filter((i) => rise[i] >= 0.6 * usual && Math.abs(place[i] - near(place, i)) < size / 3);
    if (!(usual > 0) || !steep.length) continue;
    const shift = samples.map((s, i) => {
      const k = steep.findIndex((j) => j > i), m = k < 0 ? steep.length : k;
      const places = [steep.slice(Math.max(0, m - 5), m), steep.slice(m, m + 5)].filter((x) => x.length).map((x) => median(x.map((j) => samples[j][key])));
      return bright * side * (s[key] - places.reduce((p, q) => p + q) / places.length);
    });
    // Noise also flattens and moves interfaces, but not by more than it usually does and not on several lines in a row.
    // Lines on which the layer was lost altogether count too. Right at the void the glow can be steep, so a third is enough.
    const far = Math.max(limit, 4 * 1.4826 * median(shift.map(Math.abs)));
    for (let i = 0, j; i < n; i = j + 1) {
      j = i;
      if (shift[i] <= far) continue;
      while (j + 1 < n && shift[j + 1] > far) j++;
      const before = i ? samples[i - 1].line : -1, after = j + 1 < n ? samples[j + 1].line : lines.length;
      if (after - before > 3 && 3 * rise.slice(i, j + 1).filter((x) => x < 0.6 * usual).length >= j + 1 - i) doubtful.fill(1, i, j + 1);
    }
    // Where the glow hides the layer behind a void, the void looks like a part of the darker phase.
    if (bright < 0) samples.forEach((s, i) => {
      if (-shift[i] <= far) return;
      const { g } = lines[s.line], [a, b] = [s[key], s[key] + side * shift[i]].sort((p, q) => p - q);
      let sum = 0, count = 0;
      for (let v = Math.max(0, Math.ceil(a)); v <= Math.min(h - 1, b); v++) { sum += g[v]; count++; }
      if (count && sum / count < darkAt(i)) inVoid[i] = 1;
    });
  }
  if (!doubtful.includes(1) && !inVoid.includes(1)) return samples;
  /** Whether something clearly darker than both phases lies within about two layers. */
  const reach = Math.ceil(2 * size);
  const voidNear = (i) => {
    const dark = voids ? 0 : darkAt(i), { start, end } = samples[i], u = lines[samples[i].line].u;
    for (let v = Math.max(1, Math.floor(start) - reach); v <= Math.min(h - 2, end + reach); v++) for (let x = Math.max(1, u - reach); x <= Math.min(w - 2, u + reach); x++) {
      const c = v * w + x;
      if (voids) { if (voids[c]) return true; continue; }
      if (!mask[c] || data[c] >= dark) continue;
      let sum = 0, count = 0; // a single dark pixel can be noise
      for (let q = -w; q <= w; q += w) for (let p = -1; p <= 1; p++) if (mask[c + q + p]) { sum += data[c + q + p]; count++; }
      if (count > 4 && sum / count < dark) return true;
    }
    return false;
  };
  return samples.filter((_, i) => !inVoid[i] && !(doubtful[i] && voidNear(i)));
}

/** Put layers in their order across the stack and name them by phase and number. */
export function numberLayers(layers) {
  const no = { A: 0, B: 0 };
  layers.sort((a, b) => a.center - b.center).forEach((l) => { l.id = `${l.phase}${++no[l.phase]}`; });
  return layers;
}

/**
 * A piece that is too patchy to be a layer by itself can be the other end of one: it has the same phase and thickness, lies at
 * the same depth where both face each other, and together they make a layer. It is then added to that layer. Pieces that
 * overlap by more than a few lines run beside each other.
 */
export function goesOn(phase, samples, layers, lines, share) {
  if (samples.length < Math.max(5, PIECE * lines.length)) return false;
  const depth = (a) => median(a.map((s) => (s.start + s.end) / 2)), size = (a) => median(a.map((s) => s.end - s.start)), own = size(samples);
  for (const layer of layers) {
    const other = layer.all, thick = size(other);
    if (layer.t.phase !== phase || Math.abs(own - thick) > 0.25 * thick) continue;
    const [a, b] = samples[0].line < other[0].line ? [samples, other] : [other, samples];
    const used = new Set(other.map((s) => s.line)), added = samples.filter((s) => !used.has(s.line));
    if (b[0].line < a.at(-1).line - 3 || b[0].line - a.at(-1).line > 0.25 * lines.length || Math.abs(depth(a.slice(-7)) - depth(b.slice(0, 7))) > 0.25 * thick) continue;
    const both = [...other, ...added].sort((p, q) => p.line - q.line);
    if (!isLayer(both, lines, share)) continue;
    layer.all = both;
    return true;
  }
  return false;
}

/**
 * @returns layers ordered across the stack. Positions are in working-frame pixels, thickness in the same
 * unit; the caller applies the physical scale. Without opts.minThickness the limit is chosen from the image:
 * defaultMin, or less when thinner layers persist along the stack. hiddenThin counts persistent layers below a given limit.
 */
export const measure = (region, opts = {}) => withProfiles([region.prob, region.data], region.mask, region.frame.w, region.frame.h, (profileAt) => measureLayers(region, profileAt, opts));

function measureLayers({ prob, data, mask, frame, voids = null }, profileAt, opts) {
  const { w, h } = frame;
  const o = {
    lines: 200, halfBand: 1, minThickness: null, defaultMin: 3, refine: true, blurCorrection: true, minContinuity: 0.15, ...opts,
  };
  const count = Math.max(1, Math.min(o.lines, w)), maxGap = Math.max(5, Math.ceil(count * 0.25));
  const scan = (minThickness, fill = null) => {
    const found = [];
    for (let k = 0; k < count; k++) {
      const u = Math.min(w - 1, Math.floor(((k + 0.5) * w) / count));
      const line = scanLine(profileAt, prob, data, h, u, { ...o, minThickness, fill });
      if (line.runs.some((r) => r.phase)) found.push(line);
    }
    return found;
  };
  let lines = scan(1);
  if (!lines.length) return { layers: [], lines: [] };
  if (o.refine) for (const l of lines) refineLine(l, l.g, 0, 3); // labels alone are too coarse to judge thin layers
  // Half the thinnest layer leaves room for its variation along the stack.
  const thin = persistentThin(lines, o.minThickness ?? 2 * o.defaultMin, maxGap);
  const hiddenThin = o.minThickness ? thin.length : 0;
  o.minThickness = o.minThickness ?? Math.max(1, Math.min(o.defaultMin, ...thin.map((t) => t / 2)));
  o.reach = o.reach ?? Math.max(3, o.minThickness);
  if (o.minThickness > 1) lines = scan(o.minThickness);

  // Spots that do not continue along the stack are no layers: give them back to the layer around them.
  const real = [], spots = [], fill = new Map();
  for (const t of track(lines, maxGap)) if (t.phase) (isLayer(t.samples, lines, o.minContinuity) ? real : spots).push(t);
  for (const t of spots) for (const s of t.samples) {
    const { runs, u } = lines[s.line], k = runs.findIndex((r) => r.a === s.a && r.b === s.b), size = s.b - s.a;
    if (k <= 0 || k >= runs.length - 1 || size > runs[k - 1].b - runs[k - 1].a || size > runs[k + 1].b - runs[k + 1].a) continue;
    if (!fill.has(u)) fill.set(u, []);
    fill.get(u).push([s.a, s.b]);
  }
  if (fill.size) lines = scan(o.minThickness, fill);
  skipBridges(lines, real, maxGap);

  const scanned = lines.map((l) => l.runs);
  const follow = (clean) => {
    lines.forEach((l, i) => { l.runs = scanned[i]; for (const r of l.runs) if (!r.skip) r.merged = false; });
    const { blur, blurSure } = o.refine ? refineAll(lines, o, clean) : { blur: null, blurSure: true }; // known even if it is not corrected for
    for (const l of lines) l.runs = l.runs.filter((r) => r.phase && r.end > r.start);
    // The glow around voids also passes for a wide blur, so the steepness of the interfaces tells how wide they are.
    const width = o.refine ? Math.min(blur, edgeWidth(lines) ?? blur) : 0, found = [], glow = new Set();
    const pieces = track(lines, maxGap).map((t) => ({ t, all: applyShift(t.samples.filter((s) => s.complete)) })).filter(({ all }) => all.length);
    const whole = pieces.filter(({ all }) => isLayer(all, lines, o.minContinuity)), rest = pieces.filter((p) => !whole.includes(p));
    const dropped = rest.length - rest.filter(({ t, all }) => goesOn(t.phase, all, whole, lines, o.minContinuity)).length;
    for (const { t, all } of whole) {
      const good = o.refine ? withoutGlow(all, lines, { data, mask, frame, voids }, width) : all;
      if (good.length < all.length) { const kept = new Set(good); for (const s of all) if (!kept.has(s)) glow.add(s.line); }
      if (good.length) found.push({ t, good });
    }
    return { blur, blurSure, found, dropped, glow };
  };
  let result = follow(lines);
  // Glow makes the blur look wider than it is, so the blur is estimated again without the lines that show it.
  if (result.glow.size) {
    const clean = lines.filter((_, i) => !result.glow.has(i));
    if (clean.length >= 0.25 * lines.length) result = follow(clean);
  }
  const { blur, blurSure, found, dropped } = result, blurSigma = o.blurCorrection && blurSure ? blur : null;
  const layers = [];
  for (const { t, good } of found) {
    // Lines on which this layer could have been measured, judged at its nearest known position.
    let possible = 0, inside = 0, j = 0;
    const filled = (i, v) => voids && v >= 0 && v < frame.h && voids[v * w + lines[i].u]; // a void, so the layer could not be there
    for (let i = 0; i < lines.length; i++) {
      while (j < good.length - 1 && Math.abs(good[j + 1].line - i) <= Math.abs(good[j].line - i)) j++;
      const v = Math.round((good[j].start + good[j].end) / 2);
      const run = lines[i].runs.find((r) => r.start <= v && r.end >= v);
      if (run && (run.complete || run.merged || run.phase !== t.phase)) possible++;
      const { lo, hi } = lines[i];
      if (lo < good[j].start - 1 && hi > good[j].end + 1 && (good[j].line === i || !(hidden(lines[i], good[j]) || filled(i, v)))) inside++;
    }
    const x = good.map((s) => lines[s.line].u);
    layers.push({
      phase: t.phase === 1 ? 'A' : 'B',
      center: good.reduce((s, r) => s + (r.start + r.end) / 2, 0) / good.length,
      continuity: Math.min(1, good.length / Math.max(1, possible)),
      coverage: good.length / lines.length,
      seen: Math.min(1, good.length / Math.max(1, inside)), // coverage of the lines that reach across the layer inside the region
      samples: good.map((s, i) => ({ u: x[i], start: s.start, end: s.end, thickness: s.end - s.start })),
      stats: summarize(good.map((s) => s.end - s.start)),
      roughness: (detrendedRms(x, good.map((s) => s.start)) + detrendedRms(x, good.map((s) => s.end))) / 2,
    });
  }
  numberLayers(layers);
  return { layers, lines: lines.map((l) => l.u), fragments: Math.max(dropped, spots.length), blurSigma, blur, blurSure, minThickness: o.minThickness, hiddenThin };
}
