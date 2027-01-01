import test from 'node:test';
import assert from 'node:assert/strict';
import './kernels.mjs';
import { compareGrains as compare, loadModel as load } from './grain-helpers.mjs';
import { makeGrains } from '../js/core/synthetic-grains.js';
import { rng } from '../js/core/forest.js';
import { blur } from '../js/core/image.js';
import { EXCLUDED, GRAIN, LETTERING, PORE, cutAt, findGrainsSteps, joinSlivers, mergeOrder, outlineJob, pickLettering, setApart, sizesFor, watershed } from '../js/core/grains.js';
import { boxInLabels, joinRegions, measureAround, measureRegions, outlineOf, outlinesOf, splitRegion } from '../js/core/grain-edit.js';
import { networkTiles, resample } from '../js/core/network.js';
import { findParticlesSteps } from '../js/core/particles.js';
import { JOBS } from '../js/core/jobs.js';
import { runSteps } from '../js/core/steps.js';

const net = load('grains'), particleNet = load('particles');

const outline = (s) => compare(s, runSteps(findGrainsSteps(net, s.gray, s.width, s.height)));
const base = { width: 360, height: 300, size: 32, seed: 5 };
const cases = {
  'dark lines': { line: -50 },
  'faint dark lines': { line: -18, noise: 8 },
  'bright lines': { line: 50 },
  'uneven brightness': { line: -40, shade: 120 },
  'grains of very different size': { line: -45, spread: 0.7 },
  'striped grains': { line: -45, stripes: 0.4 },
  'domed grains lit from one side': { line: -20, relief: 35 },
  'pores between the grains': { line: -40, pores: 3 },
  'small grains': { line: -50, size: 14 },
  'blurred image': { line: -70, blurSigma: 2.5 },
};
for (const [name, spec] of Object.entries(cases)) test(`grains are outlined: ${name}`, () => {
  const r = outline(makeGrains({ ...base, ...spec }));
  assert.ok(r.recall > 0.9 && r.precision > 0.9, JSON.stringify(r));
  assert.ok(Math.abs(r.size) < 0.07, JSON.stringify(r));
});

test('broad, faint boundaries are not filled with small false grains', () => {
  for (const spec of [{ line: -60, blurSigma: 4, size: 24, seed: 9 }, { line: -10, noise: 12 }]) {
    const r = outline(makeGrains({ ...base, width: 400, height: 320, ...spec }));
    assert.ok(r.recall > 0.9 && r.precision > 0.95 && Math.abs(r.size) < 0.03, JSON.stringify(r));
  }
});

test('small grains among large ones are kept', () => {
  const r = outline(makeGrains({ ...base, width: 400, height: 320, line: -45, spread: 0.7 }));
  assert.ok(r.recall > 0.97 && r.precision > 0.97 && Math.abs(r.size) < 0.03, JSON.stringify(r));
});

test('grains are mostly outlined where they differ in brightness only, and where a fifth of the boundaries is invisible', () => {
  for (const spec of [{ tone: 25, line: 0 }, { line: -45, gaps: 0.2 }]) {
    const r = outline(makeGrains({ ...base, ...spec }));
    assert.ok(r.recall > 0.75 && r.precision > 0.75 && Math.abs(r.size) < 0.12, JSON.stringify(r));
  }
});

for (const [name, own, find] of [['grains', net, findGrainsSteps], ['particles', particleNet, findParticlesSteps]]) test(`everything the calculation of ${name} hands out can be run by a worker`, () => {
  const s = makeGrains({ ...base, width: 90, height: 60, line: -50 }), steps = find(own, s.gray, 90, 60);
  for (let at = steps.next(); !at.done; at = steps.next(Array.isArray(at.value) ? undefined : at.value.run())) for (const j of [at.value].flat()) {
    assert.ok(JOBS[j.type]);
    assert.equal(j.shared, own, 'a worker keeps the network and is not sent anything empty');
  }
});

test('tiles show no seams', () => {
  const s = makeGrains({ ...base, width: 420, height: 90, line: -50 }), planes = (img, w) => { const t = networkTiles(net, img, w, 90); return t.join(t.jobs.map((j) => j.run())); };
  const img = Float32Array.from(s.gray, (v) => (v - 128) / 30), all = planes(img, 420);
  const part = new Float32Array(260 * 90); for (let y = 0; y < 90; y++) for (let x = 0; x < 260; x++) part[y * 260 + x] = img[y * 420 + x + 160];
  const cut = planes(part, 260); let off = 0;
  for (let y = 0; y < 90; y++) for (let x = 90; x < 260; x++) off = Math.max(off, Math.abs(all[y * 420 + x + 160] - cut[y * 260 + x]));
  assert.ok(off < 0.05, `${off}`);
});

