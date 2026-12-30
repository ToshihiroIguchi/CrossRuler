// Synthetic images of densely packed grains whose outlines are known, for tests.
import { rng } from './forest.js';
import { blur } from './image.js';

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
