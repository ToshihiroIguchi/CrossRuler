// Sizes of densely packed grains and of separate particles: finding the outlines, correcting them, the results beside and below the image, and output.
import { BACKGROUND, EXCLUDED, GRAIN, LETTERING, PORE } from './core/grains.js';
import { boxInLabels, equivalentDiameter, joinRegions, measureAround, outlineOf, outlinesOf, splitRegion } from './core/grain-edit.js';
import { areaWeighted, geometric, sizePercentiles, summarize } from './core/stats.js';
import { distributionCharts, el, fmt } from './charts.js';
import { csv, download } from './export.js';
import { readNote, regionText } from './core/report.js';
import { dot, legend, table } from './report.js';

const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const OUTLINE = '#ff5a1f', TOOLS = ['join', 'split', 'omit', 'exclude'];
const FILL = { pore: [40, 110, 255, 130], lettering: [60, 200, 90, 130], excluded: [136, 136, 136, 170], cut: [0, 0, 0, 110], omitted: [0, 0, 0, 190] };
const UNSURE = { packed: 0.82, separate: 0.75 }; // clarity below which outlines were often wrong in the images used for development
const NOUN = { packed: 'grain', separate: 'particle' };

/**
 * The state is kept in `S.grains`, null until grains were found, so that it goes with its image. `labels` and `kind` are the outlines
 * without the areas excluded by hand; these are rectangles of the image in `excluded`. `shown` is what results from both.
 */
