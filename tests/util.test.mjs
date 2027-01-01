import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { areaWeighted, geometric, sizePercentiles, logTicks, summarize, histogram, normalPlot, normalQuantile } from '../js/core/stats.js';
import { detectScaleBars, acrossScale, pixelSizeFromText } from '../js/core/scale.js';
import { makeFrame } from '../js/core/image.js';
import { decodeTiff } from '../js/core/tiff.js';
import { makeStack } from '../js/core/synthetic.js';

test('summary statistics', () => {
  const s = summarize([4, 1, 3, 2]);
  assert.deepEqual([s.n, s.mean, s.median, s.min, s.max], [4, 2.5, 2.5, 1, 4]);
  assert.ok(Math.abs(s.sd - 1.29099) < 1e-4);
});

test('histogram counts everything once', () => {
  const v = Array.from({ length: 500 }, (_, i) => 10 + Math.sin(i) * 3);
  const h = histogram(v);
  assert.equal(h.counts.reduce((a, b) => a + b), 500);
  assert.ok(h.counts.length <= 41);
  assert.equal(histogram([5, 5]).counts.reduce((a, b) => a + b), 2);
  assert.equal(histogram([]).counts.length, 0);
});

test('normal quantiles match known values', () => {
  for (const [p, z] of [[0.5, 0], [0.975, 1.959963985], [0.99, 2.326347874], [0.001, -3.090232306], [0.02, -2.053748911]]) {
    assert.ok(Math.abs(normalQuantile(p) - z) < 1e-7, `${p}`);
  }
});

test('the area-weighted mean hardly changes with many tiny values, which are counted', () => {
  assert.equal(areaWeighted([5, 5]).mean, 5);
  assert.ok(Math.abs(areaWeighted([1, 3]).mean - 2.8) < 1e-12);
  const all = areaWeighted([...Array(60).fill(40), ...Array(40).fill(5)]);
  assert.ok(all.mean > 39.5 && all.small === 0.4 && Math.abs(all.smallArea - 1000 / 97000) < 1e-12);
  assert.equal(areaWeighted([20, 30, 40]).small, 0);
});

test('D10, D50, D90 and D100 by number and by area', () => {
  const [number, area] = sizePercentiles([4, 1, 3, 2, 5]); // squares 1, 4, 9, 16, 25: sums 1, 5, 14, 30, 55
  [1.4, 3, 4.6, 5].forEach((d, i) => assert.ok(Math.abs(number[i] - d) < 1e-12));
  assert.deepEqual(area, [3, 4, 5, 5]);
  assert.deepEqual(sizePercentiles([7]), [[7, 7, 7, 7], [7, 7, 7, 7]]);
  assert.ok(sizePercentiles([]).flat().every(Number.isNaN));
  const many = Array.from({ length: 1000 }, () => 0.1); // the last grain is reached in spite of rounding
  assert.equal(sizePercentiles(many)[1][3], 0.1);
});

test('the logarithms of log-normal values are straight in the probability plot, with the geometric mean and SD as line', () => {
  const values = Array.from({ length: 999 }, (_, i) => 40 * 1.5 ** normalQuantile((i + 0.5) / 999)), g = geometric(values);
  assert.ok(Math.abs(g.mean - 40) < 1e-6 && Math.abs(g.sd - 1.5) < 0.005, JSON.stringify(g));
  for (const { value, z } of normalPlot(values)) assert.ok(Math.abs(Math.log(value / g.mean) / Math.log(g.sd) - z) < 0.02);
});

test('a logarithmic axis has round marks inside its range', () => {
  assert.deepEqual(logTicks(0.8, 30), [1, 2, 5, 10, 20]);
  assert.deepEqual(logTicks(0.03, 0.6), [0.05, 0.1, 0.2, 0.5]);
  for (const [lo, hi] of [[31, 44], [9, 21], [1.01, 1.02], [900, 1100]]) { const t = logTicks(lo, hi); assert.ok(t.length >= 2 && t.length < 9 && t.every((v) => v >= lo * 0.999 && v <= hi * 1.001), `${lo} ${hi}: ${t}`); }
});

