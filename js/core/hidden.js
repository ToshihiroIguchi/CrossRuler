// Find stacks of fine layers that a result has missed, for example because thick surroundings took the place of the phases.

const BLOCK = 20, APART = 2; // columns averaged into one profile, and the distance in blocks of compared profiles
const REACH = 32; // half the height of the window in which stripes are looked for
const NEAR = 2; // blocks on each side that are judged together
const MIN_R = 0.4; // correlation of the profiles from which stripes are accepted
const EDGE = 4; // rows around a known interface that are left out, because its strong signal would hide the rest
const TILTS = [0, -1, 1, -2, 2, -3, 3, -4, 4]; // rows by which stripes may climb from one compared profile to the next

/**
 * Cells (blocks of columns by rows) where a stripe pattern continues along the region away from the interfaces found so far.
 * Profiles of separate blocks are compared: noise, grains and pores differ from block to block, fine layers do not.
 * Stripes may climb by `tilt` rows per compared distance. A `step` above 1 merges rows and so finds wider stripes.
 */
export function stripeMap(data, mask, w, h, layers = [], tilt = 0, step = 1) {
  const gw = Math.floor(w / BLOCK), n = Math.floor(h / step), cells = new Uint8Array(gw * n);
  const slope = new Float32Array(gw * n), ok = new Uint8Array(gw * n);
  const climb = (u) => Math.round((tilt * (u - w / 2)) / (BLOCK * APART));
  let valid = 0, hits = 0;
  for (let b = 0; b < gw; b++) {
    const sum = new Float64Array(n), num = new Uint16Array(n);
    for (let u = b * BLOCK; u < (b + 1) * BLOCK; u++) {
      const c = climb(u);
      for (let v = Math.max(0, -c), e = Math.min(n * step, h - c); v < e; v++) {
        const i = (v + c) * w + u;
        if (mask[i]) { const k = Math.floor(v / step); sum[k] += data[i]; num[k]++; }
      }
    }
    // Differences between rows remove slow changes of brightness.
    for (let v = 0; v + 1 < n; v++) if (Math.min(num[v], num[v + 1]) >= 0.75 * BLOCK * step) { slope[v * gw + b] = sum[v + 1] / num[v + 1] - sum[v] / num[v]; ok[v * gw + b] = 1; valid++; }
  }
  for (const { samples } of layers) for (let b = 0; b < gw; b++) {
    const mid = (b + 0.5) * BLOCK, s = samples.reduce((p, q) => (Math.abs(q.u - mid) < Math.abs(p.u - mid) ? q : p));
    if (Math.abs(s.u - mid) > BLOCK) continue;
    for (const e of [s.start, s.end]) {
      const y = e - climb(s.u), from = Math.floor(Math.round(y) / step) - EDGE;
      for (let v = Math.max(0, from); v < Math.min(n, y / step + EDGE); v++) ok[v * gw + b] = 0;
    }
  }
  const total = new Float64Array(n), xy = new Float64Array(n + 1), xx = new Float64Array(n + 1), yy = new Float64Array(n + 1), pairs = new Float64Array(n + 1);
  for (let b = 0; b < gw; b++) {
    // The window keeps its width at the sides of the region, where it reaches further inwards.
    const from = Math.max(0, Math.min(b - NEAR, gw - 1 - 2 * NEAR)), to = Math.min(gw - 1, from + 2 * NEAR);
    for (let v = 0; v < n; v++) {
      let p = 0, q = 0, r = 0, m = 0;
      total[v] = 0;
      for (let c = from; c <= to; c++) {
        const i = v * gw + c, j = i + APART;
        if (!ok[i]) continue;
        total[v] += slope[i];
        if (c + APART <= to && ok[j]) { p += slope[i] * slope[j]; q += slope[i] ** 2; r += slope[j] ** 2; m++; }
      }
      xy[v + 1] = xy[v] + p; xx[v + 1] = xx[v] + q; yy[v + 1] = yy[v] + r; pairs[v + 1] = pairs[v] + m;
    }
    for (let v = 0; v < n; v++) {
      const a = Math.max(0, v - REACH), z = Math.min(n, v + REACH + 1), count = pairs[z] - pairs[a];
      if (!ok[v * gw + b] || z - a < REACH || count < 1.5 * (z - a)) continue;
      const r = (xy[z] - xy[a]) / Math.sqrt((xx[z] - xx[a]) * (yy[z] - yy[a]) + 1e-9);
      if (r < MIN_R || r * Math.sqrt(count / 2) < 4) continue;
      // Bright and dark stripes alternate; a few odd edges do not make a stack.
      let power = 0, turns = 0, sign = 0;
      for (let k = a; k < z; k++) power += total[k] ** 2;
      const limit = 0.5 * Math.sqrt(power / (z - a));
      for (let k = a; k < z; k++) if (Math.abs(total[k]) > limit && Math.sign(total[k]) !== sign) { sign = Math.sign(total[k]); turns++; }
      if (turns >= 6) { cells[v * gw + b] = 1; hits++; }
    }
  }
  return { cells, gw, hits, valid, climb };
}

/**
 * Pixel mask of the stacks of missed layers with the share of cells where stripes show and of the region it fills; null
 * when there are none. Stripes are followed at several tilts, because the angle of the region may be slightly off.
 */
