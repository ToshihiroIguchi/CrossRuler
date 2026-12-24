// Small SVG charts. Text goes through textContent only.
import { histogram, niceStep } from './core/stats.js';

const NS = 'http://www.w3.org/2000/svg';
export function el(tag, attrs = {}, ...children) {
  const svg = ['svg', 'g', 'rect', 'line', 'path', 'circle', 'text'].includes(tag);
  const e = svg ? document.createElementNS(NS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== false) e.setAttribute(k, v === true ? '' : v);
  e.append(...children);
  return e;
}

const tip = () => document.getElementById('tip');
export function hint(node, text) {
  node.addEventListener('pointermove', (e) => {
    const t = tip();
    t.textContent = text; t.hidden = false;
    t.style.left = `${Math.min(innerWidth - t.offsetWidth - 8, e.clientX + 12)}px`;
    t.style.top = `${Math.max(4, e.clientY - t.offsetHeight - 10)}px`;
  });
  node.addEventListener('pointerleave', () => { tip().hidden = true; });
  return node;
}

export const fmt = (x, digits = 4) => {
  if (!Number.isFinite(x)) return '–';
  const a = Math.abs(x);
  return a !== 0 && (a < 1e-3 || a >= 1e6) ? x.toExponential(2) : String(+x.toPrecision(digits));
};

function ticks(lo, hi, n) {
  const s = niceStep((hi - lo) / n || 1), out = [];
  for (let k = Math.ceil(lo / s - 1e-9); k * s <= hi + s * 1e-9; k++) out.push(+(k * s).toPrecision(12));
  return out;
}

export function histogramChart(values, name, cls, unit, median) {
  const W = 420, H = 210, L = 44, R = 10, T = 14, B = 38;
  const { start, step, counts } = histogram(values), end = start + step * counts.length;
  const max = Math.max(...counts, 1), yt = ticks(0, max, 4).filter(Number.isInteger);
  const x = (v) => L + ((v - start) / (end - start)) * (W - L - R), y = (c) => H - B - (c / max) * (H - T - B);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Histogram of ${name} thickness, ${values.length} measurements` });
  for (const t of yt) svg.append(el('line', { class: 'grid', x1: L, x2: W - R, y1: y(t), y2: y(t) }), el('text', { x: L - 6, y: y(t) + 4, 'text-anchor': 'end' }, String(t)));
  const w = (W - L - R) / counts.length, gap = Math.min(2, w * 0.2);
  counts.forEach((c, i) => {
    const x0 = x(start) + i * w + gap / 2, bw = w - gap, h = H - B - y(c), r = Math.min(4, bw / 2, h);
    const g = el('g');
    if (c) g.append(el('path', { class: `mark ${cls}`, d: `M${x0},${H - B}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z` }));
    g.append(el('rect', { class: 'hit', x: x0 - gap / 2, y: T, width: w, height: H - T - B }));
    svg.append(hint(g, `${fmt(start + i * step)} – ${fmt(start + (i + 1) * step)} ${unit}\n${c} measurements`));
  });
  svg.append(el('line', { class: 'base', x1: L, x2: W - R, y1: H - B, y2: H - B }));
  for (const t of ticks(start, end, 6)) svg.append(el('text', { x: x(t), y: H - B + 15, 'text-anchor': 'middle' }, fmt(t)));
  const right = x(median) > W * 0.75;
  svg.append(el('line', { class: 'median', x1: x(median), x2: x(median), y1: T - 4, y2: H - B }),
    el('text', { x: x(median) + (right ? -5 : 5), y: T + 2, 'text-anchor': right ? 'end' : 'start' }, `median ${fmt(median)}`),
    el('text', { x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle' }, `Thickness (${unit})`));
  return el('figure', {}, el('figcaption', {}, `${name}: thickness distribution`), svg);
}

/** Mean and standard deviation of every layer in stacking order. */
export function layerChart(layers, names, unit, onHover) {
  const W = 900, H = 230, L = 50, R = 10, T = 10, B = 38, n = layers.length;
  const max = Math.max(...layers.map((l) => l.mean + (l.sd || 0))) * 1.05 || 1;
  const x = (i) => L + ((i + 0.5) / n) * (W - L - R), y = (v) => H - B - (v / max) * (H - T - B);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Mean thickness of each layer in stacking order' });
  for (const t of ticks(0, max, 4)) svg.append(el('line', { class: 'grid', x1: L, x2: W - R, y1: y(t), y2: y(t) }), el('text', { x: L - 6, y: y(t) + 4, 'text-anchor': 'end' }, fmt(t)));
  svg.append(el('line', { class: 'base', x1: L, x2: W - R, y1: H - B, y2: H - B }));
  const every = Math.ceil(n / 22), r = Math.max(4, Math.min(5, 200 / n));
  layers.forEach((l, i) => {
    const c = l.phase === 'A' ? 'a' : 'b', g = el('g');
    if (l.sd > 0) g.append(el('line', { class: `s${c}`, 'stroke-width': 2, x1: x(i), x2: x(i), y1: y(l.mean + l.sd), y2: y(Math.max(0, l.mean - l.sd)) }));
    g.append(el('circle', { class: `mark f${c} ring`, cx: x(i), cy: y(l.mean), r }),
      el('rect', { class: 'hit', x: x(i) - (W - L - R) / n / 2, y: T, width: (W - L - R) / n, height: H - T - B }));
    hint(g, `${l.id} (${names[l.phase]})\nmean ${fmt(l.mean)} ${unit}\nSD ${fmt(l.sd)} ${unit}`);
    g.addEventListener('pointerenter', () => onHover(l.id));
    g.addEventListener('pointerleave', () => onHover(null));
    svg.append(g);
    if (i % every === 0) svg.append(el('text', { x: x(i), y: H - B + 15, 'text-anchor': 'middle' }, l.id));
  });
  svg.append(el('text', { x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle' }, 'Layer, in stacking order'));
  const legend = el('div', { class: 'legend' }, ...['A', 'B'].map((p) => el('span', {}, el('i', { class: `dot ${p.toLowerCase()}` }), names[p])));
  return el('figure', { class: 'full' }, el('figcaption', {}, `Layer thickness, mean ± SD (${unit})`), legend, svg);
}
