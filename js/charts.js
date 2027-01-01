// Small SVG charts. Text goes through textContent only.
import { geometric, histogram, logTicks, niceStep, normalPlot, normalQuantile } from './core/stats.js';

const NS = 'http://www.w3.org/2000/svg';
export function el(tag, attrs = {}, ...children) {
  const svg = ['svg', 'g', 'rect', 'line', 'path', 'circle', 'text'].includes(tag);
  const e = svg ? document.createElementNS(NS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== false) e.setAttribute(k, v === true ? '' : v);
  e.append(...children);
  return e;
}

const tip = () => document.getElementById('tip');
/**
 * Show a text beside the pointer, or beside the element when it is reached with the keyboard. Instead of a text it can be
 * a function of the pointer event, which returns null where there is nothing to say.
 */
export function hint(node, text) {
  const show = (x, y, below) => {
    const t = tip();
    t.textContent = text; t.hidden = false;
    const top = y - t.offsetHeight - 10;
    t.style.left = `${Math.max(4, Math.min(innerWidth - t.offsetWidth - 8, x + 12))}px`;
    t.style.top = `${top >= 4 ? top : below + 18}px`;
  }, hide = () => { tip().hidden = true; };
  const write = text;
  if (typeof write === 'function') node.addEventListener('pointermove', (e) => { text = write(e); if (text === null) hide(); else show(e.clientX, e.clientY, e.clientY); });
  else node.addEventListener('pointermove', (e) => show(e.clientX, e.clientY, e.clientY));
  node.addEventListener('focus', () => { if (node.matches(':focus-visible')) { const r = node.getBoundingClientRect(); show(r.left, r.top, r.bottom - 10); } });
  for (const e of ['pointerleave', 'pointerdown', 'blur']) node.addEventListener(e, hide);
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

const THICKNESS = { quantity: 'thickness', of: 'measurements' };
const capital = (s) => s[0].toUpperCase() + s.slice(1);

export function histogramChart(values, name, cls, unit, median, { quantity, of } = THICKNESS) {
  const W = 420, H = 210, L = 44, R = 10, T = 14, B = 38;
  const { start, step, counts } = histogram(values), end = start + step * counts.length;
  const max = Math.max(...counts, 1), yt = ticks(0, max, 4).filter(Number.isInteger);
  const x = (v) => L + ((v - start) / (end - start)) * (W - L - R), y = (c) => H - B - (c / max) * (H - T - B);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Histogram of ${name} ${quantity}, ${values.length} ${of}` });
  for (const t of yt) svg.append(el('line', { class: 'grid', x1: L, x2: W - R, y1: y(t), y2: y(t) }), el('text', { x: L - 6, y: y(t) + 4, 'text-anchor': 'end' }, String(t)));
  const w = (W - L - R) / counts.length, gap = Math.min(2, w * 0.2);
  counts.forEach((c, i) => {
    const x0 = x(start) + i * w + gap / 2, bw = w - gap, h = H - B - y(c), r = Math.min(4, bw / 2, h);
    const g = el('g');
    if (c) g.append(el('path', { class: `mark ${cls}`, d: `M${x0},${H - B}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z` }));
    g.append(el('rect', { class: 'hit', x: x0 - gap / 2, y: T, width: w, height: H - T - B }));
    svg.append(hint(g, `${fmt(start + i * step)} – ${fmt(start + (i + 1) * step)} ${unit}\n${c} ${of}`));
  });
  svg.append(el('line', { class: 'base', x1: L, x2: W - R, y1: H - B, y2: H - B }));
  for (const t of ticks(start, end, 6)) svg.append(el('text', { x: x(t), y: H - B + 15, 'text-anchor': 'middle' }, fmt(t)));
  const right = x(median) > W * 0.75;
  svg.append(el('line', { class: 'median', x1: x(median), x2: x(median), y1: T - 4, y2: H - B }),
    el('text', { x: x(median) + (right ? -5 : 5), y: T + 2, 'text-anchor': right ? 'end' : 'start' }, `median ${fmt(median)}`),
    el('text', { x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle' }, `${capital(quantity)} (${unit})`));
  return el('figure', {}, el('figcaption', {}, `${name}: ${quantity} distribution`), svg);
}

/**
 * Normal probability plot of all measurements, on the axis of their histogram, or log-normal with a logarithmic axis.
 * Null if they are too few or all equal.
 *
 * With `pick`, every point stands for one of the `values`, which are then sorted: `pick.left` has the values that do not
 * count, drawn hollow on the axis and at its end if they lie beyond it, `pick.hover(rank, left)` is called with the point
 * under the pointer, or null, and `pick.click(rank, left)` when it is clicked. `left` tells which of the two lists is meant.
 */
export function normalChart(values, name, cls, unit, { mean, sd }, { quantity, of, log = false, pick } = THICKNESS) {
  const points = normalPlot(values);
  if (!points.length) return null;
  const W = 420, H = 210, L = 44, R = 10, T = 14, B = 38;
  const Z = points.at(-1).z * 1.05, to = log ? Math.log : (v) => v, from = log ? Math.exp : (v) => v, kind = log ? 'log-normal' : 'normal', g = log && geometric(values);
  let start, end;
  if (log) { const lo = points[0].value, hi = points.at(-1).value, pad = (hi / lo) ** 0.04; start = lo / pad; end = hi * pad; } else { const b = histogram(values); start = b.start; end = b.start + b.step * b.counts.length; }
  const middle = log ? Math.log(g.mean) : mean, spread = log ? Math.log(g.sd) : sd; // of the line, on the scale of the axis
  const x = (v) => L + ((to(v) - to(start)) / (to(end) - to(start))) * (W - L - R), y = (z) => T + ((Z - z) / (2 * Z)) * (H - T - B);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${capital(kind)} probability plot of ${name} ${quantity}, ${values.length} ${of}` });
  for (const p of [0.01, 0.1, 1, 10, 50, 90, 99, 99.9, 99.99]) {
    const z = normalQuantile(p / 100);
    if (Math.abs(z) < Z) svg.append(el('line', { class: 'grid', x1: L, x2: W - R, y1: y(z), y2: y(z) }), el('text', { x: L - 6, y: y(z) + 4, 'text-anchor': 'end' }, `${p} %`));
  }
  svg.append(el('line', { class: 'base', x1: L, x2: W - R, y1: H - B, y2: H - B }));
  for (const t of log ? logTicks(start, end) : ticks(start, end, 6)) {
    if (log) svg.append(el('line', { class: 'grid', x1: x(t), x2: x(t), y1: T, y2: H - B }));
    svg.append(el('text', { x: x(t), y: H - B + 15, 'text-anchor': 'middle' }, fmt(t)));
  }
  points.forEach(({ value, p, z }, i) => {
    const top = i < points.length - 1 ? y((z + points[i + 1].z) / 2) : T, bottom = i ? y((z + points[i - 1].z) / 2) : H - B;
    const spot = el('circle', { class: `mark ${cls}`, cx: x(value), cy: y(z), r: 2.5 });
    if (pick) { svg.append(spot); return; }
    const mark = el('g', {}, spot, el('rect', { class: 'hit', x: L, y: top, width: W - L - R, height: bottom - top }));
    svg.append(hint(mark, `${fmt(p * 100)} % of the ${of}\nup to ${fmt(value)} ${unit}`));
  });
  const z0 = Math.max(-Z, (to(start) - middle) / spread), z1 = Math.min(Z, (to(end) - middle) / spread), left = x(from(middle)) > (L + W - R) / 2;
  svg.append(el('line', { class: 'normal', x1: x(from(middle + z0 * spread)), x2: x(from(middle + z1 * spread)), y1: y(z0), y2: y(z1) }),
    el('text', { x: left ? L + 6 : W - R - 4, y: left ? T + 12 : H - B - 8, 'text-anchor': left ? 'start' : 'end' }, log ? `line: log-normal, geometric mean ${fmt(g.mean)} ${unit}, geometric SD ${fmt(g.sd, 3)}` : 'line: normal, same mean and SD'),
    el('text', { x: (L + W - R) / 2, y: H - 4, 'text-anchor': 'middle' }, `${capital(quantity)} (${unit})`));
  if (pick) {
    const spots = points.map(({ value, rank, p, z }, i) => ({ rank, left: false, x: x(value), y: y(z), node: svg.querySelectorAll('.mark')[i], text: `${capital(quantity)} ${fmt(value)} ${unit}\n${fmt(p * 100)} % of the ${of} are up to this size\nClick to leave it out` }));
    pick.left.forEach((value, rank) => {
      const at = Math.min(W - R, Math.max(L, x(value))), node = el('circle', { class: 'mark out', cx: at, cy: H - B, r: 3.5 });
      svg.append(node); spots.push({ rank, left: true, x: at, y: H - B, node, text: `${capital(quantity)} ${fmt(value)} ${unit}\nLeft out by hand\nClick to count it again` });
    });
    let on = null;
    const set = (s) => { if (s === on) return; on?.node.classList.remove('on'); s?.node.classList.add('on'); on = s; svg.classList.toggle('pick', !!s); if (s) pick.hover(s.rank, s.left); else pick.hover(null); };
    /** The point closest to the pointer, if it is close enough. */
    const under = (e) => {
      const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse()), away = spots.map((s) => Math.hypot(s.x - q.x, s.y - q.y)), i = away.indexOf(Math.min(...away));
      return away[i] <= 8 ? spots[i] : null;
    };
    hint(svg, (e) => { set(under(e)); return on && on.text; });
    svg.addEventListener('pointerleave', () => set(null));
    svg.addEventListener('click', (e) => { const s = under(e); if (s) { set(null); pick.click(s.rank, s.left); } });
  }
  return el('figure', {}, el('figcaption', {}, `${name}: ${kind} probability plot`), svg);
}

/** Histogram and probability plot of one phase, side by side. `stats` is the summary of the values. */
export function distributionCharts(values, name, cls, unit, stats, what = THICKNESS) {
  const charts = [histogramChart(values, name, cls, unit, stats.median, what), normalChart(values, name, cls, unit, stats, what)];
  return el('div', { class: 'pair' }, ...charts.filter(Boolean));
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
