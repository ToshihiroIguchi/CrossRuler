// Apply the setup of one reference image to further images.
import { normalizeAngle } from './image.js';
import { runSteps } from './steps.js';
import { findDirectionSteps } from './direction.js';
import { analyze, analyzeSteps, clampRoi } from './analyze.js';
import { LABEL } from './segment.js';
import { readLabelSteps } from './labels.js';
import { findLegend } from './legend.js';
import { UNITS, acrossScale, alongScale, detectScaleBars, pixelSizeFromText } from './scale.js';
import { addGaps, gapStats } from './gaps.js';
import { doubleNote } from './report.js';
import { doubtfulOuterLayers, outerLayers, summarize, unusualLayers } from './stats.js';

const matchingBar = (bars, length) => bars.find((b) => Math.abs(b.length / length - 1) < 0.02);

/**
 * Length in pixels of the reference scale bar, if detection finds it. Only then can other images be compared. The scale may
 * have been set from the outer edges of the end marks, by hand or in a project saved by an earlier version.
 */
export function referenceBar(img, { barLength, pixel, unit }) {
  if (!(barLength > 0) || !UNITS[unit]) return null;
  const bars = detectScaleBars(img.gray, img.w, img.h), length = barLength / pixel;
  return (matchingBar(bars, length) ?? bars.find((b) => Math.abs(b.outer / length - 1) < 0.02))?.length ?? null;
}

/** Train on the reference image once. `payload` holds roi, refAngle, angle, labels, options and scaling. */
export function prepareSetup(img, payload) {
  const { labels, roi, refAngle } = payload;
  let { options } = payload, forest = null, workScale = 0, r = null;
  const reference = (more) => analyze({ gray: img.gray, chroma: img.chroma, w: img.w, h: img.h, roi, angle: refAngle, labels, options: { ...options, ...more } });
  if (labels?.some((v) => v === LABEL.A || v === LABEL.B)) {
    r = reference({ useDrawn: false }); // other images may have no drawn lines, so the strokes are learned from in any case
    if (!r.trained) throw new Error('The phase strokes lie outside the region. Paint inside it, or clear the strokes to split the phases by brightness.');
    forest = r.forest; workScale = r.frame.scale;
  }
  // Images differ in brightness, and TIFF files are stretched to their own range, so the grey level set for voids is
  // carried over by its place on the scale from the darker phase (0) to the brighter one (1).
  if (options.voidLevel > 0) {
    const { levels } = r ?? reference();
    if (levels) options = { ...options, voidLevel: 0, voidRelative: (options.voidLevel - levels.dark) / (levels.bright - levels.dark) };
  }
  return { ...payload, options, voidLevel: payload.options.voidLevel, scaling: { ...payload.scaling, refBar: referenceBar(img, payload.scaling) }, forest, workScale, ref: { w: img.w, h: img.h, gray: img.gray } };
}

/** Region of the setup in an image of another size; the whole image stays the whole image. */
export function itemRoi({ roi, ref }, w, h) {
  return roi.w === ref.w && roi.h === ref.h ? { x: 0, y: 0, w, h } : clampRoi(roi, w, h);
}

/**
 * Inputs to measure one image again with its own region, angle, strokes and options. What was learned from the reference
 * image is still used, unless both phases are painted inside the region of this image.
 */
export function ownInputs(setup, w, { roi, angle, labels, options }) {
  const seen = new Set();
  if (labels) for (let y = roi.y; y < roi.y + roi.h; y++) for (let x = roi.x; x < roi.x + roi.w; x++) seen.add(labels[y * w + x]);
  const painted = seen.has(LABEL.A) && seen.has(LABEL.B), { voidRelative } = setup.options;
  return {
    roi, angle, labels, forest: painted ? null : setup.forest, workScale: painted ? 0 : setup.workScale,
    options: voidRelative !== undefined && options.voidLevel === setup.voidLevel ? { ...options, voidLevel: 0, voidRelative } : options,
  };
}

