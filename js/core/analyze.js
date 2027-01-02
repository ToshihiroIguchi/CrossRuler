import { alignRegion } from './image.js';
import { LABEL, segmentSteps } from './segment.js';
import { measure, numberLayers } from './measure.js';
import { findGaps } from './gaps.js';
import { job, runSteps } from './steps.js';
import { acrossStack, haloLayers, hiddenStack, openLayers } from './hidden.js';
import { surroundedStack } from './surround.js';
import { readDrawn } from './drawn.js';
import { followSteps } from './follow.js';
import { detectScaleBars } from './scale.js';
import { fillVoids, findFrame, findVoids } from './voids.js';
import { evenOut, findPairs, joinLabels, suspectDouble } from './double.js';

export const MAX_PIXELS = 2.5e6;

export function clampRoi(roi, w, h) {
  const x = Math.max(0, Math.min(w - 2, Math.round(roi.x))), y = Math.max(0, Math.min(h - 2, Math.round(roi.y)));
  return { x, y, w: Math.max(2, Math.min(w - x, Math.round(roi.w))), h: Math.max(2, Math.min(h - y, Math.round(roi.h))) };
}

/**
 * How far the result can be trusted. 'poor': most layers cannot be followed through the region; 'check': `reasons` says
 * why the result may be wrong; 'ok' otherwise. Reasons: 'phases', the phases differ so little that the labels are uncertain,
 * or the model failed and a threshold was used; 'gaps', layers are followed through part of the region only; 'stripes', a
 * stack of thinner layers was missed, across which the layers in `striped` were laid; 'double', layers of one phase look
 * like two each, see suspectDouble.
 * 'network', the layers were followed by a network, because brightness alone did not tell the phases apart.
 * coverage is the mean share of lines per layer, among the lines that cross the layer inside the region.
 */
export function judge(layers, { field, simple }, stack = null, striped = [], double = null, followed = false) {
  const coverage = layers.length ? layers.reduce((t, l) => t + l.seen, 0) / layers.length : 0;
  const weak = simple || (!!field && (field.cost < 1 || field.margin < 0.4));
  const reasons = [weak && 'phases', coverage >= 0.6 && coverage < 0.75 && 'gaps', stack && 'stripes', double && 'double', followed && 'network'].filter(Boolean);
  return { level: coverage < 0.6 ? 'poor' : reasons.length ? 'check' : 'ok', coverage, reasons, striped, double };
}

const POOR = 0.6, FOLLOWED = 0.8; // coverage below which the network is asked, and that it has to reach
const FEW = 0.003; // share of the region below which voids are too few to hide layers
const WELL = 0.95; // coverage that filling the voids can hardly raise
const FINE = 12; // px, thickness of layers below which the network needs an enlarged image
const BETTER = 0.03, MUCH_BETTER = 0.15; // gain in coverage for which voids are filled, and for which the network is used
const DOUBTFUL_BLUR = 3; // px, the most that is assumed for interruptions if the blur of the image could not be determined
const COVERS = 5, MANY = 8; // more regular layers than COVERS are given up only for MANY times as many fine ones
const SURE = 0.5; // share of the lines on which each layer between surroundings has to be found
const GOOD = 0.6, ENOUGH = 0.5; // shares of the region above which no other candidate, or no costly one, is tried

/** Share of the measurable part of the region that lies inside layers followed along the stack. */
const explained = (layers, mask, width) => (layers.reduce((t, l) => t + l.coverage * l.stats.mean, 0) * width) / Math.max(1, mask.reduce((t, m) => t + m, 0));

/** Label and measure an aligned region with one variant of the model. */
function* attemptSteps(al, { options, settings, onProgress }, field) {
  const seg = yield* segmentSteps(al, { ...options, field: { ...options.field, ...field } }, onProgress);
  if (onProgress) onProgress(0.85, 'Measuring layers');
  const result = measure({ prob: seg.prob, mask: seg.mask, data: al.data, frame: al.frame }, settings);
  // Only lines that meet the mask are measured, so a narrow stack takes up only their part of the width.
  const width = (result.lines.length * al.frame.w) / Math.min(settings.lines ?? 200, al.frame.w);
  return { seg, result, share: explained(result.layers, seg.mask, width), field };
}

