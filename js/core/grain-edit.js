// Sizes of outlined grains, and corrections of the outlines. Labels are region numbers, `kind` says what each region is.
import { GRAIN, LETTERING } from './grains.js';

/**
 * All regions with area, centre and whether they are cut: by the edge of the image or by lettering, so that their size is unknown.
 * Lettering beside a region that is small compared with it can hide little of it (often it is only debris) and does not cut it,
 * unless it reaches the edge and adjoins the region along more than a quarter of its diameter: a margin is narrow, but the grain
 * goes on behind it.
 * Lengths are in pixels of the label image.
 */
export function measureRegions(labels, w, h, kind) {
  const out = kind.map((k, id) => ({ id, kind: k, area: 0, x: 0, y: 0, cut: false })), beside = new Map();
  const touch = (r, letter) => { if (!beside.has(r)) beside.set(r, new Map()); const m = beside.get(r); m.set(letter, (m.get(letter) ?? 0) + 1); };
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const r = out[labels[i]]; r.area++; r.x += x; r.y += y;
    if (!x || !y || x === w - 1 || y === h - 1) r.cut = true;
    for (const j of [x < w - 1 ? i + 1 : i, y < h - 1 ? i + w : i]) {
      const s = out[labels[j]];
      if (r.kind === LETTERING && s !== r) touch(s, r); else if (s.kind === LETTERING && s !== r) touch(r, s);
    }
  }
  beside.forEach((letters, r) => { let hidden = 0, margin = 0; letters.forEach((length, l) => { hidden += l.area; if (l.cut) margin += length; }); if (hidden > 0.1 * r.area || margin > 0.25 * equivalentDiameter(r.area)) r.cut = true; });
  for (const r of out) if (r.area) { r.x /= r.area; r.y /= r.area; }
  return out.filter((r) => r.area);
}

/** Diameter of the circle with the same area. */
export const equivalentDiameter = (area) => Math.sqrt((4 * area) / Math.PI);

/** Make region b part of region a; the result is a grain. */
export function joinRegions({ labels, kind }, a, b) {
  return { labels: labels.map((l) => (l === b ? a : l)), kind: kind.map((k, i) => (i === a ? GRAIN : k)) };
}

/** Cut the region under the middle of a line along the endless line. Null if that leaves one side empty. */
export function splitRegion({ labels, kind }, w, h, [x0, y0], [x1, y1]) {
  const cx = Math.round((x0 + x1) / 2), cy = Math.round((y0 + y1) / 2);
  if (cx < 0 || cy < 0 || cx >= w || cy >= h || (x0 === x1 && y0 === y1)) return null;
  const region = labels[cy * w + cx], out = Int32Array.from(labels), added = kind.length;
  let here = 0, there = 0;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (labels[i] === region) {
    if ((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0) > 0) { out[i] = added; there++; } else here++;
  }
  return here && there ? { labels: out, kind: [...kind, kind[region]] } : null;
}

/** The outline of one region, in the form of `outlinesOf` but closed at the edge of the image too. */
export function outlineOf(labels, w, h, id) {
  let x0 = w, x1 = -1, y0 = h, y1 = -1;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (labels[i] === id) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; }
  if (x1 < 0) return [];
  const cw = x1 - x0 + 3, ch = y1 - y0 + 3, part = new Uint8Array(cw * ch); // with a margin of one pixel
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (labels[y * w + x] === id) part[(y - y0 + 1) * cw + x - x0 + 1] = 1;
  return outlinesOf(part, cw, ch).map((v, i) => v + (i % 2 ? y0 : x0) - 1);
}

/** Outlines as straight pieces [x0, y0, x1, y1, ...] between pixels whose labels differ; pixel centres are whole numbers. */
export function outlinesOf(labels, w, h) {
  const out = [];
  for (let y = 1; y < h; y++) for (let x = 0; x < w;) {
    if (labels[y * w + x] === labels[(y - 1) * w + x]) { x++; continue; }
    const from = x; while (x < w && labels[y * w + x] !== labels[(y - 1) * w + x]) x++;
    out.push(from - 0.5, y - 0.5, x - 0.5, y - 0.5);
  }
  for (let x = 1; x < w; x++) for (let y = 0; y < h;) {
    if (labels[y * w + x] === labels[y * w + x - 1]) { y++; continue; }
    const from = y; while (y < h && labels[y * w + x] !== labels[y * w + x - 1]) y++;
    out.push(x - 0.5, from - 0.5, x - 0.5, y - 0.5);
  }
  return out;
}