test('resampling keeps position and brightness', () => {
  const w = 60, h = 40, img = Float32Array.from({ length: w * h }, (_, i) => 3 * (i % w) + 2 * Math.floor(i / w));
  for (const [W, H] of [[30, 20], [90, 60], [47, 33]]) for (const smooth of [false, true]) {
    const out = resample(img, w, h, W, H, smooth);
    for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) assert.ok(Math.abs(out[y * W + x] - 3 * ((x + 0.5) * w / W - 0.5) - 2 * ((y + 0.5) * h / H - 0.5)) < 0.5, 'within 0.15 pixels'); // the ramp rises by 3.6 per pixel; sampled filters are not exact
  }
});

test('the network looks at large and at small images in suitable sizes', () => {
  for (const [w, h] of [[1600, 1200], [560, 480], [100, 80], [1600, 20]]) for (const [W, H] of sizesFor(w, h)) assert.ok(W * H < 2.5e6 && W >= 16 && H >= 16);
  assert.ok(sizesFor(560, 480).length > 2);
});

test('a pore inside a grain belongs to it, others and lettering are set apart', () => {
  const w = 30, h = 20, n = w * h, labels = Int32Array.from({ length: n }, (_, i) => (i % w < 15 ? 0 : 1)), planes = new Float32Array(3 * n);
  const box = (plane, x0, y0) => { for (let y = y0; y < y0 + 4; y++) for (let x = x0; x < x0 + 4; x++) planes[plane * n + y * w + x] = 0.9; };
  box(1, 4, 4); box(1, 13, 12); box(2, 24, 0); planes[2 * n + 15 * w + 24] = 0;
  const r = setApart(labels, planes, w, h), at = (x, y) => r.kind[r.labels[y * w + x]];
  assert.equal(r.labels[5 * w + 5], r.labels[0]);
  assert.equal(at(14, 13), PORE);
  assert.notEqual(r.labels[0], r.labels[29]);
});

test('sizes, joining and splitting', () => {
  const w = 12, h = 8, labels = Int32Array.from({ length: w * h }, (_, i) => (i % w < 2 ? 0 : i % w < 6 ? 1 : 2)), kind = [LETTERING, GRAIN, GRAIN];
  labels.forEach((_, i) => { const x = i % w, y = Math.floor(i / w); if (y > 1 && y < 6 && x > 7 && x < 11) labels[i] = 3; }); kind.push(GRAIN);
  const r = measureRegions(labels, w, h, kind);
  assert.deepEqual(r.map((q) => [q.area, q.cut]), [[16, true], [32, true], [36, true], [12, false]]);
  assert.deepEqual([r[3].x, r[3].y], [9, 3.5]);
  const joined = joinRegions({ labels, kind }, 2, 3);
  assert.equal(measureRegions(joined.labels, w, h, joined.kind).find((q) => q.id === 2).area, 48);
  const split = splitRegion({ labels, kind }, w, h, [7, 3.5], [11, 3.5]);
  assert.deepEqual(measureRegions(split.labels, w, h, split.kind).filter((q) => !q.cut).map((q) => q.area), [6, 6]);
  assert.equal(splitRegion({ labels, kind }, w, h, [3, 3], [3, 3]), null);
  assert.equal(outlinesOf(Int32Array.from([0, 0, 1, 1]), 2, 2).length, 4);
});

test('the outline of one region is closed and in its place', () => {
  const labels = new Int32Array(7 * 5); for (const i of [15, 16, 17, 23]) labels[i] = 3; labels[34] = 4;
  const o = outlineOf(labels, 7, 5, 3), length = (p) => { let s = 0; for (let i = 0; i < p.length; i += 4) s += Math.abs(p[i + 2] - p[i]) + Math.abs(p[i + 3] - p[i + 1]); return s; };
  assert.equal(length(o), 10);
  const xs = o.filter((_, i) => i % 2 === 0), ys = o.filter((_, i) => i % 2);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [0.5, 3.5, 1.5, 3.5]);
  assert.equal(length(outlineOf(labels, 7, 5, 4)), 4, 'at the corner of the image');
  assert.deepEqual(outlineOf(labels, 7, 5, 9), []);
});

