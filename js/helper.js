// One worker of the pool: runs single jobs of a larger calculation.
import { loadKernels } from './core/kernels.js';
import { JOBS } from './core/jobs.js';

let shared = null, last = Promise.resolve();

async function handle(data) {
  if (data.module) await loadKernels(data.module);
  else if (data.shared) shared = data.shared;
  else {
    try { postMessage({ result: JOBS[data.type](shared, data.args) }); } catch (e) { postMessage({ error: e.message }); }
  }
}

onmessage = ({ data }) => { last = last.then(() => handle(data)); };
