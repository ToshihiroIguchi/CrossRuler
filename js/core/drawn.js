// Measure between coloured lines that somebody drew along the interfaces of a grey image.
import { LABEL } from './segment.js';
import { measure } from './measure.js';
import { chains } from './gaps.js';
import { detrendedRms, summarize } from './stats.js';

const FAINT = 14, CLEAR = 36; // colourfulness (0 to 255) of a pixel that may belong to a line, and that a line reaches at least
const FEW = 20; // coloured pixels below which an image counts as grey
const MOST = 0.65, SOME = 0.35; // share of the region that lines cover at most; beyond the second one other colour belongs to the image and stays
const BLOCK = 12; // columns over which the brightness on both sides of a line is averaged
const AGREE = 0.7; // share of such blocks, and of the spaces between lines, that have to agree
const SPREAD = 8, SHARE = 0.3; // compression spreads colour over a few px; weaker colour than this share of the strongest nearby is no line
const DIP = 0.75; // colour between two lines, as a share of that of the weaker one, that separates them
const MIXED = 0.35, PART = 48; // variation across a space between lines, as a share of the contrast, beyond which it holds more than one layer; columns averaged
const SAMPLES = 15; // columns at the end of a piece that give its direction

const median = (a) => summarize(a).median;
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/** Colourfulness of every pixel, the largest minus the smallest channel, or null if the image is grey. Hue does not matter. */
export function chromaOf(rgba) {
  const out = new Uint8Array(rgba.length / 4);
  let n = 0;
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
    out[i] = Math.max(r, g, b) - Math.min(r, g, b);
    if (out[i] >= CLEAR) n++;
  }
  return n >= FEW ? out : null;
}

/** Pixels that are drawn on, without the colour that compression spreads around them. */
function drawnPixels(ink, mask, w, h) {
  const most = (src, step, n, start, out) => {
    for (let a = 0; a < n; a++) {
      let m = 0;
      for (let k = Math.max(0, a - SPREAD); k <= Math.min(n - 1, a + SPREAD); k++) { const x = src[start + k * step]; if (x > m) m = x; }
      out[start + a * step] = m;
    }
  };
  const rows = new Float32Array(w * h), near = new Float32Array(w * h);
  for (let v = 0; v < h; v++) most(ink, 1, w, v * w, rows);
  for (let u = 0; u < w; u++) most(rows, w, h, u, near);
  return Uint8Array.from(ink, (x, i) => (mask[i] && x > Math.max(FAINT, SHARE * near[i]) ? 1 : 0));
}

/** Copy of an aligned region in which drawn pixels are filled from the grey pixels on both sides, the shorter way. */
function withoutInk(data, mask, drawn, w, h) {
  const near = new Uint8Array(w * h);
  for (let i = 0; i < drawn.length; i++) if (drawn[i]) {
    const u = i % w, v = (i - u) / w;
    for (let y = Math.max(0, v - 1); y <= Math.min(h - 1, v + 1); y++) for (let x = Math.max(0, u - 1); x <= Math.min(w - 1, u + 1); x++) near[y * w + x] = 1;
  }
  const out = Float32Array.from(data), size = new Int32Array(w * h).fill(w + h), free = (i) => mask[i] && !near[i];
  const fill = (start, step, n) => {
    for (let a = 0; a < n; a++) {
      if (!near[start + a * step]) continue;
      let b = a;
      while (b < n && near[start + b * step]) b++;
      const before = a > 0 && free(start + (a - 1) * step) ? data[start + (a - 1) * step] : NaN, behind = b < n && free(start + b * step) ? data[start + b * step] : NaN;
      if (before === before || behind === behind) for (let k = a; k < b; k++) {
        const i = start + k * step, t = (k - a + 1) / (b - a + 1);
        if (b - a >= size[i]) continue;
        size[i] = b - a;
        out[i] = before !== before ? behind : behind !== behind ? before : before + t * (behind - before);
      }
      a = b;
    }
  };
  for (let u = 0; u < w; u++) fill(u, w, h);
  for (let v = 0; v < h; v++) fill(v * w, 1, w);
  return out;
}

