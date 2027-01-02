// Layer direction, checked against the layers that are actually found.
import { alignRegion, estimateAngle, normalizeAngle } from './image.js';
import { MAX_PIXELS, judge, solve } from './analyze.js';
import { hiddenStack } from './hidden.js';
import { detectScaleBars } from './scale.js';
import { job, runSteps } from './steps.js';
import { findFrame, plainImage } from './voids.js';

const AREA = 40000, SPAN = 12, FOUND = 0.2, SURE = 0.75, MIN_SHARE = 0.1, SETTINGS = { lines: 80, blurCorrection: false };
const FAR = 3, NEAR = 0.75; // degrees between the estimate from the grey values and the direction of the labelled layers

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

/** Stripes that continue along the direction deg. */
export function stripesJob({ gray, w, h }, { roi, deg, scale }) {
  const al = alignRegion(gray, w, h, roi, deg, scale);
  return { deg, al, stack: hiddenStack(al.data, al.mask, al.frame.w, al.frame.h, [], { tilts: [0] }) };
}

export const tileJob = ({ gray, w, h }, tile) => estimateAngle(gray, w, h, tile);

/** Jobs that estimate the direction in each tile of the region. */
function tileJobs(image, roi) {
  const nx = Math.min(3, Math.floor(roi.w / 100)), ny = Math.min(3, Math.floor(roi.h / 100));
  const tw = Math.floor(roi.w / nx), th = Math.floor(roi.h / ny);
  return Array.from({ length: nx * ny }, (_, k) => job('tile', tileJob, image, { x: roi.x + (k % nx) * tw, y: roi.y + Math.floor(k / nx) * th, w: tw, h: th }));
}

/**
 * Direction of a stack that covers only part of the region. Its thick surroundings can outweigh it, so tiles of the region
 * are asked for their direction as well, and the one along which most stripes continue is taken. Null keeps `angle`.
 * A stack runs roughly along its surroundings: if layers were followed well (`sure`), stripes in a very different
 * direction are scratches or scan lines.
 */
function* stackDirectionSteps(image, roi, tiles, angle, sure) {
  const scale = Math.max(1, Math.sqrt((roi.w * roi.h) / MAX_PIXELS));
  const stripes = (deg) => job('stripes', stripesJob, image, { roi, deg, scale });
  const other = [];
  for (const tile of tiles) {
    const a = yield tile;
    if (sure && Math.abs(normalizeAngle(a - angle)) > SPAN) continue;
    if ([angle, ...other].every((b) => Math.abs(normalizeAngle(a - b)) >= 0.75)) other.push(a);
  }
  if (!other.length) return null;
  const share = (s) => s.stack?.share ?? 0, jobs = [angle, ...other].map(stripes);
  yield jobs;
  const now = yield jobs[0];
  let top = yield jobs[1];
  for (const next of jobs.slice(2)) { const s = yield next; if (share(s) > share(top)) top = s; }
  if (share(top) < Math.max(MIN_SHARE, 1.3 * share(now))) return null;
  const view = { w: top.al.frame.w, h: top.al.frame.h, x: top.al.data, mask: top.stack.mask };
  return top.deg + best(view, best(view, 0, 1.5, 0.25), 0.2, 0.05);
}

/**
 * Printed text, rows of pores or cracks can pull the estimate from the grey values off by a few degrees. The labelled
 * layers show the tilt that is left. A correction is kept only if the layers can then be followed about as well or
 * better, and cover at least the share FOUND of the region; small differences are left to the finer grey-value estimate.
 */
export function* findDirectionSteps(gray, w, h, roi) {
  const found = yield* directionSteps(gray, w, h, roi);
  if (found.sure || found.moved <= FAR) return found.angle;
  // Rows of voids can look like layers of another direction. Labels that are not sure but far from the grey values are
  // suspicious: the direction without voids is taken instead if both agree on it.
  const plain = plainImage(gray, w, h, roi, findFrame(gray, w, h, detectScaleBars(gray, w, h)));
  if (plain === gray) return found.angle;
  const next = yield* directionSteps(plain, w, h, roi);
  return next.moved < NEAR ? next.angle : found.angle;
}

function* directionSteps(gray, w, h, roi) {
  const image = { gray, w, h }, tiles = tileJobs(image, roi);
  yield tiles; // they need nothing from below, so other workers can start them at once
  const scale = Math.max(1, Math.sqrt((roi.w * roi.h) / AREA)), first = estimateAngle(gray, w, h, roi);
  const at = (angle) => {
    const al = alignRegion(gray, w, h, roi, angle, scale), { seg, share, result } = solve(al, { whole: true, field: { along: 1, columns: 150 } }, SETTINGS, null, [1, 0.35]); // no direction is preferred yet
    const view = { w: al.frame.w, h: al.frame.h, x: seg.prob, mask: seg.mask };
    // Thick layers cut off by the border are missing from the share, so a small share does not mean that few were followed.
    return { angle, share, sure: share > FOUND && judge(result.layers, seg).coverage > SURE, turn: best(view, best(view, 0, SPAN, 0.5), 0.4, 0.1) };
  };
  let now = at(first);
  for (let k = 0; k < 4 && Math.abs(now.turn) >= 0.75; k++) {
    const next = at(now.angle + now.turn);
    if (next.share < Math.max(FOUND, 0.8 * now.share)) break;
    now = next;
  }
  const angle = Math.abs(now.angle - first) < 0.75 ? first : now.angle;
  const final = (yield* stackDirectionSteps(image, roi, tiles, angle, now.sure)) ?? angle;
  return { angle: normalizeAngle(Math.round(final * 100) / 100), sure: now.sure, moved: Math.abs(normalizeAngle(final - first)) };
}

export const findDirection = (...args) => runSteps(findDirectionSteps(...args));
