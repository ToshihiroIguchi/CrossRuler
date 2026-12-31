import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeItem, combine, itemResult, itemRoi, ownInputs, phaseStats, prepareSetup, referenceBar } from '../js/core/batch.js';
import { analyze, MAX_PIXELS } from '../js/core/analyze.js';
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

const payload = (over = {}, scaling = {}) => ({
  roi: { x: 20, y: 20, w: 600, h: 400 }, refAngle: 0, angle: null, labels: null, options: {},
  scaling: { mode: 'same', pixel: 1, refPixel: null, unit: 'px', barLength: 0, stretchY: 1, ...scaling }, ...over,
});

test('the reference image keeps its Exclude strokes, angle and scale in a batch', () => {
  const { img } = image({}), labels = new Uint8Array(640 * 480);
  for (let y = 150; y < 330; y++) for (let x = 200; x < 420; x++) { img.gray[y * 640 + x] = (x * 7 + y * 13) % 5 ? 250 : 20; labels[y * 640 + x] = 3; }
  const p = payload({ labels, refAngle: 0.5 }, { mode: 'each', unit: 'µm', pixel: 0.2, refPixel: 0.2 });
  const alone = analyze({ ...img, roi: p.roi, angle: 0.5, labels }), prepared = prepareSetup(img, p);
  const r = analyzeItem({ ...img, gray: img.gray.slice() }, prepared);
  assert.equal(r.angle, 0.5); assert.equal(r.pixel, 0.2);
  assert.deepEqual(r.layers.map((l) => l.samples), alone.layers.map((l) => l.samples));
  const other = image({ seed: 5 }).img;
  assert.throws(() => analyzeItem(other, prepared), /no scale bar length/);
});

test('strokes outside the region stop the batch instead of being ignored', () => {
  const { s, img } = image({}), labels = strokes()(s);
  assert.ok(prepareSetup(img, payload({ labels })).forest);
  assert.throws(() => prepareSetup(img, payload({ labels, roi: { x: 20, y: 20, w: 600, h: 80 } })), /outside the region/);
  assert.equal(prepareSetup(img, payload()).forest, null);
});

test('a scale bar that may be another line raises a warning', () => {
  const each = { mode: 'each', unit: 'µm', barLength: 10, refPixel: 0.1 }, roi = { x: 20, y: 20, w: 600, h: 400 };
  const notes = (bar, scaling = {}, box = roi) => { const { img } = image({}); addBar(img, bar); return analyzeItem(img, setup({ roi: box }, { ...each, ...scaling })).warnings.join(); };
  assert.doesNotMatch(notes(100), /scale bar/);
  assert.match(notes(150), /green line/);
  assert.match(notes(150, { refPixel: null }, { x: 20, y: 20, w: 600, h: 455 }), /inside the measured region/);
});

test('an estimated angle far from the reference raises a warning', () => {
  const { img } = image({ angle: 4 });
  assert.match(analyzeItem(img, setup({ refAngle: 60 })).warnings.join(), /far from 60°/);
  assert.doesNotMatch(analyzeItem(img, setup({ refAngle: 0 })).warnings.join(), /far from/);
});

test('a work scale from a small reference does not lift the pixel limit', () => {
  const w = 2400, h = 1600, { img } = image({ width: w, height: h, layers: 40, thicknessA: 30, thicknessB: 45 });
  const r = analyzeItem(img, setup({ ref: { w: 640, h: 480 }, roi: { x: 0, y: 0, w: 640, h: 480 }, workScale: 1 }));
  assert.ok(Math.abs(r.frame.scale - Math.sqrt((w * h) / MAX_PIXELS)) < 1e-9);
  assert.match(r.warnings.join(), /lower resolution/);
});