const isReference = (img, ref) => !!ref.gray && img.w === ref.w && img.h === ref.h && img.gray.every((v, i) => v === ref.gray[i]);

/** Notes on a detected scale bar that may be another line in the image. */
function checkBar(bars, roi, { barLength, refPixel, unit }, warnings) { // returns whether the scale is doubtful
  const [bar, next] = bars, pixel = barLength / bar.length;
  if (refPixel && Math.abs(pixel / refPixel - 1) < 0.02) return false; // confirmed by the reference
  if (refPixel) warnings.push(`The scale bar gives ${+pixel.toPrecision(4)} ${unit} per px, but the reference image has ${+refPixel.toPrecision(4)}: check in the picture that the green line marks the scale bar`);
  if (bar.y1 >= roi.y && bar.y1 < roi.y + roi.h && bar.x2 > roi.x && bar.x1 < roi.x + roi.w) warnings.push('The line taken as the scale bar lies inside the measured region');
  if (next && next.score > 0.6 * bar.score && Math.abs(next.length / bar.length - 1) > 0.02) warnings.push('Several lines could be the scale bar');
  if (bar.unsure) warnings.push('The line taken as the scale bar is a grey line without end marks, which may be a separator: check the green line in the picture');
  return !!bar.unsure;
}

/** Pixel size of one image in the unit of the setup, following the chosen scaling mode. `net` reads the length printed at the scale bar. */
function* itemPixel(img, roi, scaling, warnings, net) {
  let scaleDoubt = false;
  const { mode, pixel, unit, barLength } = scaling;
  const meta = pixelSizeFromText(img.text), fromFile = meta && UNITS[unit] ? meta / UNITS[unit] : null;
  if (mode === 'same') {
    if (fromFile && Math.abs(fromFile / pixel - 1) > 0.01) {
      warnings.push(`The file states ${+fromFile.toPrecision(4)} ${unit} per px, which differs from the scale used`);
      scaleDoubt = true;
    }
    if (scaling.refBar && !fromFile) {
      const bars = detectScaleBars(img.gray, img.w, img.h);
      if (bars.length && !matchingBar(bars, scaling.refBar)) {
        warnings.push(`Check the magnification: the scale bar seems to be ${bars[0].length.toFixed(0)} px long, not ${scaling.refBar.toFixed(0)} px as in the reference image`);
        scaleDoubt = true;
      }
    }
    return { pixel, bar: null, scaleDoubt };
  }
  if (fromFile) return { pixel: fromFile, bar: null };
  if (!(barLength > 0) && !net) throw new Error('No pixel size in the file, and no scale bar length was entered.');
  const bars = detectScaleBars(img.gray, img.w, img.h);
  if (!bars.length) throw new Error('No scale bar was found.');
  // A length that was read but does not agree with the one entered has to be confirmed by somebody.
  const read = net && UNITS[unit] ? yield* readLabelSteps(net, img.gray, img.w, img.h, bars[0]) : null;
  const printed = read ? +((read.value * UNITS[read.unit]) / UNITS[unit]).toPrecision(6) : null;
  if (!(barLength > 0) && !printed) throw new Error('No pixel size in the file, and the length at the scale bar could not be read. Enter it under Scale.');
  const length = printed ?? barLength, confirmed = barLength > 0 && Math.abs(length / barLength - 1) < 1e-3;
  if (!confirmed) {
    warnings.push(`The length at the scale bar was read as ${read.value} ${read.unit}${barLength > 0 ? `, not ${barLength} ${unit} as entered` : ''}. Compare it with the image`);
    scaleDoubt = true;
  }
  if (checkBar(bars, roi, { ...scaling, barLength: length }, warnings)) scaleDoubt = true;
  return { pixel: length / bars[0].length, bar: bars[0], scaleDoubt };
}

