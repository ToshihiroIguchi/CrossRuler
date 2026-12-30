// The trained network that marks boundaries between grains, pores and lettering in an image.
import { job } from './steps.js';
import { runNetwork } from './kernels.js';

/** Decode a model file written by training/export.py. */
export function readModel(buffer) {
  const [levels] = new Uint32Array(buffer, 0, 1), head = new Uint32Array(buffer, 4, levels + 1), half = new Uint16Array(buffer, 4 * (levels + 2));
  const weights = Float32Array.from(half, (b) => {
    const e = (b >> 10) & 31, m = b & 1023;
    return (b >> 15 ? -1 : 1) * (e ? 2 ** (e - 15) * (1 + m / 1024) : m * 2 ** -24);
  });
  return { widths: [...head.subarray(0, levels)], planes: head[levels], weights };
}

const cubic = (x) => { x = Math.abs(x); return x < 1 ? (1.5 * x - 2.5) * x * x + 1 : x < 2 ? ((-0.5 * x + 2.5) * x - 4) * x + 2 : 0; };
const linear = (x) => Math.max(0, 1 - Math.abs(x));

/** An image at another size; when it shrinks, all pixels contribute. */
export function resample(img, w, h, W, H, smooth = false) {
  if (W === w && H === h) return img;
  const [shape, reach] = smooth ? [linear, 1] : [cubic, 2];
  const plan = (n, N) => {
    const step = n / N, wide = Math.max(1, step), taps = 2 * Math.ceil(reach * wide) + 1, at = new Int32Array(N), k = new Float32Array(N * taps);
    for (let i = 0; i < N; i++) {
      const c = (i + 0.5) * step - 0.5, a = at[i] = Math.ceil(c - reach * wide); let sum = 0;
      for (let j = 0; j < taps; j++) sum += k[i * taps + j] = shape((a + j - c) / wide);
      for (let j = 0; j < taps; j++) k[i * taps + j] /= sum;
    }
    return { taps, at, k };
  };
  const px = plan(w, W), py = plan(h, H), rows = new Float32Array(W * h), out = new Float32Array(W * H);
  for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) {
    let s = 0; for (let j = 0; j < px.taps; j++) s += px.k[x * px.taps + j] * img[y * w + Math.min(w - 1, Math.max(0, px.at[x] + j))];
    rows[y * W + x] = s;
  }
  for (let y = 0; y < H; y++) for (let j = 0; j < py.taps; j++) {
    const k = py.k[y * py.taps + j], from = W * Math.min(h - 1, Math.max(0, py.at[y] + j));
    if (k) for (let x = 0; x < W; x++) out[y * W + x] += k * rows[from + x];
  }
  return out;
}

// The network sees the image in overlapping tiles. Only the core of a tile is used, so that no seams show.
const CORE = 320, MARGIN = 64;

/** One tile, seen upright and turned by 180 degrees; the average of both is more accurate than either. */
export function networkJob(net, { tile, w, h }) {
  const n = w * h, out = Float32Array.from(runNetwork(tile, w, h, net)), turned = runNetwork(tile.slice().reverse(), w, h, net);
  for (let p = 0; p < net.planes; p++) for (let i = 0; i < n; i++) out[p * n + i] = (out[p * n + i] + turned[p * n + n - 1 - i]) / 2;
  return out;
}

/** Jobs for all tiles of an image, and a function that puts the results together as probabilities, one plane after the other. */
export function networkTiles(net, img, w, h) {
  const step = 2 ** (net.widths.length - 1), jobs = [], places = [];
  const mirror = (i, n) => { const m = Math.max(1, 2 * n - 2); i = Math.abs(i) % m; return i < n ? i : m - i; };
  const size = (left) => Math.ceil((Math.min(CORE, left) + 2 * MARGIN) / step) * step;
  for (let y0 = 0; y0 < h; y0 += CORE) for (let x0 = 0; x0 < w; x0 += CORE) {
    const W = size(w - x0), H = size(h - y0), tile = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0, from = w * mirror(y0 + y - MARGIN, h); x < W; x++) tile[y * W + x] = img[from + mirror(x0 + x - MARGIN, w)];
    jobs.push(job('network', networkJob, net, { tile, w: W, h: H })); places.push({ x0, y0, W, H });
  }
  const join = (results) => {
    const out = new Float32Array(net.planes * w * h);
    results.forEach((r, t) => {
      const { x0, y0, W, H } = places[t];
      for (let p = 0; p < net.planes; p++) for (let y = y0; y < Math.min(h, y0 + CORE); y++) for (let x = x0; x < Math.min(w, x0 + CORE); x++)
        out[(p * h + y) * w + x] = 1 / (1 + Math.exp(-r[(p * H + y - y0 + MARGIN) * W + x - x0 + MARGIN]));
    });
    return out;
  };
  return { jobs, join };
}
