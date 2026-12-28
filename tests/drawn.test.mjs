import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { errors, strokes } from './helpers.mjs';
import { analyze } from '../js/core/analyze.js';
import { analyzeItem, prepareSetup } from '../js/core/batch.js';
import { chromaOf } from '../js/core/drawn.js';
import { rgbaToGray } from '../js/core/image.js';
import { drawOnStack, makeStack } from '../js/core/synthetic.js';

const REDS = [[255, 0, 0], [240, 60, 20], [255, 40, 90], [230, 20, 0]];
const picture = (s, rgba) => ({ gray: rgbaToGray(rgba, s.width, s.height), chroma: chromaOf(rgba), w: s.width, h: s.height, text: '' });
const region = (s) => ({ x: 20, y: 20, w: s.width - 40, h: s.height - 40 });

function run(spec, drawing, { edit = null, ...more } = {}) {
  const s = makeStack({ seed: 3, ...spec }), rgba = drawOnStack(s, drawing);
  edit?.(rgba, s);
  return { s, res: analyze({ ...picture(s, rgba), roi: region(s), angle: s.angle, ...more }) };
}

function close(s, res, { layers = 23, bias = 0.1, worst = 0.3 } = {}) {
  const e = errors(s, res);
  assert.equal(e.length, layers);
  assert.equal(new Set(e.map((x) => x.k)).size, layers, 'each layer is found once');
  for (const x of e) assert.equal(x.phase, x.truePhase, `phase of ${x.id}`);
  for (const p of ['A', 'B']) {
    const d = e.filter((x) => x.phase === p).map((x) => x.got - x.truth), mean = d.reduce((a, b) => a + b, 0) / d.length;
    assert.ok(Math.abs(mean) < bias, `bias ${p} = ${mean.toFixed(3)} px`);
    assert.ok(Math.max(...d.map(Math.abs)) < worst, `worst ${p} = ${Math.max(...d.map(Math.abs)).toFixed(3)} px`);
  }
}

for (const [name, spec, drawing, tol] of [
  ['one colour', {}, {}],
  ['colours that differ from line to line', {}, { colours: REDS, jitter: 0.4 }],
  ['different hues', {}, { colours: [[255, 0, 0], [0, 200, 0], [0, 80, 255], [255, 220, 0]] }],
  ['translucent lines', {}, { alpha: 0.4 }],
  ['lines of 1 px', {}, { size: 1 }],
  ['lines of 5 px', {}, { size: 5 }],
  ['tilted layers', { angle: 7 }, { colours: REDS }],
  ['vertical layers', { angle: 90, width: 480, height: 640 }, {}],
  ['strong shading', { shadeX: 120, shadeY: 60 }, {}],
  ['phases that hardly differ', { levelA: 125, levelB: 115, noise: 8 }, { jitter: 0.4 }],
  ['a large image at reduced resolution', { width: 2400, height: 1600, layers: 30, thicknessA: 30, thicknessB: 60 }, { size: 5 }, { layers: 29 }],
]) test(`drawn lines: ${name}`, () => {
  const { s, res } = run(spec, drawing);
  assert.equal(res.drawn, 'used');
  close(s, res, tol);
  for (const l of res.layers) assert.equal(l.interruptions.gaps.length, 0);
});

test('drawn lines: roughness follows the lines', () => {
  const { s, res } = run({ waviness: 8 }, {});
  assert.equal(res.drawn, 'used');
  close(s, res);
  for (const l of res.layers) assert.ok(Math.abs(l.roughness - 8 / Math.SQRT2) < 0.4, `roughness ${l.roughness}`);
});

test('drawn lines: gaps in single lines are bridged and are no interruptions', () => {
  const { s, res } = run({}, { skips: [{ line: 5, from: -50, to: -44 }, { line: 6, from: -48, to: -43 }, { line: 9, from: 20, to: 50 }, { line: 18, from: 100, to: 112 }] });
  assert.equal(res.drawn, 'used');
  close(s, res);
  for (const l of res.layers) { assert.equal(l.interruptions.gaps.length, 0); assert.equal(l.continuity, 1); }
});

test('drawn lines: interrupted layers are found with their length and content', () => {
  const breaks = [{ layer: 5, from: -100, to: -60 }, { layer: 9, from: 0, to: 60, level: 10 }, { layer: 13, from: 80, to: 105 }, { layer: 13, from: 150, to: 200, level: 10 }];
  const { s, res } = run({ breaks }, { jitter: 0.4, colours: REDS });
  assert.equal(res.drawn, 'used');
  close(s, res);
  const e = errors(s, res), found = res.layers.flatMap((l, i) => l.interruptions.gaps.flatMap((g) => g.parts.map((p) => ({ layer: e[i].k, kind: p.kind, size: p.end - p.start }))));
  assert.equal(found.length, breaks.length);
  breaks.forEach((b, i) => {
    assert.equal(found[i].layer, b.layer);
    assert.equal(found[i].kind, b.level === undefined ? 'filled' : 'void');
    assert.ok(Math.abs(found[i].size - (b.to - b.from)) <= 2, `length ${found[i].size}`);
  });
});

