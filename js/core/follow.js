// Follow layers whose phases are equally bright: a network marks the interfaces, whatever makes them visible.
import { blur } from './image.js';
import { networkTiles, resample } from './network.js';
import { measure } from './measure.js';
import { evenOut, middleDip } from './double.js';

const NORM = 32, CLIP = 5; // px over which brightness is evened out, and the limit in standard deviations, as in training
const THIN = 5, KEEP = 0.3, GAIN = 1.5, ALONG = 4; // thinnest layer in px, price of differing from the column before, weight of an interface, px averaged
const BRIGHT = 0.3; // weight of the brightness in telling the two kinds of layers apart, which the interfaces alone leave open
const DIP = 0.3; // share of the contrast by which the middle of a layer may differ from its edges
const ROUNDS = 3; // of evening out the brightness inside the layers
const MAX_PIXELS = 2.5e6;

/** Running mean along the rows over r px on either side. */
function along(p, w, h, r) {
  const out = new Float32Array(w * h);
  for (let v = 0; v < h; v++) for (let u = -r, sum = 0, n = 0, row = v * w; u < w; u++) {
    if (u + r < w) { sum += p[row + u + r]; n++; }
    if (u - r - 1 >= 0) { sum -= p[row + u - r - 1]; n--; }
    if (u >= 0) out[row + u] = sum / n;
  }
  return out;
}

/** What the network sees: brightness relative to the surroundings. */
function normalized(data, mask, w, h) {
  const mean = blur(data, w, h, NORM, NORM, mask), square = data.map((g, i) => (mask[i] ? (g - mean[i]) ** 2 : 0)), local = blur(square, w, h, NORM, NORM, mask);
  let sum = 0, n = 0;
  for (let i = 0; i < w * h; i++) if (mask[i]) { sum += local[i]; n++; }
  const least = (0.1 * sum) / Math.max(1, n) + 1e-6;
  return data.map((g, i) => (mask[i] ? Math.max(-CLIP, Math.min(CLIP, (g - mean[i]) / Math.sqrt(local[i] + least))) : 0));
}

/**
 * Two kinds of layers that take turns: in every column the sequence that fits the interfaces best, with no layer thinner
 * than THIN, and as similar as possible to the column before. `cue` holds the logits of interfaces. Returns 0 to 1 per
 * pixel, where the interfaces lie at 0.5; 1 is the kind that is brighter in `even`, if only a little.
 */
export function alternate(cue, even, w, h) {
  const states = 2 * THIN, smooth = along(cue.map((x) => Math.max(-6, Math.min(6, x))), w, h, ALONG), light = along(even, w, h, ALONG), out = new Float32Array(w * h);
  const from = new Uint8Array(h * states);
  const column = (u, before) => {
    let cost = new Float64Array(states), next = new Float64Array(states);
    for (let v = 0; v < h; v++) {
      const price = -GAIN * smooth[v * w + u], own = BRIGHT * light[v * w + u] + (before ? (before[v] ? KEEP : -KEEP) : 0);
      if (!v) for (let s = 0; s < states; s++) { next[s] = 0; from[s] = s; } else {
        next.fill(Infinity);
        for (let kind = 0; kind < 2; kind++) for (let k = 0; k < THIN; k++) {
          const at = kind * THIN + k, same = kind * THIN + Math.min(THIN - 1, k + 1);
          if (cost[at] < next[same]) { next[same] = cost[at]; from[v * states + same] = at; }
          if (k < THIN - 1) continue;
          const turn = (1 - kind) * THIN, c = cost[at] + price;
          if (c < next[turn]) { next[turn] = c; from[v * states + turn] = at; }
        }
      }
      for (let s = 0; s < states; s++) next[s] += s < THIN ? own : -own;
      [cost, next] = [next, cost];
    }
    const kinds = new Uint8Array(h);
    for (let v = h - 1, at = cost.indexOf(Math.min(...cost)); v >= 0; v--) { kinds[v] = at >= THIN ? 1 : 0; at = from[v * states + at]; }
    return kinds;
  };
  const sure = smooth.map((x) => 1 / (1 + Math.exp(-x)) ** 2);
  const put = (u, kinds) => {
    for (let v = 0; v < h; v++) out[v * w + u] = kinds[v];
    for (let v = 1; v < h; v++) {
      if (kinds[v] === kinds[v - 1]) continue;
      let sum = 0, n = 0;
      for (let y = Math.max(0, v - 3); y <= Math.min(h - 1, v + 2); y++) { const q = sure[y * w + u]; sum += q * y; n += q; }
      const x = Math.max(v - 0.98, Math.min(v - 0.02, sum / n)), turn = kinds[v] ? 0.5 : -0.5;
      out[(v - 1) * w + u] = 0.5 + turn * (v - 1 - x); out[v * w + u] = 0.5 + turn * (v - x);
    }
    return kinds;
  };
  // Start where the number of interfaces is the most common one, as near to the middle as possible.
  const some = Array.from({ length: Math.min(41, w) }, (_, k, n = Math.min(41, w)) => {
    const u = Math.min(w - 1, Math.round(((k + 0.5) * w) / n)), kinds = column(u, null);
    return { u, kinds, turns: kinds.reduce((t, x, v) => t + (v && x !== kinds[v - 1] ? 1 : 0), 0) };
  });
  const often = new Map();
  for (const { turns } of some) often.set(turns, (often.get(turns) ?? 0) + 1);
  const usual = [...often].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const start = some.filter((x) => x.turns === usual).sort((a, b) => Math.abs(a.u - w / 2) - Math.abs(b.u - w / 2))[0];
  put(start.u, start.kinds);
  for (let u = start.u + 1, last = start.kinds; u < w; u++) last = put(u, column(u, last));
  for (let u = start.u - 1, last = start.kinds; u >= 0; u--) last = put(u, column(u, last));
  return out;
}

