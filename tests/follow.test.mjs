import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './kernels.mjs';
import { makeStack } from '../js/core/synthetic.js';
import { analyze, analyzeSteps } from '../js/core/analyze.js';
import { analyzeItem } from '../js/core/batch.js';
import { followSteps } from '../js/core/follow.js';
import { gapStats } from '../js/core/gaps.js';
import { alignRegion } from '../js/core/image.js';
import { readModel } from '../js/core/network.js';
import { detectScaleBars } from '../js/core/scale.js';
import { runParallel, runSteps } from '../js/core/steps.js';
import { fillVoids, findFrame, findVoids, plainImage } from '../js/core/voids.js';

const file = readFileSync(new URL('../js/core/layers.model', import.meta.url));
const net = readModel(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
const W = 360, H = 220, roi = { x: 5, y: 5, w: W - 10, h: H - 10 };
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

// Layers of phase A whose middle is as dark as phase B; only their edges are brighter.
const rims = { width: W, height: H, layers: 25, thicknessA: 13, thicknessB: 11, spread: 0.06, levelA: 140, levelB: 108, core: { level: 108, share: 0.7 }, blurSigma: 0.8, noise: 3 };
const hard = { ...rims, thicknessA: 14, thicknessB: 14, mottle: 8 };
const input = (s) => ({ gray: s.gray, w: W, h: H, roi, angle: 0 });

/** Differences between measured and true thickness of layers of each phase, and the number of layers with the wrong phase. */
function compare(s, r) {
  const errors = { A: [], B: [] }, places = [];
  let edge = -s.total / 2, wrong = 0;
  for (const t of s.truth) { places.push({ ...t, v: edge + t.thickness / 2 }); edge += t.thickness; }
  for (const l of r.layers) {
    const v = l.center - (r.frame.h - 1) / 2, t = places.reduce((a, b) => (Math.abs(b.v - v) < Math.abs(a.v - v) ? b : a));
    if (t.phase === l.phase) errors[l.phase].push(l.stats.median - t.thickness); else wrong++;
  }
  return { errors, wrong };
}

/** The network alone, on a region with its voids filled. */
function follow(s) {
  const al = alignRegion(s.gray, W, H, roi, 0, 1), { w, h } = al.frame, voids = findVoids(al.data, al.mask, w, h);
  const { result } = runSteps(followSteps(net, { data: voids ? fillVoids(al.data, al.mask, voids, w, h) : al.data, mask: al.mask, frame: al.frame, voids }, { lines: 120 }));
  return { ...result, frame: al.frame };
}

test('layers that only differ at their edges are followed and measured without bias', () => {
  for (const seed of [1, 2]) {
    // Edges of 2.6 px, four times the blur.
    const s = makeStack({ ...rims, core: { level: 108, share: 0.6 }, blurSigma: 0.65, seed }), r = follow(s), { errors, wrong } = compare(s, r);
    assert.equal(wrong, 0);
    assert.ok(errors.A.length >= 7 && errors.B.length >= 7, `${errors.A.length} and ${errors.B.length} layers`);
    for (const p of ['A', 'B']) assert.ok(Math.abs(mean(errors[p])) < 0.3, `phase ${p}: ${mean(errors[p]).toFixed(2)} px`);
  }
});

test('evenly bright layers keep their exact thickness when the network follows them', () => {
  const s = makeStack({ ...rims, core: null, seed: 3 }), { errors, wrong } = compare(s, follow(s));
  assert.equal(wrong, 0);
  for (const e of [...errors.A, ...errors.B]) assert.ok(Math.abs(e) < 0.15, `${e.toFixed(2)} px`);
});

test('the network takes over where brightness fails, and says so', () => {
  const s = makeStack({ ...hard, seed: 1 }), before = analyze(input(s)), r = analyze({ ...input(s), net });
  assert.equal(before.quality.level, 'poor');
  assert.equal(r.quality.level, 'check');
  assert.deepEqual(r.quality.reasons, ['network']);
  const { errors, wrong } = compare(s, r);
  assert.equal(wrong, 0);
  assert.ok(errors.A.length >= 6 && errors.B.length >= 6);
  for (const p of ['A', 'B']) assert.ok(Math.abs(mean(errors[p])) < 0.5, `phase ${p}: ${mean(errors[p]).toFixed(2)} px`);
  const setup = { ref: { w: W, h: H }, roi, refAngle: 0, angle: 0, labels: null, options: {}, scaling: { mode: 'same', pixel: 1, unit: 'px', stretchY: 1 } };
  assert.match(analyzeItem({ gray: s.gray, w: W, h: H }, setup, null, net).warnings.join(), /neural network/);
});

test('phase A is the darker one in layers followed by the network if the user wants it so', () => {
  const s = makeStack({ ...hard, seed: 1 }), r = analyze({ ...input(s), net, options: { brightIsA: false } });
  assert.ok(r.quality.reasons.includes('network'));
  assert.equal(compare(s, r).wrong, r.layers.length);
});

test('the network changes nothing where brightness is enough', () => {
  const s = makeStack({ width: W, height: H, layers: 15, thicknessA: 12, thicknessB: 16 });
  assert.deepEqual(analyze({ ...input(s), net }), analyze(input(s)));
});

test('the result of the network does not depend on the order in which workers finish', async () => {
  const q = { ...input(makeStack({ ...hard, seed: 1 })), net }, one = analyze(q);
  let n = 0;
  const pool = { run: (j) => new Promise((done) => { setTimeout(() => done(j.run()), (n++ * 7) % 5); }), cancel() {} };
  assert.deepEqual(await runParallel(analyzeSteps(q), pool), one);
});

test('voids between faint layers are found and do not disturb the thickness', () => {
  const breaks = [[9, -110, -80], [11, 20, 60], [13, -40, -10], [15, 80, 115]].map(([layer, from, to]) => ({ layer, from, to, level: 3 }));
  const s = makeStack({ ...hard, breaks, seed: 1 }), r = analyze({ ...input(s), net });
  assert.ok(r.quality.reasons.includes('network'));
  const { errors, wrong } = compare(s, r);
  assert.equal(wrong, 0);
  for (const p of ['A', 'B']) assert.ok(Math.abs(mean(errors[p])) < 0.6, `phase ${p}: ${mean(errors[p]).toFixed(2)} px`);
  const a = gapStats(r.layers.filter((l) => l.phase === 'A')), b = gapStats(r.layers.filter((l) => l.phase === 'B'));
  assert.equal(a.count, 4);
  assert.ok(Math.abs(a.void - 135) < 12, `${a.void} px of voids`);
  assert.equal(b.count, 0);
});

test('voids are compact dark places, not dark layers or specks', () => {
  const s = makeStack({ width: W, height: H, layers: 15, thicknessA: 12, thicknessB: 16, levelA: 145, levelB: 110, breaks: [{ layer: 7, from: -20, to: 10, level: 3 }] });
  const map = findVoids(s.gray, null, W, H), size = map.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(size - 30 * s.truth[7].thickness) < 0.2 * size, `${size} px`);
  assert.equal(findVoids(makeStack({ width: W, height: H, layers: 15, levelA: 200, levelB: 5 }).gray, null, W, H), null);
  assert.equal(findVoids(makeStack({ width: W, height: H, layers: 15 }).gray, null, W, H), null);
});