/** Places where drawn lines cross each column: { v, size }, with v the centre weighted by colourfulness. */
function crossings(ink, drawn, w, h) {
  const columns = [];
  for (let u = 0; u < w; u++) {
    const found = [], at = (v) => ink[v * w + u];
    for (let v = 0; v < h; v++) {
      if (!drawn[v * w + u]) continue;
      let b = v, peak = 0;
      while (b < h && drawn[b * w + u]) peak = Math.max(peak, at(b++));
      // Lines that nearly touch are separated where the colour falls below half the peak and clearly rises again.
      const cores = [];
      if (peak >= CLEAR) for (let a = v; a < b; a++) {
        if (at(a) < peak / 2) continue;
        const core = { from: a, to: a, top: 0 }, before = cores.at(-1);
        while (core.to < b && at(core.to) >= peak / 2) core.top = Math.max(core.top, at(core.to++));
        a = core.to;
        let dip = Infinity;
        for (let k = before?.to; k < core.from; k++) dip = Math.min(dip, at(k));
        if (before && dip > DIP * Math.min(before.top, core.top)) { before.to = core.to; before.top = Math.max(before.top, core.top); } else cores.push(core);
      }
      for (const { from, to } of cores) {
        let sum = 0, moment = 0;
        for (let k = Math.max(0, from - 1); k <= Math.min(h - 1, to); k++) { sum += at(k); moment += at(k) * k; } // the pixels beside a core are partly covered too
        found.push({ v: moment / sum, size: to - from });
      }
      v = b;
    }
    columns.push(found);
  }
  return columns;
}

/** Join crossings of neighbouring columns to pieces of lines: { us, vs }. */
function trace(columns, size) {
  const done = [];
  let live = [];
  columns.forEach((found, u) => {
    live = live.filter((p) => u - p.us.at(-1) <= 3 || (done.push(p), false));
    const pairs = live.flatMap((p) => found.map((c) => ({ p, c, d: Math.abs(c.v - p.vs.at(-1)) }))).filter((x) => x.d <= Math.max(1.5, size)).sort((a, b) => a.d - b.d);
    const used = new Set();
    for (const { p, c } of pairs) if (!used.has(p) && !used.has(c)) { used.add(p).add(c); p.us.push(u); p.vs.push(c.v); }
    for (const c of found) if (!used.has(c)) live.push({ us: [u], vs: [c.v] });
  });
  return [...done, ...live].filter((p) => p.us.length >= 3);
}

/** Direction of a piece at one of its ends. */
function slope({ us, vs }, end) {
  const x = end ? us.slice(-SAMPLES) : us.slice(0, SAMPLES), y = end ? vs.slice(-SAMPLES) : vs.slice(0, SAMPLES);
  const mx = x.reduce((a, b) => a + b) / x.length, my = y.reduce((a, b) => a + b) / y.length;
  let xx = 0, xy = 0;
  x.forEach((q, i) => { xx += (q - mx) ** 2; xy += (q - mx) * (y[i] - my); });
  return clamp(xy / xx, -1, 1);
}

/** Join pieces that continue each other across a gap of at most `longest` columns. Every end is used once, the best fit first. */
function join(pieces, longest, size) {
  const ends = pieces.map((p) => ({ first: p.us[0], last: p.us.at(-1), head: p.vs[0], tail: p.vs.at(-1), in: slope(p, false), out: slope(p, true) })), pairs = [];
  ends.forEach((a, i) => ends.forEach((b, j) => {
    const gap = b.first - a.last;
    if (i === j || gap < 1 || gap > longest) return;
    const step = b.head - a.tail, off = Math.min(Math.abs(step), Math.abs(step - gap * a.out), Math.abs(step - gap * b.in));
    if (off <= 1.5 + size / 2 + 0.1 * gap) pairs.push({ i, j, cost: gap + 3 * off });
  }));
  const next = new Map(), taken = new Set();
  for (const { i, j } of pairs.sort((a, b) => a.cost - b.cost)) if (!next.has(i) && !taken.has(j)) { next.set(i, j); taken.add(j); }
  return pieces.map((_, i) => i).filter((i) => !taken.has(i)).map((i) => {
    const line = { us: [], vs: [] };
    for (let k = i; k !== undefined; k = next.get(k)) { line.us.push(...pieces[k].us); line.vs.push(...pieces[k].vs); }
    return line;
  });
}

