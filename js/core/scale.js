// Physical scale: unit handling, tilt correction and scale-bar detection.

import { commonLevel } from './legend.js';

export const UNITS = { nm: 1e-9, 'µm': 1e-6, mm: 1e-3 };

/**
 * Length of one working-frame pixel across the layers, for possibly non-square image pixels.
 * sx, sy: physical size of an image pixel. Returned value is the distance perpendicular to the layers.
 */
export function acrossScale(frame, sx, sy) {
  return (frame.scale * sx * sy) / Math.hypot(sx * frame.c, sy * frame.s);
}

/** The same for the direction along the layers. */
export const alongScale = (frame, sx, sy) => frame.scale * Math.hypot(sx * frame.c, sy * frame.s);

const TICKS = 11, TICK_INK = 60, TICK_FLAT = 20; // marks of a tick scale; grey levels
const TICK_AREA = 0.25, TICK_HEIGHT = 0.06; // relative to the image height
const TICK_WEIGHT = 4; // the pattern is far more specific than a single line

/** Rows of `TICKS` narrow, evenly spaced marks on an even background: [{ first, step, contrast }]. */
function tickRow(gray, w, y, x0, x1) {
  const level = commonLevel(gray, w, y, y + 1), diff = (x) => gray[y * w + x] - level, found = [];
  for (const sign of [1, -1]) {
    const marks = [];
    for (let x = x0, s = -1; x <= x1; x++) {
      const on = x < x1 && diff(x) * sign > TICK_INK;
      if (on && s < 0) s = x;
      if (!on && s >= 0) {
        let sum = 0, at = 0, peak = 0;
        for (let i = Math.max(x0, s - 1); i <= Math.min(x1 - 1, x); i++) { const d = Math.max(0, diff(i) * sign); sum += d; at += d * i; peak = Math.max(peak, d); }
        marks.push({ x: at / sum, width: x - s, peak });
        s = -1;
      }
    }
    for (let i = 0; i + TICKS <= marks.length; i++) {
      const set = marks.slice(i, i + TICKS), mid = (TICKS - 1) / 2;
      let slope = 0, norm = 0, mean = 0;
      set.forEach((m, k) => { slope += (k - mid) * m.x; norm += (k - mid) ** 2; mean += m.x / TICKS; });
      const step = slope / norm, first = mean - mid * step, slack = Math.max(1.25, 0.04 * step);
      if (step < 6 || step * (TICKS - 1) < 0.1 * w) continue;
      const widths = set.map((m) => m.width);
      if (Math.max(...widths) > step / 3 || Math.max(...widths) - Math.min(...widths) > Math.max(2, 0.05 * step)) continue;
      if (set.some((m, k) => Math.abs(m.x - first - k * step) > slack)) continue;
      // A longer row of marks is a pattern in the image or text.
      const before = marks[i - 1], after = marks[i + TICKS];
      if ((before && Math.abs(first - step - before.x) <= slack) || (after && Math.abs(first + TICKS * step - after.x) <= slack)) continue;
      let flat = 0, n = 0;
      for (let k = 0; k + 1 < TICKS; k++) {
        const from = Math.ceil(set[k].x + set[k].width / 2 + 2), to = set[k + 1].x - set[k + 1].width / 2 - 2;
        for (let x = from; x <= to; x++) { n++; if (Math.abs(diff(x)) <= TICK_FLAT) flat++; }
      }
      if (flat < 0.95 * n) continue;
      found.push({ first, step, contrast: Math.min(...set.map((m) => m.peak)) });
    }
  }
  return found;
}

/**
 * Scales printed as a row of short separate ticks near the bottom edge. The printed length runs from the first tick
 * to the last one, measured between their centres.
 */
function detectTickScales(gray, w, h, x0, y0, x1, y1) {
  const done = [];
  let open = [];
  for (let y = Math.max(y0, Math.floor((1 - TICK_AREA) * h)); y <= y1; y++) {
    const rows = y < y1 ? tickRow(gray, w, y, x0, x1) : [], next = [];
    for (const r of rows) {
      const g = open.find((o) => !o.used && Math.abs(o.rows[0].first - r.first) <= 1.5 && Math.abs(o.rows[0].step - r.step) * (TICKS - 1) <= 2);
      if (g) { g.used = true; next.push({ rows: [...g.rows, r], y0: g.y0, y1: y }); } else next.push({ rows: [r], y0: y, y1: y });
    }
    done.push(...open.filter((o) => !o.used));
    open = next;
  }
  const out = [];
  for (const { rows, y0: top, y1: end } of done) {
    if (rows.length < 3 || rows.length > Math.max(4, TICK_HEIGHT * h) || end + 2 >= h) continue;
    const mean = (key) => rows.reduce((s, r) => s + r[key], 0) / rows.length, first = mean('first'), step = mean('step');
    const below = commonLevel(gray, w, end + 2, end + 3); // ticks end on the background, lines of the image go on
    let on = 0;
    for (let k = 0; k < TICKS; k++) if (Math.abs(gray[(end + 2) * w + Math.round(first + k * step)] - below) > TICK_INK) on++;
    if (on > 3) continue;
    const length = step * (TICKS - 1), y = (top + end) / 2;
    out.push({ x1: first, y1: y, x2: first + length, y2: y, length, score: TICK_WEIGHT * mean('contrast') * Math.sqrt(length) * (0.5 + y / h) });
  }
  return out;
}

