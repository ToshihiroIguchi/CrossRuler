import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, judge, regularCount, replaces, solve } from '../js/core/analyze.js';
import { analyzeItem, itemResult } from '../js/core/batch.js';
import { doubtfulOuterLayers, outerLayers, thickOuterLayers, unusualLayers } from '../js/core/stats.js';
import { findDirection } from '../js/core/direction.js';
import { alignRegion, estimateAngle } from '../js/core/image.js';
import { hiddenStack } from '../js/core/hidden.js';
import { rng } from '../js/core/forest.js';
import { makeStack } from '../js/core/synthetic.js';

const whole = (s) => ({ gray: s.gray, w: s.width, h: s.height, roi: { x: 0, y: 0, w: s.width, h: s.height } });

test('a small excluded area inside a layer is not measured', () => {
  const s = makeStack({ thicknessA: 30, thicknessB: 40, layers: 12 }), labels = new Uint8Array(s.width * s.height);
  const at = (r) => r.layers.filter((l) => l.phase === 'B').sort((a, b) => Math.abs(a.center - 240) - Math.abs(b.center - 240))[0];
  const y = Math.round(at(analyze(whole(s))).center);
  for (let v = y - 5; v <= y + 5; v++) for (let u = 300; u < 350; u++) { labels[v * s.width + u] = 3; s.gray[v * s.width + u] = 255; }
  const res = analyze({ ...whole(s), labels }), l = at(res);
  assert.equal(l.samples.filter((q) => q.u >= 303 && q.u < 347).length, 0);
  assert.ok(l.samples.length > 150, `${l.samples.length} samples`);
  assert.equal(res.fragments, 0);
});

for (const share of [0.5, 0.38, 0.25]) {
  test(`a layer present on ${share * 100} % of the width does not merge its neighbours`, () => {
    const s = makeStack({ layers: 12, thicknessA: 14, thicknessB: 40, spread: 0, noise: 5 }), rand = rng(7);
    const a = analyze(whole(s)).layers.filter((l) => l.phase === 'A'), y = a[a.length >> 1].center;
    for (let u = 0; u < s.width; u++) if ((u % 80) / 80 >= share) for (let v = Math.round(y - 10); v <= y + 10; v++) s.gray[v * s.width + u] = 85 + 10 * rand();
    const res = analyze(whole(s)), near = res.layers.filter((l) => Math.abs(l.center - y) < 45);
    assert.deepEqual(near.map((l) => l.phase), ['B', 'A', 'B']);
    assert.ok(near[1].continuity < share + 0.1, `continuity ${near[1].continuity}`);
    for (const l of near) assert.ok(Math.abs(l.stats.median - (l.phase === 'A' ? 14 : 40)) < 1, `${l.id}: ${l.stats.median}`);
  });
}

for (const [width, height, angle] of [[640, 240, 45], [300, 600, 30], [640, 240, 30]]) {
  test(`complete layers in a ${width} x ${height} region tilted by ${angle} degrees are rated ok`, () => {
    const res = analyze({ ...whole(makeStack({ width, height, angle })), angle });
    assert.equal(res.quality.level, 'ok', JSON.stringify(res.quality));
  });
}

test('a clean tilted region is solved by the first model, not by the fallback', () => {
  const steps = [];
  analyze({ ...whole(makeStack({ angle: 30 })), angle: 30 }, (value, text) => steps.push(text));
  assert.equal(steps.filter((t) => t === 'Measuring layers').length, 1);
});

test('a result of the threshold fallback asks for a check', () => {
  const layers = [{ coverage: 1, seen: 1 }];
  assert.equal(judge(layers, { field: { cost: 1, margin: 0.8 } }).level, 'ok');
  assert.equal(judge(layers, { field: null, simple: true }).level, 'check');
  assert.equal(judge(layers, { field: null, trained: true }).level, 'ok');
});

test('the angle estimate is kept when no layers are found', () => {
  const s = makeStack({ layers: 14, thicknessA: 8, thicknessB: 50, levelA: 105, levelB: 105, noise: 10, spread: 0.04, pores: 300 }), { gray, w, h, roi } = whole(s);
  assert.equal(findDirection(gray, w, h, roi), estimateAngle(gray, w, h, roi));
});

