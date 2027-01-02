// Wording of the facts in a report.

/** Local date and time, the same in every language. */
export function stamp(d) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

const size = (x) => +x.toPrecision(5);
/** Empty if vertical distances are not stretched. */
export const stretchText = (k) => (Math.abs(k - 1) > 1e-9 ? `vertical distances multiplied by ${size(k)}` : '');

export const regionText = (roi, w, h) => (roi.x === 0 && roi.y === 0 && roi.w === w && roi.h === h ? 'whole image' : `${roi.w} × ${roi.h} px, from x = ${roi.x}, y = ${roi.y}`);

/** Asks to check a scale that was read from the image and that nobody has confirmed: one wrong character would change every result. */
export const readNote = (p) => (p.read ? `⚠ The scale was read from the image: the green line stands for ${p.read}. Check both, then confirm it under Scale.` : '');

/**
 * The size of a pixel and where it comes from. `p` holds sx, sy and unit; `bar` is the length of the scale line in pixels, null
 * if the size does not come from one; `p.read` is set if its length was read and not confirmed. Nothing is said of a source that is not known, as in older project files.
 */
export function scaleText(p, { fromFile, entered, bar, barLength }) {
  const factor = stretchText(p.sy / p.sx), stretch = factor && `; ${factor}`;
  if (p.unit === 'px') return `not set, lengths are in pixels${stretch}`;
  const source = fromFile ? 'read from the file' : entered ? 'entered by hand' : bar ? `from a scale line of ${size(bar)} px for ${barLength} ${p.unit}${p.read ? ', read automatically and not confirmed' : ''}` : '';
  return `1 px = ${size(p.sx)} ${p.unit}${source && `, ${source}`}${stretch}`;
}

/** Says that layers may have been measured wrongly because their middle has another brightness; see suspectDouble. */
export const doubleNote = ({ phase, split }) => (split ? `Each layer of phase ${phase} may have been measured as two: thin and thick spaces take turns between them`
  : `The middle of the layers of phase ${phase} differs from their edges, so they may come out too thick`);

/** Settings of a layer analysis as pairs of name and value. `painted` tells which strokes there are. With `drawn`,
 * the layers were measured between coloured lines in the image, where smoothing and the corrections do not apply. */
export function layerSettings(o, painted = {}, drawn = false) {
  const auto = (v, unit) => (v > 0 ? `${v} ${unit}` : 'automatic');
  const bright = `phase A is ${o.brightIsA ? 'brighter' : 'darker'}`;
  return [
    ['Phases', drawn ? `measured between coloured lines, ${painted.phases ? 'named by the strokes' : bright}` : painted.phases ? 'learned from strokes' : `split by brightness, ${bright}`],
    ...(painted.ignored ? [['Defects', 'areas painted over were left out']] : []),
    ...(o.double && !drawn ? [['Layers that look double', `phase ${o.double}, measured as one layer each`]] : []),
    ['Measurement lines', drawn ? `${o.lines}` : `${o.lines}, each ${o.lineWidth} px wide`],
    ['Ignore layers thinner than', auto(o.minThickness, 'px')],
    ...(drawn ? [['Smoothing and corrections', 'none, the centres of the coloured lines are the interfaces']] : [
      ['Smoothing along layers', `${o.smoothAlong} px`],
      ['Remove shading', o.flatten ? `yes, radius ${auto(o.flattenSigma, 'px')}` : 'no'],
      ['Correct for image blur', o.blurCorrection ? 'yes' : 'no'],
    ]),
    ['Voids are darker than', auto(o.voidLevel, 'of 255')],
  ];
}
