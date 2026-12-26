// Everything that a worker of the pool can be asked to do.
import { runField } from './kernels.js';
import { attemptJob } from './analyze.js';
import { stripesJob, tileJob } from './direction.js';

export const JOBS = { field: runField, attempt: attemptJob, stripes: stripesJob, tile: tileJob };
