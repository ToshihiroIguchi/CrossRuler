import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from './helpers.mjs';
import { gapStats } from '../js/core/gaps.js';
import { alongScale } from '../js/core/scale.js';
import { makeFrame } from '../js/core/image.js';

const every = (...places) => Array.from({ length: 12 }, (_, i) => places.map((p) => ({ layer: 2 * i + 1, ...p }))).flat();
const VOID = 5;
/** 62 px per layer: two voids of 30 and 12 px, and 20 px filled by the other phase. */
const breaks = every({ from: -150, to: -120, level: VOID }, { from: -20, to: 0 }, { from: 100, to: 112, level: VOID });
const stats = (res, phase) => gapStats(res.layers.filter((l) => l.phase === phase), res.frame.scale);

function check(name, spec, broken = 'A', tolerance = 3) {
  test(`interruptions are measured: ${name}`, () => {
    const { res } = run({ breaks, ...spec }), g = stats(res, broken), other = stats(res, broken === 'A' ? 'B' : 'A');
    assert.ok(g.layers >= 6, `${g.layers} layers`);
    assert.equal(g.count, 3 * g.layers);
    assert.ok(Math.abs(g.gap / g.layers - 62) < tolerance, `${g.gap / g.layers} px per layer`);
    assert.ok(Math.abs(g.voidShare - 42 / 62) < 0.03, `void share ${g.voidShare}`);
    assert.ok(Math.abs(g.voidShare + g.filledShare + g.unclearShare - 1) < 1e-9);
    assert.equal(other.count, 0, 'the other phase is not interrupted');
  });
}
check('bright layers', {});
check('dark layers, which voids resemble', { levelA: 90, levelB: 170 }, 'B');
check('dark layers with shading', { levelA: 90, levelB: 170, shadeX: 60, shadeY: 30 }, 'B');
check('tilted, shaded and wavy', { angle: 7, shadeX: 60, waviness: 4 });
check('blurred', { blurSigma: 3, thicknessA: 14 });
check('low contrast', { levelA: 135, levelB: 110, noise: 8, blurSigma: 1.5 });
check('thin layers', { thicknessA: 4, thicknessB: 40, layers: 14, blurSigma: 1 });

for (const [name, spec] of [['clean', {}], ['noisy', { noise: 30 }], ['low contrast', { levelA: 130, levelB: 110, noise: 10 }], ['dark layers', { levelA: 90, levelB: 170 }],
  ['mottled', { mottle: 10, noise: 15, thicknessA: 14, thicknessB: 14, levelA: 145, levelB: 100 }]]) {
  test(`continuous layers have no interruptions: ${name}`, () => {
    const { res } = run(spec);
    for (const p of ['A', 'B']) { const g = stats(res, p); assert.ok(g.layers >= 9); assert.equal(g.rate, 0); assert.ok(Number.isNaN(g.voidShare)); }
  });
}

test('long voids in dark layers are not taken for the layer', () => {
  const { res } = run({ levelA: 90, levelB: 170, breaks: every(...[-150, 0, 150].map((from) => ({ from, to: from + 60, level: VOID }))) }), g = stats(res, 'B');
  assert.equal(g.count, 3 * g.layers);
  assert.ok(Math.abs(g.meanLength - 60) < 1); assert.equal(g.voidShare, 1);
});

test('one interruption can be partly void and partly filled', () => {
  const { res } = run({ breaks: every({ from: -20, to: 0 }, { from: 0, to: 20, level: VOID }) }), g = stats(res, 'A');
  assert.equal(g.count, g.layers);
  assert.ok(Math.abs(g.voidShare - 0.5) < 0.05, `void share ${g.voidShare}`);
});

test('a layer that ends inside the region is not interrupted there', () => {
  const { res } = run({ breaks: Array.from({ length: 12 }, (_, i) => ({ layer: 2 * i + 1, from: i % 2 ? -400 : 150, to: i % 2 ? -150 : 400 })) });
  const a = res.layers.filter((l) => l.phase === 'A');
  assert.ok(a.length === 12 && a.every((l) => l.continuity < 0.8));
  assert.equal(stats(res, 'A').count, 0);
});

test('without contrast between voids and the darker phase the kind stays open', () => {
  const { res } = run({ breaks, levelA: 120, levelB: 6, noise: 3 }), g = stats(res, 'A');
  assert.equal(res.voids, false);
  assert.ok(g.count > 0); assert.equal(g.unclearShare, 1);
});

test('the grey level of voids can be set by hand', () => {
  const share = (voidLevel) => stats(run({ breaks: every({ from: 0, to: 30, level: 50 }) }, { options: { voidLevel } }).res, 'A').voidShare;
  assert.equal(share(70), 1); assert.equal(share(30), 0);
});

test('excluded areas count neither as layer nor as interruption', () => {
  const labels = (s) => { const l = new Uint8Array(s.width * s.height); for (let y = 0; y < s.height; y++) l.fill(3, y * s.width + 160, y * s.width + 210); return l; };
  const all = stats(run({ breaks }).res, 'A'), g = stats(run({ breaks }, { labels }).res, 'A'); // covers the void of 30 px
  assert.equal(g.count, 2 * g.layers);
  assert.ok(Math.abs((all.length - g.length) / g.layers - 50) < 2);
});

test('large images are handled at reduced resolution', () => {
  const { res } = run({ width: 2400, height: 1600, layers: 40, thicknessA: 25, thicknessB: 50, blurSigma: 3, breaks: Array.from({ length: 20 }, (_, i) => ({ layer: 2 * i + 1, from: -100, to: 0, level: VOID })) });
  assert.ok(res.frame.scale > 1);
  assert.ok(Math.abs(stats(res, 'A').meanLength - 100) < 2);
});

test('lengths along the layers follow the pixel size in their direction', () => {
  const roi = { x: 0, y: 0, w: 100, h: 100 };
  assert.ok(Math.abs(alongScale(makeFrame(roi, 0, 2), 3, 5) - 6) < 1e-9);
  assert.ok(Math.abs(alongScale(makeFrame(roi, 90, 2), 3, 5) - 10) < 1e-9);
});
