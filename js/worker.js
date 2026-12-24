import { analyze } from './core/analyze.js';
import { analyzeItem, prepareSetup } from './core/batch.js';
import { findDirection } from './core/direction.js';
import { detectScaleBars } from './core/scale.js';

let img = null, setup = null;

onmessage = ({ data: { id, type, payload } }) => {
  try {
    let result = null;
    if (type === 'image') img = payload;
    else if (type === 'angle') result = findDirection(img.gray, img.w, img.h, payload.roi);
    else if (type === 'bars') result = detectScaleBars(img.gray, img.w, img.h);
    else if (type === 'analyze') {
      result = analyze({ ...img, ...payload }, (value, text) => postMessage({ id, progress: value, text }));
      delete result.forest;
    } else if (type === 'prepare') {
      setup = prepareSetup(img, payload); // stays here for all batch items
      result = { trained: !!setup.forest };
    } else if (type === 'item') {
      result = analyzeItem(payload, setup);
    }
    postMessage({ id, result });
  } catch (e) {
    postMessage({ id, error: e.message });
  }
};
