import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeStack } from '../js/core/synthetic.js';
import { snapPoint, snapToEdge } from '../js/core/snap.js';
import { rng } from '../js/core/forest.js';
import { blur } from '../js/core/image.js';

const one = { sx: 1, sy: 1 };
const image = (s) => ({ gray: s.gray, w: s.width, h: s.height });
const paint = (w, h, f) => ({ gray: Float32Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w))), w, h });

/** Set points beside known interfaces; returns their signed distances from these after snapping. */
function errors(options, { radius = 8, turn = null, off = 2.4, n = 200 } = {}) {
  const s = makeStack({ seed: 3, ...options }), rand = rng(5), a = (s.angle * Math.PI) / 180, c = Math.cos(a), d = Math.sin(a), out = [];
  let left = 0;
  for (let i = 0; i < n; i++) {
    const k = 8 + Math.floor(rand() * (s.edges.length - 16)), u = (rand() - 0.5) * 200, v = s.edges[k] - s.total / 2 + 2 * (rand() - 0.5) * off;
    const q = snapToEdge(image(s), [319.5 + u * c - v * d, 239.5 + u * d + v * c], radius, turn === null ? null : [-Math.sin(a + turn), Math.cos(a + turn)]);
    if (q) out.push(-(q[0] - 319.5) * d + (q[1] - 239.5) * c + s.total / 2 - s.edges[k]); else left++;
  }
  return { left, mean: out.reduce((x, y) => x + y, 0) / out.length, rms: Math.sqrt(out.reduce((x, y) => x + y * y, 0) / out.length), most: Math.max(...out.map(Math.abs)) };
}

test('points move onto known interfaces', () => {
  for (const options of [{}, { angle: 23 }, { angle: 70 }, { mottle: 10 }, { shadeY: 80 }]) for (const turn of [null, 0.4]) for (const radius of [3, 20]) {
    const e = errors(options, { turn, radius }), about = JSON.stringify({ options, turn, radius, e });
    assert.ok(Math.abs(e.mean) < 0.05 && e.rms < 0.15 && e.most < 0.5 && e.left === 0, about);
  }
});

test('noisy, faint and widely blurred interfaces', () => {
  for (const options of [{ noise: 20 }, { levelA: 115 }, { blurSigma: 4, thicknessA: 30, thicknessB: 40, layers: 18 }]) {
    const e = errors(options);
    assert.ok(Math.abs(e.mean) < 0.1 && e.rms < 0.4 && e.left <= 4, JSON.stringify({ options, e }));
  }
});

test('nothing moves where no edge stands out', () => {
  const rand = rng(9), noise = paint(200, 200, () => 100 + 40 * (rand() - 0.5)), flat = paint(200, 200, () => 80), ramp = paint(200, 200, (x) => x);
  for (let i = 0; i < 100; i++) {
    const p = [20 + 160 * rand(), 20 + 160 * rand()];
    for (const im of [noise, flat, ramp]) assert.equal(snapToEdge(im, p, 8), null);
  }
  assert.equal(snapToEdge(paint(100, 100, (x) => (x < 50 ? 50 : 150)), [40, 50], 8), null, 'too far away');
  assert.equal(snapToEdge(paint(100, 100, (x) => (x < 50 ? 50 : 150)), [48, 50], 8, [0.1, 1]), null, 'along the edge');
});

test('between two edges the nearer one is taken, and none in the middle', () => {
  const im = paint(100, 100, (x) => (x >= 40 && x < 50 ? 150 : 50)), at = (x) => snapToEdge(im, [x, 50], 8)?.[0] ?? null;
  assert.ok(Math.abs(at(41.5) - 39.5) < 0.01); assert.ok(Math.abs(at(47.5) - 49.5) < 0.01);
  assert.equal(at(44.5), null);
});

test('points at the border of the image and in tiny images are handled', () => {
  const im = paint(60, 60, (x) => (x < 4 ? 50 : 150));
  assert.ok(Math.abs(snapToEdge(im, [5, 30], 8)[0] - 3.5) < 0.1);
  for (const p of [[-0.5, -0.5], [59.5, 59.5], [0, 30]]) assert.doesNotThrow(() => snapToEdge(im, p, 24));
  for (const n of [1, 2, 5]) assert.equal(snapToEdge(paint(n, n, () => 7), [0, 0], 8), null);
});

test('the end of a distance moves along it and not back to its start', () => {
  const im = paint(100, 100, (x) => (x >= 30 && x < 60 ? 150 : 50)), m = { kind: 'distance', points: [[29.5, 40]] };
  const at = snapPoint(im, m, 1, [58, 46], 8, one);
  assert.ok(Math.abs(at[0] - 59.5) < 0.05);
  assert.ok(Math.abs((at[1] - 40) / (at[0] - 29.5) - 6 / 28.5) < 1e-9, 'same direction');
  assert.equal(snapPoint(im, m, 1, [34, 40], 8, one), null);
  const first = snapPoint(im, { kind: 'distance', points: [[31, 40], [59.5, 40]] }, 0, [31, 40], 8, one);
  assert.ok(Math.abs(first[0] - 29.5) < 0.05);
});

test('a point is moved at right angles to its line, in real lengths', () => {
  const im = paint(120, 120, (x, y) => (y < 80 ? 50 : 150)), points = [[10, 40], [50, 50]], p = { sx: 1, sy: 2 };
  const q = [60, 77], at = snapPoint(im, { kind: 'perpendicular', points }, 2, q, 8, p);
  assert.ok(Math.abs(at[1] - 79.5) < 0.05);
  assert.ok(Math.abs((at[0] - q[0]) * 40 * p.sx ** 2 + (at[1] - q[1]) * 10 * p.sy ** 2) < 1e-6);
  const base = snapPoint(im, { kind: 'perpendicular', points: [[10, 79.5]] }, 1, [60, 77], 8, p);
  assert.ok(Math.abs(base[1] - 79.5) < 0.05 && Math.abs(base[0] - 60) < 0.1, 'the line itself is moved onto the edge');
});

