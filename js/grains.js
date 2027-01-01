// Sizes of densely packed grains and of separate particles: finding the outlines, correcting them, the results beside and below the image, and output.
import { BACKGROUND, GRAIN, LETTERING, PORE } from './core/grains.js';
import { equivalentDiameter, joinRegions, measureRegions, outlineOf, outlinesOf, splitRegion } from './core/grain-edit.js';
import { areaWeighted, geometric, sizePercentiles, summarize } from './core/stats.js';
import { distributionCharts, el, fmt } from './charts.js';
import { csv, download } from './export.js';
import { readNote, regionText } from './core/report.js';
import { dot, legend, table } from './report.js';

const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const OUTLINE = '#ff5a1f', TOOLS = ['join', 'split', 'omit'];
const FILL = { pore: [40, 110, 255, 130], lettering: [60, 200, 90, 130], cut: [0, 0, 0, 110], omitted: [0, 0, 0, 190] };
const UNSURE = { packed: 0.82, separate: 0.75 }; // clarity below which outlines were often wrong in the images used for development
const NOUN = { packed: 'grain', separate: 'particle' };

/** The state is kept in `S.grains`, null until grains were found, so that it goes with its image. */
export function initGrains({ $, S, view, ask, pixelSize, setBusy, fail, copy, base, tick, token }) {
  let hover = -1, form = 'packed', marked = null; // the one whose point in the plot is under the pointer, as { labels, path, at, r }
  const scale = (g) => [g.roi.w / g.w, g.roi.h / g.h];
  const toLabels = (g, [x, y]) => { const [fx, fy] = scale(g); return [(x + 0.5 - g.roi.x) / fx - 0.5, (y + 0.5 - g.roi.y) / fy - 0.5]; };
  function regionAt(p) {
    const g = S.grains; if (!g || !p) return -1;
    const [x, y] = toLabels(g, p).map(Math.round);
    return x < 0 || y < 0 || x >= g.w || y >= g.h ? -1 : g.labels[y * g.w + x];
  }

  /** Measure and draw anew after a change of the outlines. */
  function update() {
    const g = S.grains;
    g.regions = measureRegions(g.labels, g.w, g.h, g.kind);
    g.path = new Path2D(); const o = outlinesOf(g.labels, g.w, g.h);
    for (let i = 0; i < o.length; i += 4) { g.path.moveTo(o[i], o[i + 1]); g.path.lineTo(o[i + 2], o[i + 3]); }
    paint();
  }
  function paint() {
    const g = S.grains, colour = new Array(g.kind.length).fill(null), c = new OffscreenCanvas(g.w, g.h), t = c.getContext('2d'), d = t.createImageData(g.w, g.h);
    for (const r of g.regions) colour[r.id] = r.kind === PORE ? FILL.pore : r.kind === LETTERING ? FILL.lettering : g.omitted.has(r.id) ? FILL.omitted : r.cut ? FILL.cut : null;
    g.labels.forEach((l, i) => { if (colour[l]) d.data.set(colour[l], 4 * i); });
    t.putImageData(d, 0, 0); g.fill = c;
  }

  async function find() {
    if (S.busy) return;
    const now = token(), wanted = form, bar = $('grainProgress'), roi = { ...S.roi };
    setBusy(true); $('error').textContent = ''; bar.hidden = false; bar.firstElementChild.value = 0;
    try {
      const r = await ask('grains', { roi, form: wanted }, (v) => { bar.firstElementChild.value = v; bar.lastElementChild.textContent = `${Math.round(100 * v)} %`; });
      if (now !== token()) return;
      S.grains = { roi, form: wanted, w: r.w, h: r.h, labels: r.labels, kind: r.kind, clarity: r.clarity, omitted: new Set(), undo: [], edits: 0 };
      update(); show();
    } catch (e) { fail(e); } finally { setBusy(false); bar.hidden = true; }
  }

  // ---------- correcting ----------
  function change(edit) {
    const g = S.grains, before = { at: tick(), labels: g.labels, kind: g.kind, omitted: new Set(g.omitted) };
    if (!edit(g)) return;
    g.undo.push(before); if (g.undo.length > 20) g.undo.shift();
    g.edits++; update(); show();
  }
  const toggle = (id) => change((g) => { if (!g.omitted.delete(id)) g.omitted.add(id); return true; });
  function undo() {
    const g = S.grains; if (!g?.undo.length) return;
    const { labels, kind, omitted } = g.undo.pop();
    Object.assign(g, { labels, kind, omitted }); g.edits--; update(); show();
  }
  /** A click or a drag from a to b with one of the tools. Returns whether it was used here. */
  function drag(a, b) {
    if (!TOOLS.includes(S.tool)) return false;
    if (!S.grains || !b) return true;
    const from = regionAt(a), to = regionAt(b), middle = regionAt([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]), { kind } = S.grains;
    if ((S.tool === 'split' ? [middle] : [from, to]).some((id) => kind[id] === BACKGROUND)) { $('status').textContent = 'That is background.'; return true; }
    if (S.tool === 'omit' && to >= 0) toggle(to);
    if (S.tool === 'join' && from >= 0 && to >= 0 && from !== to) change((g) => { Object.assign(g, joinRegions(g, from, to)); g.omitted.delete(to); return true; });
    if (S.tool === 'split') change((g) => { const s = splitRegion(g, g.w, g.h, toLabels(g, a), toLabels(g, b)); if (s) Object.assign(g, s); return !!s; });
    return true;
  }

  // ---------- drawing ----------
  /** `plain` leaves out the region, `all` draws everything whatever is hidden on the screen. */
  function draw(ctx, px, plain = false, all = false) {
    const g = S.grains, { img, roi } = S;
    if (!plain) {
      ctx.fillStyle = '#0007'; ctx.beginPath(); ctx.rect(-0.5, -0.5, img.w, img.h); ctx.rect(roi.x - 0.5, roi.y - 0.5, roi.w, roi.h); ctx.fill('evenodd');
      ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 1.5 * px; ctx.strokeRect(roi.x - 0.5, roi.y - 0.5, roi.w, roi.h);
    }
    if (g) {
      const [fx, fy] = scale(g);
      ctx.save(); ctx.translate(g.roi.x - 0.5, g.roi.y - 0.5); ctx.scale(fx, fy); ctx.translate(0.5, 0.5);
      ctx.imageSmoothingEnabled = false;
      if (all || $('showFill').checked) ctx.drawImage(g.fill, -0.5, -0.5);
      if (all || $('showOutlines').checked) { ctx.lineWidth = 1.5 * px / Math.sqrt(fx * fy); ctx.strokeStyle = OUTLINE; ctx.stroke(g.path); }
      if (!plain && marked?.labels === g.labels) {
        const fine = px / Math.sqrt(fx * fy);
        for (const [width, colour] of [[6, '#000c'], [3, '#ffd34d']]) { ctx.lineWidth = width * fine; ctx.strokeStyle = colour; ctx.stroke(marked.path); }
      }
      ctx.restore();
      if (!plain && marked?.labels === g.labels) { // a ring, so that small ones are found too
        for (const [width, colour] of [[4, '#000a'], [2, '#ffd34d']]) { ctx.beginPath(); ctx.arc(...marked.at, marked.r + 12 * px, 0, 7); ctx.lineWidth = width * px; ctx.strokeStyle = colour; ctx.stroke(); }
      }
    }
    if (S.drag && (S.tool === 'join' || S.tool === 'split')) { ctx.beginPath(); ctx.moveTo(...S.drag.a); ctx.lineTo(...S.drag.b); ctx.lineWidth = 2 * px; ctx.strokeStyle = '#ffd34d'; ctx.stroke(); }
  }

  // ---------- results ----------
  function results() {
    const g = S.grains, p = pixelSize(), [fx, fy] = scale(g), unit = p.unit, area = fx * fy * p.sx * p.sy;
    const grains = g.regions.filter((r) => r.kind === GRAIN).map((r) => ({ ...r, area: r.area * area, diameter: equivalentDiameter(r.area * area), used: !r.cut && !g.omitted.has(r.id) }));
    const used = grains.filter((r) => r.used), of = (k) => g.regions.reduce((s, r) => s + (r.kind === k ? r.area : 0), 0);
    return { grains, used, unit, stats: summarize(used.map((r) => r.diameter)), byArea: areaWeighted(used.map((r) => r.diameter)), percentiles: sizePercentiles(used.map((r) => r.diameter)), porosity: of(PORE) / (of(PORE) + of(GRAIN) || 1), cover: of(GRAIN) / (of(GRAIN) + of(BACKGROUND) || 1) };
  }
  /** Show in the image which grain a point of the plot stands for. */
  function mark(r) {
    const g = S.grains;
    if (!r) marked = null;
    else {
      const o = outlineOf(g.labels, g.w, g.h, r.id), path = new Path2D(), [fx, fy] = scale(g), at = [g.roi.x + (r.x + 0.5) * fx - 0.5, g.roi.y + (r.y + 0.5) * fy - 0.5];
      let far = 0;
      for (let i = 0; i < o.length; i += 4) { path.moveTo(o[i], o[i + 1]); path.lineTo(o[i + 2], o[i + 3]); far = Math.max(far, Math.hypot((o[i] - r.x) * fx, (o[i + 1] - r.y) * fy)); }
      marked = { labels: g.labels, path, at, r: far };
    }
    view.render();
  }
  /** Links the points of the probability plot with the grains. Needs them in the order of their size. */
  function linked(used, left) {
    const of = (rank, out) => (rank === null ? null : (out ? left : used)[rank]);
    return { left: left.map((r) => r.diameter), hover: (rank, out) => mark(of(rank, out)), click: (rank, out) => toggle(of(rank, out).id) };
  }
  const moved = (g) => JSON.stringify(g.roi) !== JSON.stringify(S.roi);
  function show() {
    const g = S.grains;
    $('grainResult').hidden = $('grainEdit').hidden = $('grainLayers').hidden = $('grainPanels').hidden = !g;
    $('grainNote').textContent = g ? '' : `No results yet. Press Find ${NOUN[form]}s.`;
    if (g) {
      const p = pixelSize(), [fx, fy] = scale(g), { grains, used, unit, stats, byArea, percentiles: [[d10, , d90]], porosity, cover } = results(), noun = NOUN[g.form], cut = grains.filter((r) => r.cut).length, left = grains.length - used.length - cut;
      const card = (name, value, note) => el('div', { class: 'card' }, el('span', {}, name), el('b', { translate: 'no' }, value), el('span', { class: 'hint' }, note));
      $('grainCards').replaceChildren(
        card(`${g.form === 'packed' ? 'Grain' : 'Particle'} diameter`, used.length ? `${fmt(stats.mean)} ± ${fmt(stats.sd, 3)} ${unit}` : '–', `Mean ± SD of ${many(used.length, noun)}`),
        card('Median (D50)', used.length ? `${fmt(stats.median)} ${unit}` : '–', used.length ? `By number: D10 ${fmt(d10)}, D90 ${fmt(d90)} ${unit}. 90 % lie between ${fmt(stats.p5)} and ${fmt(stats.p95)} ${unit}` : ''),
        card('Area-weighted mean', used.length ? `${fmt(byArea.mean)} ${unit}` : '–', `Each ${noun} counts by its area, so small false ones hardly matter`));
      const notes = [];
      if (moved(g)) notes.push(`⚠ The region changed since the ${noun}s were found. Find them again to update.`);
      if (g.form !== form) notes.push(`⚠ These are the results for ${g.form === 'packed' ? 'densely packed grains' : 'separate particles'}. Press Find ${NOUN[form]}s to update.`);
      if (unit === 'px') notes.push('⚠ No scale is set, so lengths are in pixels.');
      if (p.read) notes.push(readNote(p));
      if (grains.length && g.clarity < UNSURE[g.form]) notes.push(`⚠ Low reliability: many ${noun === 'grain' ? 'boundaries are hard to see in this image' : 'particles are hard to tell from the background or from each other'}. Compare the outlines with the image before you use the numbers.`);
      if (byArea.small >= 0.2) notes.push(`⚠ ${(100 * byArea.small).toFixed(0)} % of the ${noun}s are very small and cover only ${(100 * byArea.smallArea).toFixed(1)} % of the area of all. They pull mean and median down. Check in the image whether they are real; if not, leave them out or use the area-weighted mean.`);
      if (!grains.length) notes.push(`⚠ No ${noun}s were found.`);
      if (g.form === 'separate' && used.length && stats.median / Math.sqrt(p.sx * p.sy * fx * fy) < 20) notes.push('⚠ The particles are only a few pixels wide, so their size is uncertain by one or two pixels. A higher magnification helps.');
      else if (used.length < 50) notes.push(`⚠ Only ${many(used.length, `whole ${noun}`)}. Mean and distribution are uncertain; measure a larger area if you can.`);
      if (cut) notes.push(`Not counted: ${many(cut, noun)} cut by the edge of the region or by lettering.`);
      if (left) notes.push(`Left out by hand: ${many(left, noun)}.`);
      if (porosity > 0.001) notes.push(`Pores cover ${(100 * porosity).toFixed(1)} % of the area.`);
      if (g.form === 'separate' && grains.length) notes.push(`Particles cover ${(100 * cover).toFixed(1)} % of the area.`);
      if (g.edits > 0) notes.push(`${many(g.edits, 'correction')} by hand.`);
      g.notes = notes;
      $('grainWarnings').replaceChildren(...notes.map((n) => el('li', {}, n)));
      const sorted = used.toSorted((a, b) => a.diameter - b.diameter), omitted = grains.filter((r) => !r.cut && !r.used);
      marked = null;
      $('grainChart').replaceChildren(...(used.length ? [distributionCharts(sorted.map((r) => r.diameter), g.form === 'packed' ? 'Grains' : 'Particles', 'fa', unit, stats, { quantity: 'diameter', of: `${noun}s`, log: true, pick: linked(sorted, omitted) })] : []));
      $('grainPores').hidden = g.form !== 'packed';
      $('grainUndo').disabled = !g.undo.length;
    }
    view.render();
  }
  /** What is under the pointer. */
  function point(p) {
    const id = regionAt(p), g = S.grains;
    if (id === hover) return; hover = id;
    if (S.tool !== 'pan') return;
    const r = id >= 0 && g.regions.find((x) => x.id === id);
    if (!r) { $('status').textContent = ''; return; }
    const { grains, unit } = results(), grain = grains.find((x) => x.id === id);
    $('status').textContent = grain ? `Diameter ${fmt(grain.diameter)} ${unit}${r.cut ? ', cut and not counted' : g.omitted.has(id) ? ', left out' : ''}` : r.kind === PORE ? 'Pore' : r.kind === BACKGROUND ? 'Background' : 'Lettering or margin';
  }

  function setForm(f) {
    form = f;
    document.querySelectorAll('[data-form]').forEach((b) => { b.classList.toggle('on', b.dataset.form === f); b.setAttribute('aria-pressed', b.dataset.form === f); });
    $('grainRun').textContent = `Find ${NOUN[f]}s`;
    if (S.img) show();
  }
  document.querySelectorAll('[data-form]').forEach((b) => { b.onclick = () => setForm(b.dataset.form); });
  $('grainRun').onclick = find;
  $('grainUndo').onclick = undo;
  for (const id of ['showOutlines', 'showFill']) $(id).onchange = () => view.render();
  const number = (x) => (Number.isFinite(x) ? String(+x.toPrecision(6)) : '');
  $('grainCopy').onclick = () => {
    const { stats: s, byArea, percentiles, unit } = results(), names = ['number', 'area'].flatMap((by) => ['D10', 'D50', 'D90', 'D100'].map((d) => `${d} by ${by} (${unit})`));
    copy($('grainCopy'), [[S.grains.form === 'packed' ? 'Grains' : 'Particles', `Mean diameter (${unit})`, `SD (${unit})`, `Median (${unit})`, `5 % (${unit})`, `95 % (${unit})`, `Area-weighted mean (${unit})`, ...names], [s.n, ...[s.mean, s.sd, s.median, s.p5, s.p95, byArea.mean, ...percentiles.flat()].map(number)]]);
  };
  $('grainCsv').onclick = () => {
    const g = S.grains, { grains, unit } = results(), [fx, fy] = scale(g);
    download(`${base()}_${NOUN[g.form]}s.csv`, csv([[NOUN[g.form], 'counted', `diameter_${unit}`, `area_${unit}2`, 'x_px', 'y_px', 'cut'],
      ...grains.map((r, i) => [i + 1, r.used ? 'yes' : 'no', r.diameter, r.area, g.roi.x + (r.x + 0.5) * fx - 0.5, g.roi.y + (r.y + 0.5) * fy - 0.5, r.cut ? 'yes' : 'no'])]), 'text/csv');
  };
  $('grainPng').onclick = async () => {
    const c = new OffscreenCanvas(S.img.w, S.img.h), t = c.getContext('2d');
    t.translate(0.5, 0.5); t.drawImage(S.img.canvas, -0.5, -0.5); draw(t, Math.max(0.6, S.img.w / 1600), true);
    download(`${base()}_${NOUN[S.grains.form]}s.png`, await c.convertToBlob({ type: 'image/png' }));
  };
  /** The parts of a report. Results of other inputs than those chosen now have to be updated first. */
  function report() {
    const g = S.grains;
    if (!g) throw new Error(`There is nothing to report yet. Press Find ${NOUN[form]}s first.`);
    if (moved(g) || g.form !== form) throw new Error(`The region or the kind of image changed. Press Find ${NOUN[form]}s again before you make a report.`);
    const { grains, used, unit, stats: s, byArea, percentiles, porosity, cover } = results(), noun = NOUN[g.form], packed = g.form === 'packed', geo = geometric(used.map((r) => r.diameter));
    return {
      title: packed ? 'Grain size report' : 'Particle size report', kind: `${noun}s`, notes: g.notes,
      results: [table([`Diameter (${unit})`, 'Mean', 'SD', 'CV', 'Geometric mean', 'Geometric SD', 'Area-weighted mean', 'Min', '5 %', 'Median', '95 %', 'Max'],
        [[many(used.length, noun), fmt(s.mean), fmt(s.sd), `${fmt(s.cv * 100, 3)} %`, fmt(geo.mean), fmt(geo.sd, 3), fmt(byArea.mean), fmt(s.min), fmt(s.p5), fmt(s.median), fmt(s.p95), fmt(s.max)]]),
      table([`Diameter (${unit})`, 'D10', 'D50', 'D90', 'D100'], ['By number', 'By area'].map((name, i) => [name, ...percentiles[i].map((d) => fmt(d))])),
      table(['Found', 'Counted', 'Cut', 'Left out by hand', packed ? 'Pores, share of the area' : 'Particles, share of the area'],
        [[grains.length, used.length, grains.filter((r) => r.cut).length, grains.filter((r) => !r.cut && !r.used).length, `${(100 * (packed ? porosity : cover)).toFixed(1)} %`]])],
      paint: (ctx, px) => draw(ctx, 0.7 * px, true, true),
      key: legend('Dimmed: not counted', ...(packed ? [dot('pore', 'Pores')] : []), dot('lettering', 'Lettering and margins')),
      more: used.length ? [['Distribution', distributionCharts(used.map((r) => r.diameter), packed ? 'Grains' : 'Particles', 'fa', unit, s, { quantity: 'diameter', of: `${noun}s`, log: true })]] : [],
      settings: [['Kind of image', packed ? 'densely packed grains' : 'separate particles'], ['Region', regionText(g.roi, S.img.w, S.img.h)], ['Outlines', `found automatically${g.edits > 0 ? `, then ${many(g.edits, 'correction')} by hand` : ''}`]],
      terms: [['Diameter', 'of the circle with the same area, in the plane of the image'], ['Not counted', `${noun}s cut by the edge of the region or by lettering, so large ones are slightly under-represented in small regions`],
        ['Area-weighted mean', `mean diameter in which every ${noun} counts by its area; it is larger than the mean, and small false ${noun}s hardly change it`],
        ['D10, D50, D90, D100', `by number: diameter that 10, 50, 90 or 100 % of the ${noun}s do not exceed; by area: that up to which the ${noun}s cover this share of the area of all. D100 is the largest one alone`],
        ['Geometric SD', 'a factor: the standard deviation of the logarithms, converted back']],
    };
  }
  return { report, show, setForm, draw, drag, undo, point };
}