test('normal probability plot is straight for normal values and keeps the tails', () => {
  const n = 5000, v = Array.from({ length: n }, (_, i) => 10 + 2 * normalQuantile((((i * 7) % n) + 0.5) / n));
  const pts = normalPlot(v), sorted = v.toSorted((a, b) => a - b);
  assert.ok(pts.length > 60 && pts.length <= 121, `${pts.length} points`);
  for (const p of pts) assert.ok(Math.abs(p.value - (10 + 2 * p.z)) < 1e-9);
  assert.deepEqual(pts.slice(0, 5).map((p) => p.value), sorted.slice(0, 5));
  assert.equal(pts.at(-1).value, sorted.at(-1));
  for (const p of pts) assert.equal(p.value, sorted[p.rank]);
  assert.equal(normalPlot([3, 1, 2]).length, 3);
  assert.deepEqual([normalPlot([]), normalPlot([1, 2]), normalPlot([5, 5, 5])], [[], [], []]);
});

test('scale bar is found in a legend strip and on top of the image', () => {
  for (const [bg, fg] of [[0, 255], [255, 0]]) {
    const s = makeStack({ width: 640, height: 520, noise: 12 });
    for (let y = 480; y < 520; y++) s.gray.fill(bg, y * 640, (y + 1) * 640);
    for (let y = 498; y < 502; y++) s.gray.fill(fg, y * 640 + 400, y * 640 + 523);
    const [b] = detectScaleBars(s.gray, 640, 520);
    assert.ok(b && Math.abs(b.length - 123) < 0.1, `length ${b?.length}`);
    assert.ok(Math.abs(b.y1 - 499.5) < 1);
  }
});

/** Stack with an information bar and a row of ticks at its upper edge. */
function withTicks({ count = 11, step = 29.07, width = 2, height = 6, back = 0, ink = 255, x = 402.3, border = 0, skip = -1 } = {}) {
  const w = 720, h = 540, top = 498, { gray } = makeStack({ width: w, height: h, noise: 12, layers: 20, thicknessA: 12, thicknessB: 12 });
  gray.fill(back, top * w);
  for (let k = 0; k < count; k++) if (k !== skip) for (let y = top; y < top + height; y++) for (let i = 0; i < w; i++) {
    const cover = Math.max(0, Math.min(i + 0.5, x + k * step + width / 2) - Math.max(i - 0.5, x + k * step - width / 2));
    if (cover) gray[y * w + i] = back + (ink - back) * cover;
  }
  for (let y = 0; y < h; y++) gray.fill(255, (y + 1) * w - border, (y + 1) * w);
  return detectScaleBars(gray, w, h);
}

test('a row of 11 separate ticks is measured from the first to the last', () => {
  for (const spec of [{}, { back: 255, ink: 0 }, { ink: 180, width: 1.5 }, { border: 10 }, { step: 12, x: 500 }, { step: 40, width: 4, x: 280.6, height: 12 }]) {
    const [b] = withTicks(spec), { step = 29.07, x = 402.3 } = spec;
    assert.ok(b && Math.abs(b.length - 10 * step) < 0.3 && Math.abs(b.x1 - x) < 0.3, `${JSON.stringify(spec)}: ${b?.x1} ${b?.length}`);
  }
});

test('other rows of marks are not taken for a tick scale', () => {
  for (const spec of [{ count: 10 }, { count: 12, x: 370 }, { skip: 4 }, { height: 42 }]) assert.deepEqual(withTicks(spec), [], JSON.stringify(spec));
});

/** Draw a filled rectangle that covers x0 <= x < x1 and y0 <= y < y1. */
const box = (gray, w, x0, y0, x1, y1, v) => { for (let y = y0; y < y1; y++) gray.fill(v, y * w + x0, y * w + x1); };
/** Something like printed text: upright strokes of 2 px. */
const text = (gray, w, x0, y0, x1, y1, v) => { for (let x = x0; x + 2 <= x1; x += 5) box(gray, w, x, y0, x + 2, y1, v); };
const scene = () => makeStack({ width: 800, height: 600, noise: 12, layers: 20, thicknessA: 12, thicknessB: 12 }).gray;
const found = (gray) => detectScaleBars(gray, 800, 600)[0];

test('a bar interrupted by its printed length is measured from end to end', () => {
  for (const [back, ink] of [[0, 255], [255, 0]]) {
    const gray = scene();
    box(gray, 800, 0, 550, 800, 600, back);
    box(gray, 800, 420, 570, 540, 572, ink); box(gray, 800, 610, 570, 730, 572, ink);
    text(gray, 800, 548, 562, 602, 580, ink);
    const b = found(gray);
    assert.ok(b && Math.abs(b.length - 310) < 0.5 && Math.abs(b.x1 - 419.5) < 0.5, `length ${b?.length}`);
  }
});