/** Side on which the image is brighter: 1 below the line, -1 above, 0 if this is not the same along the line; and the contrast. */
function brightSide(line, order, { data, mask, drawn, w, h }, size) {
  const { us, vs } = line, steps = [];
  const side = (u, from, dir, reach) => {
    let sum = 0, n = 0;
    for (let k = 0; k < reach; k++) {
      const v = Math.round(from + dir * (size / 2 + 1.5 + k)), i = v * w + u;
      if (v >= 0 && v < h && mask[i] && !drawn[i]) { sum += data[i]; n++; }
    }
    return n ? sum / n : NaN;
  };
  for (let i = 0; i < us.length; i += BLOCK) {
    let sum = 0, n = 0;
    for (let k = i; k < Math.min(us.length, i + BLOCK); k++) {
      const u = us[k], v = vs[k], others = order[u];
      const room = (dir) => clamp(Math.min(...others.filter((x) => (x - v) * dir > 1).map((x) => Math.abs(x - v)), 16) / 2, 2, 8);
      const d = side(u, v, 1, room(1)) - side(u, v, -1, room(-1));
      if (d === d) { sum += d; n++; }
    }
    if (n) steps.push(sum / n);
  }
  if (!steps.length) return { side: 0, step: 0 };
  const step = median(steps), sign = Math.sign(step);
  return { step: Math.abs(step), side: steps.filter((s) => Math.sign(s) === sign).length >= AGREE * steps.length ? sign : 0 };
}

/**
 * Lines as positions in every column: per column [{ v, side, line, bridged }], ordered across the layers. A short gap in a line is
 * bridged. A longer one is bridged only if the lines around it do not fit together without this line: where a layer is
 * interrupted, both of its lines are missing, and the bright and dark sides of the remaining lines still alternate.
 */
function complete(lines, w, short) {
  const columns = Array.from({ length: w }, () => []), wide = [];
  for (const line of lines) {
    const { us, vs, side } = line;
    us.forEach((u, i) => {
      columns[u].push({ v: vs[i], side, line, bridged: false });
      const to = us[i + 1], n = to - u - 1;
      if (!(n > 0)) return;
      const points = Array.from({ length: n }, (_, k) => [u + k + 1, { v: vs[i] + ((k + 1) / (n + 1)) * (vs[i + 1] - vs[i]), side, line, bridged: true }]);
      if (n <= short) for (const [x, p] of points) columns[x].push(p); else wide.push({ from: u, points });
    });
  }
  const sort = () => { for (const c of columns) c.sort((a, b) => a.v - b.v); };
  sort();
  const add = wide.filter(({ from, points }) => {
    const outer = columns[from];
    let fits = 0;
    for (const [u, { v }] of points) {
      const above = columns[u].findLast((p) => p.v < v)?.side ?? -outer[0].side, below = columns[u].find((p) => p.v > v)?.side ?? -outer.at(-1).side;
      if (above === -below) fits++;
    }
    return fits < 0.5 * points.length;
  });
  for (const { points } of add) for (const [u, p] of points) columns[u].push(p);
  sort();
  return columns;
}