test('dark corners of an image with shading are no voids', () => {
  const s = makeStack({ width: 600, height: 400, layers: 24, thicknessA: 10, thicknessB: 22, levelA: 90, levelB: 170, shadeX: 60, shadeY: 30, breaks: [{ layer: 11, from: 100, to: 130, level: 5 }] });
  const map = findVoids(s.gray, null, 600, 400);
  if (map) map.forEach((x, i) => assert.ok(!x || Math.abs((i % 600) - 414.5) < 20, `void at column ${i % 600}`));
});

test('only the region decides what is a void', () => {
  const s = makeStack({ width: W, height: H, layers: 15 }), page = Float32Array.from(s.gray);
  for (let y = 0; y < H; y++) for (let x = W / 2; x < W; x++) page[y * W + x] = 255; // a white page beside the image
  assert.equal(plainImage(page, W, H, { x: 0, y: 0, w: W / 2, h: H }), page);
});

test('a printed frame around the scale bar is not measured', () => {
  const s = makeStack({ width: W, height: H, layers: 21, thicknessA: 10, thicknessB: 14, seed: 2 }), g = s.gray, box = { x: 270, y: 165, w: 80, h: 45 };
  for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) g[y * W + x] = y > box.y && y < box.y + box.h - 1 && x > box.x && x < box.x + box.w - 1 ? 255 : 0;
  for (let y = 198; y < 202; y++) g.fill(0, y * W + 290, y * W + 330);
  const f = findFrame(g, W, H, detectScaleBars(g, W, H));
  assert.ok(f && f.x <= box.x && f.y <= box.y && f.x + f.w >= box.x + box.w && f.y + f.h >= box.y + box.h, JSON.stringify(f));
  const r = analyze(input(s)), { errors, wrong } = compare(s, r);
  assert.equal(wrong, 0);
  for (const l of r.layers) for (const q of l.samples) assert.ok(q.u + roi.x < box.x || Math.max(q.start, q.end) + roi.y < box.y + 1 || q.start + roi.y > box.y + box.h);
  for (const e of [...errors.A, ...errors.B]) assert.ok(Math.abs(e) < 0.3);
  assert.equal(gapStats(r.layers).count, 0);
});

test('a single void with a glow is listed in its own layer only, and leaves the layers beside it alone', () => {
  for (const level of [2, 20]) {
    const s = makeStack({ width: 200, height: 125, layers: 13, thicknessA: 9.5, thicknessB: 13.5, spread: 0.04, levelA: 138, levelB: 105, blurSigma: 0.8, noise: 3, breaks: [{ layer: 7, from: -30, to: -17, level, glow: 25, reach: 5 }], seed: 4 });
    const r = analyze({ gray: s.gray, w: 200, h: 125, roi: { x: 0, y: 0, w: 200, h: 125 }, angle: 0, net });
    assert.equal(r.quality.level, 'ok');
    const a = gapStats(r.layers.filter((l) => l.phase === 'A')), b = gapStats(r.layers.filter((l) => l.phase === 'B'));
    assert.equal(a.count, 1);
    assert.ok(Math.abs(a.gap - 13) < 4, `${a.gap} px`);
    assert.equal(b.count, 0);
    const { errors, wrong } = compare(s, r);
    assert.equal(wrong, 0);
    for (const e of [...errors.A, ...errors.B]) assert.ok(Math.abs(e) < 0.5, `${e.toFixed(2)} px`);
  }
});
