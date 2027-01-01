// Finds the edge beside a point set by hand. Points are [x, y] in image pixels, with pixel centres on integers.
import { bilinear } from './image.js';

const STEP = 0.5; // between samples of a profile, in px
const BAND = 3; // a profile averages this many px to either side, along the edge
const REACH = 12; // how far the levels beside an edge are followed, in px
const SCALES = [1, 2, 4]; // smoothing of the profile in px; more only where less finds nothing
const CLEAR = 0.75; // the nearest edge must be closer than this share of the distance to the next one
const COHERENT = 0.35; // least agreement of the gradients around the point
const LEAST = 1.5; // edges are looked for at least this far away, in px, even if only closer ones are accepted
const ASIDE = 5; // how far to either side the direction of an edge is compared to see how it bends, in px
const STEEP = 0.5; // least cosine between the direction of search and the normal of the edge

const smooth = [-2, -1, 0, 1, 2].map((i) => Math.exp((-i * i) / 2));
const unit = ([x, y]) => { const l = Math.hypot(x, y); return l > 0 ? [x / l, y / l] : null; };

/** The common direction of the gradients around a point, which is the normal of an edge there, or null if they disagree. */
function normalAt({ gray, w, h }, [px, py], radius) {
  let xx = 0, yy = 0, xy = 0;
  const x0 = Math.max(2, Math.ceil(px - radius)), x1 = Math.min(w - 3, Math.floor(px + radius));
  const y0 = Math.max(2, Math.ceil(py - radius)), y1 = Math.min(h - 3, Math.floor(py + radius));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const far = ((x - px) ** 2 + (y - py) ** 2) / (radius * radius);
    if (far > 1) continue;
    let gx = 0, gy = 0;
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const v = gray[(y + j) * w + x + i] * smooth[i + 2] * smooth[j + 2];
      gx += i * v; gy += j * v;
    }
    const weight = Math.exp(-2 * far);
    xx += weight * gx * gx; yy += weight * gy * gy; xy += weight * gx * gy;
  }
  const spread = Math.hypot(xx - yy, 2 * xy);
  if (!(xx + yy > 1e-6) || spread < COHERENT * (xx + yy)) return null;
  const a = Math.atan2(2 * xy, xx - yy) / 2;
  return [Math.cos(a), Math.sin(a)];
}

/**
 * How much an edge through a point bends: the turn of its normal per px along it, positive if the normal points away from
 * the centre of the curve. 0 where this cannot be told, as beside a corner.
 */
function bendAt(image, [px, py], [nx, ny]) {
  const turn = (s) => { const n = normalAt(image, [px - s * ny, py + s * nx], ASIDE), c = n && n[0] * nx + n[1] * ny; return n && Math.abs(c) > STEEP ? (n[1] * nx - n[0] * ny) / c : NaN; };
  const bend = (turn(ASIDE) - turn(-ASIDE)) / (2 * ASIDE);
  return Math.abs(bend) <= 1 / ASIDE ? bend : 0;
}

/** Grey values along `d` through a point, averaged along the edge, which may `bend`, and how much single pixels scatter along it. */
function profileAt({ gray, w, h }, [px, py], d, normal, reach, bend) {
  const n = Math.ceil(reach / STEP), at = [], mean = [], apart = [];
  for (let k = -n; k <= n; k++) {
    const x = px + k * STEP * d[0], y = py + k * STEP * d[1];
    if (x < 0 || y < 0 || x > w - 1 || y > h - 1) continue;
    const row = [];
    for (let j = -BAND; j <= BAND; j++) {
      const back = (bend * j * j) / 2;
      row.push(bilinear(gray, w, h, x - j * normal[1] - back * normal[0], y + j * normal[0] - back * normal[1]));
    }
    at.push(k * STEP); mean.push(row.reduce((a, b) => a + b) / row.length);
    // Pixels some distance apart, because neighbours are alike in blurred images.
    for (let j = 0; j + BAND < row.length; j++) apart.push(Math.abs(row[j + BAND] - row[j]));
  }
  apart.sort((a, b) => a - b);
  return { at, mean, noise: (apart[apart.length >> 1] ?? 0) / (0.6745 * Math.SQRT2) };
}

