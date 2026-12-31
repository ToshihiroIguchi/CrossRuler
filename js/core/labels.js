// Reads the length printed at a scale bar. A small network marks the middle of every character around the bar; the characters
// are then put together to words such as "500 nm". Whoever uses the result should have it confirmed: one wrong character
// changes the scale by any factor.
import { runNetwork } from './kernels.js';
import { resample } from './network.js';
import { job } from './steps.js';

const CHARS = '0123456789.umnc?'; // u stands for the micro sign as well, ? for any other character; the last plane is background
const MM = { nm: 1e-6, um: 1e-3, mm: 1, cm: 10 };
const SIZES = [700, 1250, 2200]; // widths of the image at which it is read, because letters may be small or large
const BESIDE = 0.25, ABOVE = 0.09; // part of the image that is read around the bar, relative to the width of the image
const STEP = 16; // the network halves the image four times
const SURE = 0.7;
const DOUBT = 0.4; // readings with another decimal point, relative to the others, from which on nothing is read
const NEAR = 0.03; // another length that is hardly further away, relative to the width of the image, may be the right one
const BEFORE = 2.5; // space between other text and a length, relative to the height of the marks
const ONCE = 0.75; // trust in what was read at one size only

const median = (a) => { const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Characters found in one image: [{ c, p, x0, x1, y0, y1 }], ends exclusive. p is how sure the network is. */
export function labelJob(net, { img, w, h }) {
  const n = w * h, planes = net.planes, out = runNetwork(img, w, h, net), best = new Uint8Array(n), prob = new Float32Array(planes * n);
  for (let i = 0; i < n; i++) {
    let top = 0, sum = 0;
    for (let p = 1; p < planes; p++) if (out[p * n + i] > out[top * n + i]) top = p;
    for (let p = 0; p < planes; p++) sum += prob[p * n + i] = Math.exp(out[p * n + i] - out[top * n + i]);
    for (let p = 0; p < planes; p++) prob[p * n + i] /= sum;
    best[i] = top;
  }
  const back = planes - 1, seen = new Uint8Array(n), found = [], stack = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || best[s] === back) continue;
    const votes = new Float64Array(back);
    let size = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    seen[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i - x) / w;
      size++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
      for (let p = 0; p < back; p++) votes[p] += prob[p * n + i];
      for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && !seen[j] && best[j] !== back) { seen[j] = 1; stack.push(j); }
    }
    if (size < 5) continue;
    const all = votes.reduce((a, b) => a + b), k = votes.indexOf(Math.max(...votes));
    found.push({ c: CHARS[k], p: (votes[k] / all) * Math.min(1, all / size / 0.9), x0, x1, y0, y1 });
  }
  return found;
}

/** Lengths with a unit among the characters of a picture that is `width` wide. `cut` tells whether text may go on beyond its left and right edge. */
export function lengthsIn(chars, width, cut = [false, false]) {
  const rows = [], out = [], points = chars.filter((g) => g.c === '.');
  for (const g of chars.filter((q) => q.c !== '.').sort((a, b) => a.x0 - b.x0)) {
    const tall = g.y1 - g.y0;
    let row = null;
    for (const r of rows) {
      const last = r.at(-1), other = last.y1 - last.y0, H = Math.max(tall, other), gap = g.x0 - last.x1;
      if (Math.abs(g.y0 + g.y1 - last.y0 - last.y1) < 0.8 * H && Math.min(tall, other) > 0.45 * H && gap >= -1 && gap < 2.6 * H && (!row || last.x1 > row.at(-1).x1)) row = r;
    }
    if (row) row.push(g); else rows.push([g]);
  }
  for (const r of rows) {
    const H = median(r.map((g) => g.y1 - g.y0)), base = median(r.map((g) => g.y1));
    const row = [...r, ...points.filter((d) => {
      const low = (d.y0 + d.y1) / 2 - base;
      return low > -0.3 * H && low < 0.8 * H && r.some((a, k) => k + 1 < r.length && a.x0 < d.x0 && d.x1 <= r[k + 1].x1 && r[k + 1].x0 - a.x1 < 2.6 * H);
    })].sort((a, b) => a.x0 + a.x1 - b.x0 - b.x1);
    const text = row.map((g) => g.c).join('');
    for (const m of text.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)(\??)([umnc]m)(?![umnc\d])/g)) {
      const part = row.slice(m.index, m.index + m[0].length), digits = m[1].length, bracket = part[digits];
      if (m[2] && bracket.x1 - bracket.x0 > 0.9 * H) continue; // a letter, not a bracket around the unit
      const before = row[m.index - 1];
      if (before?.c === '?' && part[0].x0 - before.x1 < BEFORE * H) continue; // a setting of the instrument, such as WD = 5 mm
      if (part.slice(1, digits).some((g, k) => g.x0 - part[k].x1 > 1.6 * H)) continue;
      const x0 = part[0].x0, x1 = part.at(-1).x1;
      if ((cut[0] && x0 < 1.2 * H) || (cut[1] && width - x1 < 1.2 * H)) continue; // a part of it may be missing
      // Printed lengths are round numbers. Others are measurements in the image.
      const digitsOnly = m[1].replace('.', '').replace(/^0+|0+$/g, '');
      if (!digitsOnly || digitsOnly.length > 2 || /^0\d/.test(m[1])) continue;
      out.push({ number: m[1], unit: m[3], p: Math.min(...part.map((g) => g.p)), H, x0, x1, y0: Math.min(...part.map((g) => g.y0)), y1: Math.max(...part.map((g) => g.y1)) });
    }
  }
  return out;
}