test('drawn lines: a forgotten line costs only the layers beside it', () => {
  const { s, res } = run({}, { without: [8] });
  assert.equal(res.drawn, 'used');
  close(s, res, { layers: 21 });
});

test('drawn lines: the setting and strokes tell which phase is which', () => {
  for (const more of [{ options: { brightIsA: false } }, { options: { brightIsA: false }, labels: strokes()(makeStack({ seed: 3 })) }]) {
    const { s, res } = run({}, {}, more), swapped = errors(s, res).filter((x) => x.phase !== x.truePhase).length;
    assert.equal(swapped, more.labels ? 0 : res.layers.length);
  }
});

/** Keep the brightness of every pixel but only blurred colour of blocks of 2 x 2, as compressed images do. */
function spreadColour(rgba, { width: w, height: h }) {
  const cw = w >> 1, ch = h >> 1, y = rgbaToGray(rgba, w, h), planes = [0, 2].map((c) => {
    const small = new Float32Array(cw * ch), out = new Float32Array(cw * ch);
    for (let i = 0; i < w * h; i++) small[((i / w) >> 1) * cw + ((i % w) >> 1)] += (rgba[4 * i + c] - y[i]) / 4;
    for (let v = 1; v < ch - 1; v++) for (let u = 1; u < cw - 1; u++) for (const d of [-cw, 0, cw]) out[v * cw + u] += (small[v * cw + u + d - 1] + 2 * small[v * cw + u + d] + small[v * cw + u + d + 1]) * (d ? 1 : 3) / 20;
    return out;
  });
  for (let i = 0; i < w * h; i++) {
    const k = ((i / w) >> 1) * cw + ((i % w) >> 1), r = y[i] + planes[0][k], b = y[i] + planes[1][k];
    rgba.set([r, (y[i] - 0.299 * r - 0.114 * b) / 0.587, b], 4 * i);
  }
}

for (const [name, drawing, worst = 0.6] of [['red', { jitter: 0.4 }], ['yellow', { colours: [[255, 230, 0]] }], ['wide and blue', { size: 5, colours: [[0, 60, 255]] }], ['translucent', { alpha: 0.4 }, 0.8]]) {
  test(`drawn lines: colour spread by compression, ${name}`, () => {
    const { s, res } = run({}, drawing, { edit: spreadColour });
    assert.equal(res.drawn, 'used');
    close(s, res, { bias: 0.2, worst });
  });
}

const box = (rgba, w, x0, y0, x1, y1, c) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) rgba.set(c, (y * w + x) * 4); };

test('coloured marks that are no interfaces are taken out, and brightness is used', () => {
  const none = { without: Array.from({ length: 25 }, (_, i) => i) };
  const { s, res } = run({}, none, { edit(rgba, { width: w }) {
    for (const [x0, y0, x1, y1] of [[100, 90, 500, 93], [100, 390, 500, 393], [100, 90, 103, 393], [497, 90, 500, 393], [250, 100, 253, 380]]) box(rgba, w, x0, y0, x1, y1, [255, 0, 0]);
    for (let i = 0; i < 6; i++) box(rgba, w, 300 + 14 * i, 200, 308 + 14 * i, 214, [255, 255, 0]);
  } });
  assert.equal(res.drawn, 'removed');
  close(s, res, { bias: 0.2, worst: 0.6 });
});

test('lines on one side of the layers only do not count as interfaces', () => {
  const { s, res } = run({}, { without: Array.from({ length: 13 }, (_, i) => 2 * i) });
  assert.equal(res.drawn, 'removed');
  close(s, res, { bias: 0.3, worst: 0.6 });
});

test('a grey image has no colourfulness and is measured as before', () => {
  const s = makeStack({ seed: 3 }), rgba = drawOnStack(s, { alpha: 0 });
  assert.equal(chromaOf(rgba), null);
  const p = picture(s, rgba), res = analyze({ ...p, roi: region(s) });
  assert.equal(res.drawn, null);
  const { chroma, ...gray } = p;
  assert.deepEqual(res.layers, analyze({ ...gray, roi: region(s) }).layers);
});

test('several images: drawn lines are used where there are any, and strokes for the others', () => {
  const s = makeStack({ seed: 3 }), other = makeStack({ seed: 4 }), img = picture(s, drawOnStack(s, { colours: REDS })), roi = region(s);
  const setup = prepareSetup(img, { roi, refAngle: 0, angle: 0, labels: strokes()(s), options: {}, scaling: { mode: 'same', pixel: 1, refPixel: null, unit: 'px', barLength: 0, stretchY: 1 } });
  assert.ok(setup.forest);
  const drawn = analyzeItem(img, setup), plain = analyzeItem(picture(other, drawOnStack(other, { alpha: 0 })), setup);
  assert.ok(drawn.warnings.some((w) => /between the coloured lines/.test(w)));
  assert.equal(drawn.serious, 0);
  assert.equal(drawn.layers.length, 23);
  assert.ok(plain.layers.length >= 18 && !plain.warnings.some((w) => /coloured/i.test(w)));
});