/** Note on a printed information bar inside the region. */
export function legendNotes({ gray, w, h }, roi) {
  const legend = findLegend(gray, w, h);
  return legend !== null && roi.y + roi.h > legend ? ['The printed information bar at the bottom lies inside the measured region'] : [];
}

/**
 * @param img { gray, w, h, text }
 * @param setup { ref: {w, h, gray}, roi, angle (null = estimate), refAngle, labels, forest, workScale, options,
 *                scaling: { mode: 'same' | 'each', pixel, refPixel, unit, barLength, stretchY, refBar } }
 * @param net the network that reads printed lengths (core/labels.js); without it they have to be entered
 * @param layerNet the network that follows layers which brightness cannot tell apart (core/layers.model)
 * The reference image itself keeps its own strokes, angle and scale.
 */
export function* analyzeItemSteps(img, setup, net = null, layerNet = null) {
  const warnings = [], minor = [], { ref, scaling } = setup;
  const whole = setup.roi.w === ref.w && setup.roi.h === ref.h;
  if (img.w !== ref.w || img.h !== ref.h) minor.push(`Image size differs (${img.w} × ${img.h} px)`);
  const roi = itemRoi(setup, img.w, img.h);
  if (!whole && roi.w * roi.h < 0.5 * setup.roi.w * setup.roi.h) throw new Error('The region does not fit this image.');
  warnings.push(...legendNotes(img, roi));
  const own = isReference(img, ref);
  const { pixel, bar, scaleDoubt = false } = own && scaling.refPixel ? { pixel: scaling.refPixel, bar: null } : yield* itemPixel(img, roi, scaling, warnings, net);
  const angle = own ? setup.refAngle : setup.angle ?? (yield* findDirectionSteps(img.gray, img.w, img.h, roi));
  if (Number.isFinite(setup.refAngle) && Math.abs(normalizeAngle(angle - setup.refAngle)) > 10) {
    warnings.push(`The estimated angle ${+angle.toFixed(2)}° is far from ${+setup.refAngle.toFixed(2)}° in the reference image. If it is wrong, set Angle to "same as the current image"`);
  }
  const r = yield* analyzeSteps({ gray: img.gray, chroma: img.chroma, w: img.w, h: img.h, roi, angle, labels: own ? setup.labels : null, forest: setup.forest, workScale: setup.workScale, options: setup.options, net: layerNet });
  if (!r.layers.length) throw new Error(['No complete layers were found', ...warnings, ...minor].join('. ') + '.');
  if (setup.workScale && r.frame.scale > 1.05 * setup.workScale) minor.push('Large region, measured at a lower resolution than the reference image');
  return { ...itemResult(r, { roi, angle, pixel, bar, stretchY: scaling.stretchY, warnings, minor, scaleDoubt }), own };
}

/**
 * What is kept of the analysis `r` of one image: layers in physical units, and `warnings`. The first `serious` of them say
 * that the result may be wrong, with the worst in front; the others only explain it. `doubtful` results should not count
 * before somebody has looked at them: most layers could not be followed, or the image contradicts the scale.
 */
