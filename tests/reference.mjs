// Plain JavaScript versions of the functions in wasm/, written for clarity rather than speed. The tests compare both.

function kernel(sigma) {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp((-i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

// One line of convolution; samples outside the line count as zero (see blur for normalisation).
function convolveLine(src, dst, n, k) {
  const m = k.length, r = (m - 1) / 2;
  for (let i = 0; i < n; i++) {
    let s = 0;
    if (i >= r && i + r < n) for (let j = 0, o = i - r; j < m; j++) s += src[o + j] * k[j];
    else for (let j = Math.max(0, i - r), b = Math.min(n - 1, i + r); j <= b; j++) s += src[j] * k[j - i + r];
    dst[i] = s;
  }
}

// Three box passes approximate a Gaussian in constant time per pixel.
function boxLine(src, dst, n, radii) {
  let a = src, b = dst;
  for (const r of radii) {
    const inv = 1 / (2 * r + 1);
    let s = 0;
    for (let i = 0; i <= Math.min(r, n - 1); i++) s += a[i];
    for (let i = 0; i < n; i++) {
      b[i] = s * inv;
      if (i + r + 1 < n) s += a[i + r + 1];
      if (i - r >= 0) s -= a[i - r];
    }
    [a, b] = [b, a];
  }
  if (a !== dst) for (let i = 0; i < n; i++) dst[i] = a[i];
}

function boxRadii(sigma) {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let lo = Math.floor(ideal);
  if (lo % 2 === 0) lo--;
  const m = Math.round((12 * sigma * sigma - 3 * lo * lo - 12 * lo - 9) / (-4 * lo - 4));
  return [0, 1, 2].map((i) => ((i < m ? lo : lo + 2) - 1) / 2);
}

/** Rows and columns exchanged; in small tiles, because long steps through memory are slow. */
function transpose(img, w, h) {
  const out = new Float32Array(w * h), T = 32;
  for (let y0 = 0; y0 < h; y0 += T) for (let x0 = 0; x0 < w; x0 += T) {
    const y1 = Math.min(h, y0 + T), x1 = Math.min(w, x0 + T);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out[x * h + y] = img[y * w + x];
  }
  return out;
}

/** Blur every row in place. */
function blurRows(img, w, h, sigma) {
  const big = sigma > 4, arg = big ? boxRadii(sigma) : kernel(sigma), a = new Float64Array(w), b = new Float64Array(w);
  for (let o = 0; o < w * h; o += w) {
    for (let i = 0; i < w; i++) a[i] = img[o + i];
    if (big) boxLine(a, b, w, arg); else convolveLine(a, b, w, arg);
    for (let i = 0; i < w; i++) img[o + i] = b[i];
  }
}

function separable(img, w, h, su, sv) {
  const out = Float32Array.from(img);
  if (su > 0.05) blurRows(out, w, h, su);
  if (!(sv > 0.05)) return out;
  const turned = transpose(out, w, h);
  blurRows(turned, h, w, sv);
  return transpose(turned, h, w);
}

/** Blurring operator that ignores masked-out pixels and image borders (normalised convolution). */
export function makeBlur(mask, w, h, su, sv = su) {
  const ones = mask ? Float32Array.from(mask) : new Float32Array(w * h).fill(1);
  const norm = separable(ones, w, h, su, sv);
  return (img) => {
    const src = new Float32Array(w * h);
    for (let i = 0; i < src.length; i++) src[i] = ones[i] ? img[i] : 0;
    const out = separable(src, w, h, su, sv);
    for (let i = 0; i < out.length; i++) out[i] = norm[i] > 1e-4 ? out[i] / norm[i] : 0;
    return out;
  };
}

const BINS = 64, LIMIT = 4; // LIMIT: strongest evidence one pixel can give (log ratio), so that no spot decides alone

/**
 * Most probable labels on a grid whose rows run along the layers: evidence per node plus a price for every change of
 * label, `across` between rows and `along` between columns. Sequential tree-reweighted message passing; for two
 * labels its bound is tight, so the result does not depend on a starting guess. Returns the belief (positive: label 1).
 */
export function solveField(evidence, w, h, across, along, sweeps = 30, msg = null) {
  const n = w * h, m = msg ?? { l: new Float32Array(n), r: new Float32Array(n), t: new Float32Array(n), b: new Float32Array(n) };
  const { l, r, t, b } = m, belief = new Float32Array(n);
  // Outside the region messages fade towards zero; denormal numbers would slow the loop down many times.
  const clip = (x, c) => (x > c ? c : x < -c ? -c : x < 1e-9 && x > -1e-9 ? 0 : x);
  for (let s = 0; s < sweeps; s++) {
    for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) {
      const q = 0.5 * (evidence[i] + l[i] + r[i] + t[i] + b[i]);
      if (u + 1 < w) l[i + 1] = clip(q - r[i], along);
      if (v + 1 < h) t[i + w] = clip(q - b[i], across);
    }
    for (let v = h - 1, i = n - 1; v >= 0; v--) for (let u = w - 1; u >= 0; u--, i--) {
      const q = 0.5 * (belief[i] = evidence[i] + l[i] + r[i] + t[i] + b[i]);
      if (u > 0) r[i - 1] = clip(q - l[i], along);
      if (v > 0) b[i - w] = clip(q - t[i], across);
    }
  }
  return { belief, msg: m };
}

/** Distance over which pixels carry the same information (grains, pores and blur make neighbours alike). */
function correlationLength(x, label, mask, w, h) {
  const mean = [0, 0], num = [0, 0];
  for (let i = 0; i < x.length; i++) if (mask[i]) { mean[label[i]] += x[i]; num[label[i]]++; }
  const d = new Float32Array(x.length);
  let v0 = 0, n0 = 0;
  for (let i = 0; i < x.length; i++) if (mask[i]) { d[i] = x[i] - mean[label[i]] / num[label[i]]; v0 += d[i] ** 2; n0++; }
  // Residuals that are small beside the contrast of the phases do not matter, however correlated they are.
  v0 = v0 / n0 + (0.25 * (mean[1] / num[1] - mean[0] / num[0])) ** 2 + 1e-9;
  const skip = 2 * Math.floor(x.length / 120000) + 3; // a sample of pixel pairs is enough; odd, so it does not lock to a grid
  const length = (step, limit) => {
    let len = 1;
    for (let lag = 1; lag < limit; lag++) {
      let s = 0, n = 0;
      for (let i = 0; i + lag * step < x.length; i += skip) {
        const j = i + lag * step;
        if (step === 1 && i % w + lag >= w) continue;
        if (mask[i] && mask[j]) { s += d[i] * d[j]; n++; }
      }
      const rho = s / Math.max(1, n) / v0;
      if (rho < 0.1) break;
      len += 2 * rho;
    }
    return len;
  };
  // Misplaced interfaces leave residuals that are long in one direction only; the shorter length is free of them.
  return Math.min(length(1, Math.min(40, w >> 2)), length(w, Math.min(40, h >> 2)));
}

/**
 * Two phases described by their grey-value distributions, not by a threshold: grains or pores inside a phase are part
 * of its distribution. Distributions and labels are estimated in turn from several starting points; the most probable wins.
 */
export function layerField(raw, flat, mask, w, h, { sigma = Math.max(w, h) / 2, shading = true, across = 1, along = 3, cost = 1, columns = 300, starts = [['flat', 4], ['flat', 16], ['raw', 12], ['raw', 36]] } = {}) {
  const n = w * h, k = Math.max(1, Math.round(w / columns)), gw = Math.ceil(w / k);
  const bin = new Uint8Array(n);
  const makeBins = (img) => {
    const vals = [];
    for (let i = 0; i < n; i += Math.max(1, n >> 16)) if (mask[i]) vals.push(img[i]);
    vals.sort((a, b) => a - b);
    // Equal steps of grey: a faint difference stays faint however little noise the image has.
    const lo = vals[Math.floor(vals.length * 0.005)], hi = vals[Math.floor(vals.length * 0.995)], f = BINS / (hi - lo + 1e-6);
    for (let i = 0; i < n; i++) bin[i] = Math.max(0, Math.min(BINS - 1, (img[i] - lo) * f));
  };
  const smooth = makeBlur(mask, w, h, sigma), img = new Float32Array(n);
  // Shading is what remains after the mean of each phase is taken out, so bright layers do not darken their surroundings.
  const unshade = (label) => {
    if (!shading) return;
    const mean = [0, 0], num = [0, 0];
    for (let i = 0; i < n; i++) if (mask[i]) { mean[label[i]] += img[i]; num[label[i]]++; }
    const shade = smooth(raw.map((x, i) => (mask[i] ? x - mean[label[i]] / num[label[i]] : 0)));
    for (let i = 0; i < n; i++) img[i] = raw[i] - shade[i];
  };
  const llr = new Float32Array(n), ev = new Float32Array(gw * h);
  const run = (start, rounds, cost) => {
    const label = Uint8Array.from(start.label);
    img.set(raw);
    unshade(label);
    makeBins(img);
    let sol = start.sol, len = 1;
    for (let it = 0; it < rounds; it++) {
      const count = [new Float64Array(BINS), new Float64Array(BINS)], num = [0, 0];
      for (let i = 0; i < n; i++) if (mask[i]) { count[label[i]][bin[i]]++; num[label[i]]++; }
      if (Math.min(...num) < 0.005 * (num[0] + num[1])) return null;
      const p = count.map((a, q) => a.map((_, j) => { let s = 0, m = 0; for (let d = -2; d <= 2; d++) if (j + d >= 0 && j + d < BINS) { const g = 3 - Math.abs(d); s += g * a[j + d]; m += g; } return (s / m + 1e-3 * num[q]) / num[q]; }));
      const table = p[1].map((x, j) => Math.max(-LIMIT, Math.min(LIMIT, Math.log(x / p[0][j]))));
      for (let i = 0; i < n; i++) llr[i] = mask[i] ? table[bin[i]] : 0;
      len = correlationLength(llr, label, mask, w, h);
      ev.fill(0);
      for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) ev[v * gw + ((u / k) | 0)] += llr[i];
      // Evidence counts once per len² pixels and an interface once per len of its length, hence the factor len.
      const c = len * cost;
      sol = solveField(ev, gw, h, across * k * c, along * c, 15, sol?.msg);
      let moved = 0;
      for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) { const l = sol.belief[v * gw + ((u / k) | 0)] > 0 ? 1 : 0; if (l !== label[i]) { moved++; label[i] = l; } }
      if (moved < 1e-3 * n || it === rounds - 1) break;
      if (!label.includes(0) || !label.includes(1)) return null;
      unshade(label);
      makeBins(img);
    }
    if (!label.includes(0) || !label.includes(1)) return null;
    // How much better two distributions explain the region than one, minus the price of the interfaces.
    const c = [new Float64Array(BINS), new Float64Array(BINS)], tot = [0, 0];
    for (let i = 0; i < n; i++) if (mask[i]) { c[label[i]][bin[i]]++; tot[label[i]]++; }
    let info = 0;
    for (let j = 0; j < BINS; j++) for (const q of [0, 1]) if (c[q][j]) info += c[q][j] * Math.log((c[q][j] / tot[q]) / ((c[0][j] + c[1][j]) / (tot[0] + tot[1])));
    let price = 0;
    for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < gw; u++, i++) {
      if (u + 1 < gw && (sol.belief[i] > 0) !== (sol.belief[i + 1] > 0)) price += along * len * cost;
      if (v + 1 < h && (sol.belief[i] > 0) !== (sol.belief[i + gw] > 0)) price += across * k * len * cost;
    }
    return { label, sol, gain: info, price, margin: 1 - price / info, len, info: info / (tot[0] + tot[1]) };
  };
  // A few rounds from every starting point, then the most probable one is carried through. The period used for flattening
  // may be wrong, for example that of grains, so the unflattened image provides starting points as well.
  const first = starts.map(([src, s]) => {
    const b = makeBlur(mask, w, h, s, 0.8)(src === 'flat' ? flat : raw), order = [];
    for (let i = 0; i < n; i += Math.max(1, n >> 14)) if (mask[i]) order.push(b[i]);
    // Two-means split of the smoothed image.
    order.sort((a, c) => a - c);
    let t = order[order.length >> 1];
    for (let r = 0; r < 20; r++) { let a = 0, na = 0, c = 0, nc = 0; for (const x of order) if (x < t) { a += x; na++; } else { c += x; nc++; } if (!na || !nc) break; t = (a / na + c / nc) / 2; }
    return { label: b.map((x) => (x >= t ? 1 : 0)), sol: null };
  });
  // Starting points that agree lead to the same solution.
  const alike = (a, b) => { let d = 0, c = 0; for (let i = 0; i < n; i += 7) { c++; if (a.label[i] !== b.label[i]) d++; } return d < 0.03 * c; };
  const different = first.filter((a, i) => !first.slice(0, i).some((b) => alike(a, b)));
  const found = different.map((start) => run(start, 3, cost)).filter(Boolean);
  if (!found.length) return null;
  // One correlation length for all, otherwise their prices could not be compared.
  const len = Math.max(...found.map((f) => f.len)), score = (f) => f.gain - (f.price * len) / f.len;
  const best = run(found.sort((a, b) => score(b) - score(a))[0], 9, cost);
  return best && { ...best, cost, k, gw };
}