function smoothed(g, sigma) {
  const r = Math.ceil((3 * sigma) / STEP), k = Array.from({ length: r + 1 }, (_, i) => Math.exp(-((i * STEP) ** 2) / (2 * sigma * sigma)));
  return g.map((_, i) => {
    let sum = 0, all = 0;
    for (let j = -r; j <= r; j++) { const q = Math.min(g.length - 1, Math.max(0, i + j)), t = k[Math.abs(j)]; sum += t * g[q]; all += t; }
    return sum / all;
  });
}

/**
 * Every edge of a profile: where it passes the level halfway between its two sides, and the difference of these. Edges
 * are found in the smoothed profile `g`. Smoothing flattens thin layers, so where the profile `raw` goes further than
 * `g` by more than `doubt`, which noise can explain, the edge is placed in `raw`.
 */
function edgesOf(at, g, raw, doubt) {
  const slope = g.map((_, i) => (i && i < g.length - 1 ? g[i + 1] - g[i - 1] : 0)), most = REACH / STEP, found = [], peaks = [];
  for (let i = 1; i < g.length - 1; i++) {
    const s = Math.sign(slope[i]), top = s * slope[i];
    if (s && s * slope[i - 1] < top && s * slope[i + 1] <= top) peaks.push({ i, s, top });
  }
  // Steepest first: noise can give one edge several peaks, and the others then lie on its flanks. What belongs to one
  // edge is not followed again, or a ripple beside it would count as an edge of the same height.
  const taken = (i) => found.some((e) => i >= e.a && i <= e.b);
  for (const { i, s, top } of peaks.sort((p, q) => q.top - p.top || p.i - q.i)) {
    if (taken(i)) continue;
    let a = i, b = i;
    while (a > 0 && i - a < most && s * slope[a] > 0.1 * top && !taken(a - 1)) a--;
    while (b < g.length - 1 && b - i < most && s * slope[b] > 0.1 * top && !taken(b + 1)) b++;
    if (i - a >= most || b - i >= most) continue; // a slow change of brightness, not an edge
    if (!a || b === g.length - 1) continue; // cut off by the border of the image, so one of its sides is unknown
    let low = g[a], high = g[b], from = g;
    const least = Math.min(...raw.slice(a, i + 1).map((v) => s * v)) * s, greatest = Math.max(...raw.slice(i, b + 1).map((v) => s * v)) * s;
    if (s * (low - least) > doubt) { low = least; from = raw; }
    if (s * (greatest - high) > doubt) { high = greatest; from = raw; }
    const level = (low + high) / 2;
    let j = i; // from the steepest place to the crossing beside it
    while (j > a && s * (from[j] - level) > 0) j--;
    while (j < b - 1 && s * (from[j + 1] - level) < 0) j++;
    found.push({ a, b, s: at[j] + (at[j + 1] - at[j]) * ((level - from[j]) / (from[j + 1] - from[j])), contrast: s * (g[b] - g[a]) });
  }
  return found;
}

/** Distance along `d` to the edge nearest to a point, or null if there is none or if it is not clear which one is meant. */
function nearest(image, p, d, normal, radius, bend) {
  const { at, mean, noise } = profileAt(image, p, d, normal, radius / CLEAR + REACH, bend);
  for (const scale of SCALES) {
    const all = edgesOf(at, smoothed(mean, scale), mean, 1.5 * noise + 1).filter((e) => Math.abs(e.s) <= radius / CLEAR);
    const strongest = Math.max(0, ...all.map((e) => e.contrast));
    const [first, second] = all.filter((e) => e.contrast >= Math.max(3, 2.5 * noise, strongest / 3)).sort((a, b) => Math.abs(a.s) - Math.abs(b.s));
    if (first) return Math.abs(first.s) <= radius && !(second && Math.abs(first.s) > CLEAR * Math.abs(second.s)) ? first.s : null;
  }
  return null;
}