test('paths and angles are left alone', () => {
  const im = paint(100, 100, (x) => (x < 50 ? 50 : 150));
  for (const kind of ['path', 'angle']) assert.equal(snapPoint(im, { kind, points: [] }, 0, [49, 50], 8, one), null);
});

/** A blurred disc on a background. */
function disc(r, noise, rand) {
  const w = Math.ceil(2 * r + 60), cx = w / 2 + 0.3, cy = w / 2 - 0.2, sharp = new Float32Array(w * w), N = 4;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) for (let a = 0; a < N * N; a++) {
    if (Math.hypot(x + ((a % N) + 0.5) / N - 0.5 - cx, y + (Math.floor(a / N) + 0.5) / N - 0.5 - cy) < r) sharp[y * w + x] += 1 / (N * N);
  }
  const gray = blur(sharp, w, w, 1.2).map((v) => 50 + 100 * v + noise * (rand() + rand() + rand() + rand() - 2) * 1.73);
  return { im: { gray, w, h: w }, cx, cy };
}

test('points of outlines move onto round edges without making them smaller', () => {
  for (const kind of ['circle', 'ellipse', 'area']) for (const noise of [0, 8]) for (const r of [10, 20, 40, 100]) {
    const rand = rng(3), { im, cx, cy } = disc(r, noise, rand), off = [];
    for (let i = 0; i < 100; i++) {
      const a = rand() * 2 * Math.PI, d = r + 4 * (rand() - 0.5), q = snapPoint(im, { kind, points: [] }, 0, [cx + d * Math.cos(a), cy + d * Math.sin(a)], 8, one);
      if (q) off.push(Math.hypot(q[0] - cx, q[1] - cy) - r);
    }
    const mean = off.reduce((x, y) => x + y, 0) / off.length, rms = Math.sqrt(off.reduce((x, y) => x + y * y, 0) / off.length);
    assert.ok(off.length >= 98 && Math.abs(mean) < (r < 40 ? 0.15 : 0.05) && rms < 0.2, JSON.stringify({ kind, noise, r, n: off.length, mean, rms }));
  }
});

test('points of an outline do not end up in one place', () => {
  const im = paint(100, 100, (x) => (x < 50 ? 50 : 150));
  for (const kind of ['circle', 'ellipse', 'area']) {
    assert.equal(snapPoint(im, { kind, points: [[49.5, 50]] }, 1, [53, 50], 8, one), null);
    assert.ok(Math.abs(snapPoint(im, { kind, points: [[49.5, 50]] }, 1, [53, 60], 8, one)[0] - 49.5) < 0.05);
    assert.ok(snapPoint(im, { kind, points: [[49.5, 50], [80, 50]] }, 0, [51, 50], 8, one), 'a point may be moved where it was');
  }
});

test('thin layers keep their thickness in sharp images', () => {
  for (const noise of [0, 6]) for (const t of [2, 3, 4, 5, 8]) {
    const rand = rng(4), im = paint(200, 200, (x) => (x >= 100 && x < 100 + t ? 150 : 50) + noise * (rand() + rand() + rand() + rand() - 2) * 1.73), all = [];
    for (let y = 20; y < 180; y += 8) for (const off of [0, 0.3]) {
      const a = snapToEdge(im, [98 + off, y], 8), b = a && snapPoint(im, { kind: 'distance', points: [a] }, 1, [101 + t + off, y], 8, one);
      if (b) all.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    const mean = all.reduce((x, y) => x + y, 0) / all.length;
    assert.ok(all.length >= 36 && Math.abs(mean - t) < 0.25, JSON.stringify({ noise, t, mean, n: all.length }));
  }
});

test('edges beside the border are found in the right place or not at all', () => {
  for (let e = 1; e < 8; e++) for (const flip of [false, true]) {
    const im = paint(60, 60, (x) => ((flip ? 59 - x : x) < e ? 50 : 150)), at = snapToEdge(im, [flip ? 58 - e : e + 1, 30], 8), x = at && (flip ? 59 - at[0] : at[0]);
    assert.ok(at ? Math.abs(x - e + 0.5) < 0.1 : e < 4, `${e} ${at}`);
  }
});

test('only edges within the radius attract, however small it is', () => {
  const im = paint(100, 100, (x) => (x < 50 ? 50 : 150));
  assert.equal(snapToEdge(im, [50.5, 50], 0.2), null);
  assert.ok(Math.abs(snapToEdge(im, [49.6, 50], 0.2)[0] - 49.5) < 0.01);
});

test('a line across an edge keeps its length', () => {
  const im = paint(100, 100, (x, y) => (y < 50 ? 50 : 150)), set = (a, q) => snapPoint(im, { kind: 'perpendicular', points: [a] }, 1, q, 8, one);
  for (const x of [40, 43]) assert.equal(set([40, 49.5], [x, 54]), null);
  assert.ok(Math.abs(set([40, 49.5], [70, 54])[1] - 49.5) < 0.05);
  const again = snapPoint(im, { kind: 'perpendicular', points: [[41, 45], [40, 49.5], [60, 80]] }, 0, [41, 45], 8, one);
  assert.equal(again, null);
});
