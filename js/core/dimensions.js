// Dimensions measured by hand. Points are [x, y] in image pixels; `p` is the size of a pixel, { sx, sy }.
// Everything is calculated in real lengths, so that images with a vertical stretch give correct angles and circles.
import { summarize } from './stats.js';

/** `points` is how many points a measurement has, or at least has if it is `open`. `power` is that of the length unit.
 * `across` marks a pair of parallel lines through the points: it is the coordinate (0 for x, 1 for y) in which they differ.
 * `values` names the values of a kind that has several; all of them have the same unit. */
export const KINDS = {
  distance: { name: 'Distance', points: 2, power: 1 },
  perpendicular: { name: 'Distance from line', points: 3, power: 1 },
  horizontals: { name: 'Horizontal lines', points: 2, power: 1, across: 1 },
  verticals: { name: 'Vertical lines', points: 2, power: 1, across: 0 },
  path: { name: 'Path length', points: 2, power: 1, open: true },
  angle: { name: 'Angle', points: 3, power: 0 },
  circle: { name: 'Circle diameter', points: 3, power: 1 },
  ellipse: { name: 'Ellipse', points: 4, power: 1, values: ['Ellipse major axis', 'Ellipse minor axis'] },
  area: { name: 'Area', points: 3, power: 2, open: true },
};
export const valueNames = (kind) => KINDS[kind].values ?? [KINDS[kind].name];
export const unitOf = (kind, unit) => ['°', unit, `${unit}²`][KINDS[kind].power];

const real = (points, p) => points.map(([x, y]) => [x * p.sx, y * p.sy]);
const back = ([x, y], p) => [x / p.sx, y / p.sy];
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const length = (q) => q.slice(1).reduce((s, b, i) => s + dist(q[i], b), 0);

/** The point of the endless line through a and b that is closest to c. */
function foot([a, b, c]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / (dx * dx + dy * dy);
  return [a[0] + t * dx, a[1] + t * dy];
}

/** The circle through three points, or null if they lie on a line. */
function circle([a, b, c]) {
  const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1], d = 2 * (bx * cy - by * cx);
  const b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  if (Math.abs(d) <= 1e-9 * (b2 + c2)) return null;
  const x = (cy * b2 - by * c2) / d, y = (bx * c2 - cx * b2) / d;
  return { x: a[0] + x, y: a[1] + y, r: Math.hypot(x, y) };
}

/**
 * The ellipse through the ends a, b and c, d of its two diameters. Four points leave one freedom, so the longer pair
 * also gives the direction of the axes: the ends of a short diameter lie where the outline is flat and are hard to
 * place along it. The diameters are chosen in the image as it is seen, so the ellipse is fitted in pixels and then
 * converted: with a vertical stretch its axes are other diameters. The result is in real lengths, with the longer half
 * axis `u` and the shorter one `v` as vectors. Null unless the shorter pair lies on both sides of the longer one,
 * between its ends.
 */
function ellipse([a, b, c, d], p) {
  if (dist(c, d) > dist(a, b)) [a, b, c, d] = [c, d, a, b];
  const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2, u = [(b[0] - a[0]) / 2, (b[1] - a[1]) / 2], l2 = u[0] * u[0] + u[1] * u[1];
  // In units of half the longer diameter, s along it and t across it, the outline is s² + B t² + E t = 1.
  const local = (q) => [((q[0] - x) * u[0] + (q[1] - y) * u[1]) / l2, ((q[1] - y) * u[0] - (q[0] - x) * u[1]) / l2];
  const [[s1, t1], [s2, t2]] = [local(c), local(d)], w1 = 1 - s1 * s1, w2 = 1 - s2 * s2;
  if (!(l2 > 0 && w1 > 0 && w2 > 0 && t1 * t2 < 0 && Math.min(Math.abs(t1), Math.abs(t2)) > 1e-9)) return null;
  const det = t1 * t2 * (t1 - t2), B = (w1 * t2 - w2 * t1) / det, E = (t1 * t1 * w2 - t2 * t2 * w1) / det;
  const t0 = -E / (2 * B), k = Math.sqrt(1 + B * t0 * t0), h = k / Math.sqrt(B);
  const [[mx, my], [ux, uy], [vx, vy]] = real([[x - t0 * u[1], y + t0 * u[0]], [k * u[0], k * u[1]], [-h * u[1], h * u[0]]], p);
  // The outline is cos(f) u + sin(f) v; its distance from the centre is greatest at this f and least a quarter turn on.
  const f = Math.atan2(2 * (ux * vx + uy * vy), ux * ux + uy * uy - vx * vx - vy * vy) / 2, C = Math.cos(f), S = Math.sin(f);
  return { x: mx, y: my, u: [C * ux + S * vx, C * uy + S * vy], v: [C * vx - S * ux, C * vy - S * uy] };
}