/**
 * The point on an edge within `radius` px of p, or null if no edge stands out there. An edge lies where the brightness
 * passes the level halfway between its two sides. With `along`, the point moves in this direction only; without it,
 * at right angles to the edge. An outline that is `curved` is followed along its curve; taken as straight, a circle
 * with a radius of 10 px would come out 0.2 px smaller in radius.
 */
export function snapToEdge(image, p, radius, along = null, curved = false) {
  const d = along && unit(along);
  if (along && !d) return null;
  const reach = Math.max(LEAST, radius);
  let q = p, normal = normalAt(image, p, reach + 2), bend = 0;
  // The second round starts on the edge, where its direction is known better.
  for (let round = 0; round < 2; round++) {
    if (!normal || (d && Math.abs(d[0] * normal[0] + d[1] * normal[1]) < STEEP)) return null;
    const way = d ?? normal, s = nearest(image, q, way, normal, round ? Math.min(reach, 2) : reach, bend);
    if (s === null) return null;
    q = [q[0] + s * way[0], q[1] + s * way[1]];
    if (!round) { normal = normalAt(image, q, 5); if (curved && normal) bend = bendAt(image, q, normal); }
  }
  return Math.hypot(q[0] - p[0], q[1] - p[1]) <= radius ? q : null;
}

const OUTLINES = ['circle', 'ellipse', 'area']; // kinds of measurement whose points all lie on an outline
export const SNAPS = ['distance', 'perpendicular', ...OUTLINES]; // the corner of an angle and the points of a path need not lie on edges

/**
 * Where point `i` of a measurement goes when it is set at q, or null if it stays there. The points of a line that is
 * measured from move at right angles to their edge; the point at the end of a distance moves along it, so that its
 * direction stays as chosen. The points of an outline move at right angles to it. `p` is the size of a pixel, { sx, sy }.
 */
export function snapPoint(image, { kind, points }, i, q, radius, p) {
  if (!SNAPS.includes(kind)) return null;
  if (OUTLINES.includes(kind)) {
    const at = snapToEdge(image, q, radius, null, true);
    // Two points in one place would not define a shape.
    return at && points.every((o, j) => j === i || Math.hypot(at[0] - o[0], at[1] - o[1]) >= 2) ? at : null;
  }
  const [a, b] = kind === 'distance' ? [points[1 - i]] : points;
  if (kind === 'distance' && a) {
    const along = [q[0] - a[0], q[1] - a[1]];
    if (Math.hypot(...along) < 2) return null;
    const at = snapToEdge(image, q, radius, along);
    // Not back to the edge that the distance starts from, nor to its other side.
    return at && (at[0] - a[0]) * along[0] + (at[1] - a[1]) * along[1] > 1.5 * Math.hypot(...along) ? at : null;
  }
  if (kind === 'perpendicular' && i === 2) {
    const dx = b[0] - a[0], dy = b[1] - a[1], away = ([x, y]) => (dx * (y - a[1]) - dy * (x - a[0])) / Math.hypot(dx, dy);
    if (!(Math.abs(away(q)) >= 2)) return null;
    const at = snapToEdge(image, q, radius, [(-dy * p.sy) / p.sx, (dx * p.sx) / p.sy]);
    return at && away(at) * Math.sign(away(q)) > 1.5 ? at : null;
  }
  const at = snapToEdge(image, q, radius), other = kind === 'perpendicular' && points[1 - i];
  if (!at || !other) return at;
  // Points on either side of an edge must not end up in one place, or the line between them would have no direction.
  return Math.hypot(at[0] - other[0], at[1] - other[1]) >= Math.max(2, Math.hypot(q[0] - other[0], q[1] - other[1]) / 1.5) ? at : null;
}
