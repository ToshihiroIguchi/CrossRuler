// Label every pixel of an aligned region as layer phase 1 or 0 by solving one model for the whole region.
import { makeBlur } from './image.js';
import { runField } from './kernels.js';
import { job } from './steps.js';

/**
 * Two phases described by their grey-value distributions, not by a threshold: grains or pores inside a phase are part
 * of its distribution. Distributions and labels are estimated in turn from several starting points; the most probable wins.
 */
export function* layerFieldSteps(raw, flat, mask, w, h, { sigma = Math.max(w, h) / 2, shading = true, across = 1, along = 3, cost = 1, columns = 300, starts = [['flat', 4], ['flat', 16], ['raw', 12], ['raw', 36]] } = {}) {
  const n = w * h, k = Math.max(1, Math.round(w / columns)), gw = Math.ceil(w / k);
  const { norm, shape } = makeBlur(mask, w, h, sigma), shared = { raw, mask, norm };
  const how = { w, h, k, gw, shading, across, along, cost, shape };
  // A few rounds from every starting point, then the most probable one is carried through. The period used for flattening
  // may be wrong, for example that of grains, so the unflattened image provides starting points as well.
  const first = starts.map(([src, s]) => {
    const b = makeBlur(mask, w, h, s, 0.8)(src === 'flat' ? flat : raw), order = [];
    for (let i = 0; i < n; i += Math.max(1, n >> 14)) if (mask[i]) order.push(b[i]);
    // Two-means split of the smoothed image.
    const sorted = Float32Array.from(order).sort(); // much faster than sorting a plain array
    let t = sorted[sorted.length >> 1];
    for (let r = 0; r < 20; r++) { let a = 0, na = 0, c = 0, nc = 0; for (const x of sorted) if (x < t) { a += x; na++; } else { c += x; nc++; } if (!na || !nc) break; t = (a / na + c / nc) / 2; }
    const label = new Uint8Array(n);
    for (let i = 0; i < n; i++) label[i] = b[i] >= t ? 1 : 0;
    return { label, msg: null };
  });
  // Starting points that agree lead to the same solution.
  const alike = (a, b) => { let d = 0, c = 0; for (let i = 0; i < n; i += 7) { c++; if (a.label[i] !== b.label[i]) d++; } return d < 0.03 * c; };
  const different = first.filter((a, i) => !first.slice(0, i).some((b) => alike(a, b)));
  const runs = different.map((start) => job('field', runField, shared, { ...how, start, rounds: 3 })), found = [];
  yield runs;
  for (const run of runs) { const f = yield run; if (f) found.push(f); }
  if (!found.length) return null;
  // One correlation length for all, otherwise their prices could not be compared.
  const len = Math.max(...found.map((f) => f.len)), score = (f) => f.gain - (f.price * len) / f.len;
  const best = runField(shared, { ...how, start: found.sort((a, b) => score(b) - score(a))[0], rounds: 9 });
  if (!best) return null;
  const { label, margin, info } = best;
  return { label, margin, info, len: best.len, cost, k, gw };
}
