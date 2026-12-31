// Physical scale: unit handling, tilt correction and scale-bar detection.

import { commonLevel, findLegend } from './legend.js';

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

const SEEN = 8; // of the ticks drawn over the image; the others may be lost on bright spots
const PRESENT = 0.8; // of the rows of a hidden tick are as bright as the others
const SHARED = 0.6; // part of their rows, since a bright spot may also hide the end of a tick

/** Short upright marks that are brighter than the image to their left and right: [{ x, y0, y1, width, level, ink }]. */
function uprightMarks(gray, w, h, x0, y0, x1, y1) {
  const wide = Math.max(4, Math.round(0.006 * w)), away = Math.max(3, Math.round(0.004 * w)); // the edges may be soft
  const done = [], from = Math.max(x0, away), to = Math.min(x1, w - away);
  let open = [];
  for (let y = y0; y <= y1; y++) {
    const next = [], row = y * w;
    let near = 0; // marks of the row above are nearly in order, so those far to the left are done with
    for (let x = from; y < y1 && x < to; x++) {
      const v = gray[row + x];
      if (v <= TICK_INK || v < gray[row + x - 1] || v <= gray[row + x + 1]) continue; // the last pixel of a peak
      // Extent of the mark at half its height above the image around it.
      let s = x, e = x;
      while (x - s <= wide && s > 0 && gray[row + s - 1] >= v - TICK_INK / 2) s--;
      while (e - x <= wide && e < w - 1 && gray[row + e + 1] >= v - TICK_INK / 2) e++;
      const left = gray[row + Math.max(0, s - away)], right = gray[row + Math.min(w - 1, e + away)], half = (v + Math.max(left, right)) / 2;
      if (v - Math.max(left, right) <= TICK_INK) continue;
      while (x - s <= wide && s > 0 && gray[row + s - 1] > half) s--;
      while (e - x <= wide && e < w - 1 && gray[row + e + 1] > half) e++;
      if (e - s + 1 > wide) continue;
      let sum = 0, at = 0;
      for (let i = s - 1; i <= e + 1; i++) { const d = Math.max(0, gray[row + i] - Math.max(left, right)); sum += d; at += d * i; }
      const m = { x: at / sum, width: e - s + 1, level: v, ink: v - Math.max(left, right) };
      while (near < open.length && open[near].x < m.x - 4) near++;
      let g = null;
      for (let i = near; !g && i < open.length && open[i].x <= m.x + 4; i++) {
        const o = open[i];
        if (!o.used && Math.abs(o.x - m.x) <= 1.25 && Math.abs(o.width - m.width) <= 2) g = o;
      }
      if (g) { g.used = true; next.push({ ...g, used: false, y1: y, n: g.n + 1, sx: g.sx + m.x, sw: g.sw + m.width, ink: Math.min(g.ink, m.ink), level: Math.max(g.level, v) }); }
      else next.push({ ...m, y0: y, y1: y, n: 1, sx: m.x, sw: m.width });
      x = e;
    }
    done.push(...open.filter((o) => !o.used));
    open = next;
  }
  const tall = Math.max(4, (TICK_HEIGHT * h) / 2);
  return done.filter((m) => m.n >= 3 && m.n <= tall).map((m) => ({ ...m, x: m.sx / m.n, width: m.sw / m.n }));
}

/**
 * Scales of `TICKS` ticks drawn over the image itself. Structures of the image hide some ticks and add other marks, so
 * the ticks are told by their common rows and brightness. The first and the last one must be visible, because the
 * length depends on them.
 */
