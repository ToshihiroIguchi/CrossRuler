// Find stacks of fine layers that a result has missed, for example because thick surroundings took the place of the phases.

const BLOCK = 20, APART = 2; // columns averaged into one profile, and the distance in blocks of compared profiles
const REACH = 32; // half the height of the window in which stripes are looked for
const NEAR = 2; // blocks on each side that are judged together
const MIN_R = 0.4; // correlation of the profiles from which stripes are accepted
const EDGE = 4; // rows around a known interface that are left out, because its strong signal would hide the rest

/**
 * Cells (blocks of columns by rows) where a stripe pattern continues along the region away from the interfaces found so far.
 * Profiles of separate blocks are compared: noise, grains and pores differ from block to block, fine layers do not.
 */
export function stripeMap(data, mask, w, h, layers = []) {
  const gw = Math.floor(w / BLOCK), slope = new Float32Array(gw * h), ok = new Uint8Array(gw * h), cells = new Uint8Array(gw * h);
  let valid = 0, hits = 0;
  for (let b = 0; b < gw; b++) {
    const sum = new Float64Array(h), num = new Uint16Array(h);
    for (let v = 0; v < h; v++) for (let i = v * w + b * BLOCK, e = i + BLOCK; i < e; i++) if (mask[i]) { sum[v] += data[i]; num[v]++; }
    // Differences between rows remove slow changes of brightness.
    for (let v = 0; v + 1 < h; v++) if (Math.min(num[v], num[v + 1]) >= 0.75 * BLOCK) { slope[v * gw + b] = sum[v + 1] / num[v + 1] - sum[v] / num[v]; ok[v * gw + b] = 1; valid++; }
  }
  for (const { samples } of layers) for (let b = 0; b < gw; b++) {
    const mid = (b + 0.5) * BLOCK, s = samples.reduce((p, q) => (Math.abs(q.u - mid) < Math.abs(p.u - mid) ? q : p));
    if (Math.abs(s.u - mid) <= BLOCK) for (const e of [s.start, s.end]) for (let v = Math.max(0, Math.round(e) - EDGE); v < Math.min(h, e + EDGE); v++) ok[v * gw + b] = 0;
  }
  const total = new Float64Array(h), xy = new Float64Array(h + 1), xx = new Float64Array(h + 1), yy = new Float64Array(h + 1), pairs = new Float64Array(h + 1);
  for (let b = 0; b < gw; b++) {
    for (let v = 0; v < h; v++) {
      let p = 0, q = 0, r = 0, m = 0;
      total[v] = 0;
      for (let c = Math.max(0, b - NEAR); c <= Math.min(gw - 1, b + NEAR); c++) {
        const i = v * gw + c, j = i + APART;
        if (!ok[i]) continue;
        total[v] += slope[i];
        if (c + APART <= Math.min(gw - 1, b + NEAR) && ok[j]) { p += slope[i] * slope[j]; q += slope[i] ** 2; r += slope[j] ** 2; m++; }
      }
      xy[v + 1] = xy[v] + p; xx[v + 1] = xx[v] + q; yy[v + 1] = yy[v] + r; pairs[v + 1] = pairs[v] + m;
    }
    for (let v = 0; v < h; v++) {
      const a = Math.max(0, v - REACH), z = Math.min(h, v + REACH + 1), n = pairs[z] - pairs[a];
      if (!ok[v * gw + b] || z - a < REACH || n < 1.5 * (z - a)) continue;
      const r = (xy[z] - xy[a]) / Math.sqrt((xx[z] - xx[a]) * (yy[z] - yy[a]) + 1e-9);
      if (r < MIN_R || r * Math.sqrt(n / 2) < 4) continue;
      // Bright and dark stripes alternate; a few odd edges do not make a stack.
      let power = 0, turns = 0, sign = 0;
      for (let k = a; k < z; k++) power += total[k] ** 2;
      const limit = 0.5 * Math.sqrt(power / (z - a));
      for (let k = a; k < z; k++) if (Math.abs(total[k]) > limit && Math.sign(total[k]) !== sign) { sign = Math.sign(total[k]); turns++; }
      if (turns >= 6) { cells[v * gw + b] = 1; hits++; }
    }
  }
  return { cells, gw, share: hits / Math.max(1, valid), valid };
}

/** Pixel mask of the stacks of missed layers with the share of cells where stripes show and of the region it fills; null when there are none. */
export function hiddenStack(data, mask, w, h, layers) {
  const { cells, gw, valid } = stripeMap(data, mask, w, h, layers), seen = new Uint8Array(cells.length), out = new Uint8Array(mask.length);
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
    if (part.length < 0.05 * valid || to - from < 4) continue;
    covered += part.length;
    // The outline of a stack is smoothed along the layers.
    for (let u = from * BLOCK; u < (to === gw - 1 ? w : (to + 1) * BLOCK); u++) {
      const b = Math.min(to, Math.floor(u / BLOCK)), a = Math.max(from, b - 2), z = Math.min(to, b + 2) + 1;
      for (let v = middle(top.slice(a, z)); v <= middle(end.slice(a, z)); v++) out[v * w + u] = mask[v * w + u];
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
