// Synthetic layered images with known thickness, for tests and the built-in example.
import { rng } from './forest.js';

/**
 * The image is rendered from exact interface positions, so the true thickness of every layer is known.
 * Lengths are in pixels; levels are grey values. `breaks` interrupts layers of phase A at known places along them, measured
 * from the image centre: { layer, from, to, level }, filled by phase B or, with a level, by something of that grey value.
 * With `glow` its surroundings are brighter by that many grey levels at its border, falling by a factor of e every `reach` px.
 * `core` gives the middle of every layer of phase A another grey level, over a share of its thickness: { level, share }.
 */
export function makeStack({
  width = 640, height = 480, layers = 24, thicknessA = 10, thicknessB = 22, spread = 0.08, angle = 0,
  waviness = 0, levelA = 170, levelB = 90, blurSigma = 1.2, noise = 6, shadeX = 0, shadeY = 0,
  gaps = 0, mottle = 0, pores = 0, halo = 0, grain = 0, breaks = [], core = null, seed = 1,
} = {}) {
  const rand = rng(seed);
  const normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const edges = [0], truth = [];
  for (let i = 0; i < layers; i++) {
    const phase = i % 2 ? 'A' : 'B', base = phase === 'A' ? thicknessA : thicknessB;
    const t = Math.max(base * 0.4, base * (1 + spread * normal()));
    truth.push({ phase, thickness: t });
    edges.push(edges[i] + t);
  }
  const total = edges[layers], a = (angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const phi = rand() * 6.28;
  const holes = [];
  for (let i = 1; i < layers; i += 2) if (rand() < gaps) holes[i] = [(rand() - 0.5) * width * 0.7, 6 + rand() * 25];
  // Mottling: every layer gets its own slowly varying brightness along its length.
  const tone = Array.from({ length: mottle ? layers : 0 }, () => Array.from({ length: 64 }, () => mottle * normal()));
  const toneAt = (i, u) => {
    if (!mottle) return 0;
    const q = Math.min(62.999, Math.max(0, u / 40 + 32)), j = Math.floor(q);
    return tone[i][j] * (1 - q + j) + tone[i][j + 1] * (q - j);
  };
  // Gaussian blur of a step is an error function, so blurring is applied analytically.
  const erf = (x) => {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return x < 0 ? -y : y;
  };
  const k = 1 / (Math.SQRT2 * Math.max(0.3, blurSigma)), cut = 4 * Math.max(0.3, blurSigma);
  const gray = new Float32Array(width * height);
  // Granular phase B: grains as bright as phase A in a dark matrix, on a jittered grid of pitch `grain`.
  const grains = grain ? new Float32Array(width * height) : null;
  for (let gy = 0; grain && gy < height + grain; gy += grain) for (let gx = 0; gx < width + grain; gx += grain) {
    const px = gx + (rand() - 0.5) * grain * 0.5, py = gy + (rand() - 0.5) * grain * 0.5, r = grain * (0.34 + 0.12 * rand());
    for (let y = Math.max(0, Math.floor(py - r - 1)); y <= Math.min(height - 1, py + r + 1); y++) {
      for (let x = Math.max(0, Math.floor(px - r - 1)); x <= Math.min(width - 1, px + r + 1); x++) {
        const i = y * width + x;
        grains[i] = Math.max(grains[i], Math.min(1, Math.max(0, r - Math.hypot(x - px, y - py) + 0.5)));
      }
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x - (width - 1) / 2, dy = y - (height - 1) / 2;
      const u = dx * c + dy * s;
      const v = -dx * s + dy * c + total / 2 + waviness * Math.sin(u / 60 + phi);
      let f = 0, extra = 0; // fraction of phase A, mottling
      if (v > -cut && v < total + cut) {
        for (let i = 1; i < layers; i += 2) {
          if (v < edges[i] - cut || v > edges[i + 1] + cut) continue;
          if (holes[i] && Math.abs(u - holes[i][0]) < holes[i][1]) continue;
          let band = 0.5 * (erf((v - edges[i]) * k) - erf((v - edges[i + 1]) * k));
          const whole = band, rim = core ? ((edges[i + 1] - edges[i]) * (1 - core.share)) / 2 : 0;
          for (const b of breaks) {
            if (b.layer !== i) continue;
            const part = band * 0.5 * (erf((u - b.from) * k) - erf((u - b.to) * k));
            band -= part;
            if (b.level !== undefined) extra += (b.level - levelB) * part;
          }
          f += band;
          if (core && whole > 1e-6) extra += ((core.level - levelA) * 0.5 * (erf((v - edges[i] - rim) * k) - erf((v - edges[i + 1] + rim) * k)) * band) / whole;
        }
        for (let i = 0; mottle && i < layers; i++) {
          if (v < edges[i] - cut || v > edges[i + 1] + cut) continue;
          extra += 0.5 * (erf((v - edges[i]) * k) - erf((v - edges[i + 1]) * k)) * toneAt(i, u);
        }
      }
      for (const b of breaks) {
        if (!b.glow) continue;
        const far = Math.hypot(Math.max(0, b.from - u, u - b.to), Math.max(0, edges[b.layer] - v, v - edges[b.layer + 1]));
        if (far > 0) extra += b.glow * Math.exp(-far / b.reach);
      }
      const shade = (shadeX * dx) / width + (shadeY * dy) / height;
      if (grains) f += (1 - f) * grains[y * width + x];
      const g = levelB + (levelA - levelB) * f + extra + shade + noise * normal();
      gray[y * width + x] = g < 0 ? 0 : g > 255 ? 255 : g;
    }
  }
  // Pores: dark elongated spots, all tilted the same way and unrelated to the layers, with a bright rim of `halo` grey levels.
  for (let i = 0; i < pores; i++) {
    const px = rand() * width, py = rand() * height, long = 5 + rand() * 9, wide = 1.5 + rand() * 1.5;
    for (let y = Math.max(0, Math.floor(py - 1.5 * long)); y <= Math.min(height - 1, py + 1.5 * long); y++) {
      for (let x = Math.max(0, Math.floor(px - 1.5 * long)); x <= Math.min(width - 1, px + 1.5 * long); x++) {
        const p = (x - px + y - py) * Math.SQRT1_2, q = (y - py - x + px) * Math.SQRT1_2;
        const d = Math.sqrt((p / long) ** 2 + (q / wide) ** 2);
        if (d < 1) gray[y * width + x] = 5; else if (halo && d < 1.5) gray[y * width + x] = Math.min(255, gray[y * width + x] + halo);
      }
    }
  }
  return { gray, width, height, truth, total, angle, edges, wave: (u) => waviness * Math.sin(u / 60 + phi), breaks };
}

/**
 * Draw coloured lines along the interfaces of a synthetic stack, as if by hand. `colours` take turns; `jitter` is the size of
 * slow random deviations in px, `alpha` the opacity. The lines of a layer are left out where `breaks` of the stack interrupt it.
 * `skips` are gaps in single lines, { line, from, to }, measured like the breaks; `without` lists lines that are not drawn.
 */
export function drawOnStack(s, { size = 3, colours = [[255, 0, 0]], alpha = 1, jitter = 0, skips = [], without = [], seed = 1 } = {}) {
  const { width: w, height: h } = s, rand = rng(seed), rgba = new Uint8ClampedArray(w * h * 4), a = (s.angle * Math.PI) / 180;
  const hand = s.edges.map(() => [15, 37, 90].map((period) => ({ period, phase: 6.28 * rand(), size: jitter * (rand() + 0.3) })));
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const dx = x - (w - 1) / 2, dy = y - (h - 1) / 2, u = dx * Math.cos(a) + dy * Math.sin(a), v = -dx * Math.sin(a) + dy * Math.cos(a) + s.total / 2 + s.wave(u);
    let best = 0, line = -1;
    s.edges.forEach((e, k) => {
      if (Math.abs(v - e) > size + 4 * jitter + 1 || without.includes(k)) return;
      if (s.breaks.some((b) => (b.layer === k || b.layer === k - 1) && u > b.from && u < b.to) || skips.some((b) => b.line === k && u > b.from && u < b.to)) return;
      const off = v - e - hand[k].reduce((t, q) => t + q.size * Math.sin(u / q.period + q.phase), 0), cover = Math.min(1, Math.max(0, size / 2 + 0.5 - Math.abs(off)));
      if (cover > best) { best = cover; line = k; }
    });
    const c = colours[Math.max(0, line) % colours.length];
    for (let q = 0; q < 3; q++) rgba[4 * i + q] = Math.round(s.gray[i] * (1 - alpha * best) + c[q] * alpha * best);
    rgba[4 * i + 3] = 255;
  }
  return rgba;
}
