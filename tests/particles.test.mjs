import test from 'node:test';
import assert from 'node:assert/strict';
import './kernels.mjs';
import { compareGrains, loadModel } from './grain-helpers.mjs';
import { BACKGROUND, GRAIN, LETTERING } from '../js/core/grains.js';
import { better, blurOf, findParticlesSteps, firstUseful, kindsOf, look, looksPackedSteps } from '../js/core/particles.js';
import { blur } from '../js/core/image.js';
import { runSteps } from '../js/core/steps.js';
import { makeGrains, makeParticles } from '../js/core/synthetic-grains.js';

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

test('very strong blur is recognised', () => {
  for (const blurSigma of [8, 12, 16]) {
    const s = makeParticles({ width: 600, height: 450, size: 150, cover: 0.3, blurSigma, rough: 1, noise: 3, rim: 0, seed: 5 }), found = blurOf(s.gray, 600, 450);
    assert.ok(found > 3, JSON.stringify({ blurSigma, found })); // measured too small, but far above the limit of 1.5
  }
});

test('black parts and rows or columns of varying brightness do not hide the blur', () => {
  const w = 600, h = 450, plain = (spec) => makeParticles({ width: w, height: h, size: 60, cover: 0.3, rim: 0, noise: 3, seed: 5, blurSigma: 4, ...spec }).gray;
  for (const rows of [200, 300]) assert.ok(blurOf(plain().fill(0, 0, rows * w), w, h) > 2.5, 'margin');
  const dark = plain({ noise: 6 }), cut = dark.toSorted()[Math.floor(0.3 * dark.length)];
  assert.ok(blurOf(dark.map((v) => Math.max(0, v - cut)), w, h) > 2, 'cut off at black');
  const jitter = makeParticles({ width: 600, height: 1, cover: 0, noise: 6, blurSigma: 0, seed: 3 }).gray, mean = jitter.reduce((s, v) => s + v, 0) / 600;
  for (const along of [(i) => Math.floor(i / w), (i) => i % w]) {
    const add = (v, i) => v + jitter[along(i)] - mean;
    assert.ok(!(blurOf(plain({ size: 40, cover: 0.02, noise: 2 }).map(add), w, h) < 1.5));
    assert.ok(blurOf(plain({ size: 150, noise: 2 }).map(add), w, h) > 2);
    assert.ok(Number.isNaN(blurOf(plain({ cover: 0, noise: 2 }).map(add), w, h)), 'nothing but noise');
  }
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

test('other outlines replace the usual ones, or add to them, only if they show more than specks', () => {
  const of = (typical, ...boxes) => { // boxes: [x, y, width, height] in an image of 40 x 40 pixels
    const labels = new Int32Array(1600); boxes.forEach(([x, y, w, h], l) => { for (let v = y; v < y + h; v++) labels.fill(l + 1, v * 40 + x, v * 40 + x + w); });
    return { labels, kind: [BACKGROUND, ...boxes.map(() => GRAIN)], sure: [0, ...boxes.map(() => 0.9)], typical };
  };
  const one = of(18, [2, 2, 16, 16]), specks = [[30, 2, 3, 3], [30, 20, 3, 3], [5, 30, 3, 3]], missed = of(18, [2, 2, 16, 16], [20, 20, 16, 16]), joined = of(8, [2, 2, 7, 16], [10, 2, 8, 16]);
  assert.equal(better(one, of(18, [2, 2, 16, 16], ...specks)), one, 'the same with specks');
  assert.equal(better(one, missed), missed, 'a particle was missed');
  assert.equal(better(one, joined), joined, 'two were joined');
  assert.equal(better(of(0), one), one);
  const large = of(28, [0, 0, 25, 25]), other = of(14, [0, 0, 24, 25], [28, 28, 10, 10], ...specks.map(([x, y, w, h]) => [x, y + 1, w, h])), both = better(large, other);
  assert.deepEqual(both.kind, [BACKGROUND, GRAIN, GRAIN], 'a small one is added, without the specks');
  assert.deepEqual([both.labels[0], both.labels[24], both.labels[30 * 40 + 30], both.labels[4 * 40 + 31]], [1, 1, 2, 0], 'the others stay as they were');
  other.sure[2] = 0.3;
  assert.equal(better(large, other), large, 'what may be background is not added');
});

test('particles that fill the image are recognised, also if many were taken for background', () => {
  const grains = loadModel('grains'), packed = (s, found) => runSteps(looksPackedSteps(grains, s.gray, s.width, s.height, { w: s.width, h: s.height, ...found }));
  const heap = makeGrains({ width: 240, height: 180, size: 18, line: -60, relief: 30, tone: 12, seed: 7 }), kind = [BACKGROUND, ...heap.grains.map(() => GRAIN)];
  for (const every of [1, 3]) assert.equal(packed(heap, { labels: heap.labels.map((l) => (l % every ? 0 : l + 1)), kind, typical: 18 }), true, `one of ${every} found`);
  for (const spec of [{}, { cover: 0.6, overlap: 0.2 }]) {
    const s = makeParticles({ ...lying, width: 240, height: 180, ...spec });
    assert.equal(packed(s, runSteps(findParticlesSteps(net, s.gray, s.width, s.height))), false, JSON.stringify(spec));
  }
  assert.equal(packed(heap, { labels: new Int32Array(240 * 180), kind: [BACKGROUND], typical: 0 }), false, 'nothing found');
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

test('lettering among round regions is known, so that it can be left out when the blur is measured', () => {
  const w = 40, labels = new Int32Array(w * 20), box = (l, x, y, a, b) => { for (let v = y; v < y + b; v++) labels.fill(l, v * w + x, v * w + x + a); };
  box(1, 2, 2, 3, 12); box(2, 12, 2, 7, 7); box(3, 24, 2, 7, 7);
  const { kind, letters } = look(labels, 4, Float32Array.from(labels, (l) => (l ? 0.9 : 0)), w);
  assert.deepEqual(kind, [BACKGROUND, GRAIN, GRAIN, GRAIN]);
  assert.deepEqual(letters, [1]);
});
