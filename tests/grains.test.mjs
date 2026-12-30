import test from 'node:test';
import assert from 'node:assert/strict';
import './kernels.mjs';
import { makeGrains } from '../js/core/synthetic-grains.js';
import { findGrains, regionsOf, watershed, mergeOrder, cutAt } from '../js/core/grains.js';

const diameter = (list) => list.reduce((s, g) => s + Math.sqrt(4 * g.area / Math.PI), 0) / list.length;

/** Share of true and of found grains with a partner that covers the same pixels by more than half, and the error of the mean diameter. */
function compare(s, labels) {
  const found = new Map(regionsOf(labels, s.width, s.height).map((r) => [r.label, r])), common = new Map();
  labels.forEach((l, i) => { const k = `${l} ${s.labels[i]}`; common.set(k, (common.get(k) ?? 0) + 1); });
  const truth = s.grains.filter((g) => g.area && !g.border), inner = [...found.values()].filter((r) => !r.border);
  let hitTruth = 0, hitFound = 0;
  common.forEach((n, k) => {
    const [a, b] = k.split(' ').map(Number), r = found.get(a), g = s.grains[b];
    if (n / (r.area + g.area - n) > 0.5) { hitTruth += !g.border; hitFound += !r.border; }
  });
  return { recall: hitTruth / truth.length, precision: hitFound / inner.length, size: diameter(inner) / diameter(truth) - 1 };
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
  'small grains': { line: -50, size: 14 },
  'blurred image': { line: -70, blurSigma: 2.5 },
};
for (const [name, spec] of Object.entries(cases)) test(`grains are outlined: ${name}`, () => {
  const s = makeGrains({ ...base, ...spec }), r = compare(s, findGrains(s.gray, s.width, s.height).labels);
  assert.ok(r.recall > 0.9 && r.precision > 0.9, JSON.stringify(r));
  assert.ok(Math.abs(r.size) < 0.07, JSON.stringify(r));
});

test('grains are mostly outlined where a fifth of the boundaries is invisible', () => {
  const s = makeGrains({ ...base, line: -45, gaps: 0.2 }), r = compare(s, findGrains(s.gray, s.width, s.height).labels);
  assert.ok(r.recall > 0.65 && r.precision > 0.65 && Math.abs(r.size) < 0.15, JSON.stringify(r));
});

test('a landscape with one wall is split along it, and merged again above its height', () => {
  const w = 9, h = 5, wall = Float32Array.from({ length: w * h }, (_, i) => (i % w === 4 ? 1 : 0)), { labels, count } = watershed(wall, w, h);
  assert.equal(count, 2);
  assert.notEqual(labels[0], labels[8]);
  const merges = mergeOrder(wall, labels, count, w, h);
  assert.equal(new Set(cutAt(labels, count, merges, 0.5)).size, 2);
  assert.equal(new Set(cutAt(labels, count, merges, 1)).size, 1);
});