/** Share of the spaces between lines that hold one layer only. A frame around several layers encloses both phases. */
function pureShare(columns, { data, mask, drawn, w }, size) {
  const spaces = new Map(), margin = size / 2 + 2;
  columns.forEach((c, u) => {
    for (let k = 1; k < c.length; k++) {
      const p = c[k - 1], q = c[k];
      if (!p.side || p.side !== -q.side) continue;
      if (!spaces.has(p.line)) spaces.set(p.line, new Map());
      const key = Math.floor(u / PART), parts = spaces.get(p.line);
      if (parts.get(key)?.below !== q.line) { if (parts.has(key)) continue; parts.set(key, { below: q.line, step: (p.line.step + q.line.step) / 2, sum: [], n: [], columns: 0 }); }
      const part = parts.get(key);
      part.columns++;
      for (let v = Math.ceil(p.v + margin); v <= q.v - margin; v++) {
        const i = v * w + u, r = Math.round(v - p.v);
        if (mask[i] && !drawn[i]) { part.sum[r] = (part.sum[r] ?? 0) + data[i]; part.n[r] = (part.n[r] ?? 0) + 1; }
      }
    }
  });
  let all = 0, pure = 0;
  for (const parts of spaces.values()) for (const p of parts.values()) {
    const rows = p.sum.map((x, r) => (p.n[r] >= p.columns / 2 ? x / p.n[r] : NaN)).filter((x) => x === x), { sd } = summarize(rows);
    all += p.columns;
    if (rows.length < 3 || sd <= MIXED * p.step) pure += p.columns;
  }
  return all ? pure / all : 0;
}

/** Find drawn lines in an aligned region. Returns null unless they run along the layers and enclose layers of alternating brightness. */
function findLines(view) {
  const { ink, drawn, w, h } = view, all = crossings(ink, drawn, w, h), sizes = all.flatMap((c) => c.map((x) => x.size));
  if (sizes.length < 0.5 * w) return null;
  const size = median(sizes), pieces = trace(all.map((c) => c.filter((x) => x.size <= 3 * size + 1)), size);
  // The lower quartile of the distances stands for the thinner one of the two phases.
  const near = pieces.length ? columnsOf(pieces, w).flatMap((c) => c.slice(1).map((v, i) => v - c[i])) : [];
  if (!near.length) return null;
  const thin = summarize(near.filter((_, i) => i % Math.ceil(near.length / 20000) === 0)), least = median(near.filter((x) => x <= thin.median));
  const short = Math.max(4, 2 * size, least / 2), lines = join(pieces, Math.max(short, Math.min(4 * least, 0.15 * w)), size).filter((l) => l.us.length >= Math.max(BLOCK, 5 * size));
  if (lines.reduce((t, l) => t + l.us.length, 0) < 0.5 * sizes.length) return null; // mostly text and other marks
  const order = columnsOf(lines, w);
  for (const l of lines) Object.assign(l, brightSide(l, order, view, size));
  const columns = complete(lines, w, short);
  let spaces = 0, sound = 0, used = 0;
  for (const c of columns) {
    let n = 0;
    for (let i = 1; i < c.length; i++) if (c[i].side && c[i].side === -c[i - 1].side) n++;
    spaces += Math.max(0, c.length - 1); sound += n;
    if (n) used++;
  }
  return used >= 0.5 * w && sound >= AGREE * spaces && pureShare(columns, view, size) >= AGREE ? { columns, short } : null;
}

function columnsOf(lines, w) {
  const out = Array.from({ length: w }, () => []);
  for (const { us, vs } of lines) us.forEach((u, i) => out[u].push(vs[i]));
  return out.map((c) => c.sort((a, b) => a - b));
}

/** Phase map with the interfaces exactly on the lines. The space between two lines that do not fit together is left out. */
function paint(columns, mask, w, h, brightIsA) {
  const prob = new Float32Array(w * h).fill(0.5), known = new Uint8Array(w * h);
  columns.forEach((c, u) => {
    for (let k = 0; k <= c.length && c.length; k++) {
      const p = c[k - 1], q = c[k], fits = !p || !q || p.side === -q.side, edge = Math.min(4, p && q ? (q.v - p.v) / 3 : 4);
      const from = p ? Math.max(0, Math.ceil(p.v)) : 0, to = q ? Math.min(h - 1, Math.ceil(q.v) - 1) : h - 1;
      for (let v = from; v <= to; v++) {
        const i = v * w + u, a = p ? v - p.v : Infinity, b = q ? q.v - v : Infinity, side = a <= b ? p.side : -q.side;
        if (!mask[i] || !side || (!fits && Math.min(a, b) > edge)) continue;
        // The slope puts the level 0.5 exactly on the line.
        prob[i] = 0.5 + (side > 0 === brightIsA ? 0.5 : -0.5) * Math.min(1, Math.min(a, b));
        known[i] = 1;
      }
    }
  });
  return { prob, mask: known };
}