/** Scan the image for horizontal solid bars and rows of ticks, as printed in instrument legends. Best candidate first. */
export function detectScaleBars(gray, w, h, rect = null) {
  const x0 = Math.max(0, Math.floor(rect?.x ?? 0)), y0 = Math.max(0, Math.floor(rect?.y ?? 0));
  const x1 = Math.min(w, Math.ceil(rect ? rect.x + rect.w : w)), y1 = Math.min(h, Math.ceil(rect ? rect.y + rect.h : h));
  const rw = x1 - x0, minLen = Math.max(12, Math.round(w * 0.03));
  if (rw < minLen) return [];
  const found = [];
  for (const bright of [true, false]) {
    const on = (x, y) => (bright ? gray[y * w + x] >= 205 : gray[y * w + x] <= 45);
    let open = [];
    for (let y = y0; y <= y1; y++) {
      const runs = [];
      if (y < y1) {
        for (let x = x0, s = -1; x <= x1; x++) {
          const v = x < x1 && on(x, y);
          if (v && s < 0) s = x;
          if (!v && s >= 0) { if (x - s >= minLen) runs.push([s, x - 1]); s = -1; }
        }
      }
      const next = [];
      for (const [a, b] of runs) {
        const g = open.find((c) => Math.abs(c.a - a) <= 2 && Math.abs(c.b - b) <= 2 && !c.used);
        if (g) { g.used = true; next.push({ ...g, a: Math.min(g.a, a), b: Math.max(g.b, b), y1: y, used: false }); } else next.push({ a, b, y0: y, y1: y });
      }
      for (const c of open) if (!c.used) found.push({ ...c, bright });
      open = next;
    }
  }
  const out = detectTickScales(gray, w, h, x0, y0, x1, y1);
  for (const c of found) {
    const len = c.b - c.a + 1, th = c.y1 - c.y0 + 1;
    if (len > 0.9 * w || c.a <= 1 || c.b >= w - 2 || th > Math.max(4, len / 4) || th > 0.05 * h) continue;
    const mean = (xa, xb, ya, yb) => {
      let s = 0, n = 0;
      for (let y = Math.max(0, ya); y <= Math.min(h - 1, yb); y++) for (let x = Math.max(0, xa); x <= Math.min(w - 1, xb); x++) { s += gray[y * w + x]; n++; }
      return n ? s / n : NaN;
    };
    const lvl = mean(c.a + 2, c.b - 2, c.y0, c.y1), sg = c.bright ? 1 : -1;
    const gap = 3;
    const around = [
      mean(c.a - gap - 3, c.a - gap, c.y0, c.y1), mean(c.b + gap, c.b + gap + 3, c.y0, c.y1),
      mean(c.a + 4, c.b - 4, c.y0 - gap - 1, c.y0 - gap), mean(c.a + 4, c.b - 4, c.y1 + gap, c.y1 + gap + 1),
    ].map((m) => (lvl - m) * sg).filter((m) => !Number.isNaN(m));
    const contrast = Math.min(...around);
    if (contrast < 50) continue;
    const row = (x) => mean(x, x, c.y0, c.y1);
    const edge = (x, dir) => { // half-level crossing, walking outwards
      const half = lvl - (sg * (dir < 0 ? around[0] : around[1])) / 2;
      for (let i = x - 2 * dir, k = 0; k < 7; k++, i += dir) {
        const p = (row(i) - half) * sg, q = (row(i + dir) - half) * sg;
        if (p >= 0 && q < 0) return i + (dir * p) / (p - q);
      }
      return x + dir / 2;
    };
    const a = edge(c.a, -1), b = edge(c.b, 1), y = (c.y0 + c.y1) / 2;
    out.push({ x1: a, y1: y, x2: b, y2: y, length: b - a, score: contrast * Math.sqrt(len) * (0.5 + y / h) });
  }
  return out.sort((p, q) => q.score - p.score).slice(0, 5);
}

/** Find a pixel size in instrument metadata text. Returns metres per pixel or null. */
export function pixelSizeFromText(text) {
  if (!text) return null;
  const unit = { m: 1, mm: 1e-3, um: 1e-6, 'µm': 1e-6, 'μm': 1e-6, nm: 1e-9, pm: 1e-12 };
  let m = /^\s*PixelWidth\s*=\s*([\d.eE+-]+)/m.exec(text);
  if (m && +m[1] > 0 && +m[1] < 1e-2) return +m[1];
  // Files may also state the pixel size of another beam ("FIB Pixel Size") or of the screen ("Pixel Size"), which
  // differs from that of the stored image by any factor. The latter counts only if the image has none of its own.
  for (const name of ['Image Pixel Size', 'Pixel Size']) {
    m = new RegExp(`(?:^|[\\r\\n\\0])[ \\t]*${name}[ \\t]*=[ \\t]*([\\d.eE+-]+)[ \\t]*([munpµμ]?m)\\b`, 'i').exec(text);
    if (m && +m[1] > 0 && unit[m[2]]) return +m[1] * unit[m[2]];
  }
  return null;
}
