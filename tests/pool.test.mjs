import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../js/pool.js';
import { JOBS } from '../js/core/jobs.js';
import { job, runParallel } from '../js/core/steps.js';
import { analyze, analyzeSteps } from '../js/core/analyze.js';
import { findDirection, findDirectionSteps } from '../js/core/direction.js';
import { makeStack } from '../js/core/synthetic.js';

/** Stands in for a browser worker: data is copied and answers arrive later. */
function fakeWorkers(jobs, { fail = false } = {}) {
  const log = { made: 0, stopped: 0, ran: [], shared: 0 };
  const spawn = () => {
    let shared = null, live = true;
    log.made++;
    const worker = {
      postMessage(message) {
        const data = structuredClone(message);
        if (data.shared) { shared = data.shared; log.shared++; return; }
        setTimeout(() => {
          if (!live) return;
          if (fail) { worker.onerror({}); return; }
          log.ran.push(data.type);
          let answer;
          try { answer = { result: jobs[data.type](shared, data.args) }; } catch (e) { answer = { error: e.message }; }
          worker.onmessage({ data: structuredClone(answer) });
        }, data.args?.delay ?? 0);
      },
      terminate() { live = false; log.stopped++; },
    };
    return worker;
  };
  return { spawn, log };
}

const add = (shared, { x }) => { if (x < 0) throw new Error('negative'); return shared.base + x; };

test('results do not depend on the order in which jobs finish, and unneeded jobs are stopped', async () => {
  const { spawn, log } = fakeWorkers({ add }), shared = { base: 10 }, make = (x, delay) => job('add', add, shared, { x, delay });
  function* steps() {
    const jobs = [make(1, 30), make(2, 5), make(-1, 1), make(4, 5000), make(5, 0)];
    yield jobs;
    return [yield jobs[0], yield jobs[1], yield make(3, 0)];
  }
  const t = performance.now();
  assert.deepEqual(await runParallel(steps(), createPool(4, spawn)), [11, 12, 13]);
  assert.ok(performance.now() - t < 2000);
  assert.equal(log.stopped, 1);
  assert.equal(log.shared, 4, 'shared data is sent once per worker');
});

test('an error in a needed job is reported, and the pool stays usable', async () => {
  const { spawn } = fakeWorkers({ add }), pool = createPool(3, spawn), shared = { base: 0 };
  function* steps(x) { return yield job('add', add, shared, { x }); }
  await assert.rejects(runParallel(steps(-1), pool), /negative/);
  assert.equal(await runParallel(steps(2), pool), 2);
});

test('without working workers the jobs run in the calling thread', async () => {
  const { spawn, log } = fakeWorkers({ add }, { fail: true }), shared = { base: 1 };
  function* steps() { const jobs = [1, 2, 3, 4].map((x) => job('add', add, shared, { x })), out = []; yield jobs; for (const j of jobs) out.push(yield j); return out; }
  assert.deepEqual(await runParallel(steps(), createPool(3, spawn)), [2, 3, 4, 5]);
  assert.equal(log.ran.length, 0);
});

test('parallel analysis equals analysis in one thread', async () => {
  const stacks = [
    { width: 300, height: 240, noise: 10, seed: 2 }, // solved by the first model
    { width: 260, height: 200, noise: 90, seed: 3 }, // hardly solvable, so that other candidates are tried
  ];
  for (const spec of stacks) {
    const s = makeStack(spec), { spawn, log } = fakeWorkers(JOBS), pool = createPool(4, spawn), roi = { x: 0, y: 0, w: s.width, h: s.height };
    const angle = findDirection(s.gray, s.width, s.height, roi);
    assert.equal(await runParallel(findDirectionSteps(s.gray, s.width, s.height, roi), pool), angle);
    const input = { gray: s.gray, w: s.width, h: s.height, roi, angle };
    assert.deepEqual(await runParallel(analyzeSteps(input), pool), analyze(input));
    assert.ok(log.ran.includes('field') && log.ran.includes('tile'));
    if (spec.noise > 50) assert.ok(log.ran.includes('attempt'));
  }
});