/** Without strokes the setting tells which phase is the bright one, otherwise the painted grey levels. */
function brightPhase({ data, labels }, brightIsA) {
  const sum = [0, 0, 0, 0], n = [0, 0, 0, 0];
  labels?.forEach((l, i) => { sum[l] += data[i]; n[l]++; });
  return n[LABEL.A] && n[LABEL.B] ? sum[LABEL.A] / n[LABEL.A] > sum[LABEL.B] / n[LABEL.B] : brightIsA;
}

/** Interruptions in the form of findGaps: where the lines of a layer are missing. The grey level there tells voids. */
function interruptions(layers, { prob, mask }, data, { w, h }, { short, limit, relative }) {
  const box = (u, c, t) => {
    let sum = 0, n = 0;
    for (let v = Math.max(0, Math.round(c - t / 4)); v <= Math.min(h - 1, Math.round(c + t / 4)); v++) if (mask[v * w + u]) { sum += data[v * w + u]; n++; }
    return n ? sum / n : NaN;
  };
  const inside = { A: [], B: [] };
  for (const l of layers) for (const s of l.samples) { const g = box(s.u, (s.start + s.end) / 2, s.thickness); if (g === g) inside[l.phase].push(g); }
  const typical = ['A', 'B'].map((p) => median(inside[p])).filter((g) => g === g);
  const levels = typical.length === 2 ? { dark: Math.min(...typical), bright: Math.max(...typical) } : null;
  let dark = limit;
  if (dark === null && levels) {
    if (relative !== null) dark = levels.dark + relative * (levels.bright - levels.dark);
    else {
      const noise = 1.4826 * median(inside[levels.dark === median(inside.A) ? 'A' : 'B'].map((g) => Math.abs(g - levels.dark)));
      dark = levels.dark - Math.max(4 * noise, 0.25 * (levels.bright - levels.dark), 8);
    }
  }
  const voids = dark !== null && dark >= 2, found = layers.map(() => null);
  for (const group of chains(layers, w)) {
    const samples = group.flatMap((k) => layers[k].samples), sign = layers[group[0]].phase === 'A' ? 1 : -1, first = samples[0].u, last = samples.at(-1).u;
    const states = [];
    for (let u = first, k = 0; u <= last; u++) {
      while (k < samples.length - 2 && samples[k + 1].u <= u) k++;
      const a = samples[k], b = samples[k + 1] ?? a, t = b === a ? 0 : (u - a.u) / (b.u - a.u), at = (f) => f(a) + t * (f(b) - f(a));
      const c = at((s) => (s.start + s.end) / 2), size = at((s) => s.thickness), reach = Math.ceil(size / 2);
      let any = false, here = false;
      for (let v = Math.max(0, Math.round(c) - reach); v <= Math.min(h - 1, Math.round(c) + reach); v++) if (mask[v * w + u]) { any = true; if ((prob[v * w + u] - 0.5) * sign > 0) here = true; }
      const middle = mask[clamp(Math.round(c), 0, h - 1) * w + u], g = box(u, c, size);
      states.push({ u, c, state: here ? 'layer' : !any || !middle ? 'skip' : !voids ? 'unclear' : g < dark ? 'void' : 'filled' });
    }
    const gaps = [];
    for (let i = 0; i < states.length; i++) {
      if (['layer', 'skip'].includes(states[i].state)) continue;
      const parts = [], start = i;
      while (i < states.length && !['layer', 'skip'].includes(states[i].state)) {
        const a = i, { state: kind } = states[i];
        while (i < states.length && states[i].state === kind) i++;
        parts.push({ kind, start: states[a].u - 0.5, end: states[i - 1].u + 0.5, v0: states[a].c, v1: states[i - 1].c });
      }
      // The blurred border of a void has a grey level in between, which means nothing by itself.
      for (let k = 0; k < parts.length && parts.length > 1;) {
        const p = parts[k], to = parts[k - 1] ?? parts[k + 1];
        if (p.end - p.start >= 3) { k++; continue; }
        if (k) { to.end = p.end; to.v1 = p.v1; } else { to.start = p.start; to.v0 = p.v0; }
        parts.splice(k, 1);
      }
      if (i - start >= 3) gaps.push({ start: parts[0].start, end: parts.at(-1).end, parts });
    }
    group.forEach((k, i) => {
      const from = layers[k].samples[0].u, to = group[i + 1] === undefined ? last + 1 : layers[group[i + 1]].samples[0].u;
      found[k] = { length: states.filter((s) => s.u >= from && s.u < to && s.state !== 'skip').length, faint: 0, resolution: short, gaps: gaps.filter((g) => g.start >= from - 0.5 && g.start < to - 0.5) };
    });
  }
  return { layers: found, voids, resolution: found.length ? short : null, levels };
}

