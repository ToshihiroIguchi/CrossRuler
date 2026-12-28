// Printed information bar at the bottom edge, as instruments add it below the image.

const MAX_SHARE = 0.25, MIN_SHARE = 0.02; // height of the bar relative to the image
const NEAR = 10, STEADY = 2, INK = 60; // grey levels
const FLAT = 0.4, LINE = 0.6, MIN_INK = 0.003, MIN_MARKS = 6;
const FULL = 0.85, OUTSIDE = 0.3, EDGE = 4; // the step at the upper edge
const BORDER = 0.04; // greatest height of a border below the bar
const MIN_LAYER = 8, ROUGHER = 0.4, MAX_PADDING = 1.5; // a layer that runs into the bar

/** Most common grey level of rows y0 to y1 - 1. */
export function commonLevel(gray, w, y0, y1) {
  const count = new Uint32Array(256);
  for (let i = y0 * w; i < y1 * w; i++) count[Math.round(gray[i])]++;
  let best = 0, most = -1;
  for (let v = 0; v < 256; v++) {
    const n = (count[v - 1] || 0) + count[v] + (count[v + 1] || 0);
    if (n > most) { most = n; best = v; }
  }
  const below = count[best - 1] || 0, above = count[best + 1] || 0;
  return best + (above - below) / most;
}

/** Share of a row that has the given level without any noise. */
function flatShare(gray, w, y, level) {
  let n = 0;
  for (let i = y * w, end = i + w - 1; i < end; i++) if (Math.abs(gray[i] - level) <= NEAR && Math.abs(gray[i] - gray[i + 1]) <= STEADY) n++;
  return n / (w - 1);
}

/** Number of separate marks in a row that stand out from the level, and their pixels. */
function marksInRow(gray, w, y, level) {
  let marks = 0, ink = 0;
  for (let x = 0, before = false; x < w; x++) {
    const on = Math.abs(gray[y * w + x] - level) > INK;
    if (on) { ink++; if (!before) marks++; }
    before = on;
  }
  return { marks, ink };
}

/** Mean deviation of the background pixels of a row from the level. */
function unevenness(gray, w, y, level) {
  let sum = 0, n = 0;
  for (let i = y * w, end = i + w; i < end; i++) { const d = Math.abs(gray[i] - level); if (d <= NEAR) { sum += d; n++; } }
  return n ? sum / n : NEAR;
}

/**
 * A layer of the same grey level as the bar runs into it. Returns the first row that surely belongs to the bar, or
 * null if nothing suggests such a layer. `top` is the first row of that level, `text` the first row with text.
 */
function topBelowLayer(gray, w, h, level, top, text) {
  const isLine = (y) => { const own = commonLevel(gray, w, y, y + 1); return Math.abs(own - level) > INK && flatShare(gray, w, y, own) >= LINE; };
  for (let y = text - 1; y > top; y--) if (isLine(y)) { // frame of the bar
    while (y > top && isLine(y - 1)) y--;
    return y;
  }
  // Even a calm layer has some noise, the bar has none.
  if (text - top > MIN_LAYER) {
    const limit = unevenness(gray, w, text - 2, level) + ROUGHER;
    let y = top + 1;
    while (y < text && unevenness(gray, w, y, level) > limit) y++;
    if (y - top > MIN_LAYER) return y;
  }
  // Where both are saturated no edge is visible. The layer then ends at the region border and is not measured.
  return text - top > MAX_PADDING * (h - text) ? Math.max(top, text - 3) : null;
}

/** First row of a bar with this background level, or null. */
function barTop(gray, w, h, level) {
  const strip = Math.max(4, Math.round(MIN_SHARE * h)), first = Math.floor((1 - MAX_SHARE) * h), slack = Math.max(3, Math.round(0.01 * h));
  const share = (y) => flatShare(gray, w, y, level), isEven = (y) => flatShare(gray, w, y, commonLevel(gray, w, y, y + 1)) >= LINE;
  let end = h; // above a border at the bottom edge
  while (end > h - Math.max(slack, BORDER * h) && share(end - 1) < FLAT && (h - end < slack || isEven(end - 1))) end--;
  let top = end;
  for (let y = end - 1; y >= first - 1 && top - y <= slack + 1; y--) if (share(y) >= FLAT) top = y;
  if (top < first || end - top < strip) return null; // flat far into the image, or only a border
  // The bar starts at once along the full width, whereas a calm part of the image fades in.
  if (Math.max(share(top), share(top + 1), share(top + 2)) < FULL || share(top - EDGE) > OUTSIDE) return null;

  let ink = 0, most = 0, text = -1;
  for (let y = top; y < end; y++) {
    const row = marksInRow(gray, w, y, level);
    ink += row.ink; most = Math.max(most, row.marks);
    if (text < 0 && row.marks >= 3) text = y;
  }
  if (ink < MIN_INK * w * (end - top) || most < MIN_MARKS) return null;
  const below = topBelowLayer(gray, w, end, level, top, text);
  if (below !== null) return below;
  // Lines of a frame around the bar have a level of their own.
  for (let y = top - 1, stop = Math.max(first, top - slack); y >= stop; y--) if (isEven(y)) top = y;
  return top;
}

/**
 * First row of the information bar, or null if there is none. The bar spans the full width and has a background of one
 * grey level without noise, on which text stands out. A dark or bright layer at the edge has no text, and image noise.
 */
export function findLegend(gray, w, h) {
  if (w < 50 || h < 50) return null;
  // The lowest rows may be a border, so the background is also looked for in higher strips.
  const levels = new Set([0.02, 0.06, 0.12].map((part) => commonLevel(gray, w, h - Math.max(4, Math.round(part * h)), h)));
  const tops = [...levels].map((level) => barTop(gray, w, h, level)).filter((top) => top !== null);
  return tops.length ? Math.min(...tops) : null;
}

/**
 * Height of the image above the information bar. If no bar is recognised, a scale bar near the bottom edge
 * (`bars` from detectScaleBars) and the text beside it are cut off instead.
 */
export function heightAboveLegend(gray, w, h, bars = []) {
  const top = findLegend(gray, w, h);
  let end = top === null ? h : top - 2; // compression smears the edge of the bar
  if (bars.length && bars[0].y1 > 0.8 * h && bars[0].y1 < end) end = Math.min(end, Math.round(bars[0].y1 - 0.045 * h));
  return end;
}
