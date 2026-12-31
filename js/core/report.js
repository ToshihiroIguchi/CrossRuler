// Wording of the facts in a report.

/** Local date and time, the same in every language. */
export function stamp(d) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export const regionText = (roi, w, h) => (roi.x === 0 && roi.y === 0 && roi.w === w && roi.h === h ? 'whole image' : `${roi.w} × ${roi.h} px, from x = ${roi.x}, y = ${roi.y}`);

/** The size of a pixel and where it comes from. `p` holds sx, sy and unit; `bar` is the length of the scale line in pixels. */
export function scaleText(p, { fromFile, entered, bar, barLength }) {
  const size = (x) => +x.toPrecision(5), stretch = Math.abs(p.sy / p.sx - 1) > 1e-9 ? `; vertical distances multiplied by ${size(p.sy / p.sx)}` : '';
  if (p.unit === 'px') return `not set, lengths are in pixels${stretch}`;
  const source = fromFile ? 'read from the file' : entered ? 'entered by hand' : `from a scale line of ${size(bar)} px for ${barLength} ${p.unit}`;
  return `1 px = ${size(p.sx)} ${p.unit}, ${source}${stretch}`;
}

/** Settings of a layer analysis as pairs of name and value. `painted` tells which strokes there are. */
export function layerSettings(o, painted = {}) {
  const auto = (v, unit) => (v > 0 ? `${v} ${unit}` : 'automatic');
  return [
    ['Phases', painted.phases ? 'learned from strokes' : `split by brightness, phase A is ${o.brightIsA ? 'brighter' : 'darker'}`],
    ...(painted.ignored ? [['Defects', 'areas painted over were left out']] : []),
    ['Measurement lines', `${o.lines}, each ${o.lineWidth} px wide`],
    ['Ignore layers thinner than', auto(o.minThickness, 'px')],
    ['Smoothing along layers', `${o.smoothAlong} px`],
    ['Remove shading', o.flatten ? `yes, radius ${auto(o.flattenSigma, 'px')}` : 'no'],
    ['Correct for image blur', o.blurCorrection ? 'yes' : 'no'],
    ['Voids are darker than', auto(o.voidLevel, 'of 255')],
  ];
}
