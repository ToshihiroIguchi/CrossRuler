import test from 'node:test';
import assert from 'node:assert/strict';
import { layerSettings, readNote, regionText, scaleText, stamp } from '../js/core/report.js';

const get = (pairs, name) => pairs.find(([n]) => n === name)?.[1];

test('date and time have a fixed form', () => assert.equal(stamp(new Date(2024, 0, 5, 7, 9)), '2024-01-05 07:09'));

test('the region is named as a whole or by its place', () => {
  assert.equal(regionText({ x: 0, y: 0, w: 90, h: 60 }, 90, 60), 'whole image');
  assert.equal(regionText({ x: 0, y: 0, w: 90, h: 50 }, 90, 60), '90 × 50 px, from x = 0, y = 0');
});

test('the scale tells where it comes from', () => {
  const p = { sx: 0.02, sy: 0.02, unit: 'µm' }, bar = { bar: 100, barLength: '2' };
  assert.equal(scaleText(p, { ...bar }), '1 px = 0.02 µm, from a scale line of 100 px for 2 µm');
  assert.equal(scaleText(p, { ...bar, entered: true, fromFile: true }), '1 px = 0.02 µm, read from the file');
  assert.equal(scaleText(p, { entered: true }), '1 px = 0.02 µm, entered by hand');
  assert.equal(scaleText(p, { bar: null }), '1 px = 0.02 µm', 'an unknown source is not made up');
  assert.equal(scaleText({ sx: 1, sy: 1, unit: 'px' }, {}), 'not set, lengths are in pixels');
  assert.match(scaleText({ ...p, sy: 0.025 }, { entered: true }), /vertical distances multiplied by 1\.25$/);
  assert.equal(scaleText({ ...p, read: '2 µm' }, { ...bar }), '1 px = 0.02 µm, from a scale line of 100 px for 2 µm, read automatically and not confirmed');
});

test('a scale that was only read asks to be checked', () => {
  const p = { sx: 0.02, sy: 0.02, unit: 'µm' };
  assert.match(readNote({ ...p, read: '2 µm' }), /^⚠ .*stands for 2 µm\. Check/);
  assert.equal(readNote({ ...p, read: '' }), '');
  assert.equal(readNote({ sx: 1, sy: 1, unit: 'px' }), '');
});

test('settings of the layer analysis are written out', () => {
  const o = { lines: 200, lineWidth: 5, minThickness: 0, smoothAlong: 8, flatten: true, flattenSigma: 0, voidLevel: 0, blurCorrection: true, brightIsA: false };
  const s = layerSettings(o);
  assert.match(get(s, 'Phases'), /phase A is darker/);
  assert.equal(get(s, 'Ignore layers thinner than'), 'automatic');
  assert.equal(get(s, 'Remove shading'), 'yes, radius automatic');
  assert.equal(get(s, 'Defects'), undefined);
  assert.equal(get(s, 'Layers that look double'), undefined);
  assert.equal(get(layerSettings({ ...o, double: 'A' }), 'Layers that look double'), 'phase A, measured as one layer each');
  const d = layerSettings(o, {}, true);
  assert.match(get(d, 'Phases'), /between coloured lines, phase A is darker/);
  for (const name of ['Smoothing along layers', 'Remove shading', 'Correct for image blur']) assert.equal(get(d, name), undefined, name);
  const t = layerSettings({ ...o, flatten: false, voidLevel: 40, minThickness: 3 }, { phases: true, ignored: true });
  assert.equal(get(t, 'Phases'), 'learned from strokes');
  assert.ok(get(t, 'Defects'));
  assert.equal(get(t, 'Remove shading'), 'no');
  assert.equal(get(t, 'Voids are darker than'), '40 of 255');
  assert.equal(get(t, 'Ignore layers thinner than'), '3 px');
});