test('layers on both sides of a wide damaged zone are not joined across a step', () => {
  const s = makeStack({ layers: 20, thicknessA: 12, thicknessB: 14, spread: 0, noise: 5 }), rand = rng(3), gray = new Float32Array(s.gray.length);
  for (let u = 0; u < s.width; u++) for (let v = 0; v < s.height; v++) {
    gray[v * s.width + u] = u >= 220 && u < 420 ? 10 + 5 * rand() : s.gray[Math.max(0, v - (u < 420 ? 0 : 24)) * s.width + u];
  }
  const res = analyze({ ...whole(s), gray });
  const mixed = res.layers.filter((l) => l.samples.some((q) => q.u < 215) && l.samples.some((q) => q.u > 425));
  assert.equal(mixed.length, 0, `${mixed.length} of ${res.layers.length} layers join both sides`);
});

for (const [name, bright] of [['the region border', 0], ['a bright surrounding', 80]]) {
  test(`thick outermost layers that end at ${name} are left out`, () => {
    const s = makeStack({ layers: 13 });
    s.gray.forEach((v, i) => { const y = Math.floor(i / s.width); if (y < 40 || y >= 440) s.gray[i] = v + bright; });
    const region = { x: 0, y: 0, w: s.width, h: s.height };
    const r = analyzeItem({ gray: s.gray, w: s.width, h: s.height, text: '' }, {
      ref: { w: s.width, h: s.height }, roi: region, angle: 0, forest: null, workScale: 0, options: {},
      scaling: { mode: 'same', pixel: 1, unit: 'px', barLength: 0, stretchY: 1 },
    });
    const kept = r.layers.filter((l) => !r.outer.includes(l.id));
    assert.equal(kept.filter((l) => l.phase === 'A').length, 6);
    assert.equal(kept.filter((l) => l.phase === 'B').length, 5);
    assert.ok(kept.every((l) => l.median < 30));
    assert.deepEqual(r.odd, r.outer); // the filter for unusual thickness covers them too
    assert.ok(!r.warnings.some((w) => w.startsWith('Unusual')), 'they are named in one note only');
  });
}

test('only outermost layers more than twice as thick as the inner ones are left out', () => {
  const stack = (...medians) => medians.map((median, i) => ({ id: `L${i}`, phase: i % 2 ? 'A' : 'B', median }));
  assert.deepEqual(thickOuterLayers(stack(90, 10, 20, 10, 20, 10, 90)), ['L0', 'L6']);
  assert.deepEqual(thickOuterLayers(stack(39, 10, 20, 10, 20, 10, 41)), ['L6']);
  assert.deepEqual(thickOuterLayers(stack(20, 10, 90, 10, 20, 10, 20, 10, 20)), []); // inner layers are never left out
  assert.deepEqual(thickOuterLayers(stack(90, 10, 20, 10, 90)), ['L0', 'L4']); // one inner layer is enough
  assert.deepEqual(thickOuterLayers(stack(90, 10, 90)), []); // without one there is nothing to compare with
  assert.deepEqual(thickOuterLayers([]), []);
});

test('outermost layers that are kept ask for a check if only one inner layer of their phase is there', () => {
  const stack = (...medians) => medians.map((median, i) => ({ id: `L${i}`, phase: i % 2 ? 'A' : 'B', median }));
  assert.deepEqual(doubtfulOuterLayers(stack(35, 10, 20, 10, 90)), ['L0']);
  assert.deepEqual(doubtfulOuterLayers(stack(90, 10, 20, 10, 90)), []);
  assert.deepEqual(doubtfulOuterLayers(stack(35, 10, 20, 10, 35), ['L0', 'L4']), []);
  assert.deepEqual(doubtfulOuterLayers(stack(20, 10, 20, 10, 20, 10, 20)), []);
  assert.deepEqual(doubtfulOuterLayers(stack(10, 20, 10)), []);
  assert.deepEqual(doubtfulOuterLayers([]), []);
});