export function itemResult(r, { roi, angle, pixel, bar = null, stretchY, warnings: before = [], minor = [], scaleDoubt = false }) {
  const k = acrossScale(r.frame, pixel, pixel * stretchY), ku = alongScale(r.frame, pixel, pixel * stretchY);
  const layers = r.layers.map((l) => {
    const values = l.samples.map((s) => s.thickness * k);
    return { id: l.id, phase: l.phase, center: l.center, continuity: l.continuity, roughness: l.roughness * k, samples: l.samples, interruptions: l.interruptions, gaps: gapStats([l], ku), gapResolution: l.interruptions ? l.interruptions.resolution * ku : NaN, values, ...summarize(values) };
  });
  const { open, others } = r, aside = [...open, ...others], outer = outerLayers(layers, aside), thick = outer.filter((id) => !aside.includes(id)), stack = layers.filter((l) => !others.includes(l.id)), odd = unusualLayers(layers, outer), other = odd.filter((id) => !outer.includes(id)), unsure = doubtfulOuterLayers(layers, aside);
  const poor = r.quality.level === 'poor', { reasons, striped } = r.quality, seen = Math.round(r.quality.coverage * 100);
  const list = (ids) => `${ids.slice(0, 6).join(', ')}${ids.length > 6 ? ', …' : ''}`;
  const serious = [
    poor && `Low reliability: a layer could be followed through only ${seen} % of the region on average`,
    ...before,
    reasons.includes('stripes') && `Layers were probably missed: thinner layers show ${striped.length ? `inside ${list(striped)}` : 'where nothing was measured'}`,
    r.quality.double && doubleNote(r.quality.double),
    reasons.includes('gaps') && `A layer could be followed through only ${seen} % of the region on average`,
    reasons.includes('network') && 'The phases are too much alike in brightness, so a neural network followed the layers',
    r.quality.level === 'check' && reasons.includes('phases') && 'The two phases are hard to tell apart',
    open.length && `Probably surroundings of the stack: ${list(open)}. The layers beside them may include a part of them`,
    unsure.length && `Outermost layers that may be surroundings of the stack: ${list(unsure)}`,
    other.length && `Unusual thickness: ${list(other)}`,
    r.hiddenThin && `Continuous layers thinner than the limit in Settings were not measured: ${r.hiddenThin}`,
    !r.blurSure && 'The blur of the image could not be determined. Thicknesses are not corrected for it, and short interruptions are uncertain',
    r.blurSigma && Math.min(...stack.map((l) => l.median)) / k < 2.5 * r.blurSigma && 'Some layers are thin compared with the blur',
  ].filter(Boolean);
  const notes = [
    ...minor,
    r.drawn === 'used' && 'Measured between the coloured lines in the image',
    r.joined && `Layers that look double were measured as one layer each: ${r.joined}`,
    r.drawn === 'removed' && 'Coloured marks in the region were ignored, because they do not outline the layers',
    thick.length && `Thick outermost layers: ${thick.join(', ')}`,
    r.inside && 'Only the stack of fine layers was measured, without its thicker surroundings',
    r.surrounded && `Surroundings with a grey level of their own were left out${others.length ? `: ${list(others)}` : ''}`,
    stack.some((l) => !l.gaps.layers || l.interruptions.faint || l.interruptions.onlyVoids) && 'Interruptions could not be judged in some layers or parts of them, because their contrast is too low',
    !r.voids && stack.some((l) => l.gaps.count) && 'Voids cannot be told from the darker phase',
    r.fragments > stack.length && `${r.fragments} layer fragments left out`,
  ].filter(Boolean);
  return { roi, angle, pixel, bar, layers, open, outer, odd, frame: r.frame, drawn: r.drawn === 'used', blurSigma: r.blurSigma, fragments: r.fragments, warnings: [...serious, ...notes], serious: serious.length, doubtful: poor || scaleDoubt };
}

export const analyzeItem = (img, setup, net = null, layerNet = null) => runSteps(analyzeItemSteps(img, setup, net, layerNet));

/** Statistics of one phase over a set of layers. */
export function phaseStats(layers, phase) {
  const ls = layers.filter((l) => l.phase === phase);
  return {
    layers: ls.length, ...summarize(ls.flatMap((l) => l.values)), sdLayerMeans: summarize(ls.map((l) => l.mean)).sd,
    continuity: ls.length ? ls.reduce((t, l) => t + l.continuity, 0) / ls.length : NaN, gaps: addGaps(ls.map((l) => l.gaps)),
  };
}

/** Combine images: pooled measurements, and the spread between image means, which does not depend on image size. */
export function combine(perImage, phase) {
  const used = perImage.filter((layers) => layers.some((l) => l.phase === phase));
  const means = summarize(used.map((layers) => phaseStats(layers, phase).mean));
  return { images: used.length, ...phaseStats(used.flat(), phase), meanOfImages: means.mean, sdBetweenImages: means.sd };
}