function detectOverlayTicks(gray, w, h, x0, y0, x1, y1) {
  const marks = uprightMarks(gray, w, h, x0, Math.max(y0, Math.floor((1 - TICK_AREA) * h)), x1, y1).sort((a, b) => a.x - b.x), out = [], rows = new Map();
  for (const m of marks) if (rows.has(m.y0)) rows.get(m.y0).push(m); else rows.set(m.y0, [m]);
  for (const a of marks) {
    const sameRows = (m) => Math.min(m.y1, a.y1) - Math.max(m.y0, a.y0) + 1 >= SHARED * (Math.max(m.y1, a.y1) - Math.min(m.y0, a.y0) + 1);
    const alike = [], reach = Math.ceil((1 / SHARED - 1) * a.n); // marks that start further away cannot share enough rows
    for (let y = a.y0 - reach; y <= a.y0 + reach; y++) for (const m of rows.get(y) ?? []) if (sameRows(m) && Math.abs(m.width - a.width) <= 1 && Math.abs(m.level - a.level) <= TICK_FLAT) alike.push(m);
    alike.sort((p, q) => p.x - q.x);
    const own = alike.indexOf(a);
    // At most one mark may stand between the ticks, so the last tick is among the next ones.
    for (const b of alike.slice(own + 1, own + TICKS + 1)) {
      const step = (b.x - a.x) / (TICKS - 1);
      if (step < 6 || b.x - a.x < 0.1 * w || a.width > step / 3) continue;
      // Ticks sit on whole pixels of the screen, of which an image of high resolution has fewer.
      const slack = Math.max(1.25, 0.04 * step, Math.min(0.0015 * w, step / 8)), set = [];
      const at = (x) => { // the first mark at this place
        let lo = 0, hi = alike.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (alike[mid].x < x - slack) lo = mid + 1; else hi = mid; }
        return lo < alike.length && alike[lo].x <= x + slack ? alike[lo] : undefined;
      };
      for (let k = 0; k < TICKS; k++) { const m = at(a.x + k * step); if (m) set.push({ k, m }); }
      if (set.length < SEEN || at(a.x - step) || at(b.x + step) || at(a.x + step / 2)) continue; // a longer or denser pattern
      // A tick that does not stand out must be hidden by something as bright, not missing.
      const hidden = (x) => {
        let bright = 0;
        for (let y = a.y0; y <= a.y1; y++) for (let i = Math.round(x - slack), end = Math.round(x + slack); i <= end; i++) if (gray[y * w + i] > a.level - TICK_INK) { bright++; break; }
        return bright >= PRESENT * (a.y1 - a.y0 + 1);
      };
      if ([...Array(TICKS).keys()].some((k) => !set.some((t) => t.k === k) && !hidden(a.x + k * step))) continue;
      // Strokes of letters also stand upright in common rows, but not all alike and with others between them.
      const starts = set.map(({ m }) => m.y0).sort((p, q) => p - q), ends = set.map(({ m }) => m.y1).sort((p, q) => p - q), mid = set.length >> 1;
      if (set.filter(({ m }) => Math.abs(m.y0 - starts[mid]) <= 1 && Math.abs(m.y1 - ends[mid]) <= 1).length < SEEN - 1) continue;
      if (alike.filter((m) => m.x > a.x - slack && m.x < b.x + slack).length > set.length + 1) continue;
      const mk = set.reduce((t, { k }) => t + k, 0) / set.length, mx = set.reduce((t, { m }) => t + m.x, 0) / set.length;
      let slope = 0, norm = 0;
      for (const { k, m } of set) { slope += (k - mk) * (m.x - mx); norm += (k - mk) ** 2; }
      const fit = slope / norm, first = mx - mk * fit, length = fit * (TICKS - 1), y = (a.y0 + a.y1) / 2;
      const contrast = set.reduce((t, { m }) => t + m.ink, 0) / set.length;
      out.push({ x1: first, y1: y, x2: first + length, y2: y, length, score: TICK_WEIGHT * contrast * Math.sqrt(length) * (0.5 + y / h) * (set.length / TICKS) });
    }
  }
  return out;
}

/** Whether a bar is low enough for its length. */
const isFlat = (height, length, h) => height <= Math.max(4, length / 4) && height <= 0.05 * h;

const HALVES = 0.8, TEXT_GAP = 1.5; // least ratio of the two lengths; greatest gap relative to them
const MARGIN = 0.2, PLAIN = 0.4; // between line and text, relative to the gap; least share of plain background

