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

test('the colours are chosen before the page is drawn, and every choice is offered', () => {
  assert.match(page.split('</head>')[0], /<script src="js\/theme.js"><\/script>/, 'not a module and not deferred');
  assert.deepEqual([...page.matchAll(/data-theme-choice="([^"]+)"/g)].map((m) => m[1]), ['system', 'light', 'dark']);
});

test('the page does not lead to other sites', () => assert.doesNotMatch(page, /(?:href|src)="(?:https?:)?\/\//));

test('every element the scripts look up exists once', () => {
  const ids = [...page.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const file of ['app.js', 'areas.js', 'batch-ui.js', 'dimensions.js', 'grains.js', 'report.js', 'sizer.js']) {
    const code = readFileSync(new URL(`../js/${file}`, import.meta.url), 'utf8');
    for (const [, id] of code.matchAll(/(?:\$|getElementById)\('([^']+)'\)/g)) assert.ok(ids.includes(id), `${file}: ${id}`);
  }
  for (const [, id] of page.matchAll(/data-popup="([^"]+)"/g)) assert.ok(ids.includes(id), id);
});