/**
 * Labels and measurements of an aligned region by the network `net`, with the image at `zoom` times its size. Voids have to
 * be filled before. The network says where the layers run; the exact interfaces follow from the brightness beside them.
 */
export function* followSteps(net, { data, mask, frame, voids = null }, settings, { zoom = 1, brightIsA = true } = {}) {
  const { w, h } = frame, W = Math.round(w * zoom), H = Math.round(h * zoom);
  if (W * H > MAX_PIXELS || Math.min(W, H) < 32) return null;
  const flat = normalized(data, mask, w, h), even = zoom === 1 ? flat : resample(flat, w, h, W, H), { jobs, join } = networkTiles(net, even, W, H);
  yield jobs;
  const tiles = [];
  for (const j of jobs) tiles.push(yield j);
  const cue = join(tiles).subarray(0, W * H).map((p) => Math.log(Math.max(1e-6, p) / Math.max(1e-6, 1 - p)));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!mask[Math.min(h - 1, Math.floor((y + 0.5) / zoom)) * w + Math.min(w - 1, Math.floor((x + 0.5) / zoom))]) cue[y * W + x] = -6;
  const found = alternate(cue, even, W, H);
  let prob = zoom === 1 ? found : resample(found, W, H, w, h);
  if (!brightIsA) prob = prob.map((p) => 1 - p);
  const seg = { prob, mask, field: null, simple: false, trained: false, forest: null, period: null, flattenSigma: null };
  const rough = measure({ prob, mask, data, frame, voids }, { ...settings, refine: false });
  if (!rough.layers.length) return null;
  const again = (grey) => measure({ prob, mask, data: grey, frame, voids }, settings);
  let result = null, inner = data;
  // Where only the edges of a layer stand out, its middle is made as bright as they are without the blur. The blur and the
  // interfaces depend on each other, so this is repeated.
  const uneven = ['A', 'B'].filter((phase) => middleDip(rough.layers, data, mask, frame, phase, rough.lines) > DIP);
  for (let k = 0, from = rough; uneven.length && k < ROUNDS; k++, from = result) {
    const blurred = result?.blurSure ? result.blur : 0; // uneven layers themselves would give a wrong blur
    inner = data;
    for (const phase of uneven) inner = evenOut(from.layers, inner, mask, frame, phase, from.lines, blurred);
    result = again(inner);
  }
  result ??= again(data);
  return result.layers.length ? { seg, result, data: inner } : null;
}
