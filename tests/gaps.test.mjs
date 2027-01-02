import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { errors, run } from './helpers.mjs';
import { findGaps, gapStats } from '../js/core/gaps.js';
import { alongScale } from '../js/core/scale.js';
import { analyze } from '../js/core/analyze.js';
import { rng } from '../js/core/forest.js';
import { makeFrame } from '../js/core/image.js';
import { goesOn } from '../js/core/measure.js';
import { makeStack } from '../js/core/synthetic.js';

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

/** Five bright layers of 10 px, given to findGaps as if already tracked; paint(i, u, row) is the grey value inside layer i. */
function direct(paint, noise, blurSigma, blurred = false) {
  const n = 5, w = 600, h = 30 * n + 20, data = new Float32Array(w * h).fill(90), layers = [];
  let state = 7;
  const rand = () => { state = (state * 16807) % 2147483647; return state / 2147483647; };
  for (let i = 0; i < n; i++) {
    const top = 20 + 30 * i, samples = [];
    for (let v = top; v < top + 10; v++) for (let u = 0; u < w; u++) data[v * w + u] = paint(i, u, v - top);
    for (let u = 1; u < w; u += 3) if (paint(i, u, 5) > 90 && (!blurred || paint(i, u, 5) > 130)) samples.push({ u, start: top - 0.5, end: top + 9.5 });
    layers.push({ phase: 'A', samples, stats: { median: 10 } });
  }
  if (blurred) for (const [step, count] of [[1, w], [w, h]]) {
    const old = data.slice(), reach = Math.ceil(4 * blurSigma), weights = Array.from({ length: 2 * reach + 1 }, (_, k) => Math.exp(-((k - reach) ** 2) / (2 * blurSigma ** 2)));
    const total = weights.reduce((a, b) => a + b);
    for (let i = 0; i < data.length; i++) {
      const at = Math.floor(i / step) % count;
      let sum = 0;
      for (let k = -reach; k <= reach; k++) sum += weights[k + reach] * old[i + (Math.max(0, Math.min(count - 1, at + k)) - at) * step];
      data[i] = sum / total;
    }
  }
  for (let i = 0; i < data.length; i++) data[i] += noise * Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  return findGaps(layers, data, new Uint8Array(w * h).fill(1), { w, h }, { blurSigma }).layers;
}

test('a piece of a bright layer between a void and a filled gap is kept', () => {
  for (const island of [4, 8]) {
    const found = direct((i, u) => (u >= 200 && u < 220 ? VOID : u >= 220 + island && u < 240 + island ? 90 : 170), 3, 3);
    for (const l of found) assert.deepEqual(l.gaps.map((g) => g.parts.map((x) => [x.kind, x.end - x.start])), [[['void', 20]], [['filled', 20]]]);
  }
});

test('a layer that is much fainter than the others is judged by its own contrast', () => {
  for (const noise of [15, 20, 30]) {
    const found = direct((i) => (i === 2 ? 100 : 170), noise, 0);
    found.forEach((l, i) => { if (i === 2) assert.equal(l, null); else assert.equal(l.gaps.length, 0); });
  }
});

test('voids are measured the same without blur correction', () => {
  const spec = { blurSigma: 3, thicknessA: 14, breaks: every({ from: -40, to: 0, level: VOID }) }, { res } = run(spec, { options: { blurCorrection: false } }), g = stats(res, 'A');
  assert.equal(res.blurSigma, null);
  assert.equal(g.voidShare, 1);
  assert.ok(Math.abs(g.meanLength - 40) < 1.5, `${g.meanLength}`);
  assert.equal(res.gapResolution, run(spec).res.gapResolution);
});

test('voids too short to be recognised through the blur are unclear, not filled', () => {
  const g = stats(run({ blurSigma: 3, thicknessA: 14, breaks: every({ from: 0, to: 4, level: VOID }) }).res, 'A');
  assert.ok(g.count > 0);
  assert.equal(g.filledShare, 0);
});

test('interruptions between separately tracked pieces of a layer are counted', () => {
  for (const [waviness, size] of [[8, 60], [8, 100], [12, 60]]) {
    const { res } = run({ waviness, breaks: every({ from: -size / 2, to: size / 2, level: VOID }) }), g = stats(res, 'A');
    assert.equal(g.count, 12, `waviness ${waviness}: ${g.count}`);
    assert.ok(Math.abs(g.meanLength - size) < 2 && g.voidShare > 0.95, `waviness ${waviness}: ${g.meanLength} px, void ${g.voidShare}`);
    assert.equal(stats(res, 'B').count, 0);
  }
});

