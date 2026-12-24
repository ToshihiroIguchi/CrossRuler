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
