// Find a stack that lies between surroundings of other grey levels, such as a cover or the background.

const BLOCK = 40; // columns averaged into one profile
const SCALE = 2; // px, width of the smoothing with which interfaces are looked for
const NOISE = 6, FAINT = 0.1; // a step has to exceed this many times the noise, and this share of the strongest step
const SAME = 0.35; // layers of one phase differ by less than this share of the contrast to the layer between them
const END = 0.15; // the same for the outermost layers, which can be surroundings of a similar grey level
const UNEVEN = 0.25, ALIKE = 1.5; // variation along a layer, as a share of the contrast, and ratio of thicknesses that tell interrupted layers from surroundings
const AGREE = 0.7, LEAST = 0.4; // share of the blocks that have to show the same stack: of those that can be judged, and of all
const HALF = 4; // px on each side of a column that are averaged with it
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

/** The longest run of rows that can be used, as [first, last]; null if there is none. */
function longest(ok) {
  let best = null;
  for (let v = 0, a = 0; v <= ok.length; v++) if (!ok[v]) { if (v > a && (!best || v - a > best[1] - best[0] + 1)) best = [a, v - 1]; a = v + 1; }
  return best;
}

/**
 * Layers of a block of columns, and the longest run among them in which two grey levels alternate. `partial` blocks, of
 * which an excluded area hides a part, may lack the stack or some of its layers.
 */
function readBlock({ data, mask, frame: { w, h } }, from, to) {
  const p = new Float64Array(h), ok = new Uint8Array(h);
  for (let v = 0; v < h; v++) {
    let n = 0;
    for (let u = from; u < to; u++) if (mask[v * w + u]) { p[v] += data[v * w + u]; n++; }
    if (n >= 0.5 * (to - from)) { p[v] /= n; ok[v] = 1; }
  }
  const rows = longest(ok), partial = !rows || ok.subarray(ok.indexOf(1), ok.lastIndexOf(1)).includes(0);
  if (!rows || rows[1] - rows[0] < 20) return { partial };
  const [lo, hi] = rows;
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
  if (!best || tie) return { partial };
  return { partial, edges, level, thick: at.slice(1).map((b, i) => b - at[i]), ...best, above: best.first, below: level.length - best.first - best.size, u: (from + to - 1) / 2 };
}

/**
 * Two phases cannot describe a stack whose surroundings have a third grey level: the surroundings are then merged with the
 * layers beside them. Blocks of columns are searched for interfaces, and the stack is where two grey levels alternate. If
 * most blocks agree on it and other materials lie beside it, the labels follow from the interfaces. Surroundings next to
 * the stack get the label that its outermost layer does not have, so that this layer is measured up to its true interface.
 * Returns { prob, mask, layers, around } or null; `mask` holds the stack and the surroundings next to it, which `around`
 * marks, and `layers` counts the layers of the stack that are complete. The labels go on alternating outside the mask.
 */
export function surroundedStack(al, { brightIsA = true } = {}) {
  const { data, mask, frame: { w, h } } = al, count = Math.max(1, Math.floor(w / BLOCK));
  const blocks = Array.from({ length: count }, (_, b) => readBlock(al, Math.floor((b * w) / count), Math.floor(((b + 1) * w) / count)));
  // Blocks agree if they show the same number of layers in the stack and on both sides of it.
  const votes = new Map(), key = (b) => [b.above, b.size, b.below].join();
  for (const b of blocks) if (b.size) votes.set(key(b), [...(votes.get(key(b)) ?? []), b]);
  const same = [...votes.values()].sort((a, b) => b.length - a.length)[0];
  if (!same || same.length < LEAST * count || same.length < AGREE * blocks.filter((b) => !b.partial || same.includes(b)).length) return null;
  let { above, below, size } = same[0];
  const of = (list, k) => median(same.map((b) => b[list][k]));
  const levels = Array.from({ length: size }, (_, i) => of('level', above + i));
  // Surroundings that resemble one phase; at least three layers have to remain. In a series of four, chance can make one of
  // them differ, so other materials have to be there already.
  const odd = ([a, b, c]) => Math.abs(a - c) / Math.abs(b - c), first = odd(levels), last = odd(levels.slice(-3).reverse());
  const many = size >= 5, enough = many || (size === 4 && above + below > 0);
  const cutFirst = enough && first > END && (many || first >= last), cutLast = enough && last > END && (many || last > first);
  if (cutFirst) { levels.shift(); above++; size--; }
  if (cutLast) { levels.pop(); below++; size--; }
  if (!(above || below) || above > OUTSIDE || below > OUTSIDE) return null;
  // A faint or interrupted layer of the stack differs in its mean grey level too, but it is about as thick as the others.
  // If it is only faint, the stack goes on behind it.
  const contrast = Math.abs(levels[0] - levels[1]), end = above + size;
  const near = (k, like) => Math.abs(of('level', k) - of('level', like)) < 0.5 * contrast;
  for (let k = 1; k < same[0].level.length - 1; k++) {
    if (k >= above && k < end) continue;
    const place = Math.abs(k - above) % 2, sibling = above + (place || (above ? 0 : 2)); // a complete layer of the same phase
    const ratio = of('thick', k) / of('thick', sibling), grey = same.map((b) => b.level[k]).sort((a, b) => a - b);
    const faint = near(k, sibling) && near(k < above ? k - 1 : k + 1, above + 1 - place);
    if ((faint || grey.at(-1) - grey[0] > UNEVEN * contrast) && ratio < ALIKE && ratio > 1 / ALIKE) return null;
  }
  const bright = levels[0] > levels[1] ? 0 : 1; // place of the brighter phase: even or odd
  // Interfaces followed from column to column: those that bound the stack and the surroundings next to it, then those further outside.
  const trace = (k) => {
    const sign = Math.sign(median(same.map((b) => b.edges[k].step))), known = same.map((b) => [b.u, b.edges[k].at]);
    if (same.some((b) => Math.sign(b.edges[k].step) !== sign)) return null;
    const gap = Math.min(...same.map((b) => Math.min(b.edges[k].at - (b.edges[k - 1]?.at ?? -Infinity), (b.edges[k + 1]?.at ?? Infinity) - b.edges[k].at)));
    return follow(data, mask, w, h, known, sign, Math.max(2, Math.min(12, Math.floor(gap / 2))));
  };
  let from = Math.max(0, above - 2), to = Math.min(end + below - 2, end);
  const lines = Array.from({ length: to - from + 1 }, (_, i) => trace(from + i));
  if (lines.includes(null)) return null;
  for (let line; from > 0 && (line = trace(from - 1)); from--) lines.unshift(line);
  for (let line; to < end + below - 2 && (line = trace(to + 1)); to++) lines.push(line);
  const prob = new Float32Array(w * h), inside = new Uint8Array(w * h), around = new Uint8Array(w * h);
  const bounds = (k) => [lines[k - 1 - from], lines[k - from]]; // of layer k; undefined at the border
  const absent = missing(al, Array.from({ length: size + 2 }, (_, i) => above - 1 + i).filter((k) => k >= 0 && k < end + below)
    .map((k) => ({ k, level: of('level', k), stack: k >= above && k < end, bounds: bounds(k) })), SAME * contrast);
  for (let u = 0; u < w; u++) for (let v = 0, k = 0; v < h; v++) {
    while (k < lines.length && v >= lines[k][u]) k++;
    const layer = from + k, i = v * w + u; // number of the layer from the top
    if (!mask[i]) continue;
    // Where a layer is missing, its neighbours join.
    prob[i] = (((layer - above + (absent.get(layer)?.[u] ?? 0)) & 1) === bright) === brightIsA ? 1 : 0;
    if (layer < above - 1 || layer > end) continue;
    inside[i] = 1;
    around[i] = layer < above || layer >= end ? 1 : 0;
  }
  return { prob, mask: inside, around, layers: size - (above ? 0 : 1) - (below ? 0 : 1) };
}

