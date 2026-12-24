// Layer direction, checked against the layers that are actually found.
import { alignRegion, estimateAngle, normalizeAngle } from './image.js';
import { solve } from './analyze.js';

const AREA = 40000, SPAN = 12, FOUND = 0.2, SETTINGS = { lines: 80, blurCorrection: false };

/** Share of the label variance that remains when the region is averaged along lines tilted by deg: 1 for perfect layers. */
function layering({ w, h, x, mask }, deg) {
  const t = Math.tan((deg * Math.PI) / 180), top = Math.ceil(Math.abs(t) * w) + 1, m = h + 2 * top;
  const sum = new Float64Array(m), num = new Float64Array(m);
  let all = 0, n = 0, sq = 0;
  for (let v = 0, i = 0; v < h; v++) for (let u = 0; u < w; u++, i++) {
    if (!mask[i]) continue;
    const p = v - (u - w / 2) * t + top, k = Math.floor(p), f = p - k;
    sum[k] += x[i] * (1 - f); num[k] += 1 - f; sum[k + 1] += x[i] * f; num[k + 1] += f;
    all += x[i]; sq += x[i] ** 2; n++;
  }
  const mean = all / n;
  let e = 0;
  for (let k = 0; k < m; k++) if (num[k]) e += (sum[k] / num[k] - mean) ** 2 * num[k];
  return e / (sq - n * mean * mean + 1e-9);
}

function best(view, centre, span, step) {
  let turn = centre, score = -1;
  for (let d = -span; d <= span + 1e-9; d += step) {
    const s = layering(view, centre + d);
    if (s > score) { score = s; turn = centre + d; }
  }
  return turn;
}

/**
 * Printed text, rows of pores or cracks can pull the estimate from the grey values off by a few degrees. The labelled
 * layers show the tilt that is left. A correction is kept only if the layers can then be followed about as well or
 * better, and cover at least the share FOUND of the region; small differences are left to the finer grey-value estimate.
 */
export function findDirection(gray, w, h, roi) {
  const scale = Math.max(1, Math.sqrt((roi.w * roi.h) / AREA)), first = estimateAngle(gray, w, h, roi);
  const at = (angle) => {
    const al = alignRegion(gray, w, h, roi, angle, scale), { seg, share } = solve(al, { field: { along: 1, columns: 150 } }, SETTINGS, null, [1, 0.35]); // no direction is preferred yet
    const view = { w: al.frame.w, h: al.frame.h, x: seg.prob, mask: seg.mask };
    return { angle, share, turn: best(view, best(view, 0, SPAN, 0.5), 0.4, 0.1) };
  };
  let now = at(first);
  for (let k = 0; k < 4 && Math.abs(now.turn) >= 0.75; k++) {
    const next = at(now.angle + now.turn);
    if (next.share < Math.max(FOUND, 0.8 * now.share)) break;
    now = next;
  }
  return Math.abs(now.angle - first) < 0.75 ? first : normalizeAngle(Math.round(now.angle * 100) / 100);
}