/** Two bright layers of 40 px with a dark one of 60 px between them, in a cover like the dark one, on a background. */
for (const [cover, left] of [[160, true], [80, false]]) for (const background of [20, 230]) {
  test(`a cover of ${cover} px like the only inner layer, on a background of ${background}, ${left ? 'is left out' : 'asks for a check'}`, () => {
    const parts = [[background, 60], [90, cover], [180, 40], [90, 60], [180, 40], [90, cover], [background, 60]], rand = rng(5);
    const rows = parts.flatMap(([level, size]) => Array(size).fill(level)), w = 320, h = rows.length, gray = new Float32Array(w * h);
    for (let i = 0; i < gray.length; i++) gray[i] = rows[Math.floor(i / w)] + 12 * (rand() + rand() + rand() - 1.5);
    const roi = { x: 0, y: 0, w, h }, item = itemResult(analyze({ gray, w, h, roi }), { roi, angle: 0, pixel: 1, stretchY: 1 });
    const kept = item.layers.filter((l) => !item.outer.includes(l.id)), want = left ? [40, 60, 40] : [cover, 40, 60, 40, cover];
    assert.equal(kept.length, want.length);
    kept.forEach((l, i) => assert.ok(Math.abs(l.mean - want[i]) < 0.5, `${l.id}: ${l.mean}`));
    assert.equal(item.warnings.slice(0, item.serious).some((x) => x.startsWith('Outermost layers that may be')), !left);
  });
}

test('thick outermost layers do not hide an unusual inner layer in a small stack', () => {
  const layers = [95, 10, 20, 10, 8, 10, 20, 10, 95].map((median, i) => ({ id: `L${i}`, phase: i % 2 ? 'A' : 'B', median }));
  const outer = thickOuterLayers(layers);
  assert.deepEqual(outer, ['L0', 'L8']);
  assert.deepEqual(unusualLayers(layers, outer), ['L0', 'L4', 'L8']);
});

test('thick layers are looked for behind surroundings that are left out', () => {
  const layers = [150, 90, 20, 10, 20, 10, 20].map((median, i) => ({ id: `L${i}`, phase: i % 2 ? 'A' : 'B', median }));
  assert.deepEqual(outerLayers(layers), ['L0']);
  assert.deepEqual(outerLayers(layers, ['L0']), ['L0', 'L1']);
  assert.deepEqual(outerLayers([], []), []);
});

/** Two bright layers of 40 px with a dark one of 60 px between them, in uniform surroundings of the grey level `cover`. */
function threeLayers(cover, noise = 6) {
  const w = 640, h = 480, rand = rng(5), gray = new Float32Array(w * h), edges = [150, 190, 250, 290], levels = [cover, 200, 80, 200, cover];
  for (let y = 0; y < h; y++) {
    const level = levels[edges.filter((e) => y >= e).length];
    for (let x = 0; x < w; x++) gray[y * w + x] = level + noise * (rand() + rand() + rand() - 1.5) * 2;
  }
  return { gray, w, h, roi: { x: 20, y: 0, w: 600, h } };
}

for (const [name, cover] of [['darker than both phases', 30], ['like the dark phase', 80], ['between the phases', 130]]) {
  test(`three layers in surroundings ${name} are measured without the surroundings`, () => {
    const image = threeLayers(cover), res = analyze(image), kept = res.layers.filter((l) => !res.open.includes(l.id));
    assert.deepEqual(kept.map((l) => l.phase), ['A', 'B', 'A']);
    kept.forEach((l, i) => assert.ok(Math.abs(l.stats.mean - [40, 60, 40][i]) < 0.5, `${l.id}: ${l.stats.mean}`));
    if (cover === 80) assert.ok(res.open.length > 0, 'the surroundings were found');
    const item = itemResult(res, { roi: image.roi, angle: 0, pixel: 1, stretchY: 1 });
    assert.ok(res.open.every((id) => item.outer.includes(id)));
    assert.equal(item.warnings.slice(0, item.serious).some((x) => x.startsWith('Probably surroundings')), res.open.length > 0);
  });
}

/** Bands of [thickness, grey level] from the top; `shift` moves the interfaces of a column down. */
function bands(list, { noise = 6, shift = () => 0, shade = 0 } = {}) {
  const w = 640, h = 480, rand = rng(8), gray = new Float32Array(w * h);
  for (let u = 0; u < w; u++) for (let v = 0; v < h; v++) {
    let k = 0, rest = v - shift(u);
    while (k < list.length - 1 && rest >= list[k][0]) rest -= list[k++][0];
    const mix = k < list.length - 1 ? Math.max(0, rest + 1 - list[k][0]) : 0; // part of the pixel behind the interface
    gray[v * w + u] = list[k][1] * (1 - mix) + (mix ? list[k + 1][1] * mix : 0) + shade * (u / w - 0.5) + noise * (rand() + rand() + rand() - 1.5) * 2;
  }
  return { gray, w, h, roi: { x: 20, y: 0, w: 600, h } };
}
const core = (level) => [[40, level], [60, 70], [40, level]];