test('lettering cuts a grain only if it can hide much of it', () => {
  const w = 40, h = 24, labels = new Int32Array(w * h), box = (id, x0, x1, y0, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) labels[y * w + x] = id; };
  box(1, 2, 22, 2, 22); box(2, 22, 25, 10, 13); box(3, 25, 30, 9, 14); // a grain of 400 px, debris of 9 px and a grain of 25 px
  const cut = () => measureRegions(labels, w, h, [GRAIN, GRAIN, LETTERING, GRAIN]).map((r) => r.cut);
  assert.deepEqual(cut(), [true, false, false, true]);
  box(2, 22, 25, 2, 22);
  assert.deepEqual(cut(), [true, true, false, true]);
});

/** Three grains and a pore: rows of 60 pixels, a grain of 40 x 40 px at 10, 3 that reaches the upper edge in a narrow neck, the rest is grain 0. */
function scene() {
  const w = 60, h = 60, labels = new Int32Array(w * h), fill = (id, x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) labels.fill(id, y * w + x0, y * w + x1); };
  fill(1, 10, 3, 50, 43); fill(1, 25, 0, 31, 3); fill(2, 20, 20, 30, 30); fill(3, 52, 50, 58, 56);
  return { w, h, labels, kind: [GRAIN, GRAIN, PORE, GRAIN], fill };
}
const find = (r, id) => r.regions.find((q) => q.id === id);

test('an excluded area is neither grain nor pore, and the outlines below it are kept', () => {
  const { w, h, labels, kind } = scene(), copy = labels.slice(), r = measureAround({ labels, kind }, w, h, [[20, 20, 30, 25], [50, 48, 60, 60]]);
  assert.deepEqual([...labels], [...copy]);
  assert.equal(find(r, 2).area, 50, 'half of the pore is left');
  assert.equal(find(r, 3), undefined, 'a grain inside is gone');
  const out = r.regions.filter((q) => q.kind === EXCLUDED);
  assert.deepEqual(out.map((q) => q.area), [50, 120]);
  assert.equal(r.regions.reduce((s, q) => s + q.area, 0), w * h);
  assert.equal(r.kind[r.labels[22 * w + 22]], EXCLUDED);
  const none = measureAround({ labels, kind }, w, h, []);
  assert.ok(none.labels === labels && none.kind === kind);
  assert.deepEqual(none.regions, measureRegions(labels, w, h, kind));
});

test('an excluded area cuts a grain as lettering does', () => {
  const { w, h, labels, kind, fill } = scene(); fill(0, 25, 0, 31, 3); // without the neck
  const cut = (...boxes) => find(measureAround({ labels, kind }, w, h, boxes), 1).cut;
  assert.equal(cut(), false);
  assert.equal(cut([45, 38, 52, 48]), false, '70 px beside 1500');
  assert.equal(cut([45, 30, 58, 50]), true, '260 px');
  assert.equal(cut([40, 10, 50, 20], [10, 30, 20, 40]), true, 'two of 100 px');
  assert.equal(cut([45, 20, 50, 30], [50, 20, 59, 45]), true, 'areas that touch are one');
  assert.equal(cut([45, 20, 50, 30], [53, 20, 59, 45]), false, 'the second one does not touch the grain');
  assert.equal(cut([45, 20, 50, 30], [55, 20, 59, 45], [50, 22, 55, 24]), true, 'a third one links them');
});

test('an excluded area never makes a cut grain count', () => {
  const { w, h, labels, kind, fill } = scene(), one = (boxes) => find(measureAround({ labels, kind }, w, h, boxes), 1);
  assert.ok(one([]).cut && one([[24, 0, 32, 4]]).cut, 'where it reached the edge');
  fill(0, 25, 0, 31, 3); fill(4, 50, 10, 54, 60); kind.push(LETTERING);
  assert.ok(one([]).cut && one([[50, 12, 54, 60]]).cut, 'where there was lettering');
  const rand = rng(3), many = Int32Array.from(labels, (_, i) => Math.floor((i % w) / 9) + 7 * Math.floor(Math.floor(i / w) / 9)), kinds = Array.from({ length: 49 }, () => [GRAIN, GRAIN, GRAIN, PORE, LETTERING][Math.floor(5 * rand())]);
  const before = new Set(measureRegions(many, w, h, kinds).filter((r) => r.cut).map((r) => r.id));
  for (let k = 0; k < 200; k++) {
    const boxes = Array.from({ length: 1 + Math.floor(3 * rand()) }, () => { const x = Math.floor(rand() * 50), y = Math.floor(rand() * 50); return [x, y, x + 1 + Math.floor(rand() * 10), y + 1 + Math.floor(rand() * 10)]; });
    for (const r of measureAround({ labels: many, kind: kinds }, w, h, boxes).regions) assert.ok(r.cut || !before.has(r.id));
  }
});