export function initGrains({ $, S, view, ask, pixelSize, setBusy, fail, copy, base, tick, token }) {
  let form = 'packed', under = -1; // the region under the pointer
  // Outlined in the image, as from `framed`: the one whose point in the plot is under the pointer, the one under the pointer itself, and the one selected by a click.
  let marked = null, pointed = null, chosen = null;
  const scale = (g) => [g.roi.w / g.w, g.roi.h / g.h];
  const toLabels = (g, [x, y]) => { const [fx, fy] = scale(g); return [(x + 0.5 - g.roi.x) / fx - 0.5, (y + 0.5 - g.roi.y) / fy - 0.5]; };
  function regionAt(p) {
    const g = S.grains; if (!g || !p) return -1;
    const [x, y] = toLabels(g, p).map(Math.round);
    return x < 0 || y < 0 || x >= g.w || y >= g.h ? -1 : g.shown.labels[y * g.w + x];
  }

  /** Measure and draw anew after a change of the outlines. */
  function update() {
    const g = S.grains;
    const { regions, ...shown } = measureAround(g, g.w, g.h, g.excluded.map((b) => boxInLabels(b, g.roi, g.w, g.h)).filter(Boolean));
    Object.assign(g, { regions, shown });
    g.path = new Path2D(); const o = outlinesOf(shown.labels, g.w, g.h);
    for (let i = 0; i < o.length; i += 4) { g.path.moveTo(o[i], o[i + 1]); g.path.lineTo(o[i + 2], o[i + 3]); }
    paint();
  }
  function paint() {
    const g = S.grains, colour = new Array(g.shown.kind.length).fill(null), c = new OffscreenCanvas(g.w, g.h), t = c.getContext('2d'), d = t.createImageData(g.w, g.h);
    for (const r of g.regions) colour[r.id] = r.kind === PORE ? FILL.pore : r.kind === LETTERING ? FILL.lettering : r.kind === EXCLUDED ? FILL.excluded : g.omitted.has(r.id) ? FILL.omitted : r.cut ? FILL.cut : null;
    g.shown.labels.forEach((l, i) => { if (colour[l]) d.data.set(colour[l], 4 * i); });
    t.putImageData(d, 0, 0); g.fill = c;
  }

  async function find() {
    if (S.busy) return;
    const now = token(), wanted = form, bar = $('grainProgress'), roi = { ...S.roi };
    setBusy(true); $('error').textContent = ''; bar.hidden = false; bar.firstElementChild.value = 0;
    try {
      const r = await ask('grains', { roi, form: wanted }, (v) => { bar.firstElementChild.value = v; bar.lastElementChild.textContent = `${Math.round(100 * v)} %`; });
      if (now !== token()) return;
      S.grains = { roi, form: wanted, w: r.w, h: r.h, labels: r.labels, kind: r.kind, clarity: r.clarity, blurred: r.blurred, blur: r.blur, packed: r.packed, omitted: new Set(), excluded: S.grains?.excluded ?? [], undo: [], edits: 0 }; // what is excluded belongs to the image and stays
      update(); show();
    } catch (e) { fail(e); } finally { setBusy(false); bar.hidden = true; }
  }

  // ---------- correcting ----------
  /** `edit` returns whether it changed anything. Excluded areas are not counted as corrections. */
  function change(edit, correction = 1) {
    const g = S.grains, before = { at: tick(), labels: g.labels, kind: g.kind, omitted: new Set(g.omitted), excluded: g.excluded, edits: g.edits };
    if (!edit(g)) return;
    g.undo.push(before); if (g.undo.length > 20) g.undo.shift();
    g.edits += correction; update(); show();
  }
  const toggle = (id) => change((g) => { if (!g.omitted.delete(id)) g.omitted.add(id); return true; });
  function undo() {
    const g = S.grains; if (!g?.undo.length) return;
    const { labels, kind, omitted, excluded, edits } = g.undo.pop();
    Object.assign(g, { labels, kind, omitted, excluded, edits }); update(); show();
  }
  /** The rectangle of whole pixels between two points, inside the image. */
  function boxOf(a, b) {
    const [x0, x1] = [a[0], b[0]].sort((p, q) => p - q), [y0, y1] = [a[1], b[1]].sort((p, q) => p - q), whole = (v, most) => Math.min(most, Math.max(0, Math.round(v + 0.5)));
    const x = whole(x0, S.img.w), y = whole(y0, S.img.h);
    return { x, y, w: whole(x1, S.img.w) - x, h: whole(y1, S.img.h) - y };
  }
  /** A drag excludes a rectangle, a click takes away the last one drawn there. */
  function excludeArea(a, b) {
    const g = S.grains;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) * view.k < 4) {
      const i = g.excluded.findLastIndex((r) => b[0] >= r.x - 0.5 && b[0] < r.x + r.w - 0.5 && b[1] >= r.y - 0.5 && b[1] < r.y + r.h - 0.5);
      if (i >= 0) change(() => { g.excluded = g.excluded.toSpliced(i, 1); return true; }, 0);
      return;
    }
    const box = boxOf(a, b);
    if (box.w < 1 || box.h < 1) return;
    if (boxInLabels(box, g.roi, g.w, g.h)) change(() => { g.excluded = [...g.excluded, box]; return true; }, 0); else $('status').textContent = 'That is outside the region.';
  }
  /** A click or a drag from a to b with one of the tools. Returns whether it was used here. */
  function drag(a, b) {
    if (!TOOLS.includes(S.tool)) return false;
    if (!S.grains || !b) return true;
    if (S.tool === 'exclude') { excludeArea(a, b); return true; }
    const from = regionAt(a), to = regionAt(b), middle = regionAt([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]), { kind } = S.grains.shown, hit = (k) => (S.tool === 'split' ? [middle] : [from, to]).some((id) => kind[id] === k);
    if (hit(BACKGROUND) || hit(EXCLUDED)) { $('status').textContent = hit(EXCLUDED) ? 'That is an excluded area.' : 'That is background.'; return true; }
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
      if (!plain) for (const [m, wide] of [[pointed, 2], [chosen, 3], [marked, 3]]) if (holds(m)) {
        const fine = px / Math.sqrt(fx * fy);
        for (const [width, colour] of [[2 * wide, '#000c'], [wide, '#ffd34d']]) { ctx.lineWidth = width * fine; ctx.strokeStyle = colour; ctx.stroke(m.path); }
      }
      ctx.restore();
      if (all || $('showFill').checked || (!plain && S.tool === 'exclude')) for (const b of g.excluded) {
        for (const [width, colour] of [[3, '#000a'], [1.5, '#fff']]) { ctx.lineWidth = width * px; ctx.strokeStyle = colour; ctx.strokeRect(b.x - 0.5, b.y - 0.5, b.w, b.h); }
      }
      if (!plain && holds(marked)) { // a ring, so that small ones are found too
        for (const [width, colour] of [[4, '#000a'], [2, '#ffd34d']]) { ctx.beginPath(); ctx.arc(...marked.at, marked.r + 12 * px, 0, 7); ctx.lineWidth = width * px; ctx.strokeStyle = colour; ctx.stroke(); }
      }
    }
    if (S.drag && (S.tool === 'join' || S.tool === 'split')) { ctx.beginPath(); ctx.moveTo(...S.drag.a); ctx.lineTo(...S.drag.b); ctx.lineWidth = 2 * px; ctx.strokeStyle = '#ffd34d'; ctx.stroke(); }
    if (S.drag && S.tool === 'exclude') { const { a, b } = S.drag; ctx.setLineDash([6 * px, 4 * px]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5 * px; ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])); ctx.setLineDash([]); }
  }

  // ---------- results ----------
  function results() {
    const g = S.grains, p = pixelSize(), [fx, fy] = scale(g), unit = p.unit, area = fx * fy * p.sx * p.sy;
    const grains = g.regions.filter((r) => r.kind === GRAIN).map((r) => ({ ...r, area: r.area * area, diameter: equivalentDiameter(r.area * area), used: !r.cut && !g.omitted.has(r.id) }));
    const used = grains.filter((r) => r.used), of = (k) => g.regions.reduce((s, r) => s + (r.kind === k ? r.area : 0), 0);
    return { grains, used, unit, stats: summarize(used.map((r) => r.diameter)), byArea: areaWeighted(used.map((r) => r.diameter)), percentiles: sizePercentiles(used.map((r) => r.diameter)), porosity: of(PORE) / (of(PORE) + of(GRAIN) || 1), cover: of(GRAIN) / (of(GRAIN) + of(BACKGROUND) || 1), excluded: of(EXCLUDED) / (g.w * g.h) };
  }
  /** What is needed to draw one region: its outline, and the centre and radius of a circle around it. */
  function framed(r) {
    const g = S.grains, o = outlineOf(g.shown.labels, g.w, g.h, r.id), path = new Path2D(), [fx, fy] = scale(g), at = [g.roi.x + (r.x + 0.5) * fx - 0.5, g.roi.y + (r.y + 0.5) * fy - 0.5];
    let far = 0;
    for (let i = 0; i < o.length; i += 4) { path.moveTo(o[i], o[i + 1]); path.lineTo(o[i + 2], o[i + 3]); far = Math.max(far, Math.hypot((o[i] - r.x) * fx, (o[i + 1] - r.y) * fy)); }
    return { id: r.id, labels: g.labels, excluded: g.excluded, path, at, r: far };
  }
  /** Whether a region framed earlier still has this outline. */
  const holds = (m) => !!m && m.labels === S.grains?.labels && m.excluded === S.grains.excluded;
  /** Show in the image which grain a point of the plot stands for. */
  function mark(r) { marked = r ? framed(r) : null; view.render(); }
  /** Links the points of the probability plot with the grains. Needs them in the order of their size. */
  function linked(used, left) {
    const of = (rank, out) => (rank === null ? null : (out ? left : used)[rank]);
    return { left: left.map((r) => r.diameter), hover: (rank, out) => mark(of(rank, out)), click: (rank, out) => toggle(of(rank, out).id) };
  }
  const cutBy = (g) => `by the edge of the region${g.excluded.length ? ', by lettering or by an excluded area' : ' or by lettering'}`;
  /** Excluded areas that lie in the region at least in part. */
  const areasIn = (g) => g.excluded.filter((b) => boxInLabels(b, g.roi, g.w, g.h)).length;
  const moved = (g) => JSON.stringify(g.roi) !== JSON.stringify(S.roi);
  function show() {
    const g = S.grains;
    $('grainResult').hidden = $('grainEdit').hidden = $('grainLayers').hidden = $('grainPanels').hidden = !g;
    $('grainNote').textContent = g ? '' : `No results yet. Press Find ${NOUN[form]}s.`;
    if (g) {
      const p = pixelSize(), [fx, fy] = scale(g), { grains, used, unit, stats, byArea, percentiles: [[d10, , d90]], porosity, cover, excluded } = results(), noun = NOUN[g.form], cut = grains.filter((r) => r.cut).length, left = grains.length - used.length - cut;
      const card = (name, value, note) => el('div', { class: 'card' }, el('span', {}, name), el('b', { translate: 'no' }, value), el('span', { class: 'hint' }, note));
      $('grainCards').replaceChildren(
        card(`${g.form === 'packed' ? 'Grain' : 'Particle'} diameter`, used.length ? `${fmt(stats.mean)} ± ${fmt(stats.sd, 3)} ${unit}` : '–', `Mean ± SD of ${many(used.length, noun)}`),
        card('Median (D50)', used.length ? `${fmt(stats.median)} ${unit}` : '–', used.length ? `By number: D10 ${fmt(d10)}, D90 ${fmt(d90)} ${unit}. 90 % lie between ${fmt(stats.p5)} and ${fmt(stats.p95)} ${unit}` : ''),
        card('Area-weighted mean', used.length ? `${fmt(byArea.mean)} ${unit}` : '–', `Each ${noun} counts by its area, so small false ones hardly matter`));
      const notes = [];
      if (moved(g)) notes.push(`⚠ The region changed since the ${noun}s were found. Find them again to update.`);
      if (g.form !== form) notes.push(`⚠ These are the results for ${g.form === 'packed' ? 'densely packed grains' : 'separate particles'}. Press Find ${NOUN[form]}s to update.`);
      if (g.packed) notes.push('⚠ The particles seem to fill the image, as in a heap. Then many are missed or split. Try Densely packed, which suits such images better, and compare the outlines.');
      if (unit === 'px') notes.push('⚠ No scale is set, so lengths are in pixels.');
      if (p.read) notes.push(readNote(p));
      if (grains.length && g.clarity < UNSURE[g.form]) notes.push(`⚠ Low reliability: many ${noun === 'grain' ? 'boundaries are hard to see in this image' : 'particles are hard to tell from the background or from each other'}. Compare the outlines with the image before you use the numbers.`);
      if (g.blurred) notes.push('⚠ The image is blurred. Particles may be missed or joined, and diameters can be wrong by a quarter or more, mostly too large. Use a sharper image if you can.');
      if (g.form === 'separate' && Number.isNaN(g.blur)) notes.push(`⚠ The blur of the image could not be determined, because there are too few clear edges. ${grains.length ? 'If it is blurred, particles may be missed and diameters too large.' : 'If there are particles, they may be too blurred or too faint to be found.'}`);
      if (byArea.small >= 0.2) notes.push(`⚠ ${(100 * byArea.small).toFixed(0)} % of the ${noun}s are very small and cover only ${(100 * byArea.smallArea).toFixed(1)} % of the area of all. They pull mean and median down. Check in the image whether they are real; if not, leave them out or use the area-weighted mean.`);
      if (!grains.length) notes.push(`⚠ No ${noun}s were found.`);
      if (g.form === 'separate' && used.length && stats.median / Math.sqrt(p.sx * p.sy * fx * fy) < 20) notes.push('⚠ The particles are only a few pixels wide, so their size is uncertain by one or two pixels. A higher magnification helps.');
      else if (used.length < 50) notes.push(`⚠ Only ${many(used.length, `whole ${noun}`)}. Mean and distribution are uncertain; measure a larger area if you can.`);
      if (cut) notes.push(`Not counted: ${many(cut, noun)} cut ${cutBy(g)}.`);
      if (left) notes.push(`Left out by hand: ${many(left, noun)}.`);
      if (areasIn(g)) notes.push(`Excluded by hand: ${many(areasIn(g), 'area')}, ${(100 * excluded).toFixed(1)} % of the region.`);
      if (porosity > 0.001) notes.push(`Pores cover ${(100 * porosity).toFixed(1)} % of the area.`);
      if (g.form === 'separate' && grains.length) notes.push(`Particles cover ${(100 * cover).toFixed(1)} % of the area.`);
      if (g.edits > 0) notes.push(`${many(g.edits, 'correction')} by hand.`);
      g.notes = notes;
      $('grainWarnings').replaceChildren(...notes.map((n) => el('li', {}, n)));
      const sorted = used.toSorted((a, b) => a.diameter - b.diameter), omitted = grains.filter((r) => !r.cut && !r.used);
      marked = null;
      $('grainChart').replaceChildren(...(used.length ? [distributionCharts(sorted.map((r) => r.diameter), g.form === 'packed' ? 'Grains' : 'Particles', 'fa', unit, stats, { quantity: 'diameter', of: `${noun}s`, log: true, pick: linked(sorted, omitted) })] : []));
      $('grainPores').hidden = g.form !== 'packed';
      $('grainExcluded').hidden = !areasIn(g);
      $('grainUndo').disabled = !g.undo.length;
      if (document.body.classList.contains('grains')) point(S.cursor, true);
    }
    view.render();
  }
  // ---------- pointing and selecting ----------
  const regionOf = (id) => (id >= 0 ? S.grains.regions.find((r) => r.id === id) : undefined);
  function describe(r) {
    if (r.kind !== GRAIN) return r.kind === PORE ? 'Pore' : r.kind === BACKGROUND ? 'Background' : r.kind === EXCLUDED ? 'Excluded area' : 'Lettering or margin';
    const g = S.grains, p = pixelSize(), [fx, fy] = scale(g), out = g.omitted.has(r.id);
    return `Diameter ${fmt(equivalentDiameter(r.area * fx * fy * p.sx * p.sy))} ${p.unit}${r.cut ? ', cut and not counted' : out ? ', left out' : ''}${holds(chosen) && chosen.id === r.id && !r.cut ? `. Selected; Delete ${out ? 'counts it again' : 'leaves it out'}.` : ''}`;
  }
  /** Say what is under the pointer, or else what is selected. The tools have their own text there. */
  function tell() {
    if (S.tool !== 'pan') return;
    const r = regionOf(under) ?? (holds(chosen) ? regionOf(chosen.id) : undefined);
    $('status').textContent = r ? describe(r) : '';
  }
  /** Frame what a click at p would act on. `again` also if the pointer is still over the same region, after a change. */
  function point(p, again = false) {
    if (!S.grains) return;
    const { tool, drag: d } = S, at = tool === 'split' && d ? [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2] : p; // a line splits what is under its middle
    const id = ['pan', 'join', 'split', 'omit'].includes(tool) ? regionAt(at) : -1;
    if (id === under && !again) return;
    under = id;
    const r = regionOf(id);
    pointed = r && (tool === 'pan' ? r.kind === GRAIN : r.kind !== BACKGROUND && r.kind !== EXCLUDED) ? framed(r) : null;
    if (tool !== 'pan') chosen = null;
    tell(); view.render();
  }
  /** Select the grain at p; a click on the selected one or beside all of them selects none. */
  function click(p) {
    if (!S.grains) return;
    const r = regionOf(regionAt(p));
    chosen = r?.kind === GRAIN && !(holds(chosen) && chosen.id === r.id) ? framed(r) : null;
    tell(); view.render();
  }
  /** Handle a key; returns whether it was used. */
  function key(e) {
    if (!holds(chosen)) return false;
    if (e.key === 'Escape') { chosen = null; tell(); view.render(); return true; }
    if (document.activeElement !== view.canvas || (e.key !== 'Delete' && e.key !== 'Backspace')) return false;
    if (!e.repeat && !regionOf(chosen.id).cut) toggle(chosen.id);
    return true;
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
    const { grains, used, unit, stats: s, byArea, percentiles, porosity, cover, excluded } = results(), noun = NOUN[g.form], packed = g.form === 'packed', geo = geometric(used.map((r) => r.diameter));
    return {
      title: packed ? 'Grain size report' : 'Particle size report', kind: `${noun}s`, notes: g.notes,
      results: [table([`Diameter (${unit})`, 'Mean', 'SD', 'CV', 'Geometric mean', 'Geometric SD', 'Area-weighted mean', 'Min', '5 %', 'Median', '95 %', 'Max'],
        [[many(used.length, noun), fmt(s.mean), fmt(s.sd), `${fmt(s.cv * 100, 3)} %`, fmt(geo.mean), fmt(geo.sd, 3), fmt(byArea.mean), fmt(s.min), fmt(s.p5), fmt(s.median), fmt(s.p95), fmt(s.max)]]),
      table([`Diameter (${unit})`, 'D10', 'D50', 'D90', 'D100'], ['By number', 'By area'].map((name, i) => [name, ...percentiles[i].map((d) => fmt(d))])),
      table(['Found', 'Counted', 'Cut', 'Left out by hand', packed ? 'Pores, share of the area' : 'Particles, share of the area'],
        [[grains.length, used.length, grains.filter((r) => r.cut).length, grains.filter((r) => !r.cut && !r.used).length, `${(100 * (packed ? porosity : cover)).toFixed(1)} %`]])],
      paint: (ctx, px) => draw(ctx, 0.7 * px, true, true),
      key: legend('Dimmed: not counted', ...(packed ? [dot('pore', 'Pores')] : []), dot('lettering', 'Lettering and margins'), ...(areasIn(g) ? [dot('x', 'Excluded by hand')] : [])),
      more: used.length ? [['Distribution', distributionCharts(used.map((r) => r.diameter), packed ? 'Grains' : 'Particles', 'fa', unit, s, { quantity: 'diameter', of: `${noun}s`, log: true })]] : [],
      settings: [['Kind of image', packed ? 'densely packed grains' : 'separate particles'], ['Region', regionText(g.roi, S.img.w, S.img.h)], ['Outlines', `found automatically${g.edits > 0 ? `, then ${many(g.edits, 'correction')} by hand` : ''}`], ...(areasIn(g) ? [['Excluded areas', `${areasIn(g)}, drawn by hand, ${(100 * excluded).toFixed(1)} % of the region`]] : [])],
      terms: [['Diameter', 'of the circle with the same area, in the plane of the image'], ['Not counted', `${noun}s cut ${cutBy(g)}, so large ones are slightly under-represented in small regions`],
        ['Area-weighted mean', `mean diameter in which every ${noun} counts by its area; it is larger than the mean, and small false ${noun}s hardly change it`],
        ['D10, D50, D90, D100', `by number: diameter that 10, 50, 90 or 100 % of the ${noun}s do not exceed; by area: that up to which the ${noun}s cover this share of the area of all. D100 is the largest one alone`],
        ['Geometric SD', 'a factor: the standard deviation of the logarithms, converted back']],
    };
  }
  return { report, show, setForm, draw, drag, undo, point, click, key };
}