/** Bridged parts are straight, so they would make the interfaces look smoother than they are. */
function roughness(layer, columns) {
  const side = (key) => {
    const s = layer.samples.filter((x) => { const p = columns[x.u].find((q) => Math.abs(q.v - x[key]) < 0.05); return p && !p.bridged; });
    return detrendedRms(s.map((x) => x.u), s.map((x) => x[key]));
  };
  const both = [side('start'), side('end')].filter(Number.isFinite);
  return both.length ? both.reduce((a, b) => a + b) / both.length : NaN;
}

/**
 * Look for drawn lines in an aligned region. `ink` is the colourfulness, aligned in the same way.
 * @returns { data, found, solve }: the grey values without the drawings, whether something coloured was taken out, and the
 * measurement between the lines, or null if the lines do not follow the interfaces. It has the form of measure(), with
 * `gaps` as from findGaps and `seg` for the phase map.
 */
export function readDrawn(al, ink, settings, { brightIsA = true, voidLevel = 0, voidRelative = null, useDrawn = true } = {}) {
  const { w, h } = al.frame, mask = al.labels ? al.mask.map((m, i) => (al.labels[i] === LABEL.IGNORE ? 0 : m)) : al.mask;
  const drawn = drawnPixels(ink, al.mask, w, h);
  let covered = 0, clear = 0, area = 0;
  for (let i = 0; i < ink.length; i++) if (mask[i]) { area++; if (drawn[i]) covered++; if (ink[i] >= CLEAR) clear++; } else drawn[i] = 0;
  if (clear < FEW || covered > MOST * area) return { data: al.data, found: false, solve: null };
  const other = covered <= SOME * area; // whether colour that forms no lines is taken out
  const data = withoutInk(al.data, al.mask, drawn, w, h), none = { data: other ? data : al.data, found: other, solve: null };
  const lines = useDrawn ? findLines({ data: al.data, ink, drawn, mask, w, h }) : null;
  if (!lines) return none;
  const seg = paint(lines.columns, mask, w, h, brightPhase({ data, labels: al.labels }, brightIsA));
  const result = measure({ ...seg, data, frame: al.frame }, { ...settings, halfBand: 0, minThickness: settings.minThickness ?? 1, refine: false });
  if (!result.layers.length) return none;
  for (const l of result.layers) l.roughness = roughness(l, lines.columns);
  const gaps = interruptions(result.layers, seg, data, al.frame, { short: lines.short, limit: voidLevel > 0 ? voidLevel : null, relative: voidRelative });
  return { data, found: true, solve: { result, gaps, seg: { ...seg, field: null, simple: false, trained: false, forest: null, period: null, flattenSigma: null } } };
}
