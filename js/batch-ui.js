// Panel for measuring several images with one setup.
import { combine, phaseStats } from './core/batch.js';
import { frameToImage, toRgba } from './core/image.js';
import { outerLayers, unusualLayers } from './core/stats.js';
import { el, fmt, hint, distributionCharts } from './charts.js';
import { csv, download, gapCells, gapColumns } from './export.js';
import { layerSettings, regionText, stretchText } from './core/report.js';
import { copyOf, table } from './report.js';

/**
 * `busy` is shared with the analysis of the current image, `gate` updates what can be used, `check(item, setup)` opens an
 * image to correct it, `show` brings the panel up, `changed` is called after every update of it, and `analyzed` tells whether the current image was tried out.
 */
export function initBatch({ $, ask, decode, names, drawLines, drawGaps, busy, gate, check, show: showPanel, changed, analyzed, setup }) {
  let chosen = [], used = null; // files for the next run, and the setup of the last one
  let items = [], unit = 'px', stop = false, running = false;
  let shownNames = '', totalAt = 0, totalCost = 0, totals = [];

  const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)} %` : '–');
  const skipped = ({ outer, odd }, id) => ($('batchSkipOuter').checked && outer.includes(id)) || ($('batchSkipOdd').checked && odd.includes(id));
  /** Layers that count. In an image checked by hand, the choice made there stands. */
  const kept = (it) => (it.result ? it.result.layers.filter((l) => !(it.own ? it.own.excluded.has(l.id) : skipped(it.result, l.id))) : []);
  /** Failed, or possibly wrong and not yet looked at. Outermost layers matter only if they count. */
  const toCheck = (it) => it.failed || (!it.own && !!it.result && (it.result.serious > 0 || (!$('batchSkipOuter').checked && it.result.outer.length > 0)));
  const count = (n) => `${n} image${n === 1 ? '' : 's'}`;
  /** Statistics of one image and phase, kept because the table is redrawn after every image. */
  const stats = (it, p) => {
    if (!it.result) return phaseStats([], p); // not measured yet, so nothing to keep
    const key = [p, $('batchSkipOuter').checked, $('batchSkipOdd').checked].join();
    it.stats ??= {};
    return (it.stats[key] ??= phaseStats(kept(it), p));
  };
  const counted = () => items.filter((it) => it.result && it.on);

  async function picture(img, r) {
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const full = new OffscreenCanvas(img.width, img.height);
    full.getContext('2d').putImageData(new ImageData(toRgba(img), img.width, img.height), 0, 0);
    const c = new OffscreenCanvas(Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k))), g = c.getContext('2d');
    g.scale(k, k); g.drawImage(full, 0, 0); g.translate(0.5, 0.5);
    if (r) {
      for (const l of r.layers) drawLines(g, r, l, 1.2 / k);
      for (const l of r.layers) drawGaps(g, r, l, 2.5 / k);
      g.strokeStyle = '#ffd34d'; g.lineWidth = 2 / k; g.strokeRect(r.roi.x - 0.5, r.roi.y - 0.5, r.roi.w, r.roi.h);
      if (r.bar) { g.strokeStyle = '#7dff9b'; g.lineWidth = 4 / k; g.beginPath(); g.moveTo(r.bar.x1, r.bar.y1); g.lineTo(r.bar.x2, r.bar.y2); g.stroke(); }
    }
    return URL.createObjectURL(await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 }));
  }

  function clear() {
    items.forEach((it) => it.url && URL.revokeObjectURL(it.url));
    items = [];
  }

  // ---------- before the start ----------
  function choose(files) {
    chosen = [...files];
    $('batchOpen').textContent = chosen.length ? `Measure ${chosen.length} chosen image${chosen.length === 1 ? '' : 's'}…` : 'Choose images…';
  }

  /** Show what will be measured and how, before anything is started. */
  function review() {
    const s = setup(), { mode, unit: u, barLength } = s.scaling, notes = [];
    $('batchChosen').textContent = `${count(chosen.length)} chosen`;
    $('batchReference').textContent = `Setup from ${s.reference}: region ${s.roi.w} × ${s.roi.h} px, ${s.labels?.some((v) => v === 1 || v === 2) ? 'phases learned from its strokes' : 'phases split by brightness'}, ${u === 'px' ? 'no scale' : mode === 'each' ? 'scale of each image' : `1 px = ${fmt(s.scaling.pixel)} ${u}`}.`;
    if (!analyzed()) notes.push('⚠ The current image has not been analyzed with its present settings. Analyze it first to see whether they work.');
    if (mode === 'same' && u === 'px') notes.push('⚠ No scale is set, so all lengths will be in pixels.');
    if (mode === 'same' && s.scaling.read) notes.push(`⚠ The scale of the current image was read from it: ${s.scaling.read} for the green line. Check it under Scale first, because it is used for all images.`);
    if (mode === 'each' && !(barLength > 0)) notes.push('⚠ No scale bar length is entered under Scale, so it is read from each image whose file does not state the pixel size. These images only count once you tick them.');
    if (!chosen.some((f) => f.name === s.reference)) notes.push('The current image is not among the chosen ones and will not count.');
    const own = items.filter((it) => it.own).length;
    if (items.length) notes.push(`The present results of ${count(items.length)}${own ? `, ${own} of them checked by hand,` : ''} will be replaced.`);
    $('batchNotes').replaceChildren(...notes.map((n) => el('li', {}, n)));
    if (!$('batchDialog').open) { $('batchDialog').returnValue = ''; $('batchDialog').showModal(); $('batchStart').focus(); }
  }

  async function start() {
    const files = chosen;
    if (!files.length || busy.get()) return;
    $('batchError').textContent = '';
    const s = setup();
    busy.set(true); running = true; stop = false; totalCost = 0; // redraw the totals at once
    try {
      const { trained, unchecked } = await ask('prepare', s);
      clear();
      unit = s.scaling.unit;
      used = s;
      items = files.map((f) => ({ file: f, name: f.name, on: true, state: 'Waiting' }));
      $('batchSetup').textContent = [`Setup from ${s.reference}`, trained ? 'phases learned from its strokes' : 'phases split by brightness',
        s.scaling.mode === 'each' ? 'scale read from each image' : unit === 'px' ? 'no scale, lengths in pixels' : `1 px = ${fmt(s.scaling.pixel)} ${unit}`,
        s.angle === null ? 'angle estimated for each image' : `angle ${s.angle}°`,
        unchecked && '⚠ magnification of the images not compared, because no scale bar of the length set under Scale was found in the current image'].filter(Boolean).join(' · ');
      show(); showPanel(); $('panels').scrollTop = 0;
      for (let i = 0; i < files.length && !stop; i++) {
        const it = items[i];
        it.state = 'Measuring'; status(i);
        try {
          const img = await decode(files[i]);
          try {
            it.result = await ask('item', { gray: img.gray, chroma: img.chroma, w: img.width, h: img.height, text: img.text });
            it.state = '';
            it.on = !it.result.doubtful; // counts once somebody has looked at it and ticked the box
          } catch (e) { it.state = e.message; it.failed = true; }
          try { it.url = await picture(img, it.result); } catch (e) { it.result?.warnings.push(`No picture could be made (${e.message})`); }
        } catch (e) { it.state = e.message; it.failed = it.unreadable = true; }
        show();
      }
      items.forEach((it) => { if (it.state === 'Waiting') it.state = 'Not measured'; });
    } catch (e) { $('batchError').textContent = e.message; $('batchError').scrollIntoView({ block: 'nearest' }); } finally {
      busy.set(false); running = false;
      show();
    }
  }

  /** Take over the result of an image that was corrected by hand. */
  async function update(it, img, result, own) {
    Object.assign(it, { result, own, on: true, state: '', failed: false, stats: {} });
    if (it.url) URL.revokeObjectURL(it.url);
    it.url = null;
    try { it.url = await picture(img, { ...result, layers: kept(it) }); } catch (e) { result.warnings.push(`No picture could be made (${e.message})`); }
    show(); reveal(it);
  }
  function reveal(it) { $('batchTable').querySelector(`[data-item="${items.indexOf(it)}"]`)?.scrollIntoView({ block: 'nearest' }); }

  // ---------- pictures ----------
  let pictured = null;
  function preview(it) {
    pictured = it;
    const all = listed().filter((x) => x.url), i = all.indexOf(it);
    $('previewName').textContent = `${it.name}${it.result ? '' : `: ${it.state}`}`; $('previewImg').src = it.url;
    $('previewBack').disabled = i <= 0; $('previewNext').disabled = i < 0 || i >= all.length - 1;
    $('previewBack').onclick = () => preview(all[i - 1]); $('previewNext').onclick = () => preview(all[i + 1]);
    if (!$('preview').open) $('preview').showModal();
  }
  $('preview').onkeydown = (e) => { const b = { ArrowLeft: 'previewBack', ArrowRight: 'previewNext' }[e.key]; if (b && !$(b).disabled) $(b).click(); };
  $('previewCheck').onclick = () => { $('preview').close(); check(pictured, used); };
  const listed = () => ($('batchOnlyOpen').checked ? items.filter(toCheck) : items);

  function status(i) { $('batchProgress').textContent = `Measuring ${i + 1} of ${items.length}…`; }

  function showTotals(nm, head, phase) {
    const t0 = performance.now(), total = el('tbody'), sets = counted().map(kept);
    $('batchCharts').replaceChildren(); totals = [];
    for (const p of ['A', 'B']) {
      const c = combine(sets, p);
      totals.push({ phase: p, images: c.images, layers: c.layers, n: c.n, mean: c.mean, sd: c.sd, gaps: c.gaps });
      total.append(el('tr', {}, ...[phase(p), c.images, c.layers, c.n, fmt(c.mean), fmt(c.sd), `${fmt(c.cv * 100, 3)} %`, fmt(c.p5), fmt(c.median), fmt(c.p95), fmt(c.meanOfImages), fmt(c.sdBetweenImages), pct(c.gaps.rate), pct(c.gaps.voidShare)].map((x) => el('td', {}, x instanceof Node ? x : String(x)))));
      if (c.n) $('batchCharts').append(distributionCharts(sets.flat().filter((l) => l.phase === p).flatMap((l) => l.values), nm[p], `f${p.toLowerCase()}`, unit, c));
    }
    $('batchTotal').replaceChildren(head([`Thickness (${unit})`, 'Images', 'Layers', 'Measurements', 'Mean', 'SD', 'CV', '5 %', 'Median', '95 %', 'Mean of images', 'SD between images', 'Interrupted', 'Void share']), total);
    totalAt = performance.now(); totalCost = totalAt - t0;
  }

  function show() {
    const nm = names(), ok = items.filter((it) => it.result).length, bad = items.filter((it) => it.failed).length, open = items.filter(toCheck).length, out = items.filter((it) => it.result && !it.on).length;
    if (!running) $('batchProgress').textContent = `${ok} of ${items.length} images measured${bad ? `, ${bad} failed` : ''}${open ? ` · ⚠ ${open} to check` : ''}${out ? ` · ${out} not counted` : ''}`;
    $('batchStop').hidden = !running; $('batchClear').hidden = running;
    for (const id of ['batchCsvImages', 'batchCsvLayers', 'batchCsvAll']) $(id).disabled = running || !ok;

    const head = (cells) => el('thead', {}, el('tr', {}, ...cells.map((c) => el('th', { scope: 'col' }, c))));
    const phase = (p) => el('span', {}, el('i', { class: `dot ${p.toLowerCase()}` }), nm[p]);
    // Pooling all measurements gets slow with many images, so limit its share of the time while measuring.
    const renamed = JSON.stringify(nm) !== shownNames;
    shownNames = JSON.stringify(nm);
    if (!running || renamed || performance.now() - totalAt > 10 * totalCost) showTotals(nm, head, phase);

    const each = used?.scaling.mode === 'each' && unit !== 'px', bodies = [];
    items.forEach((it, i) => {
      if ($('batchOnlyOpen').checked && !toCheck(it)) return;
      const r = it.result, box = el('input', { type: 'checkbox', 'aria-label': `Include ${it.name}`, disabled: !r });
      box.checked = it.on && !!r;
      box.onchange = () => { it.on = box.checked; show(); $('batchTable').querySelector(`[data-item="${i}"] input`)?.focus(); };
      const pic = it.url ? el('button', { class: 'pic', 'aria-label': `Show ${it.name}` }, el('img', { src: it.url, alt: '' })) : '';
      if (it.url) pic.onclick = () => preview(it);
      const open = r || (it.failed && !it.unreadable) ? el('button', { class: 'check', 'aria-label': `Check ${it.name}` }, 'Check') : '';
      if (open) open.onclick = () => check(it, used);
      const both = (attrs, ...children) => el('td', { rowspan: 2, ...attrs }, ...children);
      const cells = ['A', 'B'].map((p) => {
        if (!r) return ['', '', '', '', '', '', ''];
        const s = stats(it, p);
        return [phase(p), String(s.layers), fmt(s.mean), fmt(s.sd), pct(s.continuity), pct(s.gaps.rate), pct(s.gaps.voidShare)];
      }).map((c) => c.map((x, j) => el('td', j ? {} : { class: 'left' }, x)));
      const body = el('tbody', { 'data-item': i },
        el('tr', {}, both({ class: 'name' }, el('label', { translate: 'no' }, box, ` ${it.name}`), ...(r && !it.on ? [el('div', { class: 'hint' }, 'Not counted')] : [])), both({}, pic), both({}, open), both({ class: 'note' }, noteOf(it)), ...cells[0], both({}, r ? `${+r.angle.toFixed(2)}°` : ''), ...(each ? [both({}, r ? fmt(r.pixel) : '')] : [])),
        el('tr', {}, ...cells[1]));
      body.classList.toggle('off', !it.on || !r);
      bodies.push(body);
    });
    const top = head(['Image', '', '', 'Notes', 'Phase', 'Layers', `Mean (${unit})`, 'SD', 'Continuity', 'Interrupted', 'Void share', 'Angle', ...(each ? [`${unit} per px`] : [])]);
    for (const j of [3, 4]) top.querySelectorAll('th')[j].className = 'left';
    $('batchTable').replaceChildren(top, ...bodies);
    if (!bodies.length && items.length) $('batchTable').append(el('caption', {}, 'No images to check.'));
    gate(); changed();
  }
  /** What the summary beside the image shows. */
  const summary = () => (items.length ? { unit, phases: totals, warnings: [$('batchProgress').textContent] } : null);

  const notesOf = (it) => [...(it.own ? ['Checked by hand'] : []), ...it.result.warnings];
  /** The first note, with the others folded away so that rows stay low. */
  function noteOf(it) {
    if (!it.result) return `${it.failed ? '✕ ' : ''}${it.state}`;
    const w = it.result.warnings.map((x, i) => (i < it.result.serious ? `⚠ ${x}` : x)), parts = it.own ? ['✓ Checked by hand', ...w] : w;
    if (parts.length < 2) return parts[0] ?? '';
    const d = el('details', { open: it.unfolded }, el('summary', {}, `${parts[0]} (+${parts.length - 1})`), ...parts.slice(1).map((x) => el('div', {}, x)));
    d.ontoggle = () => { it.unfolded = d.open; };
    return d;
  }

  const yes = (it, l) => (it.on && kept(it).includes(l) ? 'yes' : 'no');
  const done = () => items.filter((it) => it.result);
  $('batchCsvImages').onclick = () => {
    const nm = names(), rows = [['image', 'included', 'phase', 'layers', 'measurements', `mean_${unit}`, `sd_${unit}`, `min_${unit}`, `median_${unit}`, `max_${unit}`, `sd_of_layer_means_${unit}`, 'continuity', ...gapColumns(unit), 'angle_deg', `pixel_size_${unit}`, 'blur_sigma_px', 'notes']];
    for (const it of items) {
      if (!it.result) { rows.push([it.name, 'no', ...new Array(20).fill(''), it.state]); continue; }
      for (const p of ['A', 'B']) {
        const s = stats(it, p), r = it.result;
        rows.push([it.name, it.on ? 'yes' : 'no', nm[p], s.layers, s.n, s.mean, s.sd, s.min, s.median, s.max, s.sdLayerMeans, s.continuity, ...gapCells(s.gaps), r.angle, r.pixel, r.blurSigma ?? '', notesOf(it).join('; ')]);
      }
    }
    download('batch_images.csv', csv(rows), 'text/csv');
  };
  $('batchCsvLayers').onclick = () => {
    const nm = names(), rows = [['image', 'layer', 'phase', 'included', 'measurements', `mean_${unit}`, `sd_${unit}`, `min_${unit}`, `median_${unit}`, `max_${unit}`, `interface_roughness_${unit}`, 'continuity', ...gapColumns(unit), `reliable_from_${unit}`]];
    for (const it of done()) for (const l of it.result.layers) rows.push([it.name, l.id, nm[l.phase], yes(it, l), l.n, l.mean, l.sd, l.min, l.median, l.max, l.roughness, l.continuity, ...gapCells(l.gaps), l.gapResolution]);
    download('batch_layers.csv', csv(rows), 'text/csv');
  };
  $('batchCsvAll').onclick = () => {
    const nm = names(), rows = [['image', 'layer', 'phase', 'included', `thickness_${unit}`, 'x_start_px', 'y_start_px', 'x_end_px', 'y_end_px']];
    for (const it of done()) for (const l of it.result.layers) {
      const f = it.result.frame, inc = yes(it, l);
      l.samples.forEach((s, i) => rows.push([it.name, l.id, nm[l.phase], inc, l.values[i], ...frameToImage(f, s.u, s.start), ...frameToImage(f, s.u, s.end)]));
    }
    download('batch_measurements.csv', csv(rows), 'text/csv');
  };
  /** The parts of a report: all images together, a table of all of them, and the picture of each with its notes. */
  function report(key, terms) {
    if (!done().length) throw new Error('There is nothing to report yet. None of the images could be measured.');
    const nm = names(), s = used, seen = new Set(s.labels ?? []), own = items.filter((it) => it.own).length, open = items.filter(toCheck).length, out = items.filter((it) => it.result && !it.on).length;
    const rows = items.flatMap((it) => (it.result ? ['A', 'B'].map((p) => {
      const t = stats(it, p);
      return [it.name, it.on ? 'yes' : 'no', nm[p], t.layers, fmt(t.mean), fmt(t.sd), pct(t.continuity), pct(t.gaps.rate), pct(t.gaps.voidShare), `${+it.result.angle.toFixed(2)}°`, ...(unit === 'px' ? [] : [fmt(it.result.pixel)])];
    }) : [[it.name, 'no', it.failed ? 'failed' : 'not measured', ...new Array(unit === 'px' ? 7 : 8).fill('')]]));
    const pictures = items.map((it) => {
      const notes = it.result ? [...(it.on ? [] : ['Not counted']), ...(it.own ? ['Checked by hand'] : []), ...it.result.warnings.map((x, i) => (i < it.result.serious ? `⚠ ${x}` : x))] : [it.state];
      return el('figure', {}, el('figcaption', {}, it.name), ...(it.url ? [el('img', { src: it.url, alt: '' })] : []), ...(notes.length ? [el('ul', {}, ...notes.map((n) => el('li', {}, n)))] : []));
    });
    const stretch = stretchText(s.scaling.stretchY), drawn = items.filter((it) => it.result?.drawn).length;
    const left = [$('batchSkipOuter').checked && 'thick outermost layers and surroundings', $('batchSkipOdd').checked && 'all layers of unusual thickness'].filter(Boolean).join('; ');
    return {
      title: 'Layer thickness report, several images', file: 'several_images_layers_report',
      facts: [['Images', `${items.length} chosen, ${done().length} measured, ${counted().length} counted`], ['Setup', $('batchSetup').textContent.replace(/^Setup /, '')]],
      notes: [...(open ? [`⚠ ${count(open)} to check, because the measurement failed or may be wrong. See the notes at each image.`] : []), ...(out ? [`${count(out)} measured but not counted.`] : []),
        ...(unit === 'px' ? ['⚠ No scale is set, so lengths are in pixels.'] : [])],
      results: [copyOf($('batchTotal'))],
      more: [...(counted().length ? [['Distributions of all images together', copyOf($('batchCharts'))]] : []),
        ['Each image', table(['Image', 'Counted', 'Phase', 'Layers', `Mean (${unit})`, 'SD', 'Continuity', 'Interrupted', 'Void share', 'Angle', ...(unit === 'px' ? [] : [`${unit} per px`])], rows, 'names third')],
        ['Measured images', key, el('p', { class: 'hint' }, 'Layers that were left out may be drawn as well.'), el('div', { class: 'pictures' }, ...pictures)]],
      settings: [['Region', regionText(s.roi, s.ref.w, s.ref.h)], ['Left out', left || 'nothing'], ...layerSettings(s.options, { phases: seen.has(1) || seen.has(2) }),
        ...(stretch ? [['Vertical stretch', stretch]] : []),
        ...(seen.has(3) && items.some((it) => it.result?.own && !it.own) ? [['Defects', `areas painted over in the reference image, ${s.reference}, were left out there`]] : []),
        ...(drawn ? [['Coloured lines', `${count(drawn)} measured between coloured lines, without smoothing and corrections`]] : []),
        ...(own ? [['Checked by hand', `${count(own)}, which can have a region, layers and settings of their own`]] : [])],
      terms: [...terms, ['SD between images', 'standard deviation of the means of the images']],
    };
  }

  // The picker comes first if nothing is chosen yet; the summary follows in any case.
  $('batchOpen').onclick = () => { if (chosen.length) review(); else $('batchFiles').click(); };
  $('batchPick').onclick = () => $('batchFiles').click();
  $('batchFiles').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) { choose(f); review(); } };
  $('batchFiles').addEventListener('cancel', (e) => e.stopPropagation()); // it would close the dialog
  $('batchScale').onchange = review;
  $('batchDialog').onclose = () => { if ($('batchDialog').returnValue === 'start') start(); };
  $('batchStop').onclick = () => { stop = true; };
  $('batchClear').onclick = () => { clear(); showPanel(); };
  $('batchSkipOuter').onchange = $('batchSkipOdd').onchange = $('batchOnlyOpen').onchange = show;
  hint($('skipOuterLabel'), 'Outermost layers more than twice as thick as is typical of their phase in the image, and surroundings of the stack: those that end without a visible interface and those with a grey level of their own');
  hint($('skipOddLabel'), 'Layers more than twice or less than half as thick as the median of their phase in the image');
  /** Ids of the layers that the boxes above the list leave out. */
  const leftOut = (layers, aside) => { const outer = outerLayers(layers, aside), odd = unusualLayers(layers, outer); return layers.map((l) => l.id).filter((id) => skipped({ outer, odd }, id)); };
  choose([]);
  return { report, summary, choose, review, update, reveal, leftOut, size: () => items.length, rename: () => { if (items.length && JSON.stringify(names()) !== shownNames) show(); } };
}
