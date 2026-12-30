import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UNITS } from '../js/core/scale.js';

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

// Browser translators rewrite the visible text, which is also the value of an option that states none.
test('every option states its value', () => {
  const options = page.match(/<option\b[^>]*>/g);
  assert.ok(options.length > 5);
  for (const o of options) assert.match(o, /\bvalue="/, o);
});

test('the units offered are the known ones', () => {
  const units = page.match(/<select id="unit"[\s\S]*?<\/select>/)[0];
  assert.deepEqual([...units.matchAll(/value="([^"]*)"/g)].map((m) => m[1]), Object.keys(UNITS));
});

test('the page does not lead to other sites', () => assert.doesNotMatch(page, /(?:href|src)="(?:https?:)?\/\//));
