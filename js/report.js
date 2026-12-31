// Reports for printing. The browser's print dialog saves them as a PDF file, with sharp charts, searchable text and any script.
import { stamp } from './core/report.js';
import { el } from './charts.js';

export const table = (head, rows, cls) => el('table', { class: cls }, el('thead', {}, el('tr', {}, ...head.map((c) => el('th', { scope: 'col' }, c)))),
  el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, c instanceof Node ? c : String(c)))))));
export const dot = (cls, text) => el('span', {}, el('i', { class: `dot ${cls}` }), text);
export const legend = (...items) => el('p', { class: 'legend' }, ...items);

/** A copy of something shown on the page. Boxes to tick become words. */
export function copyOf(node) {
  const c = node.cloneNode(true);
  for (const n of [c, ...c.querySelectorAll('[id]')]) n.removeAttribute('id');
  c.querySelectorAll('input[type=checkbox]').forEach((b) => b.replaceWith(b.checked ? '' : '✕ '));
  return c;
}

const facts = (pairs) => el('dl', {}, ...pairs.flatMap(([name, value]) => [el('dt', {}, name), el('dd', {}, value)]));
const section = (title, ...nodes) => el('section', {}, el('h2', {}, title), ...nodes);

let clear = () => {};
/**
 * Print a report. The parts are, in this order: `facts` about the image, `notes` with warnings first, `results`, `picture`
 * (a blob) with its `key` to the colours, `more` as lists of a heading and nodes, `settings`, and `terms` that explain the values.
 * `file` is the name offered for the PDF file.
 * The report stays until the page is used again: some browsers go on while the print window is open, and may even tell that
 * printing is over before they have laid out the pages.
 */
export async function printReport({ title, file, facts: about, notes = [], results, picture, key, more = [], settings, terms = [] }) {
  clear();
  const root = document.getElementById('report'), url = picture && URL.createObjectURL(picture), before = document.title;
  const warned = notes.filter((n) => n.startsWith('⚠')), other = notes.filter((n) => !n.startsWith('⚠'));
  root.replaceChildren(
    el('h1', {}, title), facts([...about, ['Report created', `${stamp(new Date())} with CrossRuler`]]),
    ...(notes.length ? [section('Notes', el('ul', {}, ...[...warned, ...other].map((n) => el('li', { class: n.startsWith('⚠') && 'warned' }, n))))] : []),
    section('Results', ...results),
    ...(url ? [section('Measured image', el('img', { class: 'main', src: url, alt: '' }), ...(key ? [key] : []))] : []),
    ...more.map(([name, ...nodes]) => section(name, ...nodes)),
    section('Settings', facts(settings)),
    ...(terms.length ? [section('Terms', facts(terms))] : []));
  clear = () => {
    for (const type of ['pointerdown', 'keydown']) removeEventListener(type, clear, true);
    root.replaceChildren(); document.title = before; if (url) URL.revokeObjectURL(url);
    clear = () => {};
  };
  try {
    await Promise.all([...root.querySelectorAll('img')].map((i) => i.decode()));
    document.title = file; // browsers take the file name from it
    window.print();
    for (const type of ['pointerdown', 'keydown']) addEventListener(type, clear, true);
  } catch (e) { clear(); throw e; }
}