test('separate bars at one height are not joined', () => {
  // No text between them, text only below, or text of another size beside one of them.
  for (const add of [() => {}, (g) => text(g, 800, 548, 576, 602, 590, 255), (g) => text(g, 800, 548, 562, 570, 580, 255)]) {
    const gray = scene();
    box(gray, 800, 0, 550, 800, 600, 0);
    box(gray, 800, 420, 570, 540, 572, 255); box(gray, 800, 610, 570, 730, 572, 255);
    add(gray);
    assert.ok(Math.abs(found(gray).length - 120) < 0.5, `length ${found(gray).length}`);
  }
});

test('the frame or margin of a label is not taken for the bar inside it', () => {
  const label = scene(); // white label with thin margins
  box(label, 800, 600, 550, 780, 590, 255); text(label, 800, 670, 555, 710, 570, 0); box(label, 800, 606, 576, 774, 584, 0);
  assert.ok(Math.abs(found(label).length - 168) < 0.5, `length ${found(label).length}`);
  const frame = scene(); // dark frame around a light label
  box(frame, 800, 600, 540, 780, 590, 20); box(frame, 800, 604, 544, 776, 586, 255); box(frame, 800, 640, 552, 740, 555, 20); text(frame, 800, 670, 562, 710, 576, 20);
  assert.ok(Math.abs(found(frame).length - 100) < 0.5, `length ${found(frame).length}`);
});

test('a bar drawn as an outline is measured over its full length', () => {
  for (const [height, inside] of [[8, 0], [12, 120], [20, 120]]) {
    const gray = new Float32Array(800 * 600).fill(120);
    box(gray, 800, 500, 540, 700, 540 + height, 255); box(gray, 800, 502, 542, 698, 538 + height, inside);
    assert.ok(Math.abs(found(gray)?.length - 200) < 0.5, `height ${height}: ${found(gray)?.length}`);
  }
});

/** Ticks drawn over the image, some of them hidden by bright spots. */
function overlay({ count = 11, hidden = [], step = 29.3, x = 440, width = 3 } = {}) {
  const gray = scene();
  for (let k = 0; k < count; k++) {
    const at = Math.round(x + k * step);
    box(gray, 800, at, 560, at + width, 569, 255);
    if (hidden.includes(k)) box(gray, 800, at - 8, 552, at + 10, 578, 250);
  }
  return found(gray);
}

test('a tick scale drawn over the image is measured', () => {
  for (const hidden of [[], [4], [2, 5, 7]]) {
    const b = overlay({ hidden });
    assert.ok(b && Math.abs(b.length - 293) < 1 && Math.abs(b.x1 - 441) < 1, `${hidden}: ${b?.x1} ${b?.length}`);
  }
  for (const width of [2, 4, 5]) assert.ok(Math.abs(overlay({ width })?.length - 293) < 1, `width ${width}: ${overlay({ width })?.length}`);
  // The length is unknown without the first or the last tick, and other numbers of marks are not a scale.
  for (const spec of [{ hidden: [0] }, { hidden: [10] }, { hidden: [2, 4, 6, 8] }, { count: 10 }, { count: 12 }]) assert.equal(overlay(spec), undefined, JSON.stringify(spec));
});

test('a regular pattern of many bright marks does not slow down the search for ticks', () => {
  const w = 3000, h = 2400, gray = new Float32Array(w * h).fill(120);
  for (let y = 1830; y + 10 < h; y += 24) for (let x = 30; x + 3 < w; x += 12) box(gray, w, x, y, x + 3, y + 10, 255);
  const start = performance.now();
  assert.deepEqual(detectScaleBars(gray, w, h), []);
  const time = performance.now() - start;
  assert.ok(time < 1500, `${Math.round(time)} ms`); // well above the usual time, far below that of comparing all marks
});

test('non-square pixels change the perpendicular distance', () => {
  const roi = { x: 0, y: 0, w: 100, h: 100 };
  assert.ok(Math.abs(acrossScale(makeFrame(roi, 0), 2, 3) - 3) < 1e-9);
  assert.ok(Math.abs(acrossScale(makeFrame(roi, 90), 2, 3) - 2) < 1e-9);
  assert.ok(Math.abs(acrossScale(makeFrame(roi, 30), 2, 2) - 2) < 1e-9);
});

