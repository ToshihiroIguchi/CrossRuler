// Image primitives. Images are Float32Array in row-major order; pixel centres sit on integers.
import { blurPlane } from './kernels.js';

export function rgbaToGray(rgba, w, h) {
  const out = new Float32Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    out[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  }
  return out;
}

const TINT = 6, FEW = 20; // difference of the channels that is more than rounding, and pixels that need it
/** Whether an image has colours, however weak. */
export function isTinted(rgba) {
  let n = 0;
  for (let j = 0; j < rgba.length && n < FEW; j += 4) if (Math.max(rgba[j], rgba[j + 1], rgba[j + 2]) - Math.min(rgba[j], rgba[j + 1], rgba[j + 2]) >= TINT) n++;
  return n >= FEW;
}

/** Pixels to show: the coloured original if there is one, otherwise the grey values. */
export function toRgba({ gray, rgba = null }) {
  if (rgba) return rgba;
  const out = new Uint8ClampedArray(gray.length * 4);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) { out[j] = out[j + 1] = out[j + 2] = gray[i]; out[j + 3] = 255; }
  return out;
}

function kernel(sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp((-i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

// Three box passes approximate a Gaussian in constant time per pixel.
function boxRadii(sigma) {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let lo = Math.floor(ideal);
  if (lo % 2 === 0) lo--;
  const m = Math.round((12 * sigma * sigma - 3 * lo * lo - 12 * lo - 9) / (-4 * lo - 4));
  return [0, 1, 2].map((i) => ((i < m ? lo : lo + 2) - 1) / 2);
}

const blurShape = (sigma) => (sigma > 4 ? { radii: boxRadii(sigma) } : sigma > 0.05 ? { weights: kernel(sigma) } : null);

/** Blurring operator that ignores masked-out pixels and image borders (normalised convolution). */
export function makeBlur(mask, w, h, su, sv = su) {
  const ones = mask ? Float32Array.from(mask) : new Float32Array(w * h).fill(1), rows = blurShape(su), columns = blurShape(sv);
  const norm = blurPlane(ones, w, h, rows, columns);
  return Object.assign((img) => {
    const src = new Float32Array(w * h);
    for (let i = 0; i < src.length; i++) src[i] = ones[i] ? img[i] : 0;
    return blurPlane(src, w, h, rows, columns, norm);
  }, { norm, shape: rows });
}

export const blur = (img, w, h, su, sv = su, mask = null) => makeBlur(mask, w, h, su, sv)(img);

export function bilinear(img, w, h, x, y) {
  x = x < 0 ? 0 : x > w - 1 ? w - 1 : x;
  y = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
  const x0 = Math.min(x | 0, Math.max(0, w - 2)), y0 = Math.min(y | 0, Math.max(0, h - 2));
  const fx = x - x0, fy = y - y0, i = y0 * w + x0;
  const dx = w > 1 ? 1 : 0, dy = h > 1 ? w : 0;
  return (img[i] * (1 - fx) + img[i + dx] * fx) * (1 - fy) + (img[i + dy] * (1 - fx) + img[i + dy + dx] * fx) * fy;
}

/**
 * Geometry of the working frame: u runs along the layers, v across them.
 * angle is the layer direction in degrees, measured from +x towards +y (y points down).
 */
export function makeFrame(roi, angle, scale = 1) {
  const a = (angle * Math.PI) / 180;
  const snap = (x) => (Math.abs(x) < 1e-12 ? 0 : x);
  const c = snap(Math.cos(a)), s = snap(Math.sin(a));
  const w = Math.max(2, Math.round((Math.abs(roi.w * c) + Math.abs(roi.h * s)) / scale));
  const h = Math.max(2, Math.round((Math.abs(roi.w * s) + Math.abs(roi.h * c)) / scale));
  return { w, h, scale, angle, c, s, cx: roi.x + (roi.w - 1) / 2, cy: roi.y + (roi.h - 1) / 2 };
}

export function frameToImage(f, u, v) {
  const p = (u - (f.w - 1) / 2) * f.scale, q = (v - (f.h - 1) / 2) * f.scale;
  return [f.cx + p * f.c - q * f.s, f.cy + p * f.s + q * f.c];
}

/** Resample a region so that layers become horizontal. */
export function alignRegion(gray, w, h, roi, angle, scale = 1, labels = null) {
  const f = makeFrame(roi, angle, scale);
  // Only the surroundings that the blur can reach are blurred with the region.
  const sigma = scale > 1.2 ? 0.4 * scale : 0, reach = Math.ceil(5 * sigma) + 3;
  const x0 = sigma ? Math.max(0, Math.floor(roi.x) - reach) : 0, y0 = sigma ? Math.max(0, Math.floor(roi.y) - reach) : 0;
  const sw = sigma ? Math.min(w, Math.ceil(roi.x + roi.w) + reach) - x0 : w, sh = sigma ? Math.min(h, Math.ceil(roi.y + roi.h) + reach) - y0 : h;
  let src = gray;
  if (sigma) {
    src = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) src.set(gray.subarray((y0 + y) * w + x0, (y0 + y) * w + x0 + sw), y * sw);
    src = blur(src, sw, sh, sigma);
  }
  const n = f.w * f.h;
  const data = new Float32Array(n), mask = new Uint8Array(n), lab = labels ? new Uint8Array(n) : null;
  const x1 = roi.x + roi.w - 0.5, y1 = roi.y + roi.h - 0.5;
  for (let v = 0, i = 0; v < f.h; v++) {
    for (let u = 0; u < f.w; u++, i++) {
      const [x, y] = frameToImage(f, u, v);
      if (x < roi.x - 0.5 || y < roi.y - 0.5 || x > x1 || y > y1) continue;
      mask[i] = 1;
      data[i] = bilinear(src, sw, sh, x - x0, y - y0);
      if (lab) {
        const xi = Math.min(w - 1, Math.max(0, Math.round(x))), yi = Math.min(h - 1, Math.max(0, Math.round(y)));
        lab[i] = labels[yi * w + xi];
      }
    }
  }
  return { frame: f, data, mask, labels: lab };
}

export function normalizeAngle(a) {
  while (a > 90) a -= 180;
  while (a <= -90) a += 180;
  return a;
}

/** Median, found by partitioning around it, which is faster than sorting everything. */
export function middle(a) {
  const s = Float32Array.from(a), k = s.length >> 1;
  for (let lo = 0, hi = s.length - 1; lo < hi;) {
    const p = s[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (s[i] < p) i++;
      while (s[j] > p) j--;
      if (i <= j) { const x = s[i]; s[i++] = s[j]; s[j--] = x; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else break;
  }
  return s[k];
}

/** Region at reduced size without slow shading. Clipping keeps a few very dark pores or bright particles from dominating. */
function angleView(gray, w, h, roi, area) {
  const { frame: f, data } = alignRegion(gray, w, h, roi, 0, Math.max(1, Math.sqrt((roi.w * roi.h) / area)));
  const bg = blur(data, f.w, f.h, Math.min(f.w, f.h) / 6);
  const sm = blur(data, f.w, f.h, 1.5);
  for (let i = 0; i < sm.length; i++) sm[i] -= bg[i];
  const mid = middle(sm), lim = 2.5 * 1.4826 * middle(sm.map((x) => Math.abs(x - mid))) + 1e-6;
  return { w: f.w, h: f.h, raw: sm, sm: sm.map((x) => Math.max(-lim, Math.min(lim, x - mid))) };
}

/** Sharpness of the profile projected across layers of direction deg. */
function projectionSharpness({ w, h, sm }, deg) {
  // A centred disc keeps the projection unbiased by the region outline.
  const r = Math.min(w, h) / 2 - 1, cx = (w - 1) / 2, cy = (h - 1) / 2, m = Math.max(4, Math.floor(2 * r));
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const sum = new Float64Array(m + 2), cnt = new Float64Array(m + 2);
  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy > r * r) continue;
      const p = -dx * s + dy * c + r, k = Math.floor(p), t = p - k;
      const val = sm[y * w + x];
      sum[k] += val * (1 - t); cnt[k] += 1 - t;
      sum[k + 1] += val * t; cnt[k + 1] += t;
    }
  }
  let e = 0;
  for (let k = 0; k < m; k++) {
    const n = Math.min(cnt[k], cnt[k + 1]);
    if (n < r * 0.3) continue;
    const d = sum[k + 1] / cnt[k + 1] - sum[k] / cnt[k];
    e += d * d * n;
  }
  return e;
}

function structureTensorAngle({ w, h, sm }) {
  let xx = 0, yy = 0, xy = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = sm[i + 1] - sm[i - 1], gy = sm[i + w] - sm[i - w];
      xx += gx * gx; yy += gy * gy; xy += gx * gy;
    }
  }
  return (0.5 * Math.atan2(2 * xy, xx - yy) * 180) / Math.PI + 90;
}

/**
 * Estimate the layer direction by maximising the sharpness of the projected profile. All directions are tried at low
 * resolution, because pores and grains can mislead local gradients. The gradient estimate is kept as a second
 * candidate for layers too fine for the low resolution.
 */
export function estimateAngle(gray, w, h, roi) {
  const small = angleView(gray, w, h, roi, 40000), full = angleView(gray, w, h, roi, 160000);
  const search = (view, centre, span, step) => {
    let angle = centre, score = -1;
    for (let d = -span; d <= span + 1e-9; d += step) {
      const s = projectionSharpness(view, centre + d);
      if (s > score) { score = s; angle = centre + d; }
    }
    return { angle, score };
  };
  const global = search(full, search(small, 0, 90, 0.5).angle, 0.75, 0.25);
  const local = search(full, structureTensorAngle(full), 6, 0.75);
  // Thin bright or dark layers are clipped as well, so the last steps use the full signal.
  const exact = { ...full, sm: full.raw };
  let a = (local.score > global.score ? local : global).angle;
  a = search(exact, a, 0.9, 0.15).angle;
  a = search(exact, a, 0.12, 0.04).angle;
  return normalizeAngle(Math.round(a * 100) / 100);
}