for (const [name, image] of [
  ['a cover brighter than both phases', bands([[150, 230], ...core(170), [190, 230]])],
  ['a cover and the background', bands([[60, 10], [90, 130], ...core(200), [90, 130], [100, 10]])],
  ['a cover on one side only', bands([[150, 230], ...core(170), [190, 70]])],
  ['a bright cover, with wavy layers', bands([[150, 230], ...core(170), [190, 230]], { shift: (u) => 8 * Math.sin(u / 60) })],
  ['a bright cover, with uneven brightness', bands([[150, 230], ...core(170), [190, 230]], { shade: 50 })],
  ['a bright cover, with much noise', bands([[150, 230], ...core(170), [190, 230]], { noise: 14 })],
]) {
  test(`layers are not merged with ${name}`, () => {
    const res = analyze(image);
    const stack = res.layers.filter((l) => !res.others.includes(l.id));
    assert.equal(res.surrounded, true);
    assert.deepEqual(stack.map((l) => l.phase), ['A', 'B', 'A']);
    stack.forEach((l, i) => assert.ok(Math.abs(l.stats.mean - [40, 60, 40][i]) < 0.5, `${l.id}: ${l.stats.mean}`));
    assert.ok(stack.every((l) => l.interruptions.gaps.length === 0), 'no interruptions');
    assert.deepEqual(res.open, []);
  });
}

test('thin layers in a dark cover are not merged with each other', () => {
  const res = analyze(bands([[190, 30], [12, 200], [20, 90], [12, 200], [246, 30]]));
  assert.deepEqual(res.layers.map((l) => [l.phase, Math.round(l.stats.mean)]), [['A', 12], ['B', 20], ['A', 12]]);
});

test('the phases can be swapped for a stack in a cover', () => {
  const image = bands([[150, 230], ...core(170), [190, 230]]);
  assert.deepEqual(analyze({ ...image, options: { brightIsA: false } }).layers.map((l) => l.phase), ['B', 'A', 'B']);
});

test('a stack of many layers is measured up to a bright cover', () => {
  const list = Array.from({ length: 17 }, (_, i) => (i % 2 ? [16, 80] : [10, 170]));
  const res = analyze(bands([[130, 235], ...list, [132, 235]]));
  assert.equal(res.surrounded, true);
  assert.equal(res.layers.length, 17);
  res.layers.forEach((l, i) => assert.ok(Math.abs(l.stats.mean - list[i][0]) < 0.5, `${l.id}: ${l.stats.mean}`));
});

test('interruptions are found in a layer beside a cover', () => {
  const image = bands([[150, 230], ...core(170), [190, 230]]);
  for (let v = 150; v < 190; v++) for (let u = 300; u < 330; u++) image.gray[v * image.w + u] = 70;
  const res = analyze(image), { gaps } = res.layers[0].interruptions;
  assert.equal(res.surrounded, true);
  assert.equal(gaps.length, 1);
  assert.ok(Math.abs(gaps[0].end - gaps[0].start - 30) < 3);
});

test('a faint outermost layer is not taken for surroundings', () => {
  const res = analyze(bands([[80, 80], [12, 145], [60, 80], [12, 180], [60, 80], [12, 180], [60, 80], [12, 180], [172, 80]]));
  assert.equal(res.surrounded, false);
  assert.equal(res.layers.filter((l) => l.phase === 'A').length, 4);
});

/** Thicknesses of the layers of the stack, without its surroundings. */
const sizes = (res) => res.layers.filter((l) => ![...res.open, ...res.others].includes(l.id)).map((l) => Math.round(l.stats.mean * 2) / 2);
const fillBox = (image, value, [x0, x1, y0, y1], target = image.gray) => { for (let y = y0; y < y1; y++) target.fill(value, y * image.w + x0, y * image.w + x1); return target; };

