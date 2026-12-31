// Everything that a worker of the pool can be asked to do.
import { runField } from './kernels.js';
import { attemptJob } from './analyze.js';
import { areaSamplesJob, areaTileJob } from './areas.js';
import { stripesJob, tileJob } from './direction.js';
import { outlineJob } from './grains.js';
import { labelJob } from './labels.js';
import { networkJob } from './network.js';
import { particleJob } from './particles.js';

export const JOBS = { field: runField, attempt: attemptJob, stripes: stripesJob, tile: tileJob, network: networkJob, label: labelJob, outline: outlineJob, particles: particleJob, areaSamples: areaSamplesJob, areaTile: areaTileJob };
