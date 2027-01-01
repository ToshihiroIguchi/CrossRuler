// Sizes of outlined grains, and corrections of the outlines. Labels are region numbers, `kind` says what each region is.
import { EXCLUDED, GRAIN, LETTERING } from './grains.js';

/** Kinds that hide what lies behind them. */
const hides = (r) => r.kind === LETTERING || r.kind === EXCLUDED;

/**
 * All regions with area, centre and whether they are cut: by the edge of the image, by lettering or by an excluded area, so that
 * their size is unknown. What is said of lettering here holds for excluded areas too.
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
      if (s === r || (hides(s) && hides(r) && (s.kind === EXCLUDED || r.kind === EXCLUDED))) continue;
      if (hides(r)) touch(s, r); else if (hides(s)) touch(r, s);
    }
  }
  beside.forEach((letters, r) => { let hidden = 0, margin = 0; letters.forEach((length, l) => { hidden += l.area; if (l.cut) margin += length; }); if (hidden > 0.1 * r.area || margin > 0.25 * equivalentDiameter(r.area)) r.cut = true; });
  for (const r of out) if (r.area) { r.x /= r.area; r.y /= r.area; }
  return out.filter((r) => r.area);
}

/**
 * The pixels of a label image that a rectangle { x, y, w, h } of the image touches, as [x0, y0, x1, y1] without the last ones.
 * The label image has w x h pixels and covers the part `roi` of the image. Null if the rectangle lies beside it.
 */
export function boxInLabels(box, roi, w, h) {
  const fx = roi.w / w, fy = roi.h / h, low = (v) => Math.max(0, Math.floor(v + 1e-9)), high = (v, most) => Math.min(most, Math.ceil(v - 1e-9));
  const x0 = low((box.x - roi.x) / fx), y0 = low((box.y - roi.y) / fy), x1 = high((box.x + box.w - roi.x) / fx, w), y1 = high((box.y + box.h - roi.y) / fy, h);
  return x0 < x1 && y0 < y1 ? [x0, y0, x1, y1] : null;
}

/**
 * Lay excluded areas, boxes as from `boxInLabels`, over the outlines and measure what is left. Boxes that overlap or touch are one area.
 * The outlines given are not changed; without boxes they are returned as they are.
 * An area never makes a cut region count: where it hides the edge of the image or a part of the lettering, the region stays cut.
 */
export function measureAround({ labels, kind }, w, h, boxes) {
  const regions = measureRegions(labels, w, h, kind);
  if (!boxes.length) return { labels, kind, regions };
  const area = boxes.map((_, i) => i), meet = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
  boxes.forEach((a, i) => { for (let j = 0; j < i; j++) if (area[j] !== area[i] && meet(a, boxes[j])) { const from = area[j]; area.forEach((v, k) => { if (v === from) area[k] = area[i]; }); } });
  const out = Int32Array.from(labels), kinds = [...kind, ...boxes.map(() => EXCLUDED)], cut = new Set(regions.filter((r) => r.cut).map((r) => r.id));
  boxes.forEach(([x0, y0, x1, y1], i) => { for (let y = y0; y < y1; y++) out.fill(kind.length + area[i], y * w + x0, y * w + x1); });
  return { labels: out, kind: kinds, regions: measureRegions(out, w, h, kinds).map((r) => ({ ...r, cut: r.cut || cut.has(r.id) })) };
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
