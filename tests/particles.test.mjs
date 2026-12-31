import test from 'node:test';
import assert from 'node:assert/strict';
import './kernels.mjs';
import { compareGrains, loadModel } from './grain-helpers.mjs';
import { BACKGROUND, GRAIN, LETTERING } from '../js/core/grains.js';
import { findParticlesSteps, kindsOf } from '../js/core/particles.js';
import { runSteps } from '../js/core/steps.js';
import { makeParticles } from '../js/core/synthetic-grains.js';

const net = loadModel('particles');
const lying = { width: 340, height: 260, size: 36, seed: 7 };
const powders = {
  'bright on dark': {},
  'dark on bright': { level: -70, rim: -20 },
  'hardly brighter than the background, with a bright rim': { level: 12, rim: 60 },
  'large, with a rough surface': { size: 80, rough: 1, cover: 0.4 },
  'small and sparse': { size: 12, cover: 0.03 },
  'of very different size': { spread: 0.7 },
  'crowded and overlapping': { cover: 0.6, overlap: 0.2 },
  'elongated': { stretch: 2.5 },
  'uneven brightness': { shade: 70 },
  'noisy': { noise: 20 },
};
for (const [name, spec] of Object.entries(powders)) test(`separate particles are outlined: ${name}`, () => {
  const s = makeParticles({ ...lying, ...spec }), r = compareGrains(s, runSteps(findParticlesSteps(net, s.gray, s.width, s.height)));
  assert.ok(r.recall > 0.9 && r.precision > 0.9, JSON.stringify(r));
  assert.ok(Math.abs(r.size) < (spec.size < 20 ? 0.2 : 0.07), JSON.stringify(r)); // outlines lie up to 1 pixel too far out
});

test('an image without particles has none', () => {
  const s = makeParticles({ width: 200, height: 160, cover: 0 }), { kind, clarity } = runSteps(findParticlesSteps(net, s.gray, 200, 160));
  assert.deepEqual(kind, [BACKGROUND]);
  assert.equal(clarity, 0);
});

test('regions that look like lettering count as such only if most of them are not round', () => {
  const w = 40, h = 12, labels = new Int32Array(w * h), bar = (id, x0, x1, y0, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) labels[y * w + x] = id; };
  bar(1, 2, 12, 2, 5); bar(2, 16, 26, 2, 5); bar(3, 30, 36, 2, 8);
  const all = new Float32Array(w * h).fill(0.9), some = all.map((v, i) => (labels[i] === 3 ? v : 0));
  assert.deepEqual(kindsOf(labels, 4, all, w), [BACKGROUND, LETTERING, LETTERING, LETTERING]);
  assert.deepEqual(kindsOf(labels, 4, some, w), [BACKGROUND, GRAIN, GRAIN, GRAIN]);
});
