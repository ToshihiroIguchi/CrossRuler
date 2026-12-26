// Physical scale: unit handling, tilt correction and scale-bar detection.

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

/** Scan the image for horizontal solid bars, as printed in instrument legends. Best candidate first. */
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
  const out = [];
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
  m = /(?:Image )?Pixel Size\s*=\s*([\d.eE+-]+)\s*([munpµμ]?m)\b/i.exec(text);
  if (m && +m[1] > 0 && unit[m[2]]) return +m[1] * unit[m[2]];
  return null;
}
