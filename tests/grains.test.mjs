import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './kernels.mjs';
import { makeGrains } from '../js/core/synthetic-grains.js';
import { GRAIN, LETTERING, PORE, cutAt, findGrainsSteps, mergeOrder, setApart, sizesFor, watershed } from '../js/core/grains.js';
import { equivalentDiameter, joinRegions, measureRegions, outlinesOf, splitRegion } from '../js/core/grain-edit.js';
import { networkTiles, readModel, resample } from '../js/core/network.js';
import { JOBS } from '../js/core/jobs.js';
import { runSteps } from '../js/core/steps.js';

const file = readFileSync(new URL('../js/core/grains.model', import.meta.url));
const net = readModel(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/** Share of true and of found grains with a partner that covers the same pixels by more than half, and the error of the mean diameter. */
function compare(s) {
  const { labels, kind } = runSteps(findGrainsSteps(net, s.gray, s.width, s.height)), found = new Map(measureRegions(labels, s.width, s.height, kind).map((r) => [r.id, r])), common = new Map();
  labels.forEach((l, i) => { const k = `${l} ${s.labels[i]}`; common.set(k, (common.get(k) ?? 0) + 1); });
  const truth = s.grains.filter((g) => g.area && !g.border), inner = [...found.values()].filter((r) => r.kind === GRAIN && !r.cut);
  let hitTruth = 0, hitFound = 0;
  common.forEach((n, k) => {
    const [a, b] = k.split(' ').map(Number), r = found.get(a), g = s.grains[b];
    if (r.kind === GRAIN && n / (r.area + g.area - n) > 0.5) { hitTruth += !g.border; hitFound += !r.cut; }
  });
  return { recall: hitTruth / truth.length, precision: hitFound / inner.length, size: mean(inner.map((r) => equivalentDiameter(r.area))) / mean(truth.map((g) => equivalentDiameter(g.area))) - 1 };
}

const base = { width: 360, height: 300, size: 32, seed: 5 };
const cases = {
  'dark lines': { line: -50 },
  'faint dark lines': { line: -18, noise: 8 },
  'bright lines': { line: 50 },
  'uneven brightness': { line: -40, shade: 120 },
  'grains of very different size': { line: -45, spread: 0.7 },
  'striped grains': { line: -45, stripes: 0.4 },
  'domed grains lit from one side': { line: -20, relief: 35 },
  'pores between the grains': { line: -40, pores: 3 },
  'small grains': { line: -50, size: 14 },
  'blurred image': { line: -70, blurSigma: 2.5 },
};
for (const [name, spec] of Object.entries(cases)) test(`grains are outlined: ${name}`, () => {
  const r = compare(makeGrains({ ...base, ...spec }));
  assert.ok(r.recall > 0.9 && r.precision > 0.9, JSON.stringify(r));
  assert.ok(Math.abs(r.size) < 0.07, JSON.stringify(r));
});

test('grains are mostly outlined where they differ in brightness only, and where a fifth of the boundaries is invisible', () => {
  for (const spec of [{ tone: 25, line: 0 }, { line: -45, gaps: 0.2 }]) {
    const r = compare(makeGrains({ ...base, ...spec }));
    assert.ok(r.recall > 0.75 && r.precision > 0.75 && Math.abs(r.size) < 0.12, JSON.stringify(r));
  }
});

test('everything the calculation hands out can be run by a worker', () => {
  const s = makeGrains({ ...base, width: 90, height: 60, line: -50 }), steps = findGrainsSteps(net, s.gray, 90, 60);
  for (let at = steps.next(); !at.done; at = steps.next(Array.isArray(at.value) ? undefined : at.value.run())) for (const j of [at.value].flat()) {
    assert.ok(JOBS[j.type]);
    assert.equal(j.shared, net, 'a worker keeps the network and is not sent anything empty');
  }
});

test('tiles show no seams', () => {
  const s = makeGrains({ ...base, width: 420, height: 90, line: -50 }), planes = (img, w) => { const t = networkTiles(net, img, w, 90); return t.join(t.jobs.map((j) => j.run())); };
  const img = Float32Array.from(s.gray, (v) => (v - 128) / 30), all = planes(img, 420);
  const part = new Float32Array(260 * 90); for (let y = 0; y < 90; y++) for (let x = 0; x < 260; x++) part[y * 260 + x] = img[y * 420 + x + 160];
  const cut = planes(part, 260); let off = 0;
  for (let y = 0; y < 90; y++) for (let x = 90; x < 260; x++) off = Math.max(off, Math.abs(all[y * 420 + x + 160] - cut[y * 260 + x]));
  assert.ok(off < 0.05, `${off}`);
});

test('resampling keeps position and brightness', () => {
  const w = 60, h = 40, img = Float32Array.from({ length: w * h }, (_, i) => 3 * (i % w) + 2 * Math.floor(i / w));
  for (const [W, H] of [[30, 20], [90, 60], [47, 33]]) for (const smooth of [false, true]) {
    const out = resample(img, w, h, W, H, smooth);
    for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) assert.ok(Math.abs(out[y * W + x] - 3 * ((x + 0.5) * w / W - 0.5) - 2 * ((y + 0.5) * h / H - 0.5)) < 0.5, 'within 0.15 pixels'); // the ramp rises by 3.6 per pixel; sampled filters are not exact
  }
});

