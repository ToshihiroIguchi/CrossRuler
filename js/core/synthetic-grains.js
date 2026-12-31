// Synthetic images of densely packed grains and of separate particles whose outlines are known, for tests and as samples.
import { rng } from './forest.js';
import { blur, rgbaToGray } from './image.js';

/**
 * Discs of random size are packed at random and grown until they touch. Lengths are in pixels, levels in grey values.
 * `line` draws the boundaries darker (negative) or brighter, `tone` gives every grain its own grey value, `relief` shades
 * every grain like a dome lit from one side, `gaps` is the share of the boundary length that is invisible, `stripes` the
 * share of grains with a striped surface.
 * @returns gray, labels (index of the grain at every pixel) and grains ({ area, border: cut by the edge of the image })
 */
export function makeGrains({
  width = 500, height = 400, size = 40, spread = 0.3, line = 0, lineWidth = 1.5, tone = 0, relief = 0, gaps = 0,
  stripes = 0, pores = 0, noise = 6, blurSigma = 1, shade = 0, seed = 1,
} = {}) {
  const rand = rng(seed), normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const discs = [], pad = size, cell = size, across = Math.ceil((width + 2 * pad) / cell), down = Math.ceil((height + 2 * pad) / cell);
  const bins = Array.from({ length: across * down }, () => []);
  const near = (x, y, reach, fn) => {
    const cx = Math.floor((x + pad) / cell), cy = Math.floor((y + pad) / cell);
    for (let j = Math.max(0, cy - reach); j <= Math.min(down - 1, cy + reach); j++) for (let i = Math.max(0, cx - reach); i <= Math.min(across - 1, cx + reach); i++) bins[j * across + i].forEach(fn);
  };
  const wanted = Array.from({ length: Math.round(1.3 * (width + 2 * pad) * (height + 2 * pad) / (size * size)) }, () => 0.42 * size * Math.exp(Math.max(-2, Math.min(2, normal())) * spread)).sort((a, b) => b - a);
  for (const r of wanted) for (let tries = 0; tries < 60; tries++) {
    const x = rand() * (width + 2 * pad) - pad, y = rand() * (height + 2 * pad) - pad;
    let free = true;
    near(x, y, 3, (k) => { const d = discs[k]; if (Math.hypot(d.x - x, d.y - y) < 0.92 * (d.r + r)) free = false; });
    if (!free) continue;
    bins[Math.floor((y + pad) / cell) * across + Math.floor((x + pad) / cell)].push(discs.length);
    discs.push({ x, y, r, tone: tone * normal(), striped: rand() < stripes, turn: rand() * Math.PI, pitch: 4 + 4 * rand() });
    break;
  }
  const n = width * height, labels = new Int32Array(n), gray = new Float32Array(n);
  const visible = blur(Float32Array.from({ length: n }, normal), width, height, size / 5);
  const limit = gaps ? Float32Array.from(visible).sort()[Math.floor(gaps * n)] : -Infinity;
  const grains = discs.map(() => ({ area: 0, border: false }));
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
    let a = Infinity, b = Infinity, c = Infinity, k = 0;
    near(x, y, 3, (j) => {
      const d = Math.hypot(discs[j].x - x, discs[j].y - y) - discs[j].r;
      if (d < a) { c = b; b = a; a = d; k = j; } else if (d < b) { c = b; b = d; } else if (d < c) c = d;
    });
    const edge = (b - a) / 2, g = discs[k];
    labels[i] = k; grains[k].area++;
    if (!x || !y || x === width - 1 || y === height - 1) grains[k].border = true;
    let v = 130 + g.tone + shade * (x / width - 0.5);
    if (visible[i] >= limit) {
      v += line * Math.exp(-0.5 * (edge / lineWidth) ** 2);
      v += relief * Math.exp(-edge / (0.12 * size)) * ((g.x - x) + (g.y - y)) / (Math.hypot(g.x - x, g.y - y) + 1);
    }
    if (g.striped) v += 12 * Math.sin((x * Math.cos(g.turn) + y * Math.sin(g.turn)) * 2 * Math.PI / g.pitch);
    if (pores && (c - a) / 2 < pores) v = 30;
    gray[i] = v;
  }
  const out = blur(gray, width, height, blurSigma);
  for (let i = 0; i < n; i++) out[i] = Math.min(255, Math.max(0, out[i] + noise * normal()));
  return { gray: out, width, height, labels, grains };
}

