import test from 'node:test';
import assert from 'node:assert/strict';
import { run, errors, strokes } from './helpers.mjs';

function check(name, spec, opt, { maxBias, maxErr, minLayers }) {
  test(name, () => {
    const { s, res } = run(spec, opt);
    const e = errors(s, res);
    assert.ok(e.length >= minLayers, `found ${e.length} layers`);
    assert.equal(new Set(e.map((x) => x.k)).size, e.length, 'each layer is found once');
    for (const x of e) assert.equal(x.phase, x.truePhase, `phase of ${x.id}`);
    for (const p of ['A', 'B']) {
      const q = e.filter((x) => x.phase === p), bias = q.reduce((t, x) => t + x.got - x.truth, 0) / q.length;
      assert.ok(Math.abs(bias) < maxBias, `bias ${p} = ${bias.toFixed(3)} px`);
    }
    const worst = Math.max(...e.map((x) => Math.abs(x.got - x.truth)));
    assert.ok(worst < maxErr, `worst layer error ${worst.toFixed(3)} px`);
  });
}

const tol = { maxBias: 0.2, maxErr: 0.5, minLayers: 18 };
check('clean stack, automatic', {}, {}, tol);
check('strong shading, automatic', { shadeX: 120, shadeY: 60 }, {}, tol);
check('tilted 7 degrees, automatic', { angle: 7, shadeX: 60 }, {}, tol);
check('vertical layers, automatic', { angle: 90, width: 480, height: 640 }, {}, tol);
check('blurred, automatic', { blurSigma: 3, thicknessA: 14 }, {}, { maxBias: 0.4, maxErr: 0.8, minLayers: 16 });
check('heavily blurred, automatic', { blurSigma: 5, thicknessA: 14, thicknessB: 30, layers: 20 }, {}, { maxBias: 0.4, maxErr: 1, minLayers: 14 });
check('low contrast and shading, trained from strokes', { levelA: 135, levelB: 120, noise: 8, shadeX: 80, blurSigma: 1.5 },
  { labels: strokes() }, { maxBias: 0.4, maxErr: 1.2, minLayers: 18 });
check('strokes at one side generalise across shading', { shadeX: 150, noise: 8 }, { labels: strokes(3, 60, -200) }, tol);
check('thin layers between thick ones', { thicknessA: 4, thicknessB: 60, layers: 14, blurSigma: 1 }, {}, { ...tol, minLayers: 10 });
check('thin layers between thick ones, shaded and noisy', { thicknessA: 6, thicknessB: 80, layers: 12, blurSigma: 1.5, shadeX: 80, noise: 12 }, {}, { maxBias: 0.3, maxErr: 0.6, minLayers: 8 });
check('wavy layers, automatic', { waviness: 8 }, {}, { maxBias: 0.35, maxErr: 0.6, minLayers: 16 });

test('interrupted layers do not inflate neighbours and lower continuity', () => {
  const { s, res } = run({ gaps: 0.6, seed: 5 });
  const e = errors(s, res);
  for (const x of e) assert.ok(Math.abs(x.got - x.truth) < 0.6, `${x.id}: ${x.got} vs ${x.truth}`);
  assert.ok(res.layers.some((l) => l.phase === 'A' && l.continuity < 0.97));
  assert.ok(res.layers.filter((l) => l.phase === 'B').every((l) => l.stats.max < 40));
});

test('large images are analysed at reduced resolution without bias', () => {
  const { s, res } = run({ width: 2400, height: 1600, layers: 40, thicknessA: 25, thicknessB: 50, blurSigma: 3 });
  assert.ok(res.frame.scale > 1);
  const e = errors(s, res);
  assert.ok(e.length >= 30);
  for (const x of e) assert.ok(Math.abs(x.got - x.truth) < 0.8, `${x.id}: ${x.got} vs ${x.truth}`);
});

test('one-sided annotation is rejected with a helpful message', () => {
  assert.throws(() => run({}, { labels: (s) => new Uint8Array(s.width * s.height).fill(1, 100000, 100100) }), /each phase/);
});

for (const [blurSigma, noise] of [[1, 6], [3, 0], [3, 12], [5, 0], [5, 6], [5, 12]]) {
  test(`blur width ${blurSigma} is recovered at noise ${noise}`, () => {
    const { res } = run({ blurSigma, noise, thicknessA: 14, thicknessB: 30, layers: 20 });
    assert.ok(Math.abs(res.blurSigma - blurSigma) < 0.35, `got ${res.blurSigma}`);
  });
}

test('blur correction does not widen the distribution when brightness varies inside layers', () => {
  const spec = { blurSigma: 4, mottle: 10, noise: 20, levelA: 145, levelB: 110, thicknessA: 14, thicknessB: 14, layers: 28 };
  const spread = (blurCorrection) => {
    const v = run(spec, { options: { blurCorrection } }).res.layers.flatMap((l) => l.samples.map((q) => q.thickness));
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    return { sd: Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length), thin: v.filter((x) => x < 6).length / v.length };
  };
  const off = spread(false), on = spread(true);
  assert.ok(on.sd < 1.1 * off.sd, `SD ${on.sd} with correction, ${off.sd} without`);
  assert.ok(on.thin < 0.03, `${on.thin} of the measurements collapsed`);
});

test('ignored areas are not measured', () => {
  const { res } = run({}, { labels: (s) => {
    const l = new Uint8Array(s.width * s.height);
    for (let y = 0; y < s.height; y++) l.fill(3, y * s.width + 300, y * s.width + 400);
    return l;
  } });
  const used = new Set(res.layers.flatMap((l) => l.samples.map((q) => q.u + 20)));
  assert.ok(![...used].some((x) => x > 303 && x < 397));
  assert.ok(res.layers.every((l) => l.continuity > 0.95));
});

const thinSpec = { thicknessA: 2.2, thicknessB: 22, spread: 0.04, blurSigma: 0.7, layers: 20 };
check('layers thinner than 3 px are kept automatically', thinSpec, {}, { ...tol, minLayers: 16 });

test('a limit that hides continuous thin layers is reported', () => {
  const { res } = run(thinSpec, { options: { minThickness: 4 } });
  assert.ok(res.hiddenThin >= 8, `${res.hiddenThin} hidden`);
  assert.equal(run(thinSpec).res.hiddenThin, 0);
});

test('noise does not lower the automatic limit', () => {
  for (const seed of [1, 2, 3]) assert.equal(run({ noise: 35, seed }).res.minThickness, 3);
});
