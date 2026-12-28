// Find a stack that lies between surroundings of other grey levels, such as a cover or the background.

const BLOCK = 40; // columns averaged into one profile
const SCALE = 2; // px, width of the smoothing with which interfaces are looked for
const NOISE = 6, FAINT = 0.1; // a step has to exceed this many times the noise, and this share of the strongest step
const SAME = 0.35; // layers of one phase differ by less than this share of the contrast to the layer between them
const END = 0.15; // the same for the outermost layers, which can be surroundings of a similar grey level
const UNEVEN = 0.25, ALIKE = 1.5; // variation along a layer, as a share of the contrast, and ratio of thicknesses that tell interrupted layers from surroundings
const AGREE = 0.7; // share of the blocks that have to show the same stack
const OUTSIDE = 3; // most layers of other materials on each side; with more of them the image is something else

const median = (a) => { const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Interfaces of a profile between the rows lo and hi: { at, step } where at is the first row behind the interface. */
function interfaces(p, lo, hi) {
  const reach = 3 * SCALE, d = new Float64Array(p.length);
  for (let v = lo + reach; v <= hi + 1 - reach; v++) {
    let s = 0, n = 0;
    for (let k = 0; k < reach; k++) { const q = Math.exp(-((k + 0.5) ** 2) / (2 * SCALE * SCALE)); s += q * (p[v + k] - p[v - 1 - k]); n += q; }
    d[v] = s / n;
  }
  const size = Array.from(d.subarray(lo + reach, hi + 2 - reach), Math.abs), top = size.reduce((a, b) => Math.max(a, b), 0);
  const least = Math.max((NOISE * median(size)) / 0.6745, FAINT * top), found = [];
  for (let v = lo + reach; v <= hi + 1 - reach; v++) {
    const x = Math.abs(d[v]);
    if (!(x > least && x > Math.abs(d[v - 1]) && x >= Math.abs(d[v + 1]))) continue;
    // Noise can split a blurred interface in two.
    const last = found.at(-1), split = last && v - last.at <= reach && last.step * d[v] > 0;
    if (split && Math.abs(last.step) >= x) continue;
    if (split) found.pop();
    found.push({ at: v, step: d[v] });
  }
  return found;
}

/** Layers of a block of columns, and the longest run among them in which two grey levels alternate. */
function readBlock({ data, mask, frame: { w, h } }, from, to) {
  const p = new Float64Array(h), ok = new Uint8Array(h);
  for (let v = 0; v < h; v++) {
    let n = 0;
    for (let u = from; u < to; u++) if (mask[v * w + u]) { p[v] += data[v * w + u]; n++; }
    if (n >= 0.5 * (to - from)) { p[v] /= n; ok[v] = 1; }
  }
  const lo = ok.indexOf(1), hi = ok.lastIndexOf(1);
  if (lo < 0 || hi - lo < 20 || ok.subarray(lo, hi).includes(0)) return null;
  const edges = interfaces(p, lo, hi), at = [lo, ...edges.map((e) => e.at), hi + 1];
  const level = at.slice(1).map((b, i) => { const a = at[i], c = Math.floor((b - a) * 0.25); return median(p.subarray(a + c, b - c)); });
  const alike = (i) => Math.abs(level[i] - level[i + 2]) < SAME * Math.min(Math.abs(level[i] - level[i + 1]), Math.abs(level[i + 1] - level[i + 2]));
  let best = null, tie = false;
  for (let i = 0; i + 2 < level.length; i++) {
    let j = i;
    while (j + 2 < level.length && alike(j)) j++;
    if (j === i) continue;
    const size = j + 2 - i;
    if (!best || size > best.size) { best = { first: i, size }; tie = false; } else if (size === best.size) tie = true;
    i = j;
  }
  if (!best || tie) return null;
  return { edges, level, thick: at.slice(1).map((b, i) => b - at[i]), ...best, above: best.first, below: level.length - best.first - best.size, u: (from + to - 1) / 2 };
}

/**
 * Two phases cannot describe a stack whose surroundings have a third grey level: the surroundings are then merged with the
 * layers beside them. Blocks of columns are searched for interfaces, and the stack is where two grey levels alternate. If
 * most blocks agree on it and other materials lie beside it, the labels follow from the interfaces. Surroundings next to
 * the stack get the label that its outermost layer does not have, so that this layer is measured up to its true interface;
 * whatever is further outside is masked. Returns { prob, mask, layers, around } or null; `around` marks the surroundings
 * and `layers` counts the layers of the stack that are complete.
 */
export function surroundedStack(al, { brightIsA = true } = {}) {
  const { data, mask, frame: { w, h } } = al, count = Math.max(1, Math.floor(w / BLOCK));
  const blocks = Array.from({ length: count }, (_, b) => readBlock(al, Math.floor((b * w) / count), Math.floor(((b + 1) * w) / count)));
  // Blocks agree if they show the same number of layers in the stack and on both sides of it.
  const votes = new Map(), key = (b) => [b.above, b.size, b.below].join();
  for (const b of blocks) if (b) votes.set(key(b), [...(votes.get(key(b)) ?? []), b]);
  const same = [...votes.values()].sort((a, b) => b.length - a.length)[0];
  if (!same || same.length < AGREE * count) return null;
  let { above, below, size } = same[0];
  const levels = Array.from({ length: size }, (_, i) => median(same.map((b) => b.level[above + i])));
  const differs = (a, b, c) => Math.abs(a - c) > END * Math.abs(b - c);
  if (size >= 5 && differs(...levels.slice(0, 3))) { levels.shift(); above++; size--; }
  if (size >= 4 && differs(...levels.slice(-3).reverse())) { levels.pop(); below++; size--; }
  if (!(above || below) || above > OUTSIDE || below > OUTSIDE) return null;
  // A faint or interrupted layer of the stack differs in its mean grey level too, but it is about as thick as the others.
  const contrast = Math.abs(levels[0] - levels[1]), of = (list, k) => median(same.map((b) => b[list][k]));
  for (let k = 1; k < same[0].level.length - 1; k++) {
    if (k >= above && k < above + size) continue;
    const place = Math.abs(k - above) % 2, sibling = above + (place || (above ? 0 : 2)); // a complete layer of the same phase
    const ratio = of('thick', k) / of('thick', sibling), grey = same.map((b) => b.level[k]).sort((a, b) => a - b);
    const similar = Math.abs(of('level', k) - of('level', sibling)) < 0.5 * contrast || grey.at(-1) - grey[0] > UNEVEN * contrast;
    if (similar && ratio < ALIKE && ratio > 1 / ALIKE) return null;
  }
  const bright = levels[0] > levels[1] ? 0 : 1; // place of the brighter phase: even or odd
  // Interfaces that bound the stack or its surroundings, followed from column to column.
  const from = Math.max(0, above - 2), to = Math.min(above + size + below - 2, above + size), lines = [];
  for (let k = from; k <= to; k++) {
    const sign = Math.sign(median(same.map((b) => b.edges[k].step))), near = same.map((b) => [b.u, b.edges[k].at]);
    if (same.some((b) => Math.sign(b.edges[k].step) !== sign)) return null;
    const gap = Math.min(...same.map((b) => Math.min(b.edges[k].at - (b.edges[k - 1]?.at ?? -Infinity), (b.edges[k + 1]?.at ?? Infinity) - b.edges[k].at)));
    lines.push(follow(data, mask, w, h, near, sign, Math.max(2, Math.min(12, Math.floor(gap / 2)))));
  }
  const prob = new Float32Array(w * h), inside = new Uint8Array(w * h), around = new Uint8Array(w * h);
  for (let u = 0; u < w; u++) for (let v = 0, k = 0; v < h; v++) {
    while (k < lines.length && v >= lines[k][u]) k++;
    const layer = from + k, i = v * w + u; // number of the layer from the top
    if (!mask[i] || layer < above - 1 || layer > above + size) continue;
    inside[i] = 1;
    around[i] = layer < above || layer >= above + size ? 1 : 0;
    prob[i] = (((layer - above) & 1) === bright) === brightIsA ? 1 : 0;
  }
  return { prob, mask: inside, around, layers: size - (above ? 0 : 1) - (below ? 0 : 1) };
}

/** Rows of an interface in every column: the steepest place near the line through the known points [u, v]. */
function follow(data, mask, w, h, points, sign, reach) {
  const rows = new Int32Array(w), half = 4;
  for (let u = 0, k = 0; u < w; u++) {
    while (k < points.length - 2 && u > points[k + 1][0]) k++;
    const [a, b] = [points[k], points[k + 1] ?? points[k]], f = b === a ? 0 : Math.min(1.5, Math.max(-0.5, (u - a[0]) / (b[0] - a[0])));
    const mid = Math.round(a[1] + f * (b[1] - a[1]));
    let best = 0;
    rows[u] = mid;
    for (let v = Math.max(3, mid - reach); v <= Math.min(h - 3, mid + reach); v++) {
      let d = 0;
      for (let x = Math.max(0, u - half); x <= Math.min(w - 1, u + half); x++) for (let q = 0; q < 3; q++) {
        const i = (v + q) * w + x, j = (v - 1 - q) * w + x;
        if (mask[i] && mask[j]) d += data[i] - data[j];
      }
      d *= sign * (1 - Math.abs(v - mid) / (4 * reach)); // of similar steps the nearer one counts
      if (d > best) { best = d; rows[u] = v; }
    }
  }
  return rows;
}
