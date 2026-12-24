import { analyze } from './core/analyze.js';
import { estimateAngle } from './core/image.js';
import { detectScaleBars } from './core/scale.js';

let img = null;

onmessage = ({ data: { id, type, payload } }) => {
  try {
    let result = null;
    if (type === 'image') img = payload;
    else if (type === 'angle') result = estimateAngle(img.gray, img.w, img.h, payload.roi);
    else if (type === 'bars') result = detectScaleBars(img.gray, img.w, img.h);
    else if (type === 'analyze') {
      result = analyze({ ...img, ...payload }, (value, text) => postMessage({ id, progress: value, text }));
    }
    postMessage({ id, result });
  } catch (e) {
    postMessage({ id, error: e.message });
  }
};