/** The same as a job; with `mask` only that part of the region is used. */
export const attemptJob = (al, { how, field, mask }) => runSteps(attemptSteps(mask ? { ...al, mask } : al, how, field));

/** Number of layers that are followed well and are about equally thick, as in a stack; fragments of rough surroundings are not. */
export function regularCount(layers) {
  const good = layers.filter((l) => l.seen >= GOOD).map((l) => l.stats.median).sort((a, b) => a - b), mid = good[good.length >> 1];
  return good.filter((x) => x <= 2 * mid && x >= mid / 2).length;
}

/**
 * Thick surroundings differ more from a stack than its fine layers differ from each other, so the whole stack can be
 * labelled as one layer. Where stripes show that this happened, only the stack is solved again. The new result has to be
 * sound, to leave few stripes and to hold at least three times as many layers as are given up with the surroundings.
 * More than COVERS regular layers around it can be a stack of their own, which is kept unless the fine layers are far
 * more numerous; the stripes are then only reported.
 */
function* solveStackSteps({ result }, stack, al, other) {
  const { w, h } = al.frame;
  const across = acrossStack(result.layers, stack, w);
  const lost = result.layers.filter((l) => !across.includes(l.id)), regular = regularCount(lost);
  const least = Math.max(3, 3 * lost.length, regular > COVERS ? MANY * regular : 0);
  // Uneven brightness inside a stack can hide its layers as well, so a threshold on the flattened image comes first.
  let best = null, top = 0;
  const tries = other([{ cost: 1, simple: true }, { cost: 1, patchy: false }, { cost: 0.35, patchy: true }], stack.mask);
  yield tries;
  for (const next of tries) {
    const got = yield next, { layers } = got.result, { coverage } = judge(layers, got.seg);
    if (layers.length < least || coverage < GOOD || got.share < ENOUGH || coverage * got.share <= top) continue;
    if ((hiddenStack(al.data, got.seg.mask, w, h, layers)?.share ?? 0) > 0.25) continue;
    best = { ...got, inside: true }; top = coverage * got.share;
    if (top > 0.7) break;
  }
  return best;
}

/** Whether a candidate can replace the result of the model: it has to gain the missed layers without losing much of what the model explained. */
export const replaces = (candidate, best) => candidate.share > Math.max(ENOUGH, 0.8 * best.share) && candidate.result.layers.length >= best.result.layers.length + 3;

/**
 * Label and measure an aligned region. Printed text, a torn edge or another odd spot can take the place of a phase and
 * hide faint or thin layers. Such labels explain little of the region; a plain threshold is then
 * tried, and after it the model with local shading removed and with interfaces made cheaper step by step.
 * `options.whole` keeps to the whole region, so that shares can be compared between angles.
 */