for (const [name, list, box, value, broken] of [
  ['an inner layer', [[80, 230], ...core(170), [60, 70], [40, 170], [200, 230]], [250, 400, 180, 220], 70, 2],
  ['a layer beside the cover', [[150, 230], ...core(170), [190, 230]], [250, 400, 150, 190], 70, 0],
  ['a layer whose place the cover takes', [[150, 230], ...core(170), [190, 230]], [250, 400, 150, 190], 230, 0],
]) {
  test(`no thickness is made up where ${name} is missing`, () => {
    const image = bands(list);
    fillBox(image, value, box);
    const res = analyze(image), layer = res.layers[broken];
    assert.equal(res.surrounded, true);
    assert.ok(layer.continuity < 0.8, `${layer.continuity}`);
    assert.ok(layer.samples.every((s) => s.u < 236 || s.u > 376), 'nothing is measured in the gap');
    for (const l of res.layers) assert.ok(l.stats.sd < 0.5, `${l.id}: ${l.stats.sd}`);
    if (value === 70) assert.equal(layer.interruptions.gaps.length, 1);
  });
}

for (const level of [110, 130]) {
  test(`a cover of grey level ${level} about as thick as the layers is not merged with them`, () => {
    const list = [[70, 10], [50, level], ...core(200), [220, 30]], res = analyze(bands(list));
    assert.deepEqual(sizes(res), [40, 60, 40]);
  });
}

test('the same layers are found if the image is upside down', () => {
  const list = [[60, 10], [90, 100], [40, 200], [60, 80], [40, 200], [190, 230]];
  for (const l of [list, [...list].reverse()]) {
    const res = analyze(bands(l));
    assert.deepEqual(sizes(res), [40, 60, 40]);
    assert.equal(res.others.length, 1);
  }
});

for (const [name, box] of [['a layer', [200, 430, 200, 240]], ['the cover', [200, 430, 50, 80]], ['the cover, across the whole region', [0, 640, 50, 80]]]) {
  test(`excluding a wide area inside ${name} does not change the other layers`, () => {
    const image = bands([[150, 230], ...core(170), [190, 230]]);
    const res = analyze({ ...image, labels: fillBox(image, 3, box, new Uint8Array(image.w * image.h)) });
    assert.equal(res.surrounded, true);
    assert.deepEqual(sizes(res), [40, 60, 40]);
  });
}

test('complete layers of another material are listed, but left out at first', () => {
  const res = analyze(bands([[60, 10], [90, 130], ...core(200), [90, 130], [100, 10]])), whole = { x: 20, y: 0, w: 600, h: 480 };
  assert.deepEqual(res.layers.map((l) => l.id), ['B1', 'A1', 'B2', 'A2', 'B3']);
  assert.deepEqual(res.others, ['B1', 'B3']);
  for (const i of [0, 4]) assert.ok(Math.abs(res.layers[i].stats.mean - 90) < 0.5, `${res.layers[i].stats.mean}`);
  const item = itemResult(res, { roi: whole, angle: 0, pixel: 1, stretchY: 1 });
  assert.deepEqual(item.outer, ['B1', 'B3']);
  assert.equal(item.serious, 0);
  assert.ok(item.warnings.some((x) => x.endsWith('left out: B1, B3')));
});

test('a layer at the border of a region with few layers is not taken for surroundings', () => {
  const list = [[100, 200], [100, 80], [40, 175], [240, 80]];
  for (const l of [list, [...list].reverse()]) assert.equal(analyze(bands(l)).surrounded, false);
});

test('strokes take precedence over surroundings that were recognised', () => {
  const image = bands([[150, 230], ...core(170), [190, 230]]), labels = new Uint8Array(image.w * image.h);
  labels.fill(1, 170 * image.w + 200, 170 * image.w + 300); labels.fill(2, 220 * image.w + 200, 220 * image.w + 300);
  const res = analyze({ ...image, labels });
  assert.equal(res.trained, true);
  assert.equal(res.surrounded, false);
});

for (const [name, spec] of [['plain', {}], ['shaded', { shadeX: 120, shadeY: 60 }], ['blurred', { blurSigma: 5, thicknessA: 14, thicknessB: 30, layers: 20 }], ['interrupted', { gaps: 0.6, seed: 5 }], ['faint', { levelA: 135, levelB: 120 }], ['wavy', { waviness: 8 }]]) {
  test(`no layer of a ${name} stack is taken for surroundings`, () => {
    const s = makeStack(spec);
    assert.deepEqual(analyze({ gray: s.gray, w: s.width, h: s.height, roi: { x: 20, y: 20, w: 600, h: 440 } }).open, []);
  });
}