const median = (a) => { const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const overlap = (r, s) => Math.min(r.end, s.end) - Math.max(r.start, s.start);

/** Average a plane over a band of columns, skipping invalid pixels. */
export function profileAt(planes, mask, w, h, u, half) {
  const a = Math.max(0, u - half), b = Math.min(w - 1, u + half);
  const out = planes.map(() => new Float64Array(h)), ok = new Uint8Array(h);
  for (let v = 0; v < h; v++) {
    let n = 0;
    for (let x = a; x <= b; x++) {
      const i = v * w + x;
      if (!mask[i]) continue;
      n++;
      planes.forEach((p, k) => { out[k][v] += p[i]; });
    }
    if (n > (b - a + 1) / 2) { ok[v] = 1; out.forEach((o) => { o[v] /= n; }); }
  }
  return { out, ok };
}

export function joinTracks(tracks, maxGap) {
  const done = [], mid = (s) => (s.start + s.end) / 2, size = 1 + Math.max(...tracks.map((t) => t.samples.at(-1).line));
  // Fragmented labels give thousands of tracks that are compared in pairs, so samples are looked up by line:
  // upTo[line] is the number of samples up to and including this line.
  const index = new Map();
  const add = (t) => {
    const upTo = new Uint16Array(size);
    for (const s of t.samples) upTo[s.line]++;
    for (let i = 1; i < size; i++) upTo[i] += upTo[i - 1];
    index.set(t, upTo);
  };
  tracks.forEach(add);
  const near = (samples, upTo, line) => {
    const p = samples[upTo[line] - 1], q = samples[upTo[line]];
    return !q || (p && line - p.line <= q.line - line) ? p : q;
  };
  /** Shift of the stack between two lines, from the closest layer that was followed without wide gaps from one to the other. */
  const shift = (from, to) => {
    const a = Math.min(from.line, to.line), b = Math.max(from.line, to.line);
    let best = null;
    for (const t of tracks) {
      const { samples } = t;
      if (samples[0].line > a || samples.at(-1).line < b) continue;
      const upTo = index.get(t);
      if (upTo[b] - (a ? upTo[a - 1] : 0) < 0.8 * (b - a + 1)) continue;
      const p = near(samples, upTo, from.line), d = Math.abs(mid(p) - mid(from));
      if (!best || d < best.d) best = { d, by: mid(near(samples, upTo, to.line)) - mid(p) };
    }
    return best?.by ?? null;
  };
  // The median of a few samples at the facing ends is not thrown off by one rough spot.
  const end = (list, i) => { const part = list.slice(Math.max(0, i - 4), i + 5); return { start: median(part.map((z) => z.start)), end: median(part.map((z) => z.end)) }; };
  const facing = (a, b) => {
    const p = a.samples, q = b.samples, upTo = index.get(a);
    let d = Infinity, i = -1, j = -1; // closest pair p[i], q[j]; the first one in p, then in q, if several are equally close
    for (let k = 0; k < q.length; k++) {
      const { line } = q[k], after = upTo[line];
      if (after && p[after - 1].line === line) return null;
      for (const m of [after - 1, after]) {
        if (m < 0 || m >= p.length) continue;
        const e = Math.abs(p[m].line - line);
        if (e < d || (e === d && m < i)) { d = e; i = m; j = k; }
      }
    }
    const x = end(p, i), y = end(q, j);
    if (d > maxGap) {
      const by = shift(p[i], q[j]);
      if (by === null) return null;
      x.start += by; x.end += by;
    }
    return overlap(x, y) > 0.5 * Math.min(x.end - x.start, y.end - y.start) ? d : null;
  };
  for (const t of tracks.slice().sort((a, b) => b.samples.length - a.samples.length)) {
    let host = null, least = Infinity;
    for (const d of done) {
      if (d.phase !== t.phase) continue;
      const g = facing(d, t);
      if (g !== null && g < least) { least = g; host = d; }
    }
    if (host) { host.samples = [...host.samples, ...t.samples].sort((a, b) => a.line - b.line); add(host); } else done.push(t);
  }
  return done;
}

/** The network of wasm/src/network.rs; planes are arrays of channels here. */
export function network(img, w, h, { widths, planes, weights }) {
  let at = 0;
  const f = Math.fround, convolve = (a, w, h, c) => {
    const n = a.length, out = Array.from({ length: c }, () => new Float32Array(w * h));
    out.forEach((plane, o) => {
      const block = at + (o >> 3) * 8 * (1 + 9 * n), lane = o & 7;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let s = weights[block + lane], k = block + 8 + lane;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (let i = 0; i < n; i++, k += 8) {
          const X = x + dx, Y = y + dy;
          if (X >= 0 && X < w && Y >= 0 && Y < h) s = f(s + f(a[i][Y * w + X] * weights[k]));
        }
        plane[y * w + x] = Math.max(0, s);
      }
    });
    at += c * (1 + 9 * n);
    return out;
  };
  const halve = (a, w, h) => a.map((p) => Float32Array.from({ length: w * h / 4 }, (_, i) => {
    const x = 2 * (i % (w / 2)), y = 2 * Math.floor(i / (w / 2)), j = y * w + x;
    return Math.max(p[j], p[j + 1], p[j + w], p[j + w + 1]);
  }));
  const double = (a, w, h) => a.map((p) => Float32Array.from({ length: w * h }, (_, i) => p[Math.floor(i / w / 2) * (w / 2) + ((i % w) >> 1)]));
  let a = [img]; const kept = [];
  widths.forEach((c, i) => {
    if (i) { kept.push(a); a = halve(a, w, h); w /= 2; h /= 2; }
    a = convolve(convolve(a, w, h, c), w, h, c);
  });
  for (let i = widths.length - 2; i >= 0; i--) {
    w *= 2; h *= 2;
    a = convolve(convolve([...double(a, w, h), ...kept.pop()], w, h, widths[i]), w, h, widths[i]);
  }
  const out = new Float32Array(planes * w * h);
  for (let p = 0; p < planes; p++, at += 1 + a.length) for (let i = 0; i < w * h; i++) out[p * w * h + i] = a.reduce((s, plane, c) => f(s + f(plane[i] * weights[at + 1 + c])), weights[at]);
  return out;
}
