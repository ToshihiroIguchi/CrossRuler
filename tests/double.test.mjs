import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { run, errors } from './helpers.mjs';
import { findPairs } from '../js/core/double.js';
import { analyzeItem, prepareSetup } from '../js/core/batch.js';
import { gapStats } from '../js/core/gaps.js';
import { makeStack } from '../js/core/synthetic.js';

// Layers of 20 px whose middle has another grey level; phase A has 170 and phase B 90.
const stack = { layers: 15, thicknessA: 20, thicknessB: 32, height: 460 };
const two = { level: 90, share: 0.5 };

function check(name, spec, { phase = 'A', maxBias = 0.25, maxErr = 0.6, minLayers = 10, options = {} } = {}) {
  test(`double layers are measured as one: ${name}`, () => {
    const { s, res } = run({ ...stack, ...spec }, { options: { double: phase, ...options } }), e = errors(s, res);
    if (phase === 'B') for (const x of e) x.truePhase = x.truePhase === 'A' ? 'B' : 'A'; // the synthetic layers with a middle are always made as A
    assert.ok(e.length >= minLayers, `found ${e.length} layers`);
    assert.equal(new Set(e.map((x) => x.k)).size, e.length, 'each layer is found once');
    for (const x of e) assert.equal(x.phase, x.truePhase, `phase of ${x.id}`);
    for (const p of ['A', 'B']) {
      const q = e.filter((x) => x.phase === p), bias = q.reduce((t, x) => t + x.got - x.truth, 0) / q.length;
      assert.ok(Math.abs(bias) < maxBias, `bias ${p} = ${bias.toFixed(3)} px`);
    }
    const worst = Math.max(...e.map((x) => Math.abs(x.got - x.truth)));
    assert.ok(worst < maxErr, `worst layer error ${worst.toFixed(3)} px`);
    assert.equal(res.quality.level, 'ok');
  });
}
check('middle like the other phase', { core: two });
check('middle beyond the other phase', { core: { level: 50, share: 0.5 } });
check('middle between the phases', { core: { level: 130, share: 0.5 } });
check('middle that hardly splits the layers', { core: { level: 115, share: 0.5 } });
check('thin line in the middle', { core: { level: 60, share: 0.2 } });
check('tilted, shaded and wavy', { core: two, angle: 5, shadeX: 60, waviness: 4 }, { minLayers: 9 });
check('noisy', { core: two, noise: 20 }, { maxBias: 0.5, maxErr: 1 });
check('dark layers with a bright middle', { core: { level: 170, share: 0.5 }, levelA: 90, levelB: 170 }, { phase: 'B' });
check('hardly thinner than the other phase', { core: two, thicknessA: 30, thicknessB: 20, spread: 0.03 });
check('without blur correction', { core: two }, { options: { blurCorrection: false }, maxBias: 0.3 });
check('layers without a middle', {}, {});

test('the region may cut through a double layer', () => {
  for (const cut of [8, 12, 16]) {
    const s = makeStack({ ...stack, core: two }), top = s.height / 2 - s.total / 2, y = Math.round(top + s.edges[3] + cut);
    const { res } = run({ ...stack, core: two }, { roi: { x: 20, y, w: 600, h: 300 }, options: { double: 'A' } });
    for (const l of res.layers) assert.ok(Math.abs(l.stats.mean - (l.phase === 'A' ? 20 : 32)) < 9, `cut at ${cut}: ${l.id} ${l.stats.mean}`);
  }
});

test('interruptions of double layers are still found', () => {
  const breaks = [1, 3, 5, 7, 9, 11, 13].flatMap((layer) => [{ layer, from: -120, to: -90, level: 5 }, { layer, from: 60, to: 85 }]);
  const { res } = run({ ...stack, core: { level: 120, share: 0.5 }, breaks }, { options: { double: 'A' } });
  const a = res.layers.filter((l) => l.phase === 'A'), g = gapStats(a, res.frame.scale);
  assert.ok(a.length >= 5);
  assert.equal(g.count, 2 * a.length);
  assert.ok(Math.abs(g.gap / a.length - 55) < 4, `${g.gap / a.length} px per layer`);
  assert.ok(Math.abs(g.voidShare - 30 / 55) < 0.05, `void share ${g.voidShare}`);
});

test('layers that look double give a warning', () => {
  for (const [core, split] of [[two, true], [{ level: 60, share: 0.2 }, true], [{ level: 130, share: 0.5 }, false]]) {
    const { res } = run({ ...stack, core });
    assert.deepEqual(res.quality.double, { phase: 'A', split });
    assert.equal(res.quality.level, 'check');
  }
  const dark = run({ ...stack, levelA: 90, levelB: 170, core: { level: 170, share: 0.5 } }).res;
  assert.deepEqual(dark.quality.double, { phase: 'B', split: true });
});

test('ordinary layers give no such warning', () => {
  for (const spec of [{}, { noise: 30 }, { spread: 0.25 }, { mottle: 10 }, { blurSigma: 3 }, { shadeX: 100 }, { thicknessA: 20, thicknessB: 20, spread: 0.2 }, { layers: 9, thicknessA: 30, thicknessB: 30, spread: 0.3 }]) {
    for (const seed of [1, 2]) assert.equal(run({ ...spec, seed }).res.quality.double, null, JSON.stringify(spec));
  }
});

test('pairs are told from single layers by the thickness between them', () => {
  const list = (...t) => t.map((median, i) => ({ id: i, phase: i % 2 ? 'B' : 'A', stats: { median } }));
  const ids = (layers) => { const f = findPairs(layers, 'A'); return [f.pairs.map((p) => p.map((l) => l.id)), f.loose.map((l) => l.id)]; };
  assert.deepEqual(ids(list(5, 10, 5, 30, 5, 10, 5)), [[[0, 1, 2], [4, 5, 6]], []]);
  assert.deepEqual(ids(list(5, 30, 5, 10, 5, 30, 5)), [[[2, 3, 4]], [0, 6]], 'single edges at the ends are left over');
  assert.deepEqual(ids(list(20, 30, 20, 31, 20, 29, 20)), [[], []]);
  assert.deepEqual(ids(list(5, 10, 5)), [[[0, 1, 2]], []]);
});

test('the setting applies to further images', () => {
  const s = makeStack({ ...stack, core: two, seed: 4 }), img = { gray: s.gray, w: s.width, h: s.height, text: '' };
  const payload = { roi: { x: 20, y: 20, w: 600, h: 420 }, refAngle: 0, angle: 0, labels: null, scaling: { mode: 'same', pixel: 1, unit: 'px', stretchY: 1 } };
  const go = (double) => analyzeItem(img, { ...prepareSetup(img, { ...payload, options: { double } }), ref: { w: img.w, h: img.h } });
  const one = go('A'), split = go('');
  assert.ok(one.warnings.some((w) => /measured as one layer each: \d/.test(w)));
  assert.equal(split.warnings.findIndex((w) => /may have been measured as two/.test(w)), 0);
  assert.ok(Math.abs(one.layers.find((l) => l.phase === 'A').mean - 20) < 5);
});
