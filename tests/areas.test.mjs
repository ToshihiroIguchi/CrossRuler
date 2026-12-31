import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EXCLUDED, brushPixels, colourAreasSteps, composeAreas, measureAreas, outlinePixels, patchesOf } from '../js/core/areas.js';
import { rng } from '../js/core/forest.js';
import { JOBS } from '../js/core/jobs.js';
import { runParallel, runSteps } from '../js/core/steps.js';
import { isTinted } from '../js/core/image.js';
import { makeAreas } from '../js/core/synthetic-grains.js';

/** A few short strokes well inside every class, like a user would paint them. */
function strokes(s, per = 4) {
  const { width: w, height: h, labels } = s, paint = new Uint8Array(w * h), rand = rng(5);
  for (const c of new Set(labels)) for (let k = 0, tries = 0; k < per && tries < 50000; tries++) {
    const x = Math.floor(rand() * w), y = Math.floor(rand() * h), at = [];
    brushPixels([x - 5, y], [x + 5, y], 3, w, h, (i) => at.push(i));
    if (at.length > 50 && at.every((i) => labels[i] === c)) { at.forEach((i) => { paint[i] = c; }); k++; }
  }
  return paint;
}
const planesOf = (s) => (s.rgba ? [0, 1, 2].map((c) => Float32Array.from({ length: s.gray.length }, (_, i) => s.rgba[4 * i + c])) : [s.gray]);
function solve(spec, options = {}) {
  const s = makeAreas({ width: 620, height: 420, ...spec }), paint = strokes(s), { width: w, height: h } = s;
  const r = runSteps(colourAreasSteps({ planes: planesOf(s), w, h, paint, ...options })), map = composeAreas(paint, r.labels, w, h, 20);
  const got = measureAreas(map, w, h), truth = measureAreas(s.labels, w, h);
  return { ...r, off: [...truth.classes].filter(([, c]) => c.area).map(([v, c]) => (got.classes.get(v).area - c.area) / (w * h)), agree: map.reduce((n, v, i) => n + (v === s.labels[i]), 0) / (w * h) };
}

const COLOURS = [{ rgb: [120, 120, 120] }, { rgb: [160, 100, 110], share: 0.15 }, { rgb: [90, 130, 125], share: 0.1 }]; // of nearly the same brightness
for (const [name, spec, options] of [
  ['three grey levels', {}], ['much noise', { noise: 40 }], ['low contrast', { noise: 10, classes: [{ level: 110 }, { level: 124, share: 0.15 }, { level: 96, share: 0.08 }] }],
  ['colours', { classes: COLOURS }], ['uneven brightness', { shade: 60 }, { flatten: true }],
]) test(`areas of known size are found: ${name}`, () => {
  const { off, agree, unsure } = solve(spec, options);
  assert.equal(off.length, 3);
  for (const d of off) assert.ok(Math.abs(d) < 0.01, `share of the image is off by ${off}`);
  assert.ok(agree > 0.975, `${agree} of the pixels agree`);
  assert.ok(unsure < 0.05, `${unsure}`);
});

test('areas that look almost alike are reported as unsure', () => assert.ok(solve({ noise: 40, classes: [{ level: 110 }, { level: 115, share: 0.2 }] }).unsure > 0.15));

test('the result does not depend on the number of workers, and tiles leave no seams', async () => {
  const s = makeAreas({ width: 620, height: 540 }), input = { planes: [s.gray], w: 620, h: 540, paint: strokes(s) };
  const pool = { run: async ({ type, shared, args }) => { await new Promise((r) => { setTimeout(r, args.inner ? 20 - args.w / 40 : 0); }); return JOBS[type](structuredClone(shared), structuredClone(args)); }, cancel() {} };
  const one = runSteps(colourAreasSteps(input));
  assert.deepEqual(await runParallel(colourAreasSteps(input), pool), one);
  let wrong = 0, near = 0;
  for (let y = 0; y < 540; y++) for (let x = 508; x < 516; x++) { near++; wrong += one.labels[y * 620 + x] !== s.labels[y * 620 + x]; }
  assert.ok(wrong / near < 0.03, `${wrong / near}`);
});

test('at least two colours are needed, and what is excluded stays without a colour', () => {
  const s = makeAreas({ width: 200, height: 150 }), paint = strokes(s), input = { planes: [s.gray], w: 200, h: 150, paint };
  for (let i = 0; i < 2000; i++) paint[i] = EXCLUDED;
  const { labels } = runSteps(colourAreasSteps(input));
  labels.forEach((v, i) => assert.equal(v === 0, i < 2000));
  assert.throws(() => runSteps(colourAreasSteps({ ...input, paint: paint.map((v) => (v === 1 ? 1 : 0)) })), /two colours/);
});

const grid = (rows) => Uint8Array.from(rows.join('').replaceAll('.', '1').replaceAll('x', String(EXCLUDED)));