/**
 * Round particles on a background, laid down one after the other, so that later ones cover earlier ones. Lengths are in
 * pixels, levels in grey values. `cover` is the area of all particles as a share of the image, `overlap` how far two may cover
 * each other, as a share of their joint radii, `level` the brightness above the background (negative: darker), `rim` that of
 * the outline above the particle, `rough` the strength of a pattern on the surface.
 * @returns the same as makeGrains; the label of the background is -1
 */
export function makeParticles({
  width = 500, height = 400, size = 40, spread = 0.3, cover = 0.35, overlap = 0.1, level = 70, rim = 40, tone = 10, rough = 0,
  stretch = 1, noise = 6, blurSigma = 1, shade = 0, seed = 1,
} = {}) {
  const rand = rng(seed), normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand()), n = width * height;
  const labels = new Int32Array(n).fill(-1), gray = new Float32Array(n), placed = [], pattern = blur(Float32Array.from({ length: n }, normal), width, height, 2);
  for (let i = 0; i < n; i++) gray[i] = (level < 0 ? 170 : 60) + shade * ((i % width) / width - 0.5);
  let area = 0;
  for (let tries = 0; tries < 20000 && area < cover * n; tries++) {
    const r = 0.5 * size * Math.exp(Math.max(-2, Math.min(2, normal())) * spread), x = rand() * width, y = rand() * height, long = r * Math.sqrt(stretch), reach = Math.ceil(long) + 1;
    if (placed.some((p) => Math.hypot(p.x - x, p.y - y) < (1 - overlap) * (p.long + long))) continue;
    const own = tone * normal(), turn = rand() * Math.PI, c = Math.cos(turn), s = Math.sin(turn);
    for (let v = Math.max(0, Math.floor(y - reach)); v <= Math.min(height - 1, y + reach); v++) for (let u = Math.max(0, Math.floor(x - reach)); u <= Math.min(width - 1, x + reach); u++) {
      const from = Math.hypot(((u - x) * c + (v - y) * s) / Math.sqrt(stretch), ((v - y) * c - (u - x) * s) * Math.sqrt(stretch)), i = v * width + u;
      if (from >= r) continue;
      labels[i] = placed.length;
      gray[i] = (level < 0 ? 170 : 60) + level + own + rim * Math.exp(-(r - from) / Math.max(1.5, 0.12 * r)) + rough * 6 * pattern[i] + shade * (u / width - 0.5);
    }
    placed.push({ x, y, long }); area += Math.PI * r * r;
  }
  const grains = placed.map(() => ({ area: 0, border: false }));
  for (let i = 0; i < n; i++) if (labels[i] >= 0) { const g = grains[labels[i]], x = i % width; g.area++; if (!x || x === width - 1 || i < width || i >= n - width) g.border = true; }
  const out = blur(gray, width, height, blurSigma);
  for (let i = 0; i < n; i++) out[i] = Math.min(255, Math.max(0, out[i] + noise * normal()));
  return { gray: out, width, height, labels, grains };
}

/**
 * Irregular patches of further classes in a matrix. `classes` lists the matrix first, each with its `level`, or its `rgb`,
 * and all but the matrix with their `share` of the image; where two would overlap, the earlier one covers the later one.
 * @returns gray, rgba (null without colours) and labels (number of the class at every pixel, from 1)
 */
export function makeAreas({
  width = 500, height = 400, size = 14, noise = 8, blurSigma = 1, shade = 0, seed = 1,
  classes = [{ level: 110 }, { level: 170, share: 0.15 }, { level: 60, share: 0.08 }],
} = {}) {
  const rand = rng(seed), normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand()), n = width * height;
  const labels = new Uint8Array(n).fill(1), colour = classes.some((c) => c.rgb);
  classes.slice(1).forEach(({ share }, k) => {
    const field = blur(Float32Array.from({ length: n }, normal), width, height, size), limit = Float32Array.from(field).sort()[Math.floor((1 - share) * n)];
    for (let i = 0; i < n; i++) if (field[i] >= limit && labels[i] === 1) labels[i] = k + 2;
  });
  const plane = (c) => {
    const flat = blur(Float32Array.from(labels, (l) => (classes[l - 1].rgb ? classes[l - 1].rgb[c] : classes[l - 1].level)), width, height, blurSigma);
    return flat.map((v, i) => Math.min(255, Math.max(0, v + shade * ((i % width) / width - 0.5) + noise * normal())));
  };
  if (!colour) return { gray: plane(0), rgba: null, width, height, labels };
  const rgba = new Uint8ClampedArray(4 * n).fill(255);
  for (let c = 0; c < 3; c++) plane(c).forEach((v, i) => { rgba[4 * i + c] = v; });
  return { gray: rgbaToGray(rgba, width, height), rgba, width, height, labels };
}