test('an excluded area inside an interruption does not split it', () => {
  const labels = (s) => { const l = new Uint8Array(s.width * s.height); for (let y = 0; y < s.height; y++) l.fill(3, y * s.width + 310, y * s.width + 330); return l; };
  const g = stats(run({ breaks: every({ from: -40, to: 40, level: VOID }) }, { labels }).res, 'A');
  assert.equal(g.count, g.layers);
  assert.ok(Math.abs(g.meanLength - 60) < 1);
});

/** Layers 30 px apart, each tracked as the given pieces { from, to, depth }; between them everything is a void. */
function pieces(list, noise = 3) {
  const n = 5, w = 800, h = 30 * n + 40, data = new Float32Array(w * h).fill(90), layers = [];
  let state = 7;
  const rand = () => { state = (state * 16807) % 2147483647; return state / 2147483647; };
  for (let i = 0; i < n; i++) {
    const at = (depth) => 20 + 30 * i + depth, first = list[0], last = list.at(-1);
    for (let u = first.from; u < last.to; u++) {
      const k = list.findIndex((x) => u < x.to), inside = u >= list[k].from, q = list[k], b = list[k - 1];
      const depth = inside ? q.depth : b.depth + ((q.depth - b.depth) * (u - b.to)) / (q.from - b.to);
      for (let v = Math.round(at(depth)); v < Math.round(at(depth)) + 10; v++) data[v * w + u] = inside ? 170 : VOID;
    }
    for (const q of list) {
      const samples = [];
      for (let u = q.from; u < q.to; u += 4) samples.push({ u, start: at(q.depth) - 0.5, end: at(q.depth) + 9.5 });
      layers.push({ phase: 'A', samples, stats: { median: 10 } });
    }
  }
  for (let i = 0; i < data.length; i++) data[i] += noise * (rand() + rand() - 1);
  return findGaps(layers, data, new Uint8Array(w * h).fill(1), { w, h }).layers;
}

test('a layer tracked as three pieces is followed from piece to piece', () => {
  // The third piece is nearer in depth to the first one than the second piece is.
  for (const [second, third] of [[4, 1], [5, 0], [3, 3]]) {
    const found = pieces([{ from: 0, to: 300, depth: 0 }, { from: 340, to: 420, depth: second }, { from: 460, to: 800, depth: third }]);
    const count = found.reduce((t, l) => t + l.gaps.length, 0), length = found.reduce((t, l) => t + l.length, 0);
    assert.equal(count, 10, `depths ${second}, ${third}: ${count} interruptions`);
    assert.ok(Math.abs(length - 5 * 800) < 5 * 10, `length checked ${length}`);
  }
});

test('parts of a layer without enough contrast are left out', () => {
  for (const noise of [15, 20]) {
    const found = direct((i, u) => 95 + 75 * Math.min(1, Math.max(0, (450 - u) / 100)), noise, 0);
    for (const l of found) {
      assert.equal(l.gaps.length, 0, `noise ${noise}: ${l.gaps.length} false interruptions`);
      assert.ok(l.faint > 100 && l.length > 300, `${l.faint} px left out, ${l.length} px checked`);
    }
  }
});

test('patterns inside thick layers are not taken for blur', () => {
  // Sharp interfaces, but the brightness of every layer rises and falls towards its middle, which resembles a wide blur.
  const w = 500, h = 640, gray = new Float32Array(w * h), rand = rng(3);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const k = Math.floor(v / 80), hump = 45 * Math.sin((Math.PI * ((v % 80) + 0.5)) / 80), gap = k % 2 === 0 && Math.abs(u - 250) < 40;
    gray[v * w + u] = (k % 2 === 0 && !gap ? 125 + hump : 115 - hump) + 6 * (rand() + rand() - 1);
  }
  const res = analyze({ gray, w, h, roi: { x: 0, y: 0, w, h } });
  assert.ok(res.blur > 10, `the fit gives ${res.blur} px`);
  assert.equal(res.blurSure, false);
  assert.ok(res.gapResolution < 25, `resolution ${res.gapResolution} px`); // three times the blur would be more than 40
  assert.equal(res.blurSigma, null); // thicknesses are not corrected with it either
  for (const spec of [{ blurSigma: 0.5 }, { blurSigma: 3, thicknessA: 14 }, { blurSigma: 5, thicknessA: 14, thicknessB: 30, layers: 20, noise: 12 }]) assert.equal(run(spec).res.blurSure, true);
});

