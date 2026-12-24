import { alignRegion } from './image.js';
import { segment } from './segment.js';
import { measure } from './measure.js';

export const MAX_PIXELS = 2.5e6;

export function clampRoi(roi, w, h) {
  const x = Math.max(0, Math.min(w - 2, Math.round(roi.x))), y = Math.max(0, Math.min(h - 2, Math.round(roi.y)));
  return { x, y, w: Math.max(2, Math.min(w - x, Math.round(roi.w))), h: Math.max(2, Math.min(h - y, Math.round(roi.h))) };
}

/** Full pipeline. Option lengths are image pixels; result lengths are working-frame pixels (see frame.scale). */
export function analyze({ gray, w, h, roi, angle = 0, labels = null, options = {}, forest = null, workScale = 0 }, onProgress = null) {
  const r = clampRoi(roi, w, h);
  const scale = Math.max(1, workScale, Math.sqrt((r.w * r.h) / MAX_PIXELS));
  if (onProgress) onProgress(0.05, 'Aligning region');
  const al = alignRegion(gray, w, h, r, angle, scale, labels);
  const seg = segment(al, { ...options, forest }, onProgress);
  if (onProgress) onProgress(0.85, 'Measuring layers');
  const result = measure({ prob: seg.prob, mask: seg.mask, data: al.data, frame: al.frame }, {
    lines: options.lines ?? 200,
    halfBand: Math.max(0, Math.round(((options.lineWidth ?? 5) / scale - 1) / 2)),
    minThickness: options.minThickness > 0 ? Math.max(1, options.minThickness / scale) : null,
    defaultMin: Math.max(1, 3 / scale),
    refine: options.refine !== false,
    blurCorrection: options.blurCorrection !== false,
  });
  const classes = new Uint8Array(seg.prob.length);
  for (let i = 0; i < classes.length; i++) classes[i] = seg.mask[i] ? (seg.prob[i] >= 0.5 ? 1 : 2) : 0;
  return { ...result, frame: al.frame, classes, trained: seg.trained, forest: seg.forest, period: seg.period, flattenSigma: seg.flattenSigma };
}