export function* solveSteps(al, options, settings, onProgress = null, costs = [1, 0.6, 0.35]) {
  const how = { options, settings, onProgress };
  // Other candidates are jobs. They are announced early, because one that fails takes as long as one that succeeds.
  const other = (fields, mask = null) => fields.filter((f) => !(f.patchy && options.flatten === false))
    .map((field) => job('attempt', attemptJob, al, { how: { options, settings }, field, mask }));
  const [threshold] = other([{ cost: costs[0], simple: true }]);
  if (!options.forest && !al.labels?.some((l) => l === LABEL.A || l === LABEL.B)) yield [threshold];
  let best = yield* attemptSteps(al, how, { cost: costs[0], patchy: false });
  if (best.seg.trained || best.seg.forest) return best;
  const missed = ({ seg, result }) => hiddenStack(al.data, seg.mask, al.frame.w, al.frame.h, result.layers);
  const stack = options.whole ? null : missed(best);
  if (!stack && best.share > GOOD) return best;
  // Where brightness varies from patch to patch, a threshold on the flattened image can be the better description.
  // Pores and grains break its layers up, so it is trusted only if they cover most of the region.
  const coverage = ({ seg, result }) => judge(result.layers, seg).coverage;
  let simple = null, halos = false;
  if (stack) {
    // The layers may continue beyond the stack, so both are compared unless the stack is small; the rest then only costs time.
    if (stack.fill > 0.3) simple = yield threshold;
    const sound = simple && replaces(simple, best) && !missed(simple);
    const whole = sound ? coverage(simple) : 0;
    // Layers beyond the stack count only if most of them are real.
    const { w, h } = al.frame, across = sound ? acrossStack(simple.result.layers, stack, w) : [];
    const beyond = sound ? simple.result.layers.filter((l) => !across.includes(l.id)) : [];
    halos = beyond.length > 0 && haloLayers(beyond, al.data, simple.seg.mask, w, h).length >= 0.5 * beyond.length;
    if (whole > 0.75 && !halos) return simple;
    const inside = yield* solveStackSteps(best, stack, al, other);
    if (inside && (halos || coverage(inside) > whole + 0.1)) return inside;
    if (whole && !halos) return simple;
  }
  simple ??= yield threshold;
  if (!halos && simple.share > ENOUGH && simple.share > 1.05 * best.share) return simple;
  if (best.share > ENOUGH) return best;
  // The other candidates are compared on a coarser grid, and the chosen one is solved again on the full grid.
  const others = other(costs.flatMap((cost) => [{ cost, patchy: false, columns: 120 }, { cost, patchy: true, columns: 120 }]).slice(1));
  if (onProgress) onProgress(0.9, 'Trying other settings');
  yield others;
  for (const next of others) {
    const got = yield next;
    if (got.share > (got.field.cost < best.field.cost ? 1.3 : 1.05) * best.share) best = got;
    if (best.share > ENOUGH) break;
  }
  if (!best.field.columns || al.frame.w <= 180) return best;
  const { cost, patchy } = best.field, fine = yield* attemptSteps(al, how, { cost, patchy });
  return fine.share > 0.8 * best.share ? fine : best;
}

export const solve = (...args) => runSteps(solveSteps(...args));

/**
 * Result for a stack between surroundings of other grey levels, or null if there is none, if the user has painted the
 * phases, or if not every layer can be followed or finer layers are hidden in the result.
 */
function solveSurrounded(al, options, settings) {
  const { labels, data, frame: { w, h } } = al;
  if (options.forest || labels?.some((l) => l === LABEL.A || l === LABEL.B)) return null;
  const mask = labels ? al.mask.map((m, i) => (labels[i] === LABEL.IGNORE ? 0 : m)) : al.mask;
  const found = surroundedStack({ ...al, mask }, { brightIsA: options.brightIsA !== false });
  if (!found) return null;
  const { prob, around } = found, result = measure({ prob, mask: found.mask, data, frame: al.frame }, settings);
  if (result.layers.length !== found.layers || result.layers.some((l) => l.seen < SURE)) return null;
  if (hiddenStack(data, mask, w, h, result.layers)) return null;
  // Layers of other materials that are complete are listed too, but they must not influence the measurement of the stack.
  const all = measure({ prob, mask, data, frame: al.frame }, settings).layers, [top, bottom] = [result.layers[0].center, result.layers.at(-1).center];
  const others = all.filter((l) => l.seen >= SURE && !result.layers.some((x) => Math.abs(x.center - l.center) < (x.stats.median + l.stats.median) / 4) && (l.center < top || l.center > bottom));
  return { result, others, around, seg: { prob, mask: found.mask, field: null, simple: false, trained: false, forest: null, period: null, flattenSigma: null } };
}

const classMap = ({ prob, mask }, around = null) => Uint8Array.from(prob, (p, i) => (mask[i] && !around?.[i] ? (p >= 0.5 ? 1 : 2) : 0));

/**
 * Measure double layers of `phase` as one layer each. Their middles are labelled and brightened like their edges, and
 * everything is measured again, so that the interfaces follow from the edges alone.
 */
