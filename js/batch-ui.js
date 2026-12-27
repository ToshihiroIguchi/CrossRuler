// Panel for measuring several images with one setup.
import { combine, phaseStats } from './core/batch.js';
import { frameToImage } from './core/image.js';
import { el, fmt, distributionCharts } from './charts.js';
import { csv, download, gapCells, gapColumns } from './export.js';

export function initBatch({ $, ask, decode, names, drawLines, drawGaps, busy, setup }) {
  let items = [], unit = 'px', stop = false, running = false;
  let shownNames = '', totalAt = 0, totalCost = 0;

  const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)} %` : '–');
  const skipped = ({ outer, odd }, id) => ($('batchSkipOuter').checked && outer.includes(id)) || ($('batchSkipOdd').checked && odd.includes(id));
  const kept = (it) => (it.result ? it.result.layers.filter((l) => !skipped(it.result, l.id)) : []);
  /** Statistics of one image and phase, kept because the table is redrawn after every image. */
  const stats = (it, p) => {
    if (!it.result) return phaseStats([], p); // not measured yet, so nothing to keep
    const key = [p, $('batchSkipOuter').checked, $('batchSkipOdd').checked].join();
    it.stats ??= {};
    return (it.stats[key] ??= phaseStats(kept(it), p));
  };
  const used = () => items.filter((it) => it.result && it.on);

  async function picture(img, r) {
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const full = new OffscreenCanvas(img.width, img.height), px = new ImageData(img.width, img.height);
    for (let i = 0, j = 0; i < img.gray.length; i++, j += 4) { px.data[j] = px.data[j + 1] = px.data[j + 2] = img.gray[i]; px.data[j + 3] = 255; }
    full.getContext('2d').putImageData(px, 0, 0);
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

  async function start(fileList) {
    const files = [...fileList];
    if (!files.length || busy.get()) return;
    $('batchError').textContent = '';
    const s = setup();
    busy.set(true); running = true; stop = false; totalCost = 0; // redraw the totals at once
    try {
      const { trained } = await ask('prepare', s);
      clear();
      unit = s.scaling.unit;
      items = files.map((f) => ({ name: f.name, on: true, state: 'Waiting' }));
      $('batch').hidden = false;
      $('batchSetup').textContent = [`Setup from ${s.reference}`, trained ? 'phases learned from its strokes' : 'phases split by brightness',
        s.scaling.mode === 'each' ? 'scale read from each image' : unit === 'px' ? 'no scale, lengths in pixels' : `1 px = ${fmt(s.scaling.pixel)} ${unit}`,
        s.angle === null ? 'angle estimated for each image' : `angle ${s.angle}°`].join(' · ');
      show();
      $('batch').scrollIntoView();
      for (let i = 0; i < files.length && !stop; i++) {
        const it = items[i];
        it.state = 'Measuring'; status(i);
        try {
          const img = await decode(files[i]);
          try {
            it.result = await ask('item', { gray: img.gray, w: img.width, h: img.height, text: img.text });
            it.state = '';
          } catch (e) { it.state = e.message; it.failed = true; }
          try { it.url = await picture(img, it.result); } catch (e) { it.result?.warnings.push(`No picture could be made (${e.message})`); }
        } catch (e) { it.state = e.message; it.failed = true; }
        show();
      }
      items.forEach((it) => { if (it.state === 'Waiting') it.state = 'Not measured'; });
    } catch (e) { $('batchError').textContent = e.message; } finally {
      busy.set(false); running = false;
      show();
    }
  }

  function status(i) { $('batchProgress').textContent = `Measuring ${i + 1} of ${items.length}…`; }

  function showTotals(nm, head, phase) {
    const t0 = performance.now(), total = el('tbody'), sets = used().map(kept);
    $('batchCharts').replaceChildren();
    for (const p of ['A', 'B']) {
      const c = combine(sets, p);
      total.append(el('tr', {}, ...[phase(p), c.images, c.layers, c.n, fmt(c.mean), fmt(c.sd), `${fmt(c.cv * 100, 3)} %`, fmt(c.p5), fmt(c.median), fmt(c.p95), fmt(c.meanOfImages), fmt(c.sdBetweenImages), pct(c.gaps.rate), pct(c.gaps.voidShare)].map((x) => el('td', {}, x instanceof Node ? x : String(x)))));
      if (c.n) $('batchCharts').append(distributionCharts(sets.flat().filter((l) => l.phase === p).flatMap((l) => l.values), nm[p], `f${p.toLowerCase()}`, unit, c));
    }
    $('batchTotal').replaceChildren(head([`Thickness (${unit})`, 'Images', 'Layers', 'Measurements', 'Mean', 'SD', 'CV', '5 %', 'Median', '95 %', 'Mean of images', 'SD between images', 'Interrupted', 'Void share']), total);
    totalAt = performance.now(); totalCost = totalAt - t0;
  }

  function show() {
    const nm = names(), ok = items.filter((it) => it.result).length, bad = items.filter((it) => it.failed).length;
    if (!running) $('batchProgress').textContent = `${ok} of ${items.length} images measured${bad ? `, ${bad} failed` : ''}`;
    $('batchStop').hidden = !running; $('batchClear').hidden = running;
    for (const id of ['batchCsvImages', 'batchCsvLayers', 'batchCsvAll']) $(id).disabled = running || !ok;

    const head = (cells) => el('thead', {}, el('tr', {}, ...cells.map((c) => el('th', { scope: 'col' }, c))));
    const phase = (p) => el('span', {}, el('i', { class: `dot ${p.toLowerCase()}` }), nm[p]);
    // Pooling all measurements gets slow with many images, so limit its share of the time while measuring.
    const renamed = JSON.stringify(nm) !== shownNames;
    shownNames = JSON.stringify(nm);
    if (!running || renamed || performance.now() - totalAt > 10 * totalCost) showTotals(nm, head, phase);

    const body = el('tbody');
    items.forEach((it, i) => {
      const box = el('input', { type: 'checkbox', 'aria-label': `Include ${it.name}`, disabled: !it.result });
      box.checked = it.on && !!it.result;
      box.onchange = () => { it.on = box.checked; show(); $('batchTable').querySelectorAll('tbody input')[i]?.focus(); };
      const pic = it.url ? el('button', { class: 'pic', 'aria-label': `Show ${it.name}` }, el('img', { src: it.url, alt: '' })) : '';
      if (it.url) pic.onclick = () => { $('previewName').textContent = it.name; $('previewImg').src = it.url; $('preview').showModal(); };
      const a = stats(it, 'A'), b = stats(it, 'B'), r = it.result;
      const cells = [];
      for (const s of [a, b]) cells.push(...(r ? [String(s.layers), fmt(s.mean), fmt(s.sd), pct(s.continuity), pct(s.gaps.rate), pct(s.gaps.voidShare)] : new Array(6).fill('')));
      cells.push(r ? `${+r.angle.toFixed(2)}°` : '', r && unit !== 'px' ? fmt(r.pixel) : '');
      const note = r ? r.warnings.map((w) => `⚠ ${w}`).join('. ') : `${it.failed ? '✕ ' : ''}${it.state}`;
      const tr = el('tr', {}, el('td', {}, el('label', {}, box, ` ${it.name}`)), el('td', {}, pic), el('td', { class: 'note' }, note), ...cells.map((c) => el('td', {}, c)));
      tr.classList.toggle('off', !it.on || !r);
      body.append(tr);
    });
    $('batchTable').replaceChildren(head(['Image', '', 'Notes', `${nm.A}: layers`, `Mean (${unit})`, 'SD', 'Continuity', 'Interrupted', 'Void share', `${nm.B}: layers`, `Mean (${unit})`, 'SD', 'Continuity', 'Interrupted', 'Void share', 'Angle', unit === 'px' ? '' : `${unit} per px`]), body);
  }

  const yes = (it, l) => (it.on && kept(it).includes(l) ? 'yes' : 'no');
  const done = () => items.filter((it) => it.result);
  $('batchCsvImages').onclick = () => {
    const nm = names(), rows = [['image', 'included', 'phase', 'layers', 'measurements', `mean_${unit}`, `sd_${unit}`, `min_${unit}`, `median_${unit}`, `max_${unit}`, `sd_of_layer_means_${unit}`, 'continuity', ...gapColumns(unit), 'angle_deg', `pixel_size_${unit}`, 'blur_sigma_px', 'notes']];
    for (const it of items) {
      if (!it.result) { rows.push([it.name, 'no', ...new Array(20).fill(''), it.state]); continue; }
      for (const p of ['A', 'B']) {
        const s = stats(it, p), r = it.result;
        rows.push([it.name, it.on ? 'yes' : 'no', nm[p], s.layers, s.n, s.mean, s.sd, s.min, s.median, s.max, s.sdLayerMeans, s.continuity, ...gapCells(s.gaps), r.angle, r.pixel, r.blurSigma ?? '', r.warnings.join('; ')]);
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
  $('batchOpen').onclick = () => $('batchFiles').click();
  $('batchFiles').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; start(f); };
  $('batchStop').onclick = () => { stop = true; };
  $('batchClear').onclick = () => { clear(); $('batch').hidden = true; };
  $('batchSkipOuter').onchange = $('batchSkipOdd').onchange = show;
  return { start, rename: () => { if (items.length && JSON.stringify(names()) !== shownNames) show(); } };
}
