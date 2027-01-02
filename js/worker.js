import { loadKernels } from './core/kernels.js';
import { runParallel, runSteps } from './core/steps.js';
import { analyzeSteps } from './core/analyze.js';
import { colourAreasSteps } from './core/areas.js';
import { analyzeItemSteps, ownInputs, prepareSetup } from './core/batch.js';
import { findDirectionSteps } from './core/direction.js';
import { findGrainsSteps } from './core/grains.js';
import { readLabelSteps } from './core/labels.js';
import { heightAboveLegend } from './core/legend.js';
import { readModel } from './core/network.js';
import { findParticlesSteps, looksPackedSteps } from './core/particles.js';
import { detectScaleBars } from './core/scale.js';
import { makeAreas, makeGrains, makeParticles } from './core/synthetic-grains.js';
import { createPool } from './pool.js';

const MAX_WORKERS = 6; // every worker holds a copy of the region
let img = null, setup = null, last = Promise.resolve();

async function load() {
  const r = await fetch(new URL('./core/kernels.wasm', import.meta.url));
  if (!r.ok) throw new Error(`kernels.wasm could not be loaded (${r.status}).`);
  const module = await loadKernels(await r.arrayBuffer());
  const size = Math.min(MAX_WORKERS, (navigator.hardwareConcurrency || 1) - 1);
  if (size < 3 || typeof Worker === 'undefined') return null; // too few to gain from work done ahead
  return createPool(size, () => {
    const w = new Worker(new URL('./helper.js', import.meta.url), { type: 'module' });
    w.postMessage({ module });
    return w;
  });
}
/** A model is only fetched when it is needed, and then kept. */
const models = {};
const modelOf = (name) => (models[name] ??= fetch(new URL(`./core/${name}.model`, import.meta.url)).then(async (r) => {
  if (!r.ok) throw new Error(`${name}.model could not be loaded (${r.status}).`);
  return readModel(await r.arrayBuffer());
}).catch((e) => { delete models[name]; throw e; }));
/** The network that follows layers is only a fallback, so the analysis goes on without it if it cannot be loaded. */
const layerNet = () => modelOf('layers').catch(() => null);
const loaded = load();
loaded.catch(() => {}); // reported with the first request

async function handle({ id, type, payload }) {
  try {
    const pool = await loaded, run = (steps) => (pool ? runParallel(steps, pool) : runSteps(steps));
    let result = null;
    if (type === 'image') img = payload;
    else if (type === 'angle') result = await run(findDirectionSteps(img.gray, img.w, img.h, payload.roi));
    else if (type === 'bars') result = detectScaleBars(img.gray, img.w, img.h);
    else if (type === 'label') result = await run(readLabelSteps(await modelOf('labels'), img.gray, img.w, img.h, payload.line));
    else if (type === 'sample') result = payload.classes ? makeAreas(payload) : payload.separate ? makeParticles(payload) : makeGrains(payload);
    else if (type === 'height') result = heightAboveLegend(img.gray, img.w, img.h, payload.bars);
    else if (type === 'grains') {
      const { x, y, w, h } = payload.roi, part = new Float32Array(w * h), separate = payload.form === 'separate', net = await modelOf(separate ? 'particles' : 'grains');
      for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) part[v * w + u] = img.gray[(y + v) * img.w + x + u];
      result = await run((separate ? findParticlesSteps : findGrainsSteps)(net, part, w, h, {}, (value) => postMessage({ id, progress: value })));
      // Only a hint, so the results do not depend on it.
      if (separate) result.packed = await modelOf('grains').then((grains) => run(looksPackedSteps(grains, part, w, h, result))).catch(() => false);
    } else if (type === 'areas') result = await run(colourAreasSteps(payload, (value) => postMessage({ id, progress: value })));
    else if (type === 'analyze') {
      // An image of a batch keeps what was learned from the reference image.
      const inputs = payload.inBatch ? ownInputs(setup, img.w, payload) : payload;
      result = await run(analyzeSteps({ ...img, ...inputs, net: inputs.forest ? null : await layerNet() }, (value, text) => postMessage({ id, progress: value, text })));
      result.reused = !!inputs.forest;
      delete result.forest;
    } else if (type === 'prepare') {
      setup = prepareSetup(img, payload); // stays here for all batch items
      const { mode, unit, barLength, refBar } = setup.scaling;
      result = { trained: !!setup.forest, unchecked: mode === 'same' && unit !== 'px' && barLength > 0 && !refBar };
    } else if (type === 'item') {
      // Without the network, lengths have to be entered.
      const net = setup.scaling.mode === 'each' ? await modelOf('labels').catch(() => null) : null;
      result = await run(analyzeItemSteps(payload, setup, net, setup.forest ? null : await layerNet()));
    }
    postMessage({ id, result });
  } catch (e) {
    postMessage({ id, error: e.message });
  }
}

// Requests build on each other, so they are answered one after the other.
onmessage = ({ data }) => { last = last.then(() => handle(data)); };
