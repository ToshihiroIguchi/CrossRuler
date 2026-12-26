// Imported first by every test file that uses the core.
import { readFileSync } from 'node:fs';
import { loadKernels } from '../js/core/kernels.js';

await loadKernels(readFileSync(new URL('../js/core/kernels.wasm', import.meta.url)));
