// Apply the setup of one reference image to further images.
import { estimateAngle } from './image.js';
import { analyze, clampRoi } from './analyze.js';
import { UNITS, acrossScale, detectScaleBars, pixelSizeFromText } from './scale.js';
import { summarize, unusualLayers } from './stats.js';

const matchingBar = (bars, length) => bars.find((b) => Math.abs(b.length / length - 1) < 0.02);

/** Length in pixels of the reference scale bar, if detection finds it. Only then can other images be compared. */
export function referenceBar(img, { barLength, pixel, unit }) {
  if (!(barLength > 0) || !UNITS[unit]) return null;
  return matchingBar(detectScaleBars(img.gray, img.w, img.h), barLength / pixel)?.length ?? null;
}

/** Pixel size of one image in the unit of the setup, following the chosen scaling mode. */
function itemPixel(img, scaling, warnings) {
  const { mode, pixel, unit, barLength } = scaling;
  const meta = pixelSizeFromText(img.text), fromFile = meta && UNITS[unit] ? meta / UNITS[unit] : null;
  if (mode === 'same') {
    if (fromFile && Math.abs(fromFile / pixel - 1) > 0.01) {
      warnings.push(`The file states ${+fromFile.toPrecision(4)} ${unit} per px, which differs from the scale used`);
    }
    if (scaling.refBar && !fromFile) {
      const bars = detectScaleBars(img.gray, img.w, img.h);
      if (bars.length && !matchingBar(bars, scaling.refBar)) {
        warnings.push(`Check the magnification: the scale bar seems to be ${bars[0].length.toFixed(0)} px long, not ${scaling.refBar.toFixed(0)} px as in the reference image`);
      }
    }
    return { pixel, bar: null };
  }
  if (fromFile) return { pixel: fromFile, bar: null };
  if (!(barLength > 0)) throw new Error('No pixel size in the file, and no scale bar length was entered.');
  const [bar] = detectScaleBars(img.gray, img.w, img.h);
  if (!bar) throw new Error('No scale bar was found.');
  return { pixel: barLength / bar.length, bar };
}

/**
 * @param img { gray, w, h, text }
 * @param setup { ref: {w, h}, roi, angle (null = estimate), forest, workScale, options,
 *                scaling: { mode: 'same' | 'each', pixel, unit, barLength, stretchY, refBar } }
 */
export function analyzeItem(img, setup) {
  const warnings = [], { ref, scaling } = setup;
  const whole = setup.roi.w === ref.w && setup.roi.h === ref.h;
  if (img.w !== ref.w || img.h !== ref.h) warnings.push(`Image size differs (${img.w} × ${img.h} px)`);
  const roi = whole ? { x: 0, y: 0, w: img.w, h: img.h } : clampRoi(setup.roi, img.w, img.h);
  if (!whole && roi.w * roi.h < 0.5 * setup.roi.w * setup.roi.h) throw new Error('The region does not fit this image.');
  const { pixel, bar } = itemPixel(img, scaling, warnings);
  const angle = setup.angle ?? estimateAngle(img.gray, img.w, img.h, roi);
  const r = analyze({ gray: img.gray, w: img.w, h: img.h, roi, angle, forest: setup.forest, workScale: setup.workScale, options: setup.options });
  if (!r.layers.length) throw new Error('No complete layers were found.');

  const k = acrossScale(r.frame, pixel, pixel * scaling.stretchY);
  const layers = r.layers.map((l) => {
    const values = l.samples.map((s) => s.thickness * k);
    return { id: l.id, phase: l.phase, center: l.center, continuity: l.continuity, roughness: l.roughness * k, samples: l.samples, values, ...summarize(values) };
  });
  const odd = unusualLayers(layers);
  if (odd.length) warnings.push(`Unusual thickness: ${odd.slice(0, 6).join(', ')}${odd.length > 6 ? ', …' : ''}`);
  if (r.blurSigma && Math.min(...layers.map((l) => l.median)) / k < 2.5 * r.blurSigma) warnings.push('Some layers are thin compared with the blur');
  if (r.fragments > layers.length) warnings.push(`${r.fragments} layer fragments left out`);
  return { roi, angle, pixel, bar, layers, odd, frame: r.frame, blurSigma: r.blurSigma, fragments: r.fragments, warnings };
}

/** Statistics of one phase over a set of layers. */
export function phaseStats(layers, phase) {
  const ls = layers.filter((l) => l.phase === phase);
  return {
    layers: ls.length, ...summarize(ls.flatMap((l) => l.values)), sdLayerMeans: summarize(ls.map((l) => l.mean)).sd,
    continuity: ls.length ? ls.reduce((t, l) => t + l.continuity, 0) / ls.length : NaN,
  };
}

/** Combine images: pooled measurements, and the spread between image means, which does not depend on image size. */
export function combine(perImage, phase) {
  const used = perImage.filter((layers) => layers.some((l) => l.phase === phase));
  const means = summarize(used.map((layers) => phaseStats(layers, phase).mean));
  return { images: used.length, ...phaseStats(used.flat(), phase), meanOfImages: means.mean, sdBetweenImages: means.sd };
}