test('interruptions are combined by length and reported in physical units', () => {
  const breaks = Array.from({ length: 12 }, (_, i) => ({ layer: 2 * i + 1, from: 0, to: 40, level: i % 2 ? 5 : undefined }));
  const broken = analyzeItem(image({ breaks }).img, setup({}, { pixel: 0.5 })), whole = analyzeItem(image({}).img, setup({}, { pixel: 0.5 }));
  const g = phaseStats(broken.layers, 'A').gaps, all = combine([broken.layers, whole.layers], 'A').gaps;
  assert.ok(Math.abs(g.meanLength - 20) < 0.5, `${g.meanLength}`);
  assert.ok(Math.abs(g.voidShare - 0.5) < 0.05, `${g.voidShare}`);
  assert.ok(Math.abs(all.rate - g.rate / 2) < 0.003 && all.voidShare === g.voidShare);
});

test('a grey level set for voids follows the brightness and contrast of each image', () => {
  const spec = { breaks: Array.from({ length: 12 }, (_, i) => ({ layer: 2 * i + 1, from: 0, to: 40, level: 55 })) }, { img } = image(spec);
  const prepared = prepareSetup(img, payload({ options: { voidLevel: 70 } }));
  // The same picture, compressed as by a very bright spot in a TIFF file that is stretched to its full range.
  const other = { ...img, gray: img.gray.map((g) => 0.5 * g) };
  for (const x of [img, other]) for (const phase of ['A', 'B']) {
    const g = phaseStats(analyzeItem(x, prepared).layers, phase).gaps;
    assert.equal(g.count, phase === 'A' ? g.layers : 0);
    if (phase === 'A') assert.equal(g.voidShare, 1);
  }
});

test('voids are unclear where the grey level carried over falls to black', () => {
  const breaks = (level) => Array.from({ length: 12 }, (_, i) => ({ layer: 2 * i + 1, from: 0, to: 40, level }));
  const prepared = prepareSetup(image({ breaks: breaks(20) }).img, payload({ options: { voidLevel: 50 } }));
  const r = analyzeItem(image({ levelA: 130, levelB: 30, noise: 3, breaks: breaks(0) }).img, prepared), g = phaseStats(r.layers, 'A').gaps;
  assert.ok(g.count > 0);
  assert.equal(g.filledShare, 0); assert.equal(g.unclearShare, 1);
  assert.match(r.warnings.join(), /Voids cannot be told/);
});

test('measuring an image of a batch again changes nothing unless its inputs change', () => {
  const { s, img } = image({}), other = image({ seed: 4, levelA: 170, levelB: 120, breaks: [{ layer: 5, from: 0, to: 40, level: 5 }] });
  const labels = strokes()(s), options = { voidLevel: 40 };
  const prepared = prepareSetup(img, payload({ labels, options }, { pixel: 0.5, unit: 'nm' }));
  const first = analyzeItem(other.img, prepared);
  const again = (over = {}) => {
    const own = { roi: first.roi, angle: first.angle, labels: null, options, ...over };
    return itemResult(analyze({ ...other.img, ...ownInputs(prepared, 640, own) }), { ...own, pixel: 0.5, stretchY: 1 });
  };
  assert.deepEqual(again().layers, first.layers);
  assert.deepEqual(again({ labels: new Uint8Array(640 * 480) }).layers, first.layers);
  const lower = again({ roi: { x: 20, y: 20, w: 600, h: 250 } });
  assert.ok(lower.layers.length < first.layers.length);
  assert.ok(Math.abs(phaseStats(lower.layers, 'B').mean - phaseStats(first.layers, 'B').mean) < 0.5);
});

test('strokes of an image replace the learned phases only if both lie inside its region', () => {
  const { s, img } = image({}), labels = strokes()(s), prepared = prepareSetup(img, payload({ labels }));
  const own = (over) => ownInputs(prepared, 640, { roi: { x: 20, y: 20, w: 600, h: 400 }, angle: 0, labels, options: {}, ...over });
  assert.equal(own({}).forest, null);
  assert.equal(own({ labels: labels.map((v) => (v === 1 ? 1 : 0)) }).forest, prepared.forest);
  assert.equal(own({ roi: { x: 20, y: 20, w: 600, h: 80 } }).forest, prepared.forest);
});