test('pixel size is read from instrument metadata', () => {
  assert.equal(pixelSizeFromText('[Scan]\r\nPixelWidth=1.5e-009\r\n'), 1.5e-9);
  assert.ok(Math.abs(pixelSizeFromText('Image Pixel Size = 12.5 nm') - 12.5e-9) < 1e-18);
  assert.equal(pixelSizeFromText('nothing here'), null);
  // Several pixel sizes in one file: only that of the stored image counts, wherever it stands.
  const near = (text, size) => assert.ok(Math.abs(pixelSizeFromText(text) / size - 1) < 1e-9, `${pixelSizeFromText(text)}`);
  near('AP_FIB\r\nFIB Pixel Size = 145.4 nm\r\nAP_PIXEL_SIZE\r\nPixel Size = 9.304 nm\r\nArgon Pixel Size = 0.0 fm\r\nImage Pixel Size = 4.652 nm\r\n', 4.652e-9);
  near('FIB Pixel Size = 0.0 fm\r\nPixel Size = 3.190 µm\r\n', 3.19e-6);
  assert.equal(pixelSizeFromText('FIB Pixel Size = 145.4 nm\r\n'), null);
});

function tiff(w, h, bps, comp, data, extra = [], photo = 1) {
  const tags = [[256, 4, w], [257, 4, h], [258, 3, bps], [259, 3, comp], [262, 3, photo], [273, 4, 8], [277, 3, photo === 2 ? 3 : 1], [278, 4, h], [279, 4, data.length], ...extra];
  const at = 8 + data.length + (data.length % 2), buf = new ArrayBuffer(at + 2 + tags.length * 12 + 4), dv = new DataView(buf);
  dv.setUint16(0, 0x4949, true); dv.setUint16(2, 42, true); dv.setUint32(4, at, true);
  new Uint8Array(buf).set(data, 8);
  dv.setUint16(at, tags.length, true);
  tags.forEach(([t, ty, v], i) => {
    const p = at + 2 + i * 12;
    dv.setUint16(p, t, true); dv.setUint16(p + 2, ty, true); dv.setUint32(p + 4, 1, true);
    if (ty === 3) dv.setUint16(p + 8, v, true); else dv.setUint32(p + 8, v, true);
  });
  return buf;
}

// Encoder that mirrors the decoder's early code-width change.
function lzwEncode(src) {
  const out = []; let acc = 0, have = 0, bits = 9, next = 258, dict = new Map();
  const put = (c) => { acc = (acc << bits) | c; have += bits; while (have >= 8) { out.push((acc >> (have - 8)) & 255); have -= 8; } acc &= (1 << have) - 1; };
  put(256);
  let cur = src[0];
  for (let i = 1; i < src.length; i++) {
    const key = cur * 256 + src[i];
    if (dict.has(key)) { cur = dict.get(key); continue; }
    put(cur); dict.set(key, next++);
    if (next === 4094) { put(256); dict = new Map(); next = 258; bits = 9; } else if (next > (1 << bits) - 1) bits++;
    cur = src[i];
  }
  put(cur); 
  next++; if (next > (1 << bits) - 1) bits++;
  put(257);
  if (have) out.push((acc << (8 - have)) & 255);
  return Uint8Array.from(out);
}

test('TIFF decoding: raw, LZW, Deflate with predictor, 16 bit', async () => {
  const w = 200, h = 150, px = Uint8Array.from({ length: w * h }, (_, i) => (i * 7 + ((i / w) | 0) * 13 + ((i * i) % 31)) & 255);
  const same = async (buf) => { const t = await decodeTiff(buf); assert.equal(t.width, w); assert.deepEqual(Uint8Array.from(t.gray), px); };
  await same(tiff(w, h, 8, 1, px));
  await same(tiff(w, h, 8, 5, lzwEncode(px)));
  const diff = px.map((x, i) => (i % w ? x - px[i - 1] : x));
  await same(tiff(w, h, 8, 8, deflateSync(diff), [[317, 3, 2]]));
  const d16 = new Uint8Array(Uint16Array.from([0, 1000, 2000, 4000]).buffer);
  assert.deepEqual([...(await decodeTiff(tiff(2, 2, 16, 1, d16))).gray], [0, 63.75, 127.5, 255]);
});

