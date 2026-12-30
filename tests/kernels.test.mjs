import './kernels.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as reference from './reference.mjs';
import { sourceHash } from '../tools/wasm-source.mjs';
import { runNetwork, solveField, withProfiles } from '../js/core/kernels.js';
import { makeBlur } from '../js/core/image.js';
import { layerFieldSteps } from '../js/core/field.js';
import { joinTracks } from '../js/core/measure.js';
import { runSteps } from '../js/core/steps.js';
import { rng } from '../js/core/forest.js';
import { makeStack } from '../js/core/synthetic.js';

const noise = (n, seed, scale = 1) => { const rand = rng(seed); return Float32Array.from({ length: n }, () => scale * (rand() - 0.5)); };
const holes = (n, seed) => { const rand = rng(seed); return Uint8Array.from({ length: n }, () => (rand() < 0.9 ? 1 : 0)); };

test('kernels.wasm was built from the current Rust sources', () => {
  const built = readFileSync(new URL('../wasm/built-from.txt', import.meta.url), 'utf8').trim();
  assert.equal(built, sourceHash(), 'run "npm run build" and commit js/core/kernels.wasm');
});

test('blurring equals the plain version', () => {
  for (const [w, h] of [[61, 47], [8, 90], [130, 5]]) for (const [su, sv] of [[1, 1], [3, 0.7], [0.01, 2], [12, 12], [30, 0.8], [5, 0]]) {
    const img = noise(w * h, 3, 200), mask = holes(w * h, 4);
    assert.deepEqual(makeBlur(mask, w, h, su, sv)(img), reference.makeBlur(mask, w, h, su, sv)(img), `${w} x ${h}, ${su} and ${sv}`);
  }
});

test('the labelling grid equals the plain version', () => {
  for (const [w, h] of [[40, 30], [7, 50], [1, 20], [33, 1], [8, 4], [8, 5], [9, 9], [41, 31], [30, 40]]) {
    const evidence = noise(w * h, 5, 6), a = solveField(evidence, w, h, 2, 1.5, 15), b = reference.solveField(evidence, w, h, 2, 1.5, 15).belief;
    assert.ok(a.every((x, i) => Math.abs(x - b[i]) < 1e-3 && (Math.abs(b[i]) < 1e-3 || x > 0 === b[i] > 0)), `${w} x ${h}`);
  }
});

test('labels, price and correlation length equal the plain version', () => {
  for (const [columns, shading] of [[300, true], [60, true], [300, false]]) {
    const s = makeStack({ width: 200, height: 160, noise: 12, seed: 6 }), { width: w, height: h } = s, mask = holes(w * h, 7), how = { columns, shading, sigma: 40 };
    const a = runSteps(layerFieldSteps(s.gray, s.gray, mask, w, h, how)), b = reference.layerField(s.gray, s.gray, mask, w, h, how);
    assert.deepEqual(a.label, b.label);
    for (const key of ['margin', 'len', 'info', 'cost', 'k', 'gw']) assert.equal(a[key], b[key], key);
  }
});

test('profiles equal the plain version', () => {
  const w = 50, h = 40, planes = [noise(w * h, 8), noise(w * h, 9)], mask = holes(w * h, 10).map((m, i) => (i % w < 4 ? 0 : m));
  withProfiles(planes, mask, w, h, (profileAt) => {
    for (const u of [0, 3, 25, 49]) for (const half of [0, 1, 10]) assert.deepEqual(profileAt(planes, u, half), reference.profileAt(planes, mask, w, h, u, half));
  });
});

test('pieces of layers are joined like in the plain version', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const rand = rng(seed), tracks = [];
    for (let layer = 0; layer < 6; layer++) for (let line = 0; line < 120;) {
      const samples = [], stop = line + 1 + Math.floor(rand() * 50), jump = line > 60 ? 9 * (seed % 3) : 0;
      for (; line < Math.min(120, stop); line++) if (rand() < 0.9) samples.push({ line, start: 10 * layer + jump + rand(), end: 10 * layer + jump + 8 + rand() });
      line += Math.floor(rand() * 45);
      if (samples.length) tracks.push({ phase: 1 + (layer % 2), samples });
    }
    const plain = structuredClone(tracks);
    assert.deepEqual(joinTracks(tracks, 30), reference.joinTracks(plain, 30), `seed ${seed}`);
  }
});

test('the network equals the plain version', () => {
  const widths = [8, 16, 24], planes = 3; let size = 0, last = 1;
  for (const c of widths) { size += c * (1 + 9 * last) + c * (1 + 9 * c); last = c; }
  for (const c of [16, 8]) { size += c * (1 + 9 * (last + c)) + c * (1 + 9 * c); last = c; }
  const net = { widths, planes, weights: noise(size + planes * (1 + last), 11, 0.6) };
  for (const [w, h] of [[16, 12], [4, 20], [28, 8]]) {
    const img = noise(w * h, 12, 4);
    assert.deepEqual(runNetwork(img, w, h, net), reference.network(img, w, h, net), `${w} x ${h}`);
  }
});