test('an excluded area beside lettering does not turn that into a margin', () => {
  const w = 40, h = 30, labels = new Int32Array(w * h), box = (id, x0, x1, y0, y1) => { for (let y = y0; y < y1; y++) labels.fill(id, y * w + x0, y * w + x1); };
  box(1, 2, 32, 2, 28); box(2, 32, 34, 5, 20); // 30 px of lettering along a grain of 780 px
  const r = measureAround({ labels, kind: [GRAIN, GRAIN, LETTERING] }, w, h, [[34, 2, 40, 28]]);
  assert.deepEqual([find(r, 1).cut, find(r, 2).cut], [false, false]);
});

test('a rectangle of the image covers every pixel of the outlines that it touches', () => {
  const roi = { x: 100, y: 50, w: 300, h: 200 };
  assert.deepEqual(boxInLabels({ x: 110, y: 60, w: 20, h: 5 }, roi, 300, 200), [10, 10, 30, 15]);
  assert.deepEqual(boxInLabels({ x: 110, y: 60, w: 1, h: 1 }, roi, 150, 100), [5, 5, 6, 6], 'also in a smaller label image');
  assert.deepEqual(boxInLabels({ x: 0, y: 0, w: 1000, h: 52 }, roi, 150, 100), [0, 0, 150, 1]);
  for (const box of [{ x: 0, y: 0, w: 100, h: 300 }, { x: 400, y: 60, w: 5, h: 5 }]) assert.equal(boxInLabels(box, roi, 150, 100), null, 'beside the region');
});

test('a landscape with one wall is split along it, and merged again above its height', () => {
  const w = 9, h = 5, wall = Float32Array.from({ length: w * h }, (_, i) => (i % w === 4 ? 1 : 0)), { labels, count } = watershed(wall, w, h);
  assert.equal(count, 2);
  assert.notEqual(labels[0], labels[8]);
  const merges = mergeOrder(wall, labels, count, w, h);
  assert.equal(new Set(cutAt(labels, count, merges, 0.5)).size, 2);
  assert.equal(new Set(cutAt(labels, count, merges, 1)).size, 1);
});

test('regions without an interior join the neighbour behind the weakest boundary, small ones with an interior stay', () => {
  // Columns: grain 0, slivers 1 and 2 inside a broad boundary, grain 3; a tiny grain 4 inside grain 3.
  const w = 14, h = 7, labels = new Int32Array(w * h), cue = new Float32Array(w * h), across = [0, 0, 0, 0.9, 0.5, 0.6, 0.7, 0.95, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < w * h; i++) { const x = i % w; labels[i] = x < 4 ? 0 : x < 6 ? 1 : x < 8 ? 2 : 3; cue[i] = across[x]; }
  for (let y = 2; y < 5; y++) for (let x = 10; x < 13; x++) { const i = y * w + x, middle = y === 3 && x === 11; labels[i] = 4; cue[i] = middle ? 0 : 0.9; }
  const out = joinSlivers(cue, labels, w, h);
  assert.equal(new Set(out).size, 3);
  assert.equal(out[4], out[0]);
  assert.equal(out[6], out[0], 'slivers that join each other join a grain next');
  assert.equal(new Set([out[0], out[13], out[3 * w + 11]]).size, 3);
  assert.equal(new Set(joinSlivers(new Float32Array(w * h).fill(0.5), labels, w, h)).size, 1, 'ends without any interior');
});

test('a grain at a margin along the edge is cut, however narrow the margin is', () => {
  const w = 40, h = 30, labels = new Int32Array(w * h).fill(1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) labels[y * w + x] = y < 1 ? 0 : y < 25 && x > 4 && x < 35 ? 1 : 2;
  const [margin, grain] = measureRegions(labels, w, h, [LETTERING, GRAIN, GRAIN]);
  assert.ok(margin.area < 0.1 * grain.area && grain.cut);
});

test('a sliver at the edge does not join a whole grain, which would then count as cut', () => {
  // Rows: a sliver at the edge, a whole grain below it, other grains around.
  const w = 20, h = 16, labels = new Int32Array(w * h), cue = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, inside = x > 3 && x < 16;
    labels[i] = !inside ? (x < 10 ? 2 : 3) : y < 2 ? 0 : y < 12 ? 1 : 3;
    cue[i] = inside && y < 2 ? 0.4 : x === 3 || x === 16 || y === 12 ? 0.9 : 0;
  }
  const out = joinSlivers(cue, labels, w, h), whole = measureRegions(out, w, h, [GRAIN, GRAIN, GRAIN, GRAIN]).find((r) => r.id === out[6 * w + 10]);
  assert.deepEqual([whole.area, whole.cut], [120, false]);
});