test('TIFF decoding keeps the colours of a colour image', async () => {
  const near = (a, b) => [...a].forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 0.01, `${x} instead of ${b[i]}`));
  const t = await decodeTiff(tiff(2, 1, 8, 1, Uint8Array.from([255, 0, 0, 90, 90, 90]), [], 2));
  assert.deepEqual([...t.rgba], [255, 0, 0, 255, 90, 90, 90, 255]);
  near(t.gray, [76.245, 90]);
  assert.equal((await decodeTiff(tiff(2, 1, 8, 1, Uint8Array.from([1, 2])))).rgba, null);
  const deep = await decodeTiff(tiff(3, 1, 16, 1, new Uint8Array(Uint16Array.from([0, 0, 0, 1000, 1000, 1000, 4000, 4000, 4000]).buffer), [], 2));
  near(deep.gray, [0, 63.75, 255]);
  assert.deepEqual([...deep.rgba], [0, 0, 0, 255, 64, 64, 64, 255, 255, 255, 255, 255]);
});

/** An image with noise above and below a printed band, and a line |---| in the band from centre to centre of its end marks. */
function markedBar({ level = 150, back = 255, from = 40, to = 140, mark = 2, ends = true, band = [400, 460], border = null, blur = null, h = 600 }) {
  const w = 800, gray = Float32Array.from({ length: w * h }, (_, i) => 100 + ((i * 7919) % 41));
  gray.fill(back, band[0] * w, band[1] * w);
  const y = (band[0] + band[1]) / 2, box = (xa, xb, ya, yb) => { for (let v = ya; v < yb; v++) gray.fill(level, v * w + xa, v * w + xb); };
  box(from, to, y, y + 2);
  if (ends) for (const x of [from, to]) {
    if (blur !== null) for (let v = y - 12; v < y + 14; v++) for (const u of [x - mark / 2 - 1, x + mark / 2]) if (gray[v * w + u] === back) gray[v * w + u] = blur;
    box(x - mark / 2, x + mark / 2, y - 12, y + 14);
  }
  if (border !== null) for (let v = band[0]; v < band[1]; v++) gray[v * w + border] = 0;
  return detectScaleBars(gray, w, h);
}

test('a grey line with end marks is a scale bar, also in a band inside the image', () => {
  for (const [level, back] of [[150, 255], [150, 20], [90, 190]]) {
    const [bar] = markedBar({ level, back });
    assert.ok(bar, `${level} on ${back}`);
    assert.ok(Math.abs(bar.y1 - 430.5) <= 0.5 && Math.abs(bar.x1 - 39.5) < 0.3 && Math.abs(bar.length - 100) < 0.3, JSON.stringify(bar));
  }
});

test('a grey line without end marks or of weak contrast is not taken for a scale bar', () => {
  assert.deepEqual(markedBar({ ends: false }), []);
  assert.deepEqual(markedBar({ level: 220 }), []);
});

test('a bar with end marks is measured from centre to centre, whatever its grey level and the width of the marks', () => {
  for (const [level, back] of [[0, 255], [255, 0], [150, 255]]) for (const mark of [2, 4, 6]) {
    const [bar] = markedBar({ level, back, mark });
    assert.ok(Math.abs(bar.length - 100) < 0.3, `${level}, marks of ${mark} px: ${bar.length}`);
  }
});

test('a grey bar is found next to the border of its band', () => {
  for (const border of [33, 34, 35, 36, 37]) {
    const [bar] = markedBar({ border });
    assert.ok(bar && Math.abs(bar.x1 - 39.5) < 0.3 && Math.abs(bar.length - 100) < 0.3, `border at ${border}: ${JSON.stringify(bar)}`);
  }
});

test('a short grey bar with blurred end marks is found', () => {
  for (const length of [30, 38]) {
    const [bar] = markedBar({ to: 40 + length, blur: 229 });
    assert.ok(bar && Math.abs(bar.length - length) < 0.4, `${length} px: ${JSON.stringify(bar)}`);
  }
});

test('end marks count in an image of small height', () => {
  for (const [level, back] of [[150, 255], [0, 255]]) {
    const [bar] = markedBar({ level, back, mark: 4, h: 160, band: [90, 150] });
    assert.ok(bar && Math.abs(bar.length - 100) < 0.3 && Math.abs(bar.outer - 104) < 0.3, JSON.stringify(bar));
  }
});