/** Join lines that are the two halves of one scale bar, interrupted by its printed length: |--- 5 um ---|. */
function joinHalves(gray, w, h, bars) {
  const out = [...bars];
  for (const p of bars) for (const q of bars) {
    const gap = q.x1 - p.x2, longer = Math.max(p.length, q.length);
    if (gap < 6 || gap > TEXT_GAP * longer || Math.abs(p.y1 - q.y1) > 1 || p.bright !== q.bright || Math.abs(p.thick - q.thick) > 1) continue;
    if (Math.min(p.length, q.length) < HALVES * longer) continue;
    // The text stands on an even background in the middle of the gap, above and below the line, and does not touch it.
    const half = (p.level + p.back) / 2, y = Math.round((p.y1 + q.y1) / 2), r = Math.max(3, Math.round(0.08 * gap));
    const from = Math.ceil(p.x2) + 1, to = Math.floor(q.x1) - 1;
    let above = 0, below = 0, all = 0, plain = 0, first = to, last = from;
    for (let v = Math.max(0, y - r); v <= Math.min(h - 1, y + r); v++) for (let x = from; x <= to; x++) {
      const g = gray[v * w + x];
      all++;
      if ((g > half) !== p.bright) { if (Math.abs(g - p.back) <= TICK_FLAT) plain++; continue; }
      first = Math.min(first, x); last = Math.max(last, x);
      if (v < y - 1) above++; else if (v > y + 1) below++;
    }
    if (above < 0.03 * all || below < 0.03 * all || plain < PLAIN * all) continue;
    const left = first - from, right = to - last;
    if (left < 1 || right < 1 || Math.max(left, right) > Math.max(4, MARGIN * gap) || Math.abs(left - right) > Math.max(3, gap / 10)) continue;
    const length = q.x2 - p.x1;
    out.push({ ...p, x2: q.x2, length, outer: length, unsure: p.unsure || q.unsure, score: Math.min(p.score, q.score) * Math.sqrt(length / Math.min(p.length, q.length)) });
    for (const o of [p, q]) out.splice(out.indexOf(o), out.includes(o) ? 1 : 0);
  }
  return out;
}

/**
 * Whether a line is one edge of a closed frame, or the margin of a filled label, instead of a bar. A bar may itself be
 * drawn as an outline: a rectangle as flat as a solid bar, with nothing inside and nothing attached to it.
 */
function isFrameEdge(on, { a, b, y0, y1 }, h) {
  for (const dir of [-1, 1]) {
    let left = true, open = false, empty = true;
    const th = y1 - y0 + 1, sides = (y) => [0, 1, 2].some((d) => on(a + d, y)) && [0, 1, 2].some((d) => on(b - d, y));
    for (let y = dir < 0 ? y0 - 1 : y1 + 1, n = 1; left && y >= 0 && y < h && n <= b - a; y += dir, n++) {
      left = sides(y);
      let ink = 0, inside = 0;
      for (let x = a + 2; x <= b - 2; x++) if (on(x, y)) { ink++; if (x > a + th + 1 && x < b - th - 1) inside++; }
      const full = ink >= 0.98 * (b - a - 3);
      if (!full) { open = true; if (inside > 0.02 * (b - a)) empty = false; }
      if (left && full && open && n > 3) {
        const height = n + 2 * th, beyond = y + dir * (th + 2);
        if (empty && isFlat(height, b - a + 1, h) && beyond >= 0 && beyond < h && !sides(beyond)) break; // an outlined bar
        return true;
      }
    }
  }
  return false;
}

const FAINT = 50, EVEN = 20; // least difference of a grey line from its background, and how much either may vary; grey levels
const PLAIN_SIDE = 0.95, OTHER_SIDE = 0.8; // least even part of the background on the plainer side of the line and on the other, where text may stand

const BLUR = 3; // px
const MARK_REACH = 40; // px an end mark may reach up or down in any image; its printed size does not depend on the height of the image

/**
 * Thin horizontal lines of any grey level. A printed line has one grey level and stands on an even background. [{ a, b, y0, y1, bright, level }]
 */
