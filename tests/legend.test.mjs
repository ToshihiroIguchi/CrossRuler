import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { findLegend, heightAboveLegend } from '../js/core/legend.js';
import { detectScaleBars } from '../js/core/scale.js';
import { findDirection } from '../js/core/direction.js';
import { analyze } from '../js/core/analyze.js';
import { analyzeItem } from '../js/core/batch.js';
import { makeStack } from '../js/core/synthetic.js';

const W = 640, H = 520, TOP = 476;

/** Print a bar with text-like marks and a scale of ticks below the image. */
function addLegend(gray, { back = 0, ink = 255, frame = false, solid = false, border = 0 } = {}) {
  const fill = (x, y, w, h, v) => { for (let j = y; j < y + h; j++) gray.fill(v, j * W + x, j * W + x + w); };
  fill(0, TOP, W, H - TOP, back);
  for (let k = 0; k < 26; k++) {
    const x = 12 + k * 13;
    fill(x, TOP + 14, 2, 14, ink); fill(x, TOP + 14 + (k % 3) * 6, 8, 2, ink);
    if (k % 2) fill(x + 6, TOP + 14, 2, 14, ink);
  }
  if (solid) fill(480, TOP + 30, 120, 3, ink); else for (let k = 0; k <= 10; k++) fill(480 + k * 12, TOP + 24, 2, 8, ink);
  if (border) fill(0, H - border, W, border, ink);
  if (frame) { fill(0, TOP, W, 2, ink); fill(0, H - 2, W, 2, ink); for (const x of [0, 180, 460, W - 2]) fill(x, TOP, 2, H - TOP, ink); }
}

const stack = (spec) => makeStack({ width: W, height: H, noise: 10, thicknessA: 20, thicknessB: 30, ...spec }).gray;

test('an information bar is found whatever its colours, frame and scale look like', () => {
  const styles = [{}, { back: 255, ink: 0 }, { back: 50, ink: 230, frame: true }, { solid: true }];
  for (const angle of [0, 4, 90]) for (const style of styles) {
    const gray = stack({ angle, layers: angle === 90 ? 14 : 10 });
    addLegend(gray, style);
    assert.equal(findLegend(gray, W, H), TOP, JSON.stringify({ angle, ...style }));
    assert.equal(heightAboveLegend(gray, W, H, detectScaleBars(gray, W, H)), TOP - 2);
  }
});

test('a border of any height below the information bar does not hide it', () => {
  for (const style of [{}, { back: 255, ink: 0 }, { solid: true }]) for (const border of [1, 4, 6, 8, 10, 12, 16, 20]) {
    const gray = stack({ layers: 24 });
    addLegend(gray, { ...style, border });
    assert.equal(findLegend(gray, W, H), TOP, JSON.stringify({ ...style, border }));
  }
});

test('a layer with the grey level of the information bar is not cut off with it', () => {
  const layer = (gray, from, level, noise) => { for (let i = from * W; i < TOP * W; i++) gray[i] = Math.max(0, level + noise * Math.sin(i * 12.9898) * 1.4); };
  for (const height of [15, 30, 52]) {
    const calm = stack({ layers: 24 }), framed = stack({ layers: 24 });
    layer(calm, TOP - height, 90, 1); addLegend(calm, { back: 90 });
    assert.ok(Math.abs(findLegend(calm, W, H) - TOP) <= 1, `calm ${height}: ${findLegend(calm, W, H)}`);
    layer(framed, TOP - height, 0, 0); addLegend(framed, { frame: true });
    assert.equal(findLegend(framed, W, H), TOP, `framed ${height}`);
  }
  // Saturated layer without any visible edge: the region ends inside the layer or the bar, but above the text.
  const black = stack({ layers: 24 });
  layer(black, TOP - 52, 0, 0); addLegend(black);
  const top = findLegend(black, W, H);
  assert.ok(top > TOP - 10 && top < TOP + 14, `saturated: ${top}`);
});

test('layers and surroundings are not taken for an information bar', () => {
  for (const noise of [0, 2, 10]) for (const angle of [0, 1, 30, 90]) for (const levelB of [0, 90, 255]) {
    for (const thicknessB of [30, 120]) {
      const gray = stack({ noise, angle, levelB, thicknessB, layers: 9, pores: 60 }).map((v) => Math.max(0, Math.min(255, v)));
      assert.equal(findLegend(gray, W, H), null, JSON.stringify({ noise, angle, levelB, thicknessB }));
    }
  }
});

test('without an information bar only a scale bar near the bottom edge limits the region', () => {
  const gray = stack({ layers: 10 });
  assert.equal(heightAboveLegend(gray, W, H), H);
  assert.equal(heightAboveLegend(gray, W, H, [{ y1: 480 }]), Math.round(480 - 0.045 * H));
  assert.equal(heightAboveLegend(gray, W, H, [{ y1: 200 }]), H);
});

test('layers next to an information bar keep their thickness', () => {
  for (const angle of [0, 90]) {
    const gray = stack({ angle, spread: 0, layers: angle ? 20 : 24 });
    addLegend(gray);
    const roi = { x: 0, y: 0, w: W, h: heightAboveLegend(gray, W, H, detectScaleBars(gray, W, H)) };
    const found = findDirection(gray, W, H, roi), { layers } = analyze({ gray, w: W, h: H, roi, angle: found });
    assert.ok(Math.abs(found - angle) < 0.3, `angle ${found}`);
    assert.ok(layers.length >= 15);
    for (const l of layers) assert.ok(Math.abs(l.stats.median - (l.phase === 'A' ? 20 : 30)) < 0.5, `${angle}: ${l.id} ${l.stats.median}`);
  }
});

test('an information bar inside the region of several images raises a warning', () => {
  const gray = stack({ layers: 24 });
  addLegend(gray);
  const notes = (h) => analyzeItem({ gray, w: W, h: H, text: '' }, {
    ref: { w: W, h: H }, roi: { x: 0, y: 0, w: W, h }, angle: 0, refAngle: 0, labels: null, forest: null, workScale: 0, options: {},
    scaling: { mode: 'same', pixel: 0.1, unit: 'µm', barLength: 10, stretchY: 1 },
  }).warnings.join();
  assert.match(notes(H), /information bar/);
  assert.doesNotMatch(notes(TOP - 2), /information bar/);
});

test('a long grey separator in the information bar ranks behind the scale bar', () => {
  const gray = stack({ layers: 24 }), line = (x, y, w, h, v) => { for (let j = y; j < y + h; j++) gray.fill(v, j * W + x, j * W + x + w); };
  addLegend(gray, { back: 255, ink: 0, solid: true });
  line(480, TOP + 24, 120, 10, 255); line(500, TOP + 22, 60, 3, 0); // a scale bar of 60 px
  line(20, TOP + 36, 540, 2, 150);
  const bars = detectScaleBars(gray, W, H);
  assert.ok(Math.abs(bars[0].length - 60) < 0.3 && !bars[0].unsure, JSON.stringify(bars));
  const separator = bars.find((b) => Math.abs(b.length - 540) < 0.3);
  assert.ok(separator?.unsure && separator.score > bars[0].score, JSON.stringify(bars));
});