export function hiddenStack(data, mask, w, h, layers, { tilts = TILTS, step = 1 } = {}) {
  const maps = tilts.map((t) => stripeMap(data, mask, w, h, layers, t, step));
  // A tilt has to show clearly more stripes than none.
  const { cells, gw, valid, climb } = maps.reduce((a, b) => (b.hits > (a === maps[0] ? 1.2 : 1) * a.hits ? b : a));
  const seen = new Uint8Array(cells.length), out = new Uint8Array(mask.length);
  const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1];
  let covered = 0;
  for (let i = 0; i < cells.length; i++) {
    if (!cells[i] || seen[i]) continue;
    const part = [i], top = new Array(gw).fill(Infinity), end = new Array(gw).fill(-1);
    seen[i] = 1;
    for (let k = 0; k < part.length; k++) {
      const j = part[k], u = j % gw, v = (j - u) / gw;
      top[u] = Math.min(top[u], v); end[u] = Math.max(end[u], v);
      for (const q of [u > 0 ? j - 1 : -1, u < gw - 1 ? j + 1 : -1, j - gw, j + gw]) if (q >= 0 && q < cells.length && cells[q] && !seen[q]) { seen[q] = 1; part.push(q); }
    }
    const from = end.findIndex((v) => v >= 0), to = end.length - 1 - end.slice().reverse().findIndex((v) => v >= 0);
    if (part.length < 0.05 * valid || to - from < Math.min(2 * NEAR, gw - 1)) continue;
    covered += part.length;
    // The outline of a stack is smoothed along the layers.
    for (let u = from * BLOCK; u < (to === gw - 1 ? w : (to + 1) * BLOCK); u++) {
      const b = Math.min(to, Math.floor(u / BLOCK)), a = Math.max(from, b - 2), z = Math.min(to, b + 2) + 1;
      const c = climb(u), last = Math.min(h - 1, (middle(end.slice(a, z)) + 1) * step - 1 + c);
      for (let v = Math.max(0, middle(top.slice(a, z)) * step + c); v <= last; v++) out[v * w + u] = mask[v * w + u];
    }
  }
  if (!covered) return null;
  const count = (m) => m.reduce((t, x) => t + (x ? 1 : 0), 0);
  return { mask: out, share: covered / valid, fill: count(out) / count(mask) };
}

/** Ids of the layers that were laid across a stack of missed layers. */
export const acrossStack = (layers, stack, w) => (stack ? layers.filter(({ samples }) => {
  let n = 0, inside = 0;
  for (const s of samples) for (let v = Math.max(0, Math.ceil(s.start)); v < s.end; v += 2) { n++; inside += stack.mask[v * w + s.u] ?? 0; }
  return inside > 0.3 * n;
}).map((l) => l.id) : []);

/**
 * Step of brightness at one interface of a layer, as its mean and spread along the layer; null if too little of it can be
 * read. It is read a few columns beside each sample, because noise at the sample itself helped to place the interface there.
 */
function stepAt({ samples }, side, data, mask, w, h) {
  const steps = [];
  for (const s of samples) for (const u of [s.u - 8, s.u + 8]) {
    const [near, far] = s.thickness < 8 ? [0, 1] : [1, 3]; // rows on each side that are compared; they stay inside thin layers
    const y = Math.round(s[side]);
    if (u < 1 || u > w - 2 || y < 4 || y > h - 5) continue;
    let d = 0, whole = true;
    for (let x = u - 1; x <= u + 1; x++) for (let k = near; k <= far; k++) {
      const i = (y + k) * w + x, j = (y - 1 - k) * w + x;
      if (!mask[i] || !mask[j]) whole = false;
      d += data[i] - data[j];
    }
    if (whole) steps.push(d);
  }
  if (steps.length < 10) return null;
  const mean = steps.reduce((t, d) => t + d, 0) / steps.length;
  return { mean: Math.abs(mean), sd: Math.sqrt(steps.reduce((t, d) => t + (d - mean) ** 2, 0) / steps.length) };
}
const noStep = (step) => !!step && step.mean < 0.25 * step.sd;

/** Layers without a step of brightness at both interfaces. Flattening leaves such halos beside strong edges. */
export const haloLayers = (layers, data, mask, w, h) => layers.filter((l) => ['start', 'end'].some((side) => noStep(stepAt(l, side, data, mask, w, h))));

/**
 * Ids of the layers at both ends that nothing encloses on their outer side: uniform surroundings of a stack, inside which
 * flattening produced an interface that the image does not show. Faint interfaces of thin or rough layers can look alike,
 * so the step also has to be small compared with the one on the inner side, and the layer thicker than the others are.
 */
export function openLayers(layers, data, mask, w, h) {
  const steps = layers.map((l) => ['start', 'end'].map((side) => stepAt(l, side, data, mask, w, h)));
  const sound = layers.filter((l, i) => !steps[i].some(noStep)).map((l) => l.stats.median).sort((a, b) => a - b);
  const typical = sound.length ? sound[sound.length >> 1] : 0;
  const open = (i, outer) => {
    const out = steps[i][outer], inner = steps[i][1 - outer];
    return noStep(out) && !!inner && out.mean < 0.25 * inner.mean && layers[i].stats.median > 1.5 * typical;
  };
  let a = 0, b = layers.length;
  while (a < b && open(a, 0)) a++;
  while (b > a && open(b - 1, 1)) b--;
  return [...layers.slice(0, a), ...layers.slice(b)].map((l) => l.id);
}