test('a short void in a layer with a coarse texture is found', () => {
  // The texture calls for so much averaging along the layer that 8 px alone would be ignored.
  const texture = (u) => 14 * Math.sin(u / 3), at = (i, u) => (i === 2 && u >= 300 && u < 308 ? 5 : 160 + texture(u));
  const found = direct(at, 3, 0.5);
  assert.ok(found[2].resolution > 8, `resolution ${found[2].resolution} px`);
  found.forEach((l, i) => assert.equal(l.gaps.length, i === 2 ? 1 : 0, `layer ${i}`));
  const [g] = found[2].gaps;
  assert.ok(Math.abs(g.end - g.start - 8) <= 2 && g.parts.some((x) => x.kind === 'void'), `${g.end - g.start} px`);
});

/** Total interruption per layer where, from u = 200 to 260, the grey value of the 10 rows is given by paint(row, u). */
const changed = (paint, blur = 1.2, noise = 3) => direct((i, u, row) => (u >= 200 && u < 260 ? paint(row, u) : 170), noise, blur, true).map((l) => l.gaps.reduce((t, g) => t + g.end - g.start, 0));

test('a layer that is only thinner in one place is not interrupted there', () => {
  for (const noise of [1, 3, 8]) for (const thickness of [1, 2, 3, 4]) for (const top of [1, 4]) {
    if (thickness === 1 && noise > 3) continue; // hardly more contrast left than noise
    const found = changed((row) => (row >= top && row < top + thickness ? 170 : 90), 1.2, noise);
    assert.deepEqual(found, [0, 0, 0, 0, 0], `${thickness} px left, noise ${noise}`);
  }
});

test('an interruption between thin parts of a layer is measured without them', () => {
  for (const length of [6, 10, 20]) for (const t of changed((row, u) => (Math.abs(u - 229.5) < length / 2 || row < 3 || row > 5 ? 90 : 170))) assert.ok(Math.abs(t - length) <= 2, `${t} px instead of ${length}`);
});

test('fillings of medium brightness and rims of voids are not taken for a thin layer', () => {
  for (const t of changed(() => 120)) assert.ok(Math.abs(t - 60) <= 5, `filling: ${t} px`);
  for (const t of changed((row) => (row < 2 ? 170 : VOID))) assert.ok(Math.abs(t - 60) <= 3, `void: ${t} px`);
});

test('the shortest reliable length is given for each layer', () => {
  const found = direct((i) => (i === 2 ? 115 : 170), 20, 0);
  assert.ok(found[2].resolution > found[0].resolution);
  assert.equal(found[0].resolution, 3);
});

/** One void of 13 px per layer, whose surroundings glow as in images with charging. */
const glowing = (spec = {}, k = 1, glow = 45) => {
  const places = Array.from({ length: 8 }, (_, i) => ({ layer: 2 * i + 1, from: (-60 + (i % 4) * 40) * k, to: (-47 + (i % 4) * 40) * k, level: VOID, glow, reach: 6 * k }));
  return run({ width: 400 * k, height: 230 * k, layers: 17, thicknessA: 10 * k, thicknessB: 13 * k, spread: 0.05, levelA: 130, levelB: 100, blurSigma: 0.8 * k, noise: 2, breaks: places, ...spec }, { roi: { x: 10, y: 8, w: 400 * k - 20, h: 230 * k - 16 } });
};
for (const [name, spec, k] of [['bright layers', {}, 1], ['another stack', { seed: 5 }, 1], ['shaded and wavy', { shadeX: 30, waviness: 2 }, 1], ['dark layers', { levelA: 100, levelB: 130 }, 1], ['more pixels', {}, 2]]) {
  test(`the glow around voids neither changes the thickness nor hides the voids: ${name}`, () => {
    const { s, res } = glowing(spec, k), phase = spec.levelA === 100 ? 'B' : 'A', g = stats(res, phase);
    assert.equal(g.count, g.layers);
    assert.ok(g.layers >= 7 && Math.abs(g.void / g.layers - 13 * k) < 3 * k, `${g.void / g.layers} px of void per layer`);
    assert.equal(stats(res, phase === 'A' ? 'B' : 'A').count, 0);
    let lines = 0, wrong = 0;
    for (const e of errors(s, res)) {
      const { samples } = res.layers.find((l) => l.id === e.id);
      assert.ok(Math.abs(e.got - e.truth) < 0.5 * k, `${e.id}: ${e.got} instead of ${e.truth}`);
      lines += samples.length;
      wrong += samples.filter((x) => Math.abs(x.thickness - e.truth) > 0.25 * e.truth).length;
    }
    assert.ok(wrong < 0.005 * lines, `${wrong} of ${lines} measurements are wrong`); // single lines right at the border of a void
  });
}