test('serious warnings come before mere notes, and a contradicted scale makes a result doubtful', () => {
  const good = analyzeItem(image({ width: 800, height: 480 }).img, setup());
  assert.match(good.warnings.slice(good.serious).join(), /size differs/);
  assert.equal(good.serious, 0); assert.equal(good.doubtful, false);
  const { img } = image({ width: 800, height: 480 }, 'PixelWidth=2e-9\n'), other = analyzeItem(img, setup());
  assert.equal(other.serious, 1); assert.match(other.warnings[0], /differs from the scale/); assert.equal(other.doubtful, true);
  assert.equal(analyzeItem(img, setup({}, { mode: 'each' })).doubtful, false);
});

test('low reliability is named first and makes a result doubtful until it is measured well', () => {
  const { img } = image({ layers: 12 }), roi = { x: 20, y: 20, w: 600, h: 440 }, r = analyze({ ...img, roi, angle: 0 });
  const inputs = { roi, angle: 0, pixel: 1, stretchY: 1, warnings: ['Another warning'] };
  const poor = itemResult({ ...r, quality: { ...r.quality, level: 'poor', coverage: 0.4 } }, inputs), fine = itemResult(r, inputs);
  assert.match(poor.warnings[0], /Low reliability.*40 %/); assert.equal(poor.warnings[1], 'Another warning'); assert.equal(poor.doubtful, true);
  assert.equal(fine.warnings[0], 'Another warning'); assert.equal(fine.doubtful, false);
});

test('a grey level for voids that was changed for one image is used as it is', () => {
  const { img } = image({}), prepared = prepareSetup(img, payload({ options: { voidLevel: 40 } }));
  const own = (voidLevel) => ownInputs(prepared, 640, { roi: prepared.roi, angle: 0, labels: null, options: { voidLevel } }).options;
  assert.deepEqual(own(40), prepared.options);
  assert.deepEqual(own(60), { voidLevel: 60 });
});

test('a region that covers the whole reference image covers other images as well', () => {
  const ref = { w: 640, h: 480 };
  assert.deepEqual(itemRoi({ ref, roi: { x: 0, y: 0, w: 640, h: 480 } }, 800, 700), { x: 0, y: 0, w: 800, h: 700 });
  assert.deepEqual(itemRoi({ ref, roi: { x: 20, y: 20, w: 600, h: 440 } }, 400, 300), { x: 20, y: 20, w: 380, h: 280 });
});

test('a scale set from the outer edges of the end marks still allows the magnification to be compared', () => {
  const marked = (len) => {
    const { img } = image({});
    addBar(img, len);
    for (let y = 446; y < 474; y++) for (const x of [400, 400 + len - 6]) img.gray.fill(255, y * 640 + x, y * 640 + x + 6);
    return img;
  };
  const roi = { x: 20, y: 20, w: 600, h: 400 };
  for (const outer of [106, 100]) { // the length between the outer edges, and between the centres
    const scaling = { mode: 'same', pixel: 10 / outer, unit: 'µm', barLength: 10 }, refBar = referenceBar(marked(106), scaling);
    assert.ok(Math.abs(refBar - 100) < 0.3, `${outer}: ${refBar}`);
    const notes = (len) => analyzeItem(marked(len), setup({ roi }, { ...scaling, refBar })).warnings.join();
    assert.match(notes(156), /magnification/);
    assert.doesNotMatch(notes(106), /magnification/);
  }
});

test('an image whose scale rests on a grey line without end marks does not count at first', () => {
  const { img } = image({}), roi = { x: 20, y: 20, w: 600, h: 400 };
  addBar(img, 0);
  for (let k = 0; k < 26; k++) for (let y = 446; y < 454; y++) img.gray.fill(255, y * 640 + 12 + k * 13, y * 640 + 15 + k * 13); // text
  for (let y = 464; y < 466; y++) img.gray.fill(130, y * 640 + 50, y * 640 + 450);
  const r = analyzeItem(img, setup({ roi }, { mode: 'each', unit: 'µm', barLength: 10 }));
  assert.ok(r.doubtful);
  assert.match(r.warnings.join(), /without end marks/);
});
