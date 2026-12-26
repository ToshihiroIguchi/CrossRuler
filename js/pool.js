// Workers that run jobs (core/steps.js) side by side.

/** @param spawn makes a worker that answers { type, args } with { result } or { error }, using the `shared` data sent before */
export function createPool(size, spawn) {
  const slots = Array.from({ length: size }, () => ({ worker: null, shared: null, task: null }));
  const queue = [];
  let broken = false;

  const inline = ({ job, resolve, reject }) => { try { resolve(job.run()); } catch (e) { reject(e); } };
  function stop(slot) {
    slot.worker?.terminate();
    Object.assign(slot, { worker: null, shared: null, task: null });
  }

  function open(slot) {
    const worker = slot.worker = spawn();
    worker.onmessage = ({ data }) => {
      if (slot.worker !== worker || !slot.task) return;
      const { resolve, reject } = slot.task;
      slot.task = null;
      if (data.error !== undefined) reject(new Error(data.error)); else resolve(data.result);
      pump();
    };
    // The worker could not start or ran out of memory: go on in this thread.
    worker.onerror = (e) => {
      e?.preventDefault?.();
      if (slot.worker !== worker) return;
      broken = true;
      const { task } = slot;
      stop(slot);
      if (task) inline(task);
      pump();
    };
  }

  function pump() {
    while (queue.length) {
      if (broken) { inline(queue.shift()); continue; }
      const { job } = queue[0], free = slots.filter((s) => !s.task);
      const slot = free.find((s) => s.worker && s.shared === job.shared) ?? free.find((s) => s.worker) ?? free[0];
      if (!slot) return;
      slot.task = queue.shift();
      if (!slot.worker) open(slot);
      if (slot.shared !== job.shared) { slot.shared = job.shared; slot.worker.postMessage({ shared: job.shared }); }
      slot.worker.postMessage({ type: job.type, args: job.args });
    }
  }

  return {
    run: (job) => new Promise((resolve, reject) => { queue.push({ job, resolve, reject }); pump(); }),
    /** Forget jobs whose results are no longer needed. */
    cancel(jobs) {
      const gone = new Set(jobs);
      for (let i = queue.length - 1; i >= 0; i--) if (gone.has(queue[i].job)) queue.splice(i, 1);
      for (const s of slots) if (s.task && gone.has(s.task.job)) stop(s);
      pump();
    },
  };
}