function measureDouble({ result, seg }, al, settings, phase) {
  const { frame } = al, { mask } = seg, { pairs, loose } = findPairs(result.layers, phase);
  const again = (prob, data) => measure({ prob, mask, data, frame }, settings);
  const prob = pairs.length ? joinLabels(seg.prob, frame, pairs, phase, result.lines) : seg.prob;
  let data = al.data, next = pairs.length ? again(prob, data) : result;
  // The first interfaces can still be off, because the middle counted for the brightness of the layer.
  for (let k = 0; k < 2; k++) { data = evenOut(next.layers, al.data, mask, frame, phase, next.lines, result.blurSure ? result.blur : 0); next = again(prob, data); }
  // Parts of double layers that the region cuts off are no layers.
  const part = (l) => loose.some((q) => q.phase === l.phase && Math.abs(q.center - l.center) < q.stats.median / 2 && l.stats.median < 1.5 * q.stats.median);
  return { result: { ...next, layers: numberLayers(next.layers.filter((l) => !part(l))) }, seg: { ...seg, prob }, data, joined: pairs.length };
}

/** Labels in which the printed frame around a scale bar is left out, where the user has not painted. */
function withoutFrame(gray, w, h, labels) {
  const frame = findFrame(gray, w, h, detectScaleBars(gray, w, h));
  if (!frame) return labels;
  const out = labels ? Uint8Array.from(labels) : new Uint8Array(w * h);
  for (let y = frame.y; y < frame.y + frame.h; y++) for (let x = frame.x; x < frame.x + frame.w; x++) out[y * w + x] ||= LABEL.IGNORE;
  return out;
}

/**
 * Other ways to measure a region in which voids interrupt the layers or the phases are equally bright: with the voids filled, and
 * with the layers followed by the network `net`. Each has to follow the layers clearly better than the one before.
 */
function* betterSteps(first, al, options, settings, net, onProgress) {
  const { w, h } = al.frame, { mask } = first.seg, cover = ({ seg, result }) => judge(result.layers, seg).coverage;
  const voids = findVoids(al.data, mask, w, h), data = voids ? fillVoids(al.data, mask, voids, w, h) : al.data;
  let best = first, known = cover(first);
  if (voids && known < WELL && voids.reduce((a, b) => a + b, 0) >= FEW * mask.reduce((a, b) => a + b, 0)) {
    const { seg } = yield* solveSteps({ ...al, data }, options, settings), result = measure({ prob: seg.prob, mask: seg.mask, data, frame: al.frame, voids }, settings), next = { seg, result, data, voids };
    if (cover(next) >= known + BETTER && result.layers.length >= 0.8 * first.result.layers.length) { best = next; known = cover(next); }
  }
  if (!net || known >= POOR) return best;
  if (onProgress) onProgress(0.9, 'Following the layers');
  let top = known + MUCH_BETTER;
  let thin = null; // thickness of the thinner kind of layers
  for (const zoom of [1, 0.5, 2]) {
    if (zoom > 1 && thin > FINE) continue;
    const next = yield* followSteps(net, { data, mask, frame: al.frame, voids }, settings, { zoom, brightIsA: options.brightIsA !== false });
    if (next && zoom === 1) thin = Math.min(...next.result.layers.map((l) => l.stats.median).sort((a, b) => a - b).slice(next.result.layers.length >> 2));
    if (!next || next.result.layers.length < 3 || cover(next) < Math.max(FOLLOWED, top)) continue;
    best = { ...next, voids, followed: true }; top = cover(next);
    if (top > 0.85) break;
  }
  return best;
}

/** Result measured between drawn lines. Checks for layers missed by brightness, surroundings and blur do not apply to it. */
function drawnResult(al, { result, gaps, seg }) {
  result.layers.forEach((l, i) => { l.interruptions = gaps.layers[i]; });
  return {
    ...result, drawn: 'used', joined: null, open: [], others: [], inside: false, surrounded: false, voids: gaps.voids, gapResolution: gaps.resolution, levels: gaps.levels,
    quality: judge(result.layers, seg), frame: al.frame, classes: classMap(seg), trained: false, forest: null, period: null, flattenSigma: null,
  };
}