function greyLines(gray, w, h, x0, y0, x1, y1, minLen) {
  const reach = Math.max(6, Math.round(0.008 * h)), found = [];
  for (const sign of [1, -1]) {
    let open = [];
    for (let y = Math.max(y0, reach); y <= Math.min(y1, h - reach); y++) {
      const next = [], row = y * w, up = row - reach * w, down = row + reach * w;
      for (let x = x0, s = -1; y < Math.min(y1, h - reach) && x <= x1; x++) {
        const v = gray[row + x], on = x < x1 && (v - gray[up + x]) * sign > FAINT && (v - gray[down + x]) * sign > FAINT;
        if (on && (s < 0 || Math.abs(v - gray[row + s]) <= EVEN)) { if (s < 0) s = x; continue; }
        if (s >= 0 && x - s >= minLen) {
          const a = s, b = x - 1, level = commonLevel(gray.subarray(row + a, row + b + 1), b - a + 1, 0, 1);
          const even = (from, l, skip = 0) => { let n = 0; for (let i = a + skip; i <= b - skip; i++) if (Math.abs(gray[from + i] - l) <= EVEN) n++; return n / (b - a + 1 - 2 * skip); };
          // The blur of end marks reaches a few pixels into the background, which would count for much at a short line.
          const side = (from) => even(from, commonLevel(gray.subarray(from + a, from + b + 1), b - a + 1, 0, 1), BLUR), sides = [side(up), side(down)];
          if (even(row, level) >= PLAIN_SIDE && Math.max(...sides) >= PLAIN_SIDE && Math.min(...sides) >= OTHER_SIDE) {
            const g = open.find((c) => !c.used && Math.abs(c.a - a) <= 2 && Math.abs(c.b - b) <= 2);
            if (g) { g.used = true; next.push({ ...g, a: Math.min(g.a, a), b: Math.max(g.b, b), y1: y, used: false }); } else next.push({ a, b, y0: y, y1: y, bright: sign > 0, level });
          }
        }
        s = on ? x : -1;
      }
      found.push(...open.filter((c) => !c.used));
      open = next;
    }
    found.push(...open);
  }
  // Marks across the ends belong to the line.
  for (const c of found) {
    const y = (c.y0 + c.y1) >> 1, same = (x) => x >= 0 && x < w && Math.abs(gray[y * w + x] - c.level) <= EVEN;
    while (same(c.a - 1)) c.a--;
    while (same(c.b + 1)) c.b++;
  }
  return found;
}

/**
 * Upright marks at both ends of a line, |---|, which reach as far up as down. Axes and frames have none. Returns the widths
 * { left, right } of the marks, or null. `back` is the level of the background.
 */
function endMarks(gray, w, h, { a, b, y0, y1 }, level, back) {
  const same = (x, y) => y >= 0 && y < h && Math.abs(gray[y * w + x] - level) <= EVEN, limit = Math.min((b - a) / 2, Math.max(MARK_REACH, 0.05 * h));
  const reach = (from, dir) => {
    let best = { up: 0, down: 0 };
    for (let k = 0; k < 4; k++) {
      const x = from + dir * k;
      let up = 0, down = 0;
      while (up <= limit && same(x, y0 - up - 1)) up++;
      while (down <= limit && same(x, y1 + down + 1)) down++;
      if (up + down > best.up + best.down) best = { up, down };
    }
    return best;
  };
  const p = reach(a, 1), q = reach(b, -1), all = [p.up, p.down, q.up, q.down], least = Math.min(...all), most = Math.max(...all);
  if (least < 3 || most > limit || most - least > Math.max(2, 0.25 * most)) return null;
  const off = Math.max(2, Math.ceil(least / 2)), widest = (b - a) / 6;
  const width = (from, dir) => {
    let sum = 0;
    for (const y of [y0 - off, y1 + off]) {
      const ink = (k) => { const x = from + dir * k; return x < 0 || x >= w ? 0 : (gray[y * w + x] - back) / (level - back); };
      const add = (k) => { sum += Math.max(0, Math.min(1, ink(k))) / 2; };
      for (let k = 0; k <= widest && (k <= 3 || ink(k) >= 0.2); k++) add(k);
      for (let k = -1; k >= -3 && ink(k) >= 0.2; k--) add(k); // only the blur of the mark, not a border beyond the background
    }
    return sum;
  };
  const left = width(a, 1), right = width(b, -1);
  return Math.max(left, right) < widest && Math.abs(left - right) <= Math.max(1.5, 0.3 * left) ? { left, right } : null;
}

