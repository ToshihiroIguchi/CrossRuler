import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseLabel, lengthsIn, readLabelSteps } from '../js/core/labels.js';
import { analyzeItem } from '../js/core/batch.js';
import { readModel } from '../js/core/network.js';
import { detectScaleBars } from '../js/core/scale.js';
import { runSteps } from '../js/core/steps.js';
import { makeStack } from '../js/core/synthetic.js';

const file = readFileSync(new URL('../js/core/labels.model', import.meta.url));
const net = readModel(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
// Text drawn with the DejaVu fonts, one hexadecimal digit of ink per pixel.
const printed = JSON.parse(readFileSync(new URL('./printed-lengths.json', import.meta.url), 'utf8'));
const W = 900, H = 700;

/** Write a text into an image, and a bar of `length` pixels below it. */
function print(gray, w, text, x, y, length, ink = 255) {
  const t = printed.find((q) => q.text === text);
  for (let v = 0; v < t.h; v++) for (let u = 0; u < t.w; u++) { const a = parseInt(t.ink[v * t.w + u], 16) / 15, i = (y + v) * w + x + u; gray[i] += (ink - gray[i]) * a; }
  if (length) for (let v = y + t.h + 10; v < y + t.h + 15; v++) gray.fill(ink, v * w + x, v * w + x + length);
}
const plain = (level = 0) => new Float32Array(W * H).fill(level);
const read = (gray, line = detectScaleBars(gray, W, H)[0]) => runSteps(readLabelSteps(net, gray, W, H, line));

test('lengths printed at a scale bar are read with their unit', () => {
  for (const [text, value, unit] of [['500 nm', 500, 'nm'], ['5.00um', 5, 'µm'], ['2 µm', 2, 'µm'], ['100 µm', 100, 'µm'], ['1.00mm', 1, 'mm'], ['250 nm', 250, 'nm']]) {
    for (const [back, ink] of [[0, 255], [255, 0]]) {
      const gray = plain(back);
      print(gray, W, text, 600, 600, 160, ink);
      const r = read(gray);
      assert.deepEqual([r?.value, r?.unit], [value, unit], `${text} on ${back}`);
      assert.ok(r.box.x > 595 && r.box.x + r.box.w < 760 && r.box.y > 595 && r.box.y + r.box.h < 645, 'the place of the text');
    }
  }
});

test('other text at a line is not taken for a length', () => {
  for (const text of ['20 kV', '4.74 µm']) { const gray = plain(); print(gray, W, text, 600, 600, 160); assert.equal(read(gray), null, text); }
  const gray = plain(); print(gray, W, '500 nm', 600, 100, 160);
  assert.equal(read(gray, { x1: 500, y1: 600, x2: 700, y2: 600 }), null, 'text far from the line');
});

test('a line that is not horizontal or lies outside the image is not looked at', () => {
  const gray = plain(); print(gray, W, '500 nm', 600, 600, 160);
  for (const line of [{ x1: 620, y1: 500, x2: 640, y2: 690 }, { x1: 950, y1: 640, x2: 1200, y2: 640 }]) assert.equal(read(gray, line), null);
});

const chars = (text, x = 100, step = 14) => [...text].flatMap((c, i) => (c === ' ' ? [] : [{ c, p: 0.95, x0: x + i * step, x1: x + i * step + 6, y0: c === '.' ? 58 : 50, y1: 62 }]));
const words = (text, ...more) => lengthsIn(chars(text, ...more), 600).map((f) => f.number + f.unit);

test('characters form a length only if number and unit are complete', () => {
  assert.deepEqual(words('5.00um'), ['5.00um']);
  assert.deepEqual(words('1000 nm'), ['1000nm']);
  assert.deepEqual(words('100?um?'), ['100um'], 'unit in brackets');
  for (const text of ['00nm', '05um', '0.0um', '123um', '5?m', '5m', '1.2.3um', 'um']) assert.deepEqual(words(text), [], text);
  assert.deepEqual(words('?? ? 5.0 mm'), [], 'a setting such as WD = 5.0 mm');
  assert.deepEqual(lengthsIn(chars('50 nm', 4), 600, [true, false]), [], 'a digit may be cut off');
  assert.equal(lengthsIn(chars('50 nm', 4), 600).length, 1, 'nothing lies beyond the edge of the image');
});

test('readings that disagree on the decimal point are refused', () => {
  const at = (number, p, x0 = 100) => ({ number, unit: 'um', p, H: 12, x0, x1: x0 + 60, y0: 50, y1: 62 }), bar = { x0: 90, x1: 200, y0: 80, y1: 80 };
  assert.equal(chooseLabel([at('1.00', 0.9), at('1.00', 0.8)], bar, 900).p, 0.9);
  assert.equal(chooseLabel([at('1.00', 0.9), at('100', 0.9), at('1.00', 0.9)], bar, 900).p, 0);
  assert.equal(chooseLabel([at('5', 0.9, 400), at('1.00', 0.9)], bar, 900).number, '1.00', 'the nearer one counts');
  const other = (y0) => ['a', 'b'].map(() => ({ ...at('2', 0.95), y0, y1: y0 + 12 })), one = [at('1.00', 0.9), at('1.00', 0.9)];
  assert.equal(chooseLabel([...one, ...other(98)], bar, 900).p, 0, 'two lengths beside one line');
  assert.equal(chooseLabel([...one, ...other(160)], bar, 900).p, 0.9);
  assert.equal(chooseLabel([], bar, 900), null);
});

test('in a batch, a length that was read has to be confirmed unless it is the one entered', () => {
  const s = makeStack({ width: W, height: H, spread: 0 }), roi = { x: 20, y: 20, w: 860, h: 540 };
  s.gray.fill(0, 580 * W);
  print(s.gray, W, '500 nm', 600, 600, 160);
  const item = (barLength, unit, reader = net) => analyzeItem({ gray: s.gray, w: W, h: H, text: '' }, {
    ref: { w: W, h: H }, roi, angle: 0, forest: null, workScale: 0, options: {}, scaling: { mode: 'each', pixel: 1, unit, barLength, stretchY: 1 } }, reader);
  const near = (r, pixel) => assert.ok(Math.abs(r.pixel / pixel - 1) < 0.01, `${r.pixel}`);
  let r = item(0.5, 'µm'); near(r, 0.5 / 160); assert.ok(!r.doubtful); assert.doesNotMatch(r.warnings.join(), /was read as/);
  r = item(0, 'µm'); near(r, 0.5 / 160); assert.ok(r.doubtful); assert.match(r.warnings.join(), /was read as 500 nm\. Compare/);
  r = item(2, 'µm'); near(r, 0.5 / 160); assert.ok(r.doubtful); assert.match(r.warnings.join(), /was read as 500 nm, not 2 µm as entered/);
  near(item(2, 'µm', null), 2 / 160);
  s.gray.fill(0, 580 * W, 632 * W); // the bar without its text
  r = item(2, 'µm'); near(r, 2 / 160); assert.ok(!r.doubtful);
  assert.throws(() => item(0, 'µm'), /could not be read/);
});
