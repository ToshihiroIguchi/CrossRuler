// Printed information bar at the bottom edge, as instruments add it below the image.

const MAX_SHARE = 0.25, MIN_SHARE = 0.02; // height of the bar relative to the image
const NEAR = 10, STEADY = 2, INK = 60; // grey levels
const FLAT = 0.4, LINE = 0.6, MIN_INK = 0.003, MIN_MARKS = 6;
const FULL = 0.85, OUTSIDE = 0.3, EDGE = 4; // the step at the upper edge

/** Most common grey level of rows y0 to y1 - 1. */
function commonLevel(gray, w, y0, y1) {
  const count = new Uint32Array(256);
  for (let i = y0 * w; i < y1 * w; i++) count[Math.round(gray[i])]++;
  let best = 0, most = -1;
  for (let v = 0; v < 256; v++) {
    const n = (count[v - 1] || 0) + count[v] + (count[v + 1] || 0);
    if (n > most) { most = n; best = v; }
  }
  return best;
}

/** Share of a row that has the given level without any noise. */
function flatShare(gray, w, y, level) {
  let n = 0;
  for (let i = y * w, end = i + w - 1; i < end; i++) if (Math.abs(gray[i] - level) <= NEAR && Math.abs(gray[i] - gray[i + 1]) <= STEADY) n++;
  return n / (w - 1);
}

/** First row of a bar with this background level, or null. */
function barTop(gray, w, h, level) {
  const strip = Math.max(4, Math.round(MIN_SHARE * h)), first = Math.floor((1 - MAX_SHARE) * h), slack = Math.max(3, Math.round(0.01 * h));
  const share = (y) => flatShare(gray, w, y, level);
  let top = h;
  for (let y = h - 1; y >= first - 1 && top - y <= slack + 1; y--) if (share(y) >= FLAT) top = y;
  if (top < first || h - top < strip) return null; // flat far into the image, or only a border
  // The bar starts at once along the full width, whereas a calm part of the image fades in.
  if (Math.max(share(top), share(top + 1), share(top + 2)) < FULL || share(top - EDGE) > OUTSIDE) return null;
  // Lines of a frame around the bar have a level of their own.
  for (let y = top - 1, end = Math.max(first, top - slack); y >= end; y--) if (flatShare(gray, w, y, commonLevel(gray, w, y, y + 1)) >= LINE) top = y;

  let ink = 0, marks = 0;
  for (let y = top; y < h; y++) {
    let inRow = 0;
    for (let x = 0, before = false; x < w; x++) {
      const on = Math.abs(gray[y * w + x] - level) > INK;
      if (on) { ink++; if (!before) inRow++; }
      before = on;
    }
    marks = Math.max(marks, inRow);
  }
  return ink >= MIN_INK * w * (h - top) && marks >= MIN_MARKS ? top : null;
}

/**
 * First row of the information bar, or null if there is none. The bar spans the full width and has a background of one
 * grey level without noise, on which text stands out. A dark or bright layer at the edge has no text, and image noise.
 */
export function findLegend(gray, w, h) {
  if (w < 50 || h < 50) return null;
  // The lowest rows may be a border, so the background is also looked for in a higher strip.
  const levels = new Set([0.02, 0.06].map((part) => commonLevel(gray, w, h - Math.max(4, Math.round(part * h)), h)));
  for (const level of levels) {
    const top = barTop(gray, w, h, level);
    if (top !== null) return top;
  }
  return null;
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
