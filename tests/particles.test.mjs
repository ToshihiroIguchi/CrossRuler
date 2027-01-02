import test from 'node:test';
import assert from 'node:assert/strict';
import './kernels.mjs';
import { compareGrains, loadModel } from './grain-helpers.mjs';
import { BACKGROUND, GRAIN, LETTERING } from '../js/core/grains.js';
import { blurOf, confirms, findParticlesSteps, firstUseful, kindsOf } from '../js/core/particles.js';
import { blur } from '../js/core/image.js';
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

test('the blur of an image is measured from its edges', () => {
  for (const noise of [2, 6]) for (const blurSigma of [1, 2, 3, 5]) {
    const s = makeParticles({ ...lying, size: 50, rim: 0, blurSigma, noise }), found = blurOf(s.gray, s.width, s.height);
    assert.ok(Math.abs(found - blurSigma) < 0.25 * blurSigma, JSON.stringify({ noise, blurSigma, found }));
  }
});

test('noise does not hide the blur of an image with few edges', () => {
  for (const noise of [2, 6]) for (const spec of [{ size: 200, cover: 0.3 }, { size: 40, cover: 0.02 }]) {
    const s = makeParticles({ ...spec, width: 800, height: 600, blurSigma: 4, rough: 1, noise, seed: 5 }), found = blurOf(s.gray, s.width, s.height);
    assert.ok(found > 3 && found < 4.7, JSON.stringify({ ...spec, noise, found }));
  }
  const noise = makeParticles({ width: 300, height: 200, cover: 0, noise: 6 });
  assert.ok(Number.isNaN(blurOf(noise.gray, 300, 200)), 'noise alone has no edges');
  assert.ok(Number.isNaN(blurOf(new Float32Array(300 * 200).fill(90), 300, 200)));
});

test('noise that neighbouring pixels share does not hide the blur either', () => {
  const w = 600, h = 450, plain = makeParticles({ width: w, height: h, cover: 0, noise: 20, seed: 9 }).gray;
  for (const [spec, strength] of [[{ size: 150 }, 3], [{ size: 40, cover: 0.02 }, 6], [{ size: 50, level: 15 }, 3]]) for (const shared of [0.7, 1.5]) {
    const noise = blur(plain, w, h, shared), mean = noise.reduce((s, v) => s + v, 0) / noise.length, sd = Math.sqrt(noise.reduce((s, v) => s + (v - mean) ** 2, 0) / noise.length);
    for (const blurSigma of [1, 4]) {
      const s = makeParticles({ cover: 0.3, ...spec, width: w, height: h, blurSigma, noise: 0, rough: 1, seed: 5, rim: 0 });
      const found = blurOf(s.gray.map((v, i) => v + strength * (noise[i] - mean) / sd), w, h);
      assert.ok(blurSigma > 1.5 ? found > 2 && found < 5 : found < 1.4, JSON.stringify({ ...spec, strength, shared, blurSigma, found }));
    }
  }
});

test('the blur of faint particles in strong noise is not measured as sharp', () => {
  const s = makeParticles({ width: 400, height: 300, size: 50, cover: 0.3, level: 10, rim: 0, noise: 12, blurSigma: 4, seed: 4 });
  assert.ok(!(blurOf(s.gray, 400, 300) < 1.5)); // it may be unknown
});

test('shading is no blurred edge', () => {
  for (const shade of [40, 80]) for (const noise of [0, 1, 6]) {
    const s = makeParticles({ width: 600, height: 450, cover: 0, shade, noise });
    assert.ok(Number.isNaN(blurOf(s.gray, 600, 450)), JSON.stringify({ shade, noise }));
  }
});

test('sharp lettering can be left out when the blur is measured', () => {
  const s = makeParticles({ ...lying, size: 70, cover: 0.3, blurSigma: 4, noise: 2 }), { width: w, height: h } = s, skip = new Uint8Array(w * h);
  for (let y = h - 60; y < h; y++) for (let x = 0; x < w; x++) { skip[y * w + x] = 1; if (y > h - 52 && y < h - 8 && x % 12 < 5 && y % 15 < 9) s.gray[y * w + x] = 255; }
  assert.ok(blurOf(s.gray, w, h) < 1.5);
  assert.ok(Math.abs(blurOf(s.gray, w, h, skip) - 4) < 1);
});

test('blurred particles are not lost in the background', () => { // without leaving sizes out, a third of them is
  const s = makeParticles({ ...lying, size: 70, rough: 1, cover: 0.3, blurSigma: 5 }), out = runSteps(findParticlesSteps(net, s.gray, s.width, s.height)), r = compareGrains(s, out);
  assert.equal(out.blurred, true);
  assert.ok(r.recall > 0.9 && r.precision > 0.9, JSON.stringify(r));
});

test('sizes at which particles vanish are left out', () => {
  const at = (W, back) => ({ W, H: W, small: Float32Array.from({ length: 3 * W * W }, (_, i) => (i >= W * W && i < 2 * W * W ? back(i % W / W) : 0)) });
  const blind = at(60, () => 0.9), part = at(40, (x) => (x < 0.45 ? 0.1 : 0.9)), sees = at(20, (x) => (x < 0.5 ? 0.1 : 0.9)), plain = at(20, () => 0.9);
  assert.equal(firstUseful([blind, part, sees]), 1);
  assert.equal(firstUseful([part, sees]), 0);
  assert.equal(firstUseful([blind, plain]), 0, 'nothing is lost where nothing is seen');
  const few = at(60, (x) => (x < 0.02 ? 0.1 : 0.9));
  assert.equal(firstUseful([blind, few]), 1, 'a few particles count too');
});

test('other outlines replace the usual ones only if they show more than specks', () => {
  const of = (...boxes) => { // boxes: [x, y, width, height] in an image of 40 x 40 pixels
    const labels = new Int32Array(1600); boxes.forEach(([x, y, w, h], l) => { for (let v = y; v < y + h; v++) labels.fill(l + 1, v * 40 + x, v * 40 + x + w); });
    return { labels, kind: [BACKGROUND, ...boxes.map(() => GRAIN)], typical: 18 };
  };
  const one = of([2, 2, 16, 16]);
  assert.equal(confirms(one, of([2, 2, 16, 16], [30, 2, 3, 3], [30, 20, 3, 3], [5, 30, 3, 3])), true, 'the same with specks');
  assert.equal(confirms(one, of([2, 2, 16, 16], [20, 20, 16, 16])), false, 'a particle was missed');
  const large = of([0, 0, 25, 25]); large.typical = 14;
  assert.equal(confirms(large, { ...of([0, 0, 25, 25], [28, 28, 10, 10]), typical: 14 }), false, 'a small one was missed');
  assert.equal(confirms(one, of([2, 2, 7, 16], [10, 2, 8, 16])), false, 'two were joined');
  assert.equal(confirms(of(), one), false);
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
