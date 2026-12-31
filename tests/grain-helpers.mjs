// Shared by the tests of densely packed grains and of separate particles.
import { readFileSync } from 'node:fs';
import { GRAIN } from '../js/core/grains.js';
import { equivalentDiameter, measureRegions } from '../js/core/grain-edit.js';
import { readModel } from '../js/core/network.js';

export const loadModel = (name) => {
  const file = readFileSync(new URL(`../js/core/${name}.model`, import.meta.url));
  return readModel(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
};
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/** Share of true and of found grains with a partner that covers the same pixels by more than half, and the error of the mean diameter. */
export function compareGrains(s, { labels, kind }) {
  const found = new Map(measureRegions(labels, s.width, s.height, kind).map((r) => [r.id, r])), common = new Map();
  labels.forEach((l, i) => { const k = `${l} ${s.labels[i]}`; common.set(k, (common.get(k) ?? 0) + 1); });
  const truth = s.grains.filter((g) => g.area && !g.border), inner = [...found.values()].filter((r) => r.kind === GRAIN && !r.cut);
  let hitTruth = 0, hitFound = 0;
  common.forEach((n, k) => {
    const [a, b] = k.split(' ').map(Number), r = found.get(a), g = s.grains[b];
    if (g && r.kind === GRAIN && n / (r.area + g.area - n) > 0.5) { hitTruth += !g.border; hitFound += !r.cut; }
  });
  return { recall: hitTruth / truth.length, precision: hitFound / inner.length, size: mean(inner.map((r) => equivalentDiameter(r.area))) / mean(truth.map((g) => equivalentDiameter(g.area))) - 1 };
}