/** Whether edges of a polygon cross, in which case it has no meaningful area. */
function crosses(q) {
  const n = q.length;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue; // neighbours
    const a = q[i], b = q[i + 1], c = q[j], d = q[(j + 1) % n];
    if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
  }
  return false;
}

/** All measured values, in the order of `valueNames`. */
export function valuesOf(m, p) {
  if (m.kind !== 'ellipse') return [valueOf(m, p)];
  const e = m.points.length < KINDS.ellipse.points ? null : ellipse(m.points, p);
  return e ? [e.u, e.v].map((h) => 2 * Math.hypot(...h)) : [NaN, NaN];
}

/** The measured value, or the first of several: a length, an area, or an angle in degrees. NaN if the points do not define one. */
export function valueOf({ kind, points }, p) {
  if (kind === 'ellipse') return valuesOf({ kind, points }, p)[0];
  const q = real(points, p);
  if (q.length < KINDS[kind].points) return NaN;
  const { across } = KINDS[kind];
  if (across !== undefined) return Math.abs(q[1][across] - q[0][across]);
  if (kind === 'perpendicular') return dist(q[0], q[1]) > 0 ? dist(foot(q), q[2]) : NaN;
  if (kind === 'circle') return 2 * (circle(q)?.r ?? NaN);
  if (kind === 'angle') {
    const [a, v, b] = q;
    if (!dist(a, v) || !dist(b, v)) return NaN;
    return (Math.atan2(Math.abs(cross(v, a, b)), (a[0] - v[0]) * (b[0] - v[0]) + (a[1] - v[1]) * (b[1] - v[1])) * 180) / Math.PI;
  }
  if (kind === 'area') return crosses(q) ? NaN : Math.abs(q.reduce((s, b, i) => s + cross(q[0], q[(i || q.length) - 1], b), 0)) / 2;
  return length(q);
}

/** Length of the outline of an area. */
export const perimeterOf = ({ points }, p) => length(real([...points, points[0]], p));

/**
 * What to draw, as lists of image points: `main` is what is measured and `guide` what only explains it. `label` is
 * where the value belongs. An unfinished measurement is drawn as far as its points allow. Horizontal and vertical lines
 * cross the whole `image`, { w, h }.
 */