test('the network looks at large and at small images in suitable sizes', () => {
  for (const [w, h] of [[1600, 1200], [560, 480], [100, 80], [1600, 20]]) for (const [W, H] of sizesFor(w, h)) assert.ok(W * H < 2.5e6 && W >= 16 && H >= 16);
  assert.ok(sizesFor(560, 480).length > 2);
});

test('a pore inside a grain belongs to it, others and lettering are set apart', () => {
  const w = 30, h = 20, n = w * h, labels = Int32Array.from({ length: n }, (_, i) => (i % w < 15 ? 0 : 1)), planes = new Float32Array(3 * n);
  const box = (plane, x0, y0) => { for (let y = y0; y < y0 + 4; y++) for (let x = x0; x < x0 + 4; x++) planes[plane * n + y * w + x] = 0.9; };
  box(1, 4, 4); box(1, 13, 12); box(2, 24, 0); planes[2 * n + 15 * w + 24] = 0;
  const r = setApart(labels, planes, w, h), at = (x, y) => r.kind[r.labels[y * w + x]];
  assert.equal(r.labels[5 * w + 5], r.labels[0]);
  assert.equal(at(14, 13), PORE);
  assert.notEqual(r.labels[0], r.labels[29]);
});

test('sizes, joining and splitting', () => {
  const w = 12, h = 8, labels = Int32Array.from({ length: w * h }, (_, i) => (i % w < 2 ? 0 : i % w < 6 ? 1 : 2)), kind = [LETTERING, GRAIN, GRAIN];
  labels.forEach((_, i) => { const x = i % w, y = Math.floor(i / w); if (y > 1 && y < 6 && x > 7 && x < 11) labels[i] = 3; }); kind.push(GRAIN);
  const r = measureRegions(labels, w, h, kind);
  assert.deepEqual(r.map((q) => [q.area, q.cut]), [[16, true], [32, true], [36, true], [12, false]]);
  assert.deepEqual([r[3].x, r[3].y], [9, 3.5]);
  const joined = joinRegions({ labels, kind }, 2, 3);
  assert.equal(measureRegions(joined.labels, w, h, joined.kind).find((q) => q.id === 2).area, 48);
  const split = splitRegion({ labels, kind }, w, h, [7, 3.5], [11, 3.5]);
  assert.deepEqual(measureRegions(split.labels, w, h, split.kind).filter((q) => !q.cut).map((q) => q.area), [6, 6]);
  assert.equal(splitRegion({ labels, kind }, w, h, [3, 3], [3, 3]), null);
  assert.equal(outlinesOf(Int32Array.from([0, 0, 1, 1]), 2, 2).length, 4);
});

test('a landscape with one wall is split along it, and merged again above its height', () => {
  const w = 9, h = 5, wall = Float32Array.from({ length: w * h }, (_, i) => (i % w === 4 ? 1 : 0)), { labels, count } = watershed(wall, w, h);
  assert.equal(count, 2);
  assert.notEqual(labels[0], labels[8]);
  const merges = mergeOrder(wall, labels, count, w, h);
  assert.equal(new Set(cutAt(labels, count, merges, 0.5)).size, 2);
  assert.equal(new Set(cutAt(labels, count, merges, 1)).size, 1);
});
