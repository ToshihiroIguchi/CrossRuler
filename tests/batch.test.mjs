import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeItem, combine, phaseStats, referenceBar } from '../js/core/batch.js';
import { makeStack } from '../js/core/synthetic.js';
import { run, errors, strokes } from './helpers.mjs';

const image = (spec, text = '') => { const s = makeStack(spec); return { s, img: { gray: s.gray, w: s.width, h: s.height, text } }; };
const setup = (over = {}, scaling = {}) => ({
  ref: { w: 640, h: 480 }, roi: { x: 20, y: 20, w: 600, h: 440 }, angle: null, forest: null, workScale: 0, options: {},
  scaling: { mode: 'same', pixel: 1, unit: 'nm', barLength: 0, stretchY: 1, ...scaling }, ...over,
});
function addBar(img, len) {
  for (let y = 440; y < 480; y++) img.gray.fill(0, y * 640, (y + 1) * 640);
  for (let y = 458; y < 462; y++) img.gray.fill(255, y * 640 + 400, y * 640 + 400 + len);
}

test('a classifier trained on one image measures images with other shading, contrast and tilt', () => {
  const low = { levelA: 135, levelB: 118, noise: 8, blurSigma: 1.5 };
  const { res } = run(low, { labels: strokes() });
  assert.ok(res.forest);
  for (const spec of [{ ...low, seed: 2, shadeX: 90 }, { ...low, seed: 3, levelA: 175, levelB: 150, angle: 4 }]) {
    const { s, img } = image(spec);
    const r = analyzeItem(img, setup({ forest: res.forest, workScale: res.frame.scale }));
    assert.ok(Math.abs(r.angle - (spec.angle ?? 0)) < 0.2);
    const e = errors(s, { frame: r.frame, layers: r.layers.map((l) => ({ ...l, stats: { mean: l.mean } })) });
    assert.ok(e.length >= 18, `${e.length} layers`);
    for (const x of e) { assert.equal(x.phase, x.truePhase); assert.ok(Math.abs(x.got - x.truth) < 1.2, `${x.id} ${x.got} ${x.truth}`); }
  }
});

test('the scale can be read from each image, so different magnifications agree', () => {
  const each = { mode: 'each', unit: 'µm', barLength: 10 }, roi = { x: 20, y: 20, w: 600, h: 400 };
  const means = [[10, 22, 100], [15, 33, 150]].map(([thicknessA, thicknessB, bar]) => {
    const { img } = image({ thicknessA, thicknessB, spread: 0 });
    addBar(img, bar);
    return phaseStats(analyzeItem(img, setup({ roi }, each)).layers, 'B').mean;
  });
  assert.ok(Math.abs(means[0] - 2.2) < 0.02 && Math.abs(means[1] - 2.2) < 0.02, String(means));
  assert.throws(() => analyzeItem(image({}).img, setup({ roi }, each)), /No scale bar/);
  assert.throws(() => analyzeItem(image({}).img, setup({ roi }, { mode: 'each' })), /no scale bar length/);
});

test('metadata sets the scale, or raises a warning when it contradicts the shared scale', () => {
  const { img } = image({ spread: 0 }, 'PixelWidth=2e-9\n');
  assert.ok(Math.abs(phaseStats(analyzeItem(img, setup({}, { mode: 'each' })).layers, 'B').mean - 44) < 0.4);
  assert.match(analyzeItem(img, setup()).warnings.join(), /differs from the scale/);
  assert.doesNotMatch(analyzeItem(img, setup({}, { pixel: 2 })).warnings.join(), /differs from the scale/);
});

test('another magnification raises a warning when the scale is shared', () => {
  const at = (bar) => { const { img } = image({}); if (bar) addBar(img, bar); return img; };
  const scaling = { mode: 'same', pixel: 0.1, unit: 'µm', barLength: 10 }, roi = { x: 20, y: 20, w: 600, h: 400 };
  const refBar = referenceBar(at(100), scaling);
  assert.ok(Math.abs(refBar - 100) < 0.1);
  const notes = (bar) => analyzeItem(at(bar), setup({ roi }, { ...scaling, refBar })).warnings.join();
  assert.match(notes(150), /magnification/);
  assert.doesNotMatch(notes(100), /magnification/);
  assert.doesNotMatch(notes(0), /magnification/);
});

test('images of another size are flagged, and a region outside the image is refused', () => {
  const { img } = image({ width: 800, height: 480 });
  assert.match(analyzeItem(img, setup()).warnings.join(), /size differs/);
  assert.throws(() => analyzeItem(image({ width: 200, height: 160 }).img, setup()), /does not fit/);
});

test('combined statistics pool measurements and separate the spread between images', () => {
  const layer = (phase, values) => ({ phase, values, mean: values.reduce((a, b) => a + b) / values.length, continuity: 1 });
  const c = combine([[layer('A', [1, 1, 1, 1])], [layer('A', [3, 3])], [layer('B', [9])]], 'A');
  assert.equal(c.images, 2); assert.equal(c.n, 6); assert.equal(c.layers, 2);
  assert.ok(Math.abs(c.mean - 10 / 6) < 1e-9);
  assert.equal(c.meanOfImages, 2);
  assert.ok(Math.abs(c.sdBetweenImages - Math.SQRT2) < 1e-9);
});