test('areas, patches and what cuts them', () => {
  const map = grid(['.......', '.22..2.', '.22...2', '.....x.', '..3..2.', '0......']), m = measureAreas(map, 7, 6);
  assert.equal(m.total, 41); assert.equal(m.none, 1);
  const two = m.classes.get(2);
  assert.equal(two.area, 7);
  assert.deepEqual(two.patches.map((p) => [p.area, p.cut]), [[4, false], [1, false], [1, true], [1, true]], 'corners do not connect; the edge and excluded pixels cut');
  assert.deepEqual([two.patches[0].x, two.patches[0].y], [1.5, 1.5]);
  assert.equal(m.classes.get(3).area, 1); assert.equal(m.classes.get(4).area, 0);
  assert.equal([...m.classes.values()].reduce((n, c) => n + c.area, 0) + m.none, m.total, 'everything is counted once');
});

test('small patches go to their surroundings, but never what is painted', () => {
  const auto = grid(['.......', '.2...2.', '.......', '.222...', '.222.32', '.......']), paint = new Uint8Array(42);
  paint[12] = 2; // the second single pixel
  const map = composeAreas(paint, auto, 7, 6, 4);
  assert.deepEqual([...map], [...grid(['.......', '.....2.', '.......', '.222...', '.222...', '.......'])]);
  assert.deepEqual([...composeAreas(paint, auto, 7, 6, 0)], [...auto], 'no limit');
  paint[0] = 3;
  assert.equal(composeAreas(paint, auto, 7, 6, 4)[0], 3, 'paint wins');
  assert.deepEqual([...composeAreas(paint, null, 7, 6, 4)], [...paint], 'without automatic colours only paint counts');
});

test('an outline fills the pixels inside, also if it is concave or leaves the image', () => {
  const fill = (points, w, h) => { const out = new Uint8Array(w * h); outlinePixels(points, w, h, (i) => { out[i]++; }); return out; };
  assert.equal(fill([[1.5, 1.5], [5.5, 1.5], [5.5, 4.5], [1.5, 4.5]], 9, 9).reduce((a, b) => a + b), 12);
  assert.equal(fill([[-9, -9], [50, -9], [50, 50], [-9, 50]], 6, 5).reduce((a, b) => a + b), 30);
  const u = fill([[0.5, 0.5], [2.5, 0.5], [2.5, 4.5], [4.5, 4.5], [4.5, 0.5], [6.5, 0.5], [6.5, 6.5], [0.5, 6.5]], 8, 8);
  assert.equal(u[2 * 8 + 3], 0); assert.equal(u[5 * 8 + 3], 1); assert.equal(u.reduce((a, b) => a + b), 28);
  const n = 40000, r = 60, disc = fill(Array.from({ length: 360 }, (_, k) => [100 + r * Math.cos(k * Math.PI / 180), 100 + r * Math.sin(k * Math.PI / 180)]), 200, n / 200).reduce((a, b) => a + b);
  assert.ok(Math.abs(disc / (Math.PI * r * r) - 1) < 0.005);
});

test('every pixel belongs to one patch', () => {
  const { labels } = makeAreas({ width: 120, height: 90 }), { ids, patches } = patchesOf(labels, 120, 90);
  assert.equal(patches.reduce((n, p) => n + p.area, 0), 10800);
  ids.forEach((id, i) => assert.equal(patches[id].value, labels[i]));
});

test('patches beside parts still to be coloured are cut', () => {
  const map = grid(['......', '.220..', '......', '..22..', '......']), cut = (open) => measureAreas(map, 6, 5, open).classes.get(2).patches.map((p) => p.cut);
  assert.deepEqual(cut(false), [false, false]);
  assert.deepEqual(cut(true), [true, false]);
});

test('what is left out does not count as unsure', () => {
  const w = 300, h = 200, rand = rng(3), gray = Float32Array.from({ length: w * h }, (_, i) => (i % w < 100 ? 60 : i % w < 200 ? 180 : 60 + 120 * rand())), paint = new Uint8Array(w * h);
  brushPixels([50, 40], [50, 160], 5, w, h, (i) => { paint[i] = 1; }); brushPixels([150, 40], [150, 160], 5, w, h, (i) => { paint[i] = 2; });
  const unsure = () => runSteps(colourAreasSteps({ planes: [gray], w, h, paint })).unsure, before = unsure();
  for (let i = 0; i < paint.length; i++) if (i % w >= 197) paint[i] = EXCLUDED;
  const after = unsure();
  assert.ok(before > 0.05 && after < 0.2 * before, `${before} ${after}`);
});

test('weak colours are kept, and grey images are known as grey', () => {
  const image = (rgb) => Uint8ClampedArray.from({ length: 400 }, (_, i) => (i % 4 === 3 ? 255 : rgb[i % 4]));
  assert.equal(isTinted(image([140, 125, 115])), true);
  assert.equal(isTinted(image([120, 121, 119])), false);
  assert.ok(solve({ noise: 6, classes: [{ rgb: [140, 125, 115] }, { rgb: [118, 132, 138], share: 0.2 }] }).agree > 0.98);
});