export function shapeOf({ kind, points }, p, image = { w: 0, h: 0 }) {
  const { across } = KINDS[kind], last = points.at(-1), mean = (q) => [0, 1].map((i) => q.reduce((s, a) => s + a[i], 0) / q.length);
  if (kind === 'ellipse' && points.length === 3) { // as if the missing point were opposite the third
    const [a, b, c] = points, { main, guide } = shapeOf({ kind, points: [a, b, c, [a[0] + b[0] - c[0], a[1] + b[1] - c[1]]] }, p);
    return main.length ? { main, guide, label: c } : { main: [[a, b]], guide: [], label: c };
  }
  if (across !== undefined && points.length) {
    const guide = points.map(([x, y]) => (across ? [[-0.5, y], [image.w - 0.5, y]] : [[x, -0.5], [x, image.h - 0.5]]));
    if (points.length < 2) return { main: [], guide, label: last };
    const from = across ? [last[0], points[0][1]] : [points[0][0], last[1]]; // the arrow is where the second line was set
    return { main: [[from, last]], guide, label: mean([from, last]) };
  }
  if (points.length < KINDS[kind].points) return { main: [points], guide: [], label: last };
  const q = real(points, p);
  if (kind === 'distance') return { main: [points], guide: [], label: mean(points) };
  if (kind === 'area') return { main: [[...points, points[0]]], guide: [], label: mean(points) };
  if (kind === 'perpendicular' && dist(q[0], q[1]) > 0) {
    const f = back(foot(q), p), near = dist(q[0], foot(q)) < dist(q[1], foot(q)) ? points[0] : points[1];
    return { main: [[f, last]], guide: [[points[0], points[1]], [near, f]], label: mean([f, last]) };
  }
  if (kind === 'circle') {
    const c = circle(q);
    if (!c) return { main: [], guide: [points], label: last };
    const ring = Array.from({ length: 97 }, (_, i) => back([c.x + c.r * Math.cos((i * Math.PI) / 48), c.y + c.r * Math.sin((i * Math.PI) / 48)], p));
    return { main: [ring], guide: [], label: back([c.x, c.y], p) };
  }
  if (kind === 'ellipse') {
    const e = ellipse(points, p);
    if (!e) return { main: [], guide: [points.slice(0, 2), points.slice(2)], label: last };
    const at = (s, t) => back([e.x + s * e.u[0] + t * e.v[0], e.y + s * e.u[1] + t * e.v[1]], p);
    const ring = Array.from({ length: 97 }, (_, i) => at(Math.cos((i * Math.PI) / 48), Math.sin((i * Math.PI) / 48)));
    return { main: [ring], guide: [[at(-1, 0), at(1, 0)], [at(0, -1), at(0, 1)]], label: at(0, 0) };
  }
  if (kind === 'angle') {
    const [a, v, b] = q, r = 0.3 * Math.min(dist(a, v), dist(b, v)), from = Math.atan2(a[1] - v[1], a[0] - v[0]);
    const turn = Math.atan2(cross(v, a, b), (a[0] - v[0]) * (b[0] - v[0]) + (a[1] - v[1]) * (b[1] - v[1]));
    const arc = Array.from({ length: 25 }, (_, i) => back([v[0] + r * Math.cos(from + (turn * i) / 24), v[1] + r * Math.sin(from + (turn * i) / 24)], p));
    return { main: [points], guide: [arc], label: points[1] };
  }
  return { main: [points], guide: [], label: last };
}

/** Distance in pixels from a point to the drawn lines of a measurement. */
export function distanceTo(m, [x, y], p, image) {
  const { main, guide } = shapeOf(m, p, image);
  let best = Infinity;
  for (const l of [...main, ...guide]) for (let i = 1; i < l.length; i++) {
    const [ax, ay] = l[i - 1], dx = l[i][0] - ax, dy = l[i][1] - ay;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

/** Statistics of each value of each kind that occurs. Measurements without a value do not count. */
export const statistics = (list, p) => Object.keys(KINDS).filter((kind) => list.some((m) => m.kind === kind))
  .flatMap((kind) => valueNames(kind).map((name, i) => ({ kind, name, ...summarize(list.filter((m) => m.kind === kind).map((m) => valuesOf(m, p)[i]).filter(Number.isFinite)) })));

/** The usable measurements of a project file. `snapped` states which points were moved to an edge, if any were. Older files have only calipers, given by their ends. */
export function readMeasurements({ measurements, calipers }) {
  const list = Array.isArray(measurements) ? measurements
    : Array.isArray(calipers) ? calipers.map((l) => ({ kind: 'distance', points: [[l?.x1, l?.y1], [l?.x2, l?.y2]] })) : [];
  return list.filter((m) => {
    const k = m && Object.hasOwn(KINDS, m.kind) && KINDS[m.kind];
    return k && Array.isArray(m.points) && (k.open ? m.points.length >= k.points : m.points.length === k.points)
      && m.points.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite));
  }).map((m) => ({ kind: m.kind, name: typeof m.name === 'string' ? m.name.slice(0, 60) : '', points: m.points.map((q) => [...q]),
    ...(Array.isArray(m.snapped) && m.snapped.length === m.points.length && m.snapped.includes(true) && { snapped: m.snapped.map((v) => v === true) }) }));
}
