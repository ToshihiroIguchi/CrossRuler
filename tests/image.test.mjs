import './kernels.mjs';
import { findDirection } from '../js/core/direction.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { alignRegion, bilinear, blur, estimateAngle, frameToImage, makeFrame, middle } from '../js/core/image.js';
import { rng } from '../js/core/forest.js';
import { makeStack } from '../js/core/synthetic.js';

for (const angle of [0, 3.3, -12, 45, 90, -70]) {
  test(`angle estimate at ${angle} degrees`, () => {
    const s = makeStack({ angle, shadeX: 60, noise: 10 });
    const a = estimateAngle(s.gray, s.width, s.height, { x: 0, y: 0, w: s.width, h: s.height });
    const d = Math.abs(((a - angle + 270) % 180) - 90);
    assert.ok(d < 0.2, `got ${a}`);
  });
}

test('a slanted row of large pores does not turn the layer direction', () => {
  const s = makeStack({ layers: 10, thicknessA: 16, thicknessB: 50, levelA: 130, levelB: 110, noise: 8 });
  for (let x = 60; x < 600; x += 45) for (let y = -9; y <= 9; y++) for (let q = -16; q <= 16; q++) if (Math.hypot(y / 9, q / 16) < 1) s.gray[Math.round(180 + x * 0.16 + y) * s.width + x + q] = 5;
  const a = findDirection(s.gray, s.width, s.height, { x: 0, y: 0, w: s.width, h: s.height });
  assert.ok(Math.abs(a) < 0.8, `got ${a}`);
});

for (const angle of [0, 5, -40, 90]) {
  test(`slanted pores do not mislead the angle estimate at ${angle} degrees`, () => {
    const s = makeStack({ angle, pores: 350, layers: 14, thicknessA: 8, thicknessB: 50, levelA: 130, levelB: 105, noise: 10 });
    const a = estimateAngle(s.gray, s.width, s.height, { x: 0, y: 0, w: s.width, h: s.height });
    const d = Math.abs(((a - angle + 270) % 180) - 90);
    assert.ok(d < 0.5, `got ${a}`);
  });
}

test('blur keeps constants and impulse mass, with and without the box approximation', () => {
  for (const sigma of [1, 3, 8]) {
    const c = blur(new Float32Array(60 * 50).fill(7), 60, 50, sigma);
    assert.ok(c.every((x) => Math.abs(x - 7) < 1e-3));
    const n = 121, img = new Float32Array(n * n);
    img[60 * n + 60] = 1;
    const b = blur(img, n, n, sigma);
    let m = 0, vx = 0;
    b.forEach((x, i) => { m += x; vx += x * ((i % n) - 60) ** 2; });
    assert.ok(Math.abs(m - 1) < 0.02);
    assert.ok(Math.abs(Math.sqrt(vx / m) - sigma) < 0.12 * sigma, `sigma ${sigma}`);
  }
});

test('the unrotated frame maps pixels onto themselves', () => {
  const f = makeFrame({ x: 10, y: 20, w: 101, h: 40 }, 0);
  assert.deepEqual(frameToImage(f, 0, 0), [10, 20]);
  assert.deepEqual(frameToImage(f, 100, 39), [110, 59]);
});

test('a region is resampled at reduced size as if the whole image had been blurred', () => {
  const { gray, width: w, height: h } = makeStack({ layers: 10, thicknessA: 9, thicknessB: 12, noise: 8 });
  for (const scale of [2, 12]) {
    const { frame: f, data, mask } = alignRegion(gray, w, h, { x: 60, y: 50, w: 90, h: 70 }, 20, scale), whole = blur(gray, w, h, 0.4 * scale);
    for (let v = 0, i = 0; v < f.h; v++) for (let u = 0; u < f.w; u++, i++) {
      if (mask[i]) assert.ok(Math.abs(data[i] - bilinear(whole, w, h, ...frameToImage(f, u, v))) < 0.01);
    }
  }
});

test('the median equals that of the sorted values', () => {
  const rand = rng(2);
  for (const n of [1, 2, 3, 10, 101, 2000]) for (const levels of [1, 3, 1e6]) {
    const a = Float32Array.from({ length: n }, () => Math.floor(rand() * levels) - 1), before = a.slice();
    assert.equal(middle(a), a.slice().sort()[n >> 1], `${n} values, ${levels} levels`);
    assert.deepEqual(a, before);
  }
});