test('a pore between grains is not taken for a part of one of them', () => {
  // Three grains meet at a round pore with a clear boundary around it.
  const w = 60, h = 60, n = w * h, planes = new Float32Array(3 * n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, r = Math.hypot(x - 30, y - 30), line = Math.min(y < 30 ? Math.abs(x - 30) : 99, Math.abs(y - 30));
    planes[i] = r < 8 ? 0.3 : r < 12 ? 0.95 - 0.1 * Math.abs(r - 10) : line < 1.5 ? 0.9 : 0.01;
    planes[n + i] = r < 8 ? 0.7 : 0.02;
  }
  const { labels, kind } = outlineJob(null, { planes, w, h, limit: 0.5 }), regions = measureRegions(labels, w, h, kind);
  assert.equal(regions.filter((r) => r.kind === GRAIN).length, 3);
  assert.ok(regions.filter((r) => r.kind === PORE).reduce((s, r) => s + r.area, 0) >= 190, JSON.stringify(regions));
});

test('grains stay apart where the network is nowhere sure of an interior', () => {
  const w = 60, h = 40, labels = new Int32Array(w * h), cue = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; labels[i] = Math.floor(x / 20) + 3 * Math.floor(y / 20); cue[i] = x % 20 === 0 || y % 20 === 0 ? 0.8 : 0.06 + 0.02 * labels[i]; }
  assert.equal(new Set(joinSlivers(cue, labels, w, h)).size, 6);
});

test('pores that are lettering at a smaller size become lettering, others and specks stay', () => {
  const w = 40, h = 20, n = w * h, blank = () => new Float32Array(3 * n), box = (p, plane, x0, x1, y0, y1, v) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) p[plane * n + y * w + x] = v; };
  const planes = blank(), smaller = blank(), other = blank(), at = (plane, x, y) => planes[plane * n + y * w + x];
  box(planes, 1, 2, 12, 2, 10, 0.9); box(smaller, 2, 2, 12, 2, 9, 0.95); // lettering in 7 of 8 rows
  box(planes, 1, 16, 26, 2, 10, 0.9); box(smaller, 2, 16, 26, 2, 6, 0.95); box(other, 2, 16, 26, 6, 10, 0.95); // a pore, half of it lettering at each size
  box(planes, 1, 30, 38, 2, 10, 0.9); box(smaller, 2, 30, 38, 2, 10, 0.6); box(smaller, 1, 30, 38, 2, 10, 0.9); // rather a pore there, too
  box(planes, 1, 2, 7, 14, 18, 0.9); box(smaller, 2, 2, 7, 14, 18, 0.95); // a speck
  pickLettering(planes, [other, smaller], w, h);
  assert.deepEqual([at(1, 5, 5), at(1, 5, 9), at(1, 20, 4), at(1, 33, 5), at(1, 4, 15)].map((v) => v > 0.5), [false, false, true, true, true]);
  assert.deepEqual([at(2, 5, 5), at(2, 5, 9), at(2, 20, 4), at(2, 33, 5), at(2, 4, 15)].map((v) => v > 0.5), [true, true, false, false, false]);
});

test('thick, blurred black lettering beside black pores is not taken for pores', () => {
  const w = 420, h = 240, s = makeGrains({ width: w, height: h, size: 20, seed: 5, line: -60 }), ink = new Uint8Array(w * h), sharp = Float32Array.from(s.gray), rand = rng(5);
  const bar = (x0, x1, y0, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { sharp[y * w + x] = 0; ink[y * w + x] = 1; } };
  for (const x of [180, 223, 266]) { bar(x, x + 9, 80, 130); for (const y of [80, 100, 121]) bar(x, x + 34, y, y + 9); }
  for (let k = 0; k < 40; k++) {
    const X = rand() * w, Y = rand() * h, a = 3 + 5 * rand(), b = 3 + 5 * rand();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.abs((x - X) / a) + Math.abs((y - Y) / b) < 1) sharp[y * w + x] = 0;
  }
  const r = runSteps(findGrainsSteps(net, blur(sharp, w, h, 1.5), w, h)); let pore = 0, letter = 0, all = 0;
  ink.forEach((v, i) => { if (!v) return; const k = r.kind[r.labels[i]]; all++; pore += k === PORE; letter += k === LETTERING; });
  assert.ok(pore < 0.03 * all && letter > 0.9 * all, JSON.stringify({ pore: pore / all, letter: letter / all }));
  assert.ok(r.kind.filter((k) => k === PORE).length > 10, 'pores stay pores');
});