/** Fine layers between two thick bright covers, which outweigh the contrast inside the stack. */
function coveredStack(contrast, { slope = 0, noise = 6, w = 400, half = 5, to = w } = {}) {
  const h = 480, rand = rng(5), gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inside = y >= 120 && y < 360, fine = x < to && Math.floor((y - slope * x + 400) / half) % 2 ? contrast : 0;
    gray[y * w + x] = (inside ? 70 + fine : y < 60 || y >= 420 ? 70 : 190) + noise * (rand() + rand() + rand() - 1.5) * 2;
  }
  return { gray, w, h, roi: { x: 0, y: 0, w, h } };
}

const flat = (s) => ({ ...s, mask: new Uint8Array(s.w * s.h).fill(1) });

test('a stack of fine layers is located inside its surroundings', () => {
  const { gray, mask, w, h } = flat(coveredStack(10)), stack = hiddenStack(gray, mask, w, h, []);
  const rows = Array.from({ length: h }, (_, v) => stack.mask[v * w + w / 2]), top = rows.indexOf(1), end = rows.lastIndexOf(1);
  assert.ok(Math.abs(top - 120) < 12 && Math.abs(end - 360) < 12, `rows ${top} to ${end}`);
});

test('a uniform noisy region holds no hidden stack', () => {
  const { gray, mask, w, h } = flat(coveredStack(0, { noise: 15 }));
  assert.equal(hiddenStack(gray, mask, w, h, []), null);
});

for (const contrast of [6, 10, 20, 35]) {
  test(`fine layers with a contrast of ${contrast} between surroundings with a contrast of 120 are measured`, () => {
    const res = analyze(coveredStack(contrast)), fine = res.layers.filter((l) => l.center > 135 && l.center < 345).map((l) => l.stats.median);
    assert.equal(res.inside, true);
    assert.ok(res.layers.every((l) => l.stats.median < 8), 'no halos beside the covers');
    assert.ok(fine.length >= 41 && fine.length <= 43, `${fine.length} of 42 layers`);
    assert.ok(fine.every((x) => Math.abs(x - 5) < 0.5), fine.map((x) => x.toFixed(1)).join(' '));
  });
}

for (const [name, spec] of [['in a region 100 px wide', { w: 100 }], ['at 1 degree to the region', { slope: Math.tan(Math.PI / 180) }], ['at 3 degrees to the region', { slope: Math.tan(Math.PI / 60) }]]) {
  test(`fine layers ${name} are not missed`, () => {
    const res = analyze(coveredStack(10, spec));
    assert.equal(res.inside, true);
    assert.ok(res.layers.length >= 41 && res.layers.length <= 50, `${res.layers.length} layers`);
  });
}

for (const [half, contrast] of [[14, 3], [18, 2], [28, 3], [40, 3]]) {
  test(`missed layers of ${half} px with a contrast of ${contrast} between thick covers give a warning`, () => {
    const w = 400, h = 700, rand = rng(5), gray = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) gray[y * w + x] = (y >= 150 && y < 550 ? 70 + (Math.floor(y / half) % 2 ? contrast : 0) : y < 60 || y >= 640 ? 70 : 190) + 12 * (rand() + rand() + rand() - 1.5);
    const { quality } = analyze({ gray, w, h, roi: { x: 0, y: 0, w, h } });
    assert.equal(quality.level, 'check');
    assert.ok(quality.reasons.includes('stripes'));
  });
}

test('the explained share of a stack narrower than the region stays within 1', () => {
  const s = coveredStack(10, { w: 600, to: 240 }), al = alignRegion(s.gray, s.w, s.h, s.roi, 0);
  const got = solve(al, {}, { lines: 200 });
  assert.equal(got.inside, true);
  assert.ok(got.share > 0.5 && got.share <= 1.05, `share ${got.share}`);
  const whole = solve(al, { whole: true }, { lines: 200 }), rows = whole.result.layers.reduce((t, l) => t + l.coverage * l.stats.mean, 0);
  assert.ok(!whole.inside);
  assert.ok(Math.abs(whole.share - rows / s.h) < 0.01, 'angles are compared by the share of the whole region');
});

test('a candidate replaces the model only if it explains about as much and adds layers', () => {
  const got = (share, n) => ({ share, result: { layers: new Array(n) } });
  assert.ok(replaces(got(0.85, 40), got(0.9, 5)));
  assert.ok(!replaces(got(0.55, 40), got(0.9, 5))); // explains far less
  assert.ok(!replaces(got(0.95, 6), got(0.9, 5))); // adds no stack
  assert.ok(!replaces(got(0.4, 40), got(0.1, 1))); // explains little by itself
});

