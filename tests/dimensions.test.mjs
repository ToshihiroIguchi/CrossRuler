import test from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, unitOf, valueNames, valueOf, valuesOf, perimeterOf, shapeOf, distanceTo, statistics, readMeasurements } from '../js/core/dimensions.js';

const one = { sx: 1, sy: 1 }, half = { sx: 0.5, sy: 0.5 }, tall = { sx: 2, sy: 3 };
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} instead of ${b}`);
const val = (kind, points, p = one) => valueOf({ kind, points }, p);
const len = (a, b, p) => Math.hypot((b[0] - a[0]) * p.sx, (b[1] - a[1]) * p.sy);

test('distance and path length in real units', () => {
  near(val('distance', [[1, 1], [4, 5]]), 5);
  near(val('distance', [[1, 1], [4, 5]], half), 2.5);
  near(val('distance', [[0, 0], [2, 1]], tall), 5); // real (4, 3)
  near(val('path', [[0, 0], [3, 4], [3, 10]]), 11);
  near(val('path', [[0, 0], [3, 4], [3, 10]], half), 5.5);
  near(val('path', [[0, 0], [2, 1], [2, 3]], tall), 11); // 5 + 6
});

test('distance from a line, also beyond the drawn segment', () => {
  near(val('perpendicular', [[0, 0], [10, 0], [4, 7]]), 7);
  near(val('perpendicular', [[0, 0], [10, 0], [25, -7]]), 7);
  near(val('perpendicular', [[0, 0], [10, 0], [25, -7]], half), 3.5);
  // Real line (0,0)-(4,3), real point (0,6): |4*6 - 3*0| / 5.
  near(val('perpendicular', [[0, 0], [2, 1], [0, 2]], tall), 4.8);
});

test('distance between horizontal and between vertical lines', () => {
  const points = [[3, 10], [40, 4]], image = { w: 100, h: 50 };
  for (const q of [points, points.toReversed()]) {
    near(val('horizontals', q), 6); near(val('horizontals', q, tall), 18);
    near(val('verticals', q), 37); near(val('verticals', q, tall), 74);
  }
  const h = { kind: 'horizontals', points }, v = { kind: 'verticals', points };
  assert.deepEqual(shapeOf(h, tall, image), { main: [[[40, 10], [40, 4]]], guide: [[[-0.5, 10], [99.5, 10]], [[-0.5, 4], [99.5, 4]]], label: [40, 7] });
  assert.deepEqual(shapeOf(v, tall, image), { main: [[[3, 4], [40, 4]]], guide: [[[3, -0.5], [3, 49.5]], [[40, -0.5], [40, 49.5]]], label: [21.5, 4] });
  assert.deepEqual(shapeOf({ ...h, points: [[3, 10]] }, one, image), { main: [], guide: [[[-0.5, 10], [99.5, 10]]], label: [3, 10] });
  near(distanceTo(h, [90, 12], one, image), 2); // the lines can be hit anywhere
  near(distanceTo(v, [5, 45], one, image), 2);
  assert.deepEqual(readMeasurements({ measurements: [{ ...h, name: 'x' }] }), [{ ...h, name: 'x' }]);
});

test('angles are independent of point order and of scale', () => {
  for (const [a, b, deg] of [[[5, 0], [-3, 3], 135], [[5, 0], [0, 2], 90], [[5, 0], [-2, 0], 180], [[5, 0], [7, 0], 0]]) {
    for (const p of [one, half]) {
      near(val('angle', [a, [0, 0], b], p), deg);
      near(val('angle', [b, [0, 0], a], p), deg);
    }
  }
  near(val('angle', [[3, 0], [0, 0], [3, 2]], tall), 45); // real arms (6, 0) and (6, 6)
});

test('circle diameter', () => {
  const pts = [[15, 20], [10, 25], [5, 20]]; // centre (10, 20), radius 5
  near(val('circle', pts), 10);
  near(val('circle', pts.toReversed()), 10);
  near(val('circle', pts, half), 5);
  // Real points (10,0), (0,10), (-10,0).
  near(val('circle', [[5, 0], [0, 10 / 3], [-5, 0]], tall), 20);
});

test('axes of an ellipse, from the ends of one axis and a point on either side of it', () => {
  const angle = 0.4, at = (s, t) => [30 + s * Math.cos(angle) - t * Math.sin(angle), 20 + s * Math.sin(angle) + t * Math.cos(angle)];
  const on = (f) => at(10 * Math.cos(f), 4 * Math.sin(f)), long = [at(-10, 0), at(10, 0)], short = [at(0, 4), at(0, -4)];
  for (const p of [one, half, tall]) {
    // The diameters are those seen in the image; the axes are the extremes of the real outline.
    const away = Array.from({ length: 100000 }, (_, i) => 2 * len([30, 20], on((i * Math.PI) / 100000), p));
    const most = away.reduce((a, b) => Math.max(a, b)), least = away.reduce((a, b) => Math.min(a, b));
    for (const points of [[...long, on(1.5), on(-0.8)], [...long, on(4), on(2.5)], [...long, ...short], [...short, ...long]]) {
      const m = { kind: 'ellipse', points }, [major, minor] = valuesOf(m, p);
      near(major, most, 1e-6); near(minor, least, 1e-6);
      near(valueOf(m, p), major);
      const { main: [ring], guide, label } = shapeOf(m, p);
      for (const [x, y] of ring) {
        const dx = x - 30, dy = y - 20, s = dx * Math.cos(angle) + dy * Math.sin(angle), t = dy * Math.cos(angle) - dx * Math.sin(angle);
        near((s / 10) ** 2 + (t / 4) ** 2, 1);
      }
      near(len(...guide[0], p), major); near(len(...guide[1], p), minor);
      near(label[0], 30); near(label[1], 20);
      for (const q of points) assert.ok(distanceTo(m, q, p) < 0.1);
    }
  }
});

test('an ellipse passes through all four points when the diameters do not bisect each other', () => {
  const points = [[-10, 0], [10, 0], [1, 5], [-0.5, -3]];
  const m = { kind: 'ellipse', points }, [major, minor] = valuesOf(m, one);
  for (const q of points) assert.ok(distanceTo(m, q, one) < 0.02, String(q));
  assert.ok(major > 20 && major < 21, String(major)); assert.ok(minor > 8 && minor < 8.1, String(minor));
});

test('an ellipse has two values, each with its statistics', () => {
  const list = [2, 4].map((y) => ({ kind: 'ellipse', points: [[-5, 0], [5, 0], [0, y], [0, -y]] }));
  const s = statistics([...list, { kind: 'ellipse', points: [[-5, 0], [5, 0], [6, 1], [0, -1]] }], one);
  assert.deepEqual(s.map((k) => [k.name, k.n, k.mean]), [['Ellipse major axis', 2, 10], ['Ellipse minor axis', 2, 6]]);
  for (const kind of Object.keys(KINDS)) assert.equal(valuesOf({ kind, points: [] }, one).length, valueNames(kind).length, kind);
});

test('areas of clockwise, counter-clockwise and concave polygons', () => {
  const rect = [[1, 1], [5, 1], [5, 4], [1, 4]], ell = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
  for (const [q, area] of [[rect, 12], [ell, 12]]) for (const pts of [q, q.toReversed()]) {
    near(val('area', pts), area);
    near(val('area', pts, half), area / 4);
    near(val('area', pts, tall), area * 6);
  }
});

test('degenerate measurements have no value', () => {
  assert.ok(Number.isNaN(val('circle', [[0, 0], [1, 1], [3, 3]])));
  for (const c of [[2, 0], [5, 0], [5, 3], [-7, 1], [0, -1]]) assert.ok(Number.isNaN(val('ellipse', [[-5, 0], [5, 0], c, [0, -2]])), String(c));
  assert.ok(Number.isNaN(val('ellipse', [[1, 1], [1, 1], [1, 1], [1, 1]])));
  assert.ok(Number.isNaN(val('perpendicular', [[2, 2], [2, 2], [5, 5]])));
  assert.ok(Number.isNaN(val('angle', [[1, 1], [1, 1], [5, 5]])));
  assert.ok(Number.isNaN(val('angle', [[5, 5], [1, 1], [1, 1]])));
  assert.ok(Number.isNaN(val('area', [[0, 0], [4, 4], [4, 0], [0, 4]])));
  for (const [kind, k] of Object.entries(KINDS)) assert.ok(Number.isNaN(val(kind, [[0, 0], [5, 1]].slice(0, k.points - 1))), kind);
});

test('perimeter and units', () => {
  const m = { kind: 'area', points: [[0, 0], [3, 0], [3, 4]] };
  near(perimeterOf(m, one), 12);
  near(perimeterOf(m, half), 6);
  near(perimeterOf(m, tall), 6 + 12 + Math.hypot(6, 12));
  assert.equal(unitOf('angle', 'µm'), '°');
  for (const kind of ['distance', 'perpendicular', 'horizontals', 'verticals', 'path', 'circle', 'ellipse']) assert.equal(unitOf(kind, 'µm'), 'µm');
  assert.equal(unitOf('area', 'µm'), 'µm²');
});

test('a circle is drawn round in real lengths', () => {
  const points = [[5, 0], [0, 10 / 3], [-5, 0]]; // real radius 10 about the origin
  const { main: [ring], label } = shapeOf({ kind: 'circle', points }, tall);
  assert.ok(ring.length > 20);
  for (const q of [...ring, ...points]) near(len([0, 0], q, tall), 10);
  near(label[0], 0); near(label[1], 0);
});

test('the perpendicular is drawn from the line to the measured point', () => {
  const points = [[0, 0], [2, 1], [0, 2]];
  const { main: [[f, c]] } = shapeOf({ kind: 'perpendicular', points }, tall);
  assert.deepEqual(c, points[2]);
  near(len(f, c, tall), 4.8);
  near(f[0], 1.44); near(f[1], 0.72); // real foot (2.88, 2.16)
});

test('the arc of an angle stays between the arms', () => {
  for (const points of [[[10, 0], [0, 0], [0, 8]], [[0, 8], [0, 0], [10, 0]]]) {
    const { guide: [arc] } = shapeOf({ kind: 'angle', points }, tall);
    for (const [x, y] of arc) assert.ok(x > -1e-9 && y > -1e-9, `${x}, ${y}`);
    for (const q of arc) near(len([0, 0], q, tall), len([0, 0], arc[0], tall));
  }
});

test('unfinished measurements can be drawn', () => {
  for (const kind of Object.keys(KINDS)) {
    const m = { kind, points: [[3, 4]] };
    assert.doesNotThrow(() => shapeOf(m, one), kind);
    assert.doesNotThrow(() => distanceTo(m, [0, 0], one), kind);
  }
});

test('distance to the drawn lines', () => {
  const m = { kind: 'distance', points: [[0, 0], [10, 0]] };
  near(distanceTo(m, [4, 0], one), 0);
  near(distanceTo(m, [4, 3], tall), 3); // in pixels, whatever the pixel size
  near(distanceTo(m, [13, 4], one), 5);
  near(distanceTo(m, [-3, -4], one), 5);
});

test('statistics of each kind', () => {
  const m = (kind, ...points) => ({ kind, points });
  const s = statistics([m('distance', [0, 0], [2, 0]), m('angle', [1, 0], [0, 0], [0, 1]), m('distance', [0, 0], [0, 4]),
    m('circle', [0, 0], [1, 1], [2, 2]), m('angle', [0, 0], [0, 0], [0, 1])], half);
  assert.deepEqual(s.map((k) => [k.kind, k.n]), [['distance', 2], ['angle', 1], ['circle', 0]]);
  near(s[0].mean, 1.5); near(s[0].sd, Math.SQRT1_2);
  near(s[1].mean, 90);
  assert.deepEqual(statistics([], one), []);
});

test('measurements are read as copies, old calipers as distances', () => {
  const given = { kind: 'path', name: 'a', points: [[1, 2], [3, 4], [5, 6]] };
  const [got] = readMeasurements({ measurements: [given] });
  assert.deepEqual(got, given);
  got.points[0][0] = 99;
  assert.equal(given.points[0][0], 1);
  assert.deepEqual(readMeasurements({ calipers: [{ x1: 1, y1: 2, x2: 3, y2: 4 }, null, { x1: 1 }] }),
    [{ kind: 'distance', name: '', points: [[1, 2], [3, 4]] }]);
  assert.deepEqual(readMeasurements({}), []);
});

test('malformed measurements are dropped and names tidied', () => {
  const two = [[0, 0], [1, 1]];
  const bad = [null, undefined, 5, 'distance', {}, { kind: 'volume', points: two }, { kind: 'constructor', points: two },
    { kind: '__proto__', points: two }, { kind: 'distance' }, { kind: 'distance', points: [[0, 0]] },
    { kind: 'distance', points: [...two, [2, 2]] }, { kind: 'area', points: two }, { kind: 'distance', points: [[0, 0], [1]] },
    { kind: 'distance', points: [[0, 0], null] }, ...[NaN, Infinity, '1', null].map((v) => ({ kind: 'distance', points: [[0, 0], [1, v]] }))];
  assert.deepEqual(readMeasurements({ measurements: bad }), []);
  const names = readMeasurements({ measurements: [undefined, 7, 'x'.repeat(100)].map((name) => ({ kind: 'distance', name, points: two })) });
  assert.deepEqual(names.map((m) => m.name), ['', '', 'x'.repeat(60)]);
});

test('points moved to an edge are remembered, if the list fits', () => {
  const read = (snapped) => readMeasurements({ measurements: [{ kind: 'distance', name: '', points: [[0, 0], [1, 1]], snapped }] })[0].snapped;
  assert.deepEqual(read([true, false]), [true, false]);
  assert.deepEqual(read([true, 'yes']), [true, false]);
  for (const bad of [undefined, null, 'x', [true], [false, false], [1, 1]]) assert.equal(read(bad), undefined);
});