test('measurements beside voids without glow are kept', () => {
  const { res } = glowing({}, 1, 0), a = res.layers.filter((l) => l.phase === 'A');
  for (const l of a) assert.ok(l.samples.length >= 200 * (1 - 13 / 380) - 3, `${l.samples.length} lines`);
});

const edgeRoi = { x: 5, y: 5, w: 350, h: 210 };
/** Bright layers of 14 px. Layer 11 begins and layer 13 ends in something of the given level; the region cuts both off. */
const cutOff = (level, more = {}, seed = 1) => {
  const s = makeStack({ width: 360, height: 220, layers: 25, thicknessA: 14, thicknessB: 14, spread: 0.05, levelA: 140, levelB: 108, blurSigma: 0.8, noise: 3, breaks: [{ layer: 11, from: -200, to: -150, level, ...more }, { layer: 13, from: 20, to: 60, level, ...more }, { layer: 13, from: 160, to: 200, level, ...more }], seed });
  return analyze({ gray: s.gray, w: 360, h: 220, roi: edgeRoi, angle: 0 });
};
for (const [name, more] of [['sharp', {}], ['glowing', { glow: 30, reach: 5 }]]) {
  test(`voids at the border of the region count as interruptions: ${name}`, () => {
    for (const seed of [1, 2]) {
      const r = cutOff(3, more, seed), a = gapStats(r.layers.filter((l) => l.phase === 'A')), b = gapStats(r.layers.filter((l) => l.phase === 'B'));
      assert.equal(a.count, 3);
      assert.ok(Math.abs(a.gap - 80) < 4, `${a.gap} px instead of 25 + 40 + 15 px`);
      assert.equal(a.voidShare, 1);
      assert.equal(b.count, 0);
      for (const l of r.layers) for (const g of l.interruptions.gaps) assert.ok(g.start >= -0.5 && g.end <= r.frame.w - 0.5 && g.end - g.start <= l.interruptions.length);
    }
  });
}

test('a layer that ends inside the other phase is not interrupted there', () => {
  const r = cutOff(108), a = gapStats(r.layers.filter((l) => l.phase === 'A'));
  assert.equal(a.count, 1);
  assert.ok(Math.abs(a.gap - 40) < 4, `${a.gap} px`);
});

test('a patchy piece belongs to a layer that goes on at the same depth and thickness', () => {
  const lines = Array.from({ length: 200 }, () => ({ holes: [] })), piece = (from, to, step, centre, size) => { const out = []; for (let line = from; line < to; line += step) out.push({ line, start: centre - size / 2, end: centre + size / 2 }); return out; };
  const layer = () => [{ t: { phase: 1 }, all: piece(76, 145, 1, 192, 17) }], patchy = piece(0, 78, 2.5, 193, 16).map((s) => ({ ...s, line: Math.round(s.line) }));
  const layers = layer();
  assert.ok(goesOn(1, patchy, layers, lines, 0.15));
  assert.equal(new Set(layers[0].all.map((s) => s.line)).size, layers[0].all.length);
  assert.ok(layers[0].all.every((s, i, a) => !i || s.line > a[i - 1].line));
  assert.ok(!goesOn(2, patchy, layer(), lines, 0.15), 'another phase');
  assert.ok(!goesOn(1, patchy.map((s) => ({ ...s, start: s.start + 8, end: s.end + 8 })), layer(), lines, 0.15), 'another depth');
  assert.ok(!goesOn(1, patchy.map((s) => ({ ...s, end: s.end + 9 })), layer(), lines, 0.15), 'another thickness');
  assert.ok(!goesOn(1, patchy.slice(0, 12), layer(), lines, 0.15), 'too few measurements');
});