/**
 * Scan the image for horizontal solid bars and rows of ticks, as printed in instrument legends. Best candidate first:
 * [{ x1, y1, x2, y2, length, outer, score, unsure }]. `outer` is the length including end marks. `unsure` is a grey line
 * without end marks, which may as well separate printed text; such lines come last.
 */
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
  const legend = findLegend(gray, w, h) ?? h; // elsewhere grey lines without end marks are mostly axes and frames
  found.push(...greyLines(gray, w, h, x0, y0, x1, y1, minLen));
  const ticks = detectTickScales(gray, w, h, x0, y0, x1, y1), out = [];
  for (const t of detectOverlayTicks(gray, w, h, x0, y0, x1, y1)) if (!ticks.some((o) => Math.abs(o.y1 - t.y1) < 0.02 * h)) ticks.push(t);
  for (const c of found) {
    const len = c.b - c.a + 1, th = c.y1 - c.y0 + 1;
    if (len > 0.9 * w || c.a <= 1 || c.b >= w - 2 || !isFlat(th, len, h)) continue;
    if (c.level !== undefined && out.some((o) => o.y1 >= c.y0 - 3 && o.y1 <= c.y1 + 3 && o.x1 <= c.b && o.x2 >= c.a)) continue; // found before
    const mean = (xa, xb, ya, yb) => {
      let s = 0, n = 0;
      for (let y = Math.max(0, ya); y <= Math.min(h - 1, yb); y++) for (let x = Math.max(0, xa); x <= Math.min(w - 1, xb); x++) { s += gray[y * w + x]; n++; }
      return n ? s / n : NaN;
    };
    const lvl = mean(c.a + 2, c.b - 2, c.y0, c.y1), sg = c.bright ? 1 : -1;
    const beside = (x) => {
      if (c.level === undefined) return mean(x, x + 3, c.y0, c.y1);
      // A grey line has little contrast to spare: with the median, the border of an information bar close by does not count.
      const m = [0, 1, 2, 3].map((k) => mean(x + k, x + k, c.y0, c.y1)).filter((v) => !Number.isNaN(v)).sort((p, q) => p - q);
      return m.length ? (m[(m.length - 1) >> 1] + m[m.length >> 1]) / 2 : NaN;
    };
    const gap = 3;
    const around = [
      beside(c.a - gap - 3), beside(c.b + gap),
      mean(c.a + 4, c.b - 4, c.y0 - gap - 1, c.y0 - gap), mean(c.a + 4, c.b - 4, c.y1 + gap, c.y1 + gap + 1),
    ].map((m) => (lvl - m) * sg).filter((m) => !Number.isNaN(m));
    const contrast = Math.min(...around);
    if (contrast < 50 || isFrameEdge((x, y) => (c.level !== undefined ? Math.abs(gray[y * w + x] - c.level) <= EVEN : c.bright ? gray[y * w + x] >= 205 : gray[y * w + x] <= 45), c, h)) continue;
    const marks = endMarks(gray, w, h, c, lvl, lvl - sg * contrast);
    if (c.level !== undefined && !marks && c.y0 < legend) continue;
    const row = (x) => mean(x, x, c.y0, c.y1);
    const edge = (x, dir) => { // half-level crossing, walking outwards
      const half = lvl - (sg * (dir < 0 ? around[0] : around[1])) / 2;
      for (let i = x - 2 * dir, k = 0; k < 7; k++, i += dir) {
        const p = (row(i) - half) * sg, q = (row(i + dir) - half) * sg;
        if (p >= 0 && q < 0) return i + (dir * p) / (p - q);
      }
      return x + dir / 2;
    };
    // Between end marks the printed length runs from centre to centre.
    const from = edge(c.a, -1), to = edge(c.b, 1), a = from + (marks?.left ?? 0) / 2, b = to - (marks?.right ?? 0) / 2, y = (c.y0 + c.y1) / 2;
    out.push({ x1: a, y1: y, x2: b, y2: y, length: b - a, outer: to - from, unsure: c.level !== undefined && !marks, score: contrast * Math.sqrt(len) * (0.5 + y / h), bright: c.bright, thick: th, level: lvl, back: lvl - sg * contrast });
  }
  const bars = joinHalves(gray, w, h, out).map(({ x1: xa, y1: ya, x2: xb, y2: yb, length, outer, score, unsure }) => ({ x1: xa, y1: ya, x2: xb, y2: yb, length, outer, score, unsure }));
  return [...ticks, ...bars].sort((p, q) => !!p.unsure - !!q.unsure || q.score - p.score).slice(0, 5);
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