/**
 * Full pipeline. Option lengths are image pixels; result lengths are working-frame pixels (see frame.scale). With `chroma`,
 * the colourfulness of an image that is not grey, layers are measured between coloured lines drawn along the interfaces.
 * `net` is the network for layers that brightness cannot tell apart (core/layers.model). Without it they are measured by brightness all the same, and the quality is poor.
 */
export function* analyzeSteps({ gray, chroma = null, w, h, roi, angle = 0, labels = null, options = {}, forest = null, workScale = 0, net = null }, onProgress = null) {
  const r = clampRoi(roi, w, h);
  const scale = Math.max(1, workScale, Math.sqrt((r.w * r.h) / MAX_PIXELS));
  if (onProgress) onProgress(0.05, 'Aligning region');
  labels = withoutFrame(gray, w, h, labels);
  let al = alignRegion(gray, w, h, r, angle, scale, labels);
  const settings = {
    lines: options.lines ?? 200,
    halfBand: Math.max(0, Math.round(((options.lineWidth ?? 5) / scale - 1) / 2)),
    minThickness: options.minThickness > 0 ? Math.max(1, options.minThickness / scale) : null,
    defaultMin: Math.max(1, 3 / scale),
    refine: options.refine !== false,
    blurCorrection: options.blurCorrection !== false,
  };
  const drawn = chroma && readDrawn(al, alignRegion(chroma, w, h, r, angle, scale).data, settings, options);
  if (drawn?.solve) return drawnResult(al, drawn.solve);
  if (drawn) al = { ...al, data: drawn.data };
  const surrounded = solveSurrounded(al, { ...options, forest }, settings), seen = al.data; // as the image shows it, with the voids
  let found = surrounded ?? (yield* solveSteps(al, { ...options, forest }, settings, onProgress));
  if (!surrounded && !found.seg.trained && !found.seg.forest) found = yield* betterSteps(found, al, { ...options, forest }, settings, net, onProgress);
  let { seg, result, inside = false, around = null, others = [], voids = null, followed = false } = found;
  if (found.data) al = { ...al, data: found.data };
  const phase = options.double === 'A' || options.double === 'B' ? options.double : null;
  let joined = null;
  if (phase && result.layers.length) {
    const one = measureDouble({ result, seg }, al, settings, phase);
    ({ seg, result, joined } = one);
    al = { ...al, data: one.data };
  }
  const double = phase || followed ? null : suspectDouble(result.layers, al.data, seg.mask, al.frame, result.lines);
  const layers = numberLayers([...result.layers, ...others]); // names first, because the checks below report them
  // Wider stripes are only reported: with merged rows they are found, but not located well enough to solve them alone.
  const left = (step) => hiddenStack(al.data, seg.mask, al.frame.w, al.frame.h, result.layers, { step }), stack = left(1) ?? left(3) ?? left(6);
  // Surroundings of another grey level say nothing about what a layer looks like where it is missing.
  const gaps = findGaps(result.layers, voids ? seen : al.data, around ? seg.mask.map((m, i) => (around[i] ? 0 : m)) : seg.mask, al.frame, {
    blurSigma: result.blurSure ? result.blur : Math.min(result.blur, DOUBTFUL_BLUR), limit: options.voidLevel > 0 ? options.voidLevel : null, relative: options.voidRelative ?? null, around: voids,
  });
  result.layers.forEach((l, i) => { l.interruptions = gaps.layers[i]; });
  others.forEach((l) => { l.interruptions = null; });
  const open = openLayers(result.layers, al.data, seg.mask, al.frame.w, al.frame.h);
  const classes = classMap(seg, around);
  return { ...result, layers, drawn: drawn?.found ? 'removed' : null, joined, open, others: others.map((l) => l.id), inside, surrounded: !!around, voids: gaps.voids, gapResolution: gaps.resolution, levels: gaps.levels, quality: judge(result.layers, seg, stack, acrossStack(result.layers, stack, al.frame.w), double, followed), frame: al.frame, classes, trained: seg.trained, forest: seg.forest, period: seg.period, flattenSigma: seg.flattenSigma };
}

export const analyze = (...args) => runSteps(analyzeSteps(...args));
