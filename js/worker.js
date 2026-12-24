import { analyze } from './core/analyze.js';
import { analyzeItem, referenceBar } from './core/batch.js';
import { estimateAngle } from './core/image.js';
import { detectScaleBars } from './core/scale.js';

let img = null, setup = null;

onmessage = ({ data: { id, type, payload } }) => {
  try {
    let result = null;
    if (type === 'image') img = payload;
    else if (type === 'angle') result = estimateAngle(img.gray, img.w, img.h, payload.roi);
    else if (type === 'bars') result = detectScaleBars(img.gray, img.w, img.h);
    else if (type === 'analyze') {
      result = analyze({ ...img, ...payload }, (value, text) => postMessage({ id, progress: value, text }));
      delete result.forest;
    } else if (type === 'prepare') {
      // Train on the current image once; the classifier then stays here for all batch items.
      const { labels, ...rest } = payload;
      const r = labels ? analyze({ ...img, roi: rest.roi, angle: rest.refAngle, labels, options: rest.options }) : null;
      setup = { ...rest, scaling: { ...rest.scaling, refBar: referenceBar(img, rest.scaling) }, forest: r?.forest ?? null, workScale: r?.forest ? r.frame.scale : 0, ref: { w: img.w, h: img.h } };
    } else if (type === 'item') {
      result = analyzeItem(payload, setup);
    }
    postMessage({ id, result });
  } catch (e) {
    postMessage({ id, error: e.message });
  }
};