test('a regular stack of thick layers is kept when one of them holds fine stripes', () => {
  const w = 400, h = 560, rand = rng(5), gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y < 180 ? Math.floor(y / 30) : y < 380 ? 6 : 7 + Math.floor((y - 380) / 30);
    gray[y * w + x] = (k === 6 ? 70 + (Math.floor(y / 5) % 2 ? 8 : 0) : k % 2 ? 190 : 70) + 12 * (rand() + rand() + rand() - 1.5);
  }
  const res = analyze({ gray, w, h, roi: { x: 0, y: 0, w, h } });
  assert.ok(!res.inside);
  assert.ok(res.layers.filter((l) => Math.abs(l.stats.median - 30) < 1).length >= 10);
  assert.ok(res.quality.reasons.includes('stripes'));
});

for (const contrast of [8, 25]) {
  test(`fine layers with a contrast of ${contrast} between four cover layers on each side are measured`, () => {
    const w = 400, h = 640, rand = rng(5), gray = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y < 120 ? Math.floor(y / 30) : y >= 520 ? 1 + Math.floor((y - 520) / 30) : -1;
      gray[y * w + x] = (k < 0 ? 70 + (Math.floor(y / 5) % 2 ? contrast : 0) : k % 2 ? 190 : 70) + 12 * (rand() + rand() + rand() - 1.5);
    }
    const res = analyze({ gray, w, h, roi: { x: 0, y: 0, w, h } }), fine = res.layers.filter((l) => Math.abs(l.stats.median - 5) < 0.5);
    assert.ok(fine.length >= 74 && fine.length <= 80, `${fine.length} of 80 layers`);
    assert.ok(!res.layers.some((l) => l.stats.median > 8 && Math.abs(l.stats.median - 30) > 1), 'no layers that are not in the image');
  });
}

test('fragments in rough surroundings are no regular stack', () => {
  const layers = (n, seen, median) => Array.from({ length: n }, (_, i) => ({ seen, stats: { median: median(i) } }));
  assert.equal(regularCount(layers(6, 1, () => 30)), 6);
  assert.equal(regularCount(layers(6, 0.3, () => 30)), 0);
  assert.ok(regularCount(layers(7, 1, (i) => 4 ** i)) <= 1);
  assert.equal(regularCount([]), 0);
});

test('scratches across thick layers do not turn the direction', () => {
  const w = 600, h = 600, rand = rng(3), gray = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) gray[y * w + x] = 80 + (Math.floor(y / 150) % 2 ? 100 : 0) + (Math.floor(x / 4) % 2 ? 20 : 0) + 10 * (rand() + rand() + rand() - 1.5);
  const angle = findDirection(gray, w, h, { x: 0, y: 0, w, h });
  assert.ok(Math.abs(angle) < 1, `angle ${angle}`);
});

test('the direction follows the stack, not its surroundings', () => {
  const s = coveredStack(20, { slope: 0.06 }), angle = findDirection(s.gray, s.w, s.h, s.roi);
  assert.ok(Math.abs(angle - (Math.atan(0.06) * 180) / Math.PI) < 0.5, `angle ${angle}`);
});

test('a missed stack is never rated ok', () => {
  const quality = judge([{ seen: 1 }], { field: { cost: 1, margin: 0.8 } }, { share: 0.4 }, ['B1']);
  assert.equal(quality.level, 'check');
  assert.deepEqual(quality.reasons, ['stripes']);
});

for (const [name, spec] of [['pores', { pores: 350, halo: 60 }], ['mottling', { mottle: 12 }], ['strong blur', { blurSigma: 4 }], ['shading', { shadeX: 90, shadeY: 40 }], ['waviness', { waviness: 8 }]]) {
  test(`thick layers with ${name} are not taken for missed layers`, () => {
    const res = analyze(whole(makeStack({ layers: 10, thicknessA: 24, thicknessB: 60, ...spec })));
    assert.ok(res.layers.length >= 7, `${res.layers.length} layers`);
    assert.ok(!res.inside && !res.quality.reasons.includes('stripes'));
  });
}

test('layers followed through only part of the region ask for a check', () => {
  const seen = (x) => judge([{ seen: x }], { field: { cost: 1, margin: 0.8 } });
  assert.deepEqual([0.5, 0.65, 0.8].map((x) => seen(x).level), ['poor', 'check', 'ok']);
  assert.deepEqual(seen(0.65).reasons, ['gaps']);
});