/**
 * For every layer of the stack, the columns in which something else takes its place: there the grey level in the middle of
 * the layer is closer to that of a layer beside it. `list` holds the layers in order, with the surroundings next to the stack.
 * Surroundings count only if they differ from the layer by more than `least`.
 */
function missing({ data, mask, frame: { w, h } }, list, least) {
  const means = list.map(({ bounds: [top, bottom] }) => {
    const sum = new Float64Array(w), n = new Float64Array(w), mean = new Float64Array(w);
    for (let u = 0; u < w; u++) {
      const a = top ? top[u] : 0, b = bottom ? bottom[u] : h, c = Math.floor((b - a) / 4);
      for (let v = a + c; v < b - c; v++) if (mask[v * w + u]) { sum[u] += data[v * w + u]; n[u]++; }
    }
    for (let u = 0; u < w; u++) {
      let s = 0, m = 0;
      for (let x = Math.max(0, u - HALF); x <= Math.min(w - 1, u + HALF); x++) { s += sum[x]; m += n[x]; }
      mean[u] = m ? s / m : NaN;
    }
    return mean;
  });
  const absent = new Map(list.filter((l) => l.stack).map((l) => [l.k, new Uint8Array(w)]));
  for (let u = 0; u < w; u++) {
    const shift = list.map((l, i) => means[i][u] - l.level).filter((d) => !Number.isNaN(d));
    if (!shift.length) continue;
    const shade = median(shift); // most layers are present, so this is the uneven brightness of the image
    list.forEach((l, i) => {
      if (!l.stack || Number.isNaN(means[i][u])) return;
      const x = means[i][u] - shade, own = Math.abs(x - l.level);
      const other = (n) => !!n && (n.stack || Math.abs(n.level - l.level) > least) && Math.abs(x - n.level) < own;
      if (other(list[i - 1]) || other(list[i + 1])) absent.get(l.k)[u] = 1;
    });
  }
  return absent;
}

/** Rows of an interface in every column: the steepest place near the line through the known points [u, v]. */
function follow(data, mask, w, h, points, sign, reach) {
  const rows = new Int32Array(w);
  for (let u = 0, k = 0; u < w; u++) {
    while (k < points.length - 2 && u > points[k + 1][0]) k++;
    const [a, b] = [points[k], points[k + 1] ?? points[k]], f = b === a ? 0 : Math.min(1.5, Math.max(-0.5, (u - a[0]) / (b[0] - a[0])));
    const mid = Math.round(a[1] + f * (b[1] - a[1]));
    let best = 0;
    rows[u] = mid;
    for (let v = Math.max(3, mid - reach); v <= Math.min(h - 3, mid + reach); v++) {
      let d = 0;
      for (let x = Math.max(0, u - HALF); x <= Math.min(w - 1, u + HALF); x++) for (let q = 0; q < 3; q++) {
        const i = (v + q) * w + x, j = (v - 1 - q) * w + x;
        if (mask[i] && mask[j]) d += data[i] - data[j];
      }
      d *= sign * (1 - Math.abs(v - mid) / (4 * reach)); // of similar steps the nearer one counts
      if (d > best) { best = d; rows[u] = v; }
    }
  }
  return rows;
}
