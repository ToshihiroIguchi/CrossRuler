// Small binary random forest for pixel classification.

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {Float32Array[]} X feature planes, each indexed by sample id
 * @param {Uint8Array} y 1 for phase A, 0 for phase B
 */
export function trainForest(X, y, { trees = 24, maxDepth = 9, minLeaf = 3, tries = 14, seed = 7 } = {}) {
  const rand = rng(seed), n = y.length, nf = X.length;
  const byClass = [[], []];
  for (let i = 0; i < n; i++) byClass[y[i]].push(i);
  if (!byClass[0].length || !byClass[1].length) throw new Error('Both classes need samples');
  const per = Math.min(1500, Math.max(byClass[0].length, byClass[1].length));
  const forest = [];
  for (let t = 0; t < trees; t++) {
    const idx = [];
    for (const c of byClass) for (let k = 0; k < per; k++) idx.push(c[(rand() * c.length) | 0]);
    const feat = [], thr = [], left = [], right = [], val = [];
    const grow = (ids, depth) => {
      const node = feat.length;
      let pos = 0;
      for (const i of ids) pos += y[i];
      feat.push(-1); thr.push(0); left.push(0); right.push(0); val.push(pos / ids.length);
      if (depth >= maxDepth || pos === 0 || pos === ids.length || ids.length < 2 * minLeaf) return node;
      let best = Infinity, bf = -1, bt = 0;
      for (let k = 0; k < tries; k++) {
        const f = (rand() * nf) | 0, F = X[f];
        // The midpoint of one sample per class gives margins that sit between the classes.
        const v = (F[ids[(rand() * ids.length) | 0]] + F[ids[(rand() * ids.length) | 0]]) / 2;
        let nl = 0, pl = 0;
        for (const i of ids) if (F[i] < v) { nl++; pl += y[i]; }
        const nr = ids.length - nl, pr = pos - pl;
        if (nl < minLeaf || nr < minLeaf) continue;
        const g = (pl * (nl - pl)) / nl + (pr * (nr - pr)) / nr;
        if (g < best) { best = g; bf = f; bt = v; }
      }
      if (bf < 0) return node;
      const L = [], R = [];
      for (const i of ids) (X[bf][i] < bt ? L : R).push(i);
      feat[node] = bf; thr[node] = bt;
      left[node] = grow(L, depth + 1);
      right[node] = grow(R, depth + 1);
      return node;
    };
    grow(idx, 0);
    forest.push({
      feat: Int16Array.from(feat), thr: Float32Array.from(thr),
      left: Int32Array.from(left), right: Int32Array.from(right), val: Float32Array.from(val),
    });
  }
  return forest;
}

/** Probability of phase A for every pixel of the feature planes. */
export function predictForest(forest, X, n, mask = null, onProgress = null) {
  const out = new Float32Array(n);
  forest.forEach((t, k) => {
    const { feat, thr, left, right, val } = t;
    for (let i = 0; i < n; i++) {
      if (mask && !mask[i]) continue;
      let q = 0;
      while (feat[q] >= 0) q = X[feat[q]][i] < thr[q] ? left[q] : right[q];
      out[i] += val[q];
    }
    if (onProgress) onProgress((k + 1) / forest.length);
  });
  for (let i = 0; i < n; i++) out[i] /= forest.length;
  return out;
}

/**
 * Forest for any number of classes. Every class is drawn equally often, however many samples it has.
 * @param {Float32Array[]} X feature planes, each indexed by sample id
 * @param {Uint8Array} y number of the class, from 0 to count - 1; every class needs a sample
 * @returns trees whose leaves point into `val`, the shares of all classes one leaf after the other
 */
export function trainClasses(X, y, count, { trees = 24, maxDepth = 9, minLeaf = 3, tries = 8, perClass = 600, seed = 7 } = {}) {
  const rand = rng(seed), byClass = Array.from({ length: count }, () => []);
  y.forEach((c, i) => byClass[c].push(i));
  if (byClass.some((c) => !c.length)) throw new Error('Every class needs samples');
  const share = (ids) => { const n = new Float64Array(count); for (const i of ids) n[y[i]]++; return n; };
  const purity = (n, total) => n.reduce((s, k) => s + k * k, 0) / total; // larger is better
  return Array.from({ length: trees }, () => {
    const feat = [], thr = [], left = [], right = [], val = [];
    const grow = (ids, depth) => {
      const node = feat.length, all = share(ids);
      feat.push(-1); thr.push(0); left.push(0); right.push(0);
      const leaf = () => { left[node] = val.length; val.push(...all.map((k) => k / ids.length)); return node; };
      if (depth >= maxDepth || ids.length < 2 * minLeaf || all.some((k) => k === ids.length)) return leaf();
      let best = purity(all, ids.length) + 1e-9, bf = -1, bt = 0;
      for (let k = 0; k < tries; k++) {
        const F = X[(rand() * X.length) | 0], v = (F[ids[(rand() * ids.length) | 0]] + F[ids[(rand() * ids.length) | 0]]) / 2;
        const low = new Float64Array(count); let n = 0;
        for (const i of ids) if (F[i] < v) { low[y[i]]++; n++; }
        if (n < minLeaf || ids.length - n < minLeaf) continue;
        const g = purity(low, n) + purity(all.map((a, c) => a - low[c]), ids.length - n);
        if (g > best) { best = g; bf = X.indexOf(F); bt = v; }
      }
      if (bf < 0) return leaf();
      const L = [], R = [];
      for (const i of ids) (X[bf][i] < bt ? L : R).push(i);
      feat[node] = bf; thr[node] = bt;
      left[node] = grow(L, depth + 1); right[node] = grow(R, depth + 1);
      return node;
    };
    grow(byClass.flatMap((c) => Array.from({ length: perClass }, () => c[(rand() * c.length) | 0])), 0);
    return { feat: Int16Array.from(feat), thr: Float32Array.from(thr), left: Int32Array.from(left), right: Int32Array.from(right), val: Float32Array.from(val) };
  });
}

/** Probability of every class for all n pixels, as one plane per class. */
export function predictClasses(forest, X, n, count) {
  const out = Array.from({ length: count }, () => new Float32Array(n));
  for (const { feat, thr, left, right, val } of forest) for (let i = 0; i < n; i++) {
    let q = 0;
    while (feat[q] >= 0) q = X[feat[q]][i] < thr[q] ? left[q] : right[q];
    for (let c = 0, at = left[q]; c < count; c++) out[c][i] += val[at + c] / forest.length;
  }
  return out;
}
