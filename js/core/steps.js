// Long calculations are generators that hand out their independent parts as jobs. The same code can then run in one
// thread, or on several workers (js/pool.js), with the same result.
//   yield job     waits for the result of the job
//   yield [jobs]  announces jobs whose results will probably be asked for; workers can start them early

/** `shared` is data that several jobs have in common; it is sent to each worker once. fn has to be listed in jobs.js under `type`. */
export const job = (type, fn, shared, args) => ({ type, shared, args, run: () => fn(shared, args) });

/** Run in this thread; announced jobs are run only if they are needed. */
export function runSteps(steps) {
  let at = steps.next();
  while (!at.done) at = steps.next(Array.isArray(at.value) ? undefined : at.value.run());
  return at.value;
}

/** Run with a pool. Jobs that turn out not to be needed are stopped. */
export async function runParallel(steps, pool) {
  const started = new Map();
  const start = (j) => {
    if (!started.has(j)) {
      const result = pool.run(j);
      result.catch(() => {}); // an error counts only if the result is needed
      started.set(j, result);
    }
    return started.get(j);
  };
  try {
    let at = steps.next();
    while (!at.done) {
      if (Array.isArray(at.value)) { at.value.forEach(start); at = steps.next(); } else at = steps.next(await start(at.value));
    }
    return at.value;
  } finally { pool.cancel([...started.keys()]); }
}