/**
 * The length that belongs to the bar { x0, x1, y0, y1 }, from everything read at the different sizes, in pixels of the image.
 * Readings of one place are compared: they have to agree, above all on the decimal point. What was read at one size only counts less.
 * Where two scale bars stand close together, it is not certain which length belongs to which.
 */
export function chooseLabel(found, bar, w) {
  const places = [];
  for (const f of found) {
    const cx = (f.x0 + f.x1) / 2, cy = (f.y0 + f.y1) / 2;
    const place = places.find((q) => Math.abs(q.cx - cx) < 4 * f.H && Math.abs(q.cy - cy) < 2 * f.H);
    if (place) place.readings.push(f); else places.push({ cx, cy, readings: [f] });
  }
  const read = [];
  for (const { readings } of places) {
    const same = new Map();
    for (const f of readings) {
      const key = String(Number((f.number * MM[f.unit]).toPrecision(6))), s = same.get(key) ?? { sum: 0, times: 0, top: f };
      s.sum += f.p; s.times++; if (f.p > s.top.p) s.top = f;
      same.set(key, s);
    }
    const [first, second] = [...same.values()].sort((a, b) => b.sum - a.sum), f = first.top;
    const point = [...same.values()].some((s) => s !== first && s.sum > DOUBT * first.sum && s.top.number.replace('.', '') === f.number.replace('.', '') && s.top.unit === f.unit);
    const p = point ? 0 : f.p * (first.times > 1 ? 1 : ONCE) - (second ? (0.5 * second.sum) / first.times : 0);
    const dx = Math.max(0, f.x0 - bar.x1, bar.x0 - f.x1), dy = Math.max(0, f.y0 - bar.y1, bar.y0 - f.y1), far = Math.hypot(dx, 1.5 * dy) / w;
    read.push({ far, p, f });
  }
  if (!read.length) return null;
  const order = (r) => r.far - 0.05 * r.f.p, best = read.reduce((a, b) => (order(b) < order(a) ? b : a));
  const rival = read.some((r) => r.p >= SURE && r.far < best.far + NEAR && r.f.number * MM[r.f.unit] !== best.f.number * MM[best.f.unit]);
  return { ...best.f, p: rival ? 0 : best.p };
}

/** The part of the image around the bar, at the sizes at which it is read. */
export function labelWindows(gray, w, h, bar) {
  const x0 = Math.max(0, Math.floor(bar.x0 - BESIDE * w)), x1 = Math.min(w, Math.ceil(bar.x1 + BESIDE * w));
  const y0 = Math.max(0, Math.floor(bar.y0 - ABOVE * w)), y1 = Math.min(h, Math.ceil(bar.y1 + ABOVE * w)), cw = x1 - x0, ch = y1 - y0;
  const part = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) part.set(gray.subarray((y0 + y) * w + x0, (y0 + y) * w + x1), y * cw);
  return SIZES.map((size) => {
    const fit = (n) => Math.max(1, Math.round((n * size) / w / STEP)) * STEP, W = fit(cw), H = fit(ch), img = resample(part, cw, ch, W, H);
    let mean = 0, spread = 0;
    for (const v of img) mean += v / img.length;
    for (const v of img) spread += (v - mean) ** 2 / img.length;
    const k = 1 / (Math.sqrt(spread) + 4);
    for (let i = 0; i < img.length; i++) img[i] = (img[i] - mean) * k;
    return { img, w: W, h: H, kx: cw / W, ky: ch / H, x0, y0, cut: [x0 > 0, x1 < w] };
  });
}

/**
 * Read the length printed at a line { x1, y1, x2, y2 }. Returns { value, unit: 'nm' | 'µm' | 'mm', p, box: { x, y, w, h } }, or null
 * if nothing was read for certain. `box` is the place of the text.
 */
export function* readLabelSteps(net, gray, w, h, line) {
  const bar = { x0: Math.min(line.x1, line.x2), x1: Math.max(line.x1, line.x2), y0: Math.min(line.y1, line.y2), y1: Math.max(line.y1, line.y2) };
  if (!(bar.x1 - bar.x0 > 2 * (bar.y1 - bar.y0)) || bar.x1 < 0 || bar.y1 < 0 || bar.x0 > w || bar.y0 > h) return null; // only text along a horizontal line
  const parts = labelWindows(gray, w, h, bar), jobs = parts.map(({ img, w: W, h: H }) => job('label', labelJob, net, { img, w: W, h: H })), found = [];
  yield jobs;
  for (let i = 0; i < jobs.length; i++) {
    const { w: W, kx, ky, x0, y0, cut } = parts[i];
    for (const f of lengthsIn(yield jobs[i], W, cut)) found.push({ ...f, H: f.H * ky, x0: x0 + f.x0 * kx, x1: x0 + f.x1 * kx, y0: y0 + f.y0 * ky, y1: y0 + f.y1 * ky });
  }
  const f = chooseLabel(found, bar, w);
  if (!f || f.p < SURE) return null;
  const cm = f.unit === 'cm', value = +(f.number * (cm ? 10 : 1)).toPrecision(6);
  return { value, unit: cm ? 'mm' : f.unit === 'um' ? 'µm' : f.unit, p: f.p, box: { x: f.x0, y: f.y0, w: f.x1 - f.x0, h: f.y1 - f.y0 } };
}
