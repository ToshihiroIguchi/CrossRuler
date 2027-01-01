// Areas of differently coloured parts: painting them, colouring the rest automatically, the results beside the image, and output.
import { EXCLUDED, MAX_CLASSES, NONE, brushPixels, composeAreas, measureAreas, outlinePixels } from './core/areas.js';
import { equivalentDiameter } from './core/grain-edit.js';
import { readNote, regionText } from './core/report.js';
import { el, fmt } from './charts.js';
import { csv, decodeLabels, download, encodeLabels } from './export.js';
import { legend, table } from './report.js';

const many = (n, word) => `${n} ${word}${n === 1 ? '' : 'es'}`;
const COLORS = [null, '#3987e5', '#eb6834', '#2fb344', '#d63fd1', '#ffd21f', '#18c5c9', '#8a5cf0', '#e5383b'];
const LEFT_OUT = '#9a9a9a', TOOLS = ['areaBrush', 'areaOutline', 'areaErase'];
const UNSURE = 0.15; // share of unsure pixels from which the colours were often wrong in synthetic images
const FIELDS = ['areaSmoothing', 'areaLeast', 'areaFlatten'];
const rgb = (v) => { const c = v === EXCLUDED ? LEFT_OUT : COLORS[v]; return [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)); };

/**
 * The state is kept in `S.areas`, so that it goes with its image: `paint` has what was painted by hand, `auto` what was coloured
 * automatically (null before that), both for the whole image. Classes keep their number while others are removed.
 */
export function initAreas({ $, S, view, ask, pixelSize, setBusy, fail, copy, base, tick, token }) {
  const fresh = (n = 0) => ({ classes: [{ value: 1, name: 'Background' }, { value: 2, name: 'Area 1' }], active: 2, paint: new Uint8Array(n), auto: null, unsure: 0, learned: '', used: null, undo: [], map: null, key: '', outline: null });
  const settings = () => ({ smoothing: Math.min(20, Math.max(0.5, +$('areaSmoothing').value || 1)), least: Math.min(1e6, Math.max(0, Math.round(+$('areaLeast').value) || 0)), flatten: $('areaFlatten').checked });
  const active = () => document.body.classList.contains('areas');
  const nameOf = (v) => S.areas.classes.find((c) => c.value === v)?.name || `Colour ${v}`;
  let brush = [0, 0]; // where the brush was last

  /** What the automatic colours were learned from, to tell when they can be improved. */
  function lessons() {
    const { paint } = S.areas; let hash = 0;
    for (let i = 0; i < paint.length; i++) if (paint[i] && paint[i] !== EXCLUDED) hash = (Math.imul(hash, 31) + i * 10 + paint[i]) | 0;
    const { smoothing, flatten } = settings();
    return `${hash} ${smoothing} ${flatten}`;
  }
  /** Colours of the region and their areas; only worked out anew after a change. */
  function update() {
    const a = S.areas, { x, y, w, h } = S.roi, { least } = settings(), key = JSON.stringify([S.roi, least]);
    if (a.map && a.key === key) return;
    const cut = (src) => { const out = new Uint8Array(w * h); for (let v = 0; v < h; v++) out.set(src.subarray((y + v) * S.img.w + x, (y + v) * S.img.w + x + w), v * w); return out; };
    const paint = cut(a.paint);
    a.map = composeAreas(paint, a.auto && cut(a.auto), w, h, least); a.key = key; a.roi = { ...S.roi };
    a.result = measureAreas(a.map, w, h, !!a.auto); a.now = lessons();
    const c = new OffscreenCanvas(w, h), t = c.getContext('2d'), d = t.createImageData(w, h), pixels = new Uint32Array(d.data.buffer);
    const [soft, strong] = [105, 165].map((alpha) => Array.from({ length: EXCLUDED + 1 }, (_, v) => (v ? new Uint32Array(Uint8Array.from([...rgb(v), alpha]).buffer)[0] : 0)));
    a.map.forEach((v, i) => { pixels[i] = (paint[i] ? strong : soft)[v]; });
    t.putImageData(d, 0, 0); a.canvas = c;
  }
  function changed() { S.areas.map = null; show(); }

  // ---------- changing ----------
  function remember() {
    const { undo, paint, auto, unsure, learned, used, classes, active: v } = S.areas;
    undo.push({ at: tick(), paint: encodeLabels(paint), auto, unsure, learned, used, classes: classes.map((c) => ({ ...c })), active: v });
    if (undo.length > 30) undo.shift();
  }
  function undo() {
    const a = S.areas; if (!a.undo.length || S.busy || a.drawing || a.outline) return;
    const { at, paint, classes, ...rest } = a.undo.pop(), names = new Map(a.classes.map((c) => [c.value, c.name])); // a name is not a step of its own
    Object.assign(a, rest, { classes: classes.map((c) => ({ ...c, name: names.get(c.value) ?? c.name })), paint: decodeLabels(paint, S.img.w * S.img.h, EXCLUDED) }); changed();
  }
  function add() {
    const a = S.areas, value = Array.from({ length: MAX_CLASSES }, (_, k) => k + 1).find((v) => !a.classes.some((c) => c.value === v));
    if (!value) return;
    let n = 1; while (a.classes.some((c) => c.name === `Area ${n}`)) n++;
    remember(); a.classes.push({ value, name: `Area ${n}` }); a.active = value; changed(); paintNow();
  }
  function remove(value) {
    const a = S.areas, without = (src) => src && src.map((v) => (v === value ? NONE : v));
    remember(); a.classes = a.classes.filter((c) => c.value !== value); a.paint = without(a.paint); a.auto = without(a.auto);
    if (a.active === value) a.active = a.classes[0].value;
    changed();
  }
  /** Choosing a colour means painting with it. */
  function paintNow() { if (S.tool !== 'areaBrush' && S.tool !== 'areaOutline') $('areaBrushTool').click(); }
  function choose(value) { S.areas.active = value; list(); paintNow(); view.render(); }

  function stamp(a, b) {
    const s = S.areas, v = s.value, t = s.live.getContext('2d');
    const box = brushPixels(a, b, +$('areaSize').value / 2, S.img.w, S.img.h, (i) => { s.paint[i] = v; });
    if (box.w <= 0 || box.h <= 0) return;
    const d = t.createImageData(box.w, box.h), c = v ? [...rgb(v), 165] : null; // erased pixels show the plain image until the brush is lifted
    for (let y = 0, k = 0; y < box.h; y++) for (let x = 0; x < box.w; x++, k++) { const p = s.paint[(box.y + y) * S.img.w + box.x + x]; if (p) d.data.set(p === v ? c : [...rgb(p), 165], 4 * k); }
    t.putImageData(d, box.x, box.y);
  }
  // These return whether the pointer was used here.
  function down(p) {
    if (!active() || !TOOLS.includes(S.tool)) return false;
    if (S.busy) return true;
    const a = S.areas;
    $('showAreas').checked = true;
    if (S.tool === 'areaOutline') a.outline = [p];
    else { remember(); a.live = new OffscreenCanvas(S.img.w, S.img.h); a.drawing = true; a.value = S.tool === 'areaErase' ? NONE : a.active; brush = p; stamp(p, p); }
    view.render(); return true;
  }
  function move(p) {
    const a = S.areas;
    if (a.drawing) { stamp(brush, p); brush = p; } else if (a.outline) { const [x, y] = a.outline.at(-1); if (Math.hypot(p[0] - x, p[1] - y) * view.k >= 2) a.outline.push(p); } else return active() && TOOLS.includes(S.tool);
    view.render(); return true;
  }
  function up(p) {
    const a = S.areas;
    if (a.drawing) {
      a.drawing = false; a.live = null;
      if (!p) a.paint = decodeLabels(a.undo.pop().paint, S.img.w * S.img.h, EXCLUDED); // cancelled, as by a second finger
      changed(); return true;
    }
    if (a.outline) {
      const points = a.outline; a.outline = null;
      if (p && points.length > 2) { remember(); outlinePixels(points, S.img.w, S.img.h, (i) => { a.paint[i] = a.active; }); changed(); } else view.render();
      return true;
    }
    return active() && TOOLS.includes(S.tool);
  }

  /** Another tool is chosen: drop an outline that is being drawn. */
  function leave() { if (S.areas) S.areas.outline = null; }

  async function colour() {
    if (S.busy) return;
    const now = token(), a = S.areas, bar = $('areaProgress'), { x, y, w, h } = S.roi, { smoothing, flatten } = settings(), learned = lessons();
    const cut = (from) => { const out = new Float32Array(w * h); for (let v = 0, k = 0; v < h; v++) for (let u = 0; u < w; u++, k++) out[k] = from((y + v) * S.img.w + x + u); return out; };
    const { gray, rgba } = S.img, paint = new Uint8Array(w * h);
    for (let v = 0; v < h; v++) paint.set(a.paint.subarray((y + v) * S.img.w + x, (y + v) * S.img.w + x + w), v * w);
    setBusy(true); $('error').textContent = ''; bar.hidden = false; bar.firstElementChild.value = 0; bar.lastElementChild.textContent = '';
    try {
      const planes = rgba ? [0, 1, 2].map((c) => cut((i) => rgba[4 * i + c])) : [cut((i) => gray[i])];
      const r = await ask('areas', { planes, w, h, paint, smoothing, flatten }, (v) => { bar.firstElementChild.value = v; bar.lastElementChild.textContent = `${Math.round(100 * v)} %`; });
      if (now !== token()) return;
      remember();
      const auto = new Uint8Array(S.img.w * S.img.h);
      for (let v = 0; v < h; v++) auto.set(r.labels.subarray(v * w, (v + 1) * w), (y + v) * S.img.w + x);
      Object.assign(a, { auto, unsure: r.unsure, learned, used: { smoothing, flatten } }); $('showAreas').checked = true; changed();
    } catch (e) { fail(e); } finally { setBusy(false); bar.hidden = true; }
  }

  // ---------- drawing ----------
  function drawMap(ctx) { const { roi, canvas } = S.areas; ctx.save(); ctx.imageSmoothingEnabled = false; ctx.drawImage(canvas, roi.x - 0.5, roi.y - 0.5); ctx.restore(); }
  function draw(ctx, px) {
    const { img, roi } = S, a = S.areas;
    update();
    if ($('showAreas').checked) { drawMap(ctx); if (a.live) ctx.drawImage(a.live, -0.5, -0.5); }
    ctx.fillStyle = '#0007'; ctx.beginPath(); ctx.rect(-0.5, -0.5, img.w, img.h); ctx.rect(roi.x - 0.5, roi.y - 0.5, roi.w, roi.h); ctx.fill('evenodd');
    ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 1.5 * px; ctx.strokeRect(roi.x - 0.5, roi.y - 0.5, roi.w, roi.h);
    if (a.outline) {
      ctx.beginPath(); a.outline.forEach((p) => ctx.lineTo(...p)); ctx.closePath();
      for (const [w, c] of [[4, '#000a'], [2, a.active === EXCLUDED ? LEFT_OUT : COLORS[a.active]]]) { ctx.lineWidth = w * px; ctx.strokeStyle = c; ctx.stroke(); }
    }
    if (S.cursor && (S.tool === 'areaBrush' || S.tool === 'areaErase')) { ctx.beginPath(); ctx.arc(...S.cursor, Math.max(0.5, +$('areaSize').value / 2), 0, 7); ctx.strokeStyle = '#fff'; ctx.lineWidth = px; ctx.stroke(); }
  }

  // ---------- results ----------
  const dotOf = (v) => el('i', { class: 'dot', style: `background:${v === EXCLUDED ? LEFT_OUT : COLORS[v]}` });
  /** Values of every colour. Sizes are those of whole patches; the area and its share also include the cut ones. */
  function results() {
    update();
    const { result, classes } = S.areas, p = pixelSize(), k = p.sx * p.sy;
    return {
      unit: p.unit, total: result.total * k, none: result.total ? result.none / result.total : 0, painted: result.none < result.total,
      rows: classes.map(({ value, name }) => {
        const { area, patches } = result.classes.get(value), whole = patches.filter((q) => !q.cut).map((q) => q.area * k);
        return { value, name: name || `Colour ${value}`, area: area * k, share: result.total ? area / result.total : 0, patches, whole: whole.length, cut: patches.length - whole.length,
          mean: whole.length ? whole.reduce((s, v) => s + v, 0) / whole.length : NaN, max: whole.reduce((m, v) => Math.max(m, v), whole.length ? 0 : NaN) };
      }),
    };
  }
  const percent = (x) => `${(100 * x).toFixed(x < 0.0995 ? 2 : 1)} %`;

  /** The colours to choose from, with what is left out as the last one. */
  function list() {
    const a = S.areas;
    $('areaClasses').replaceChildren(...a.classes.map((c, k) => {
      const pick = el('button', { type: 'button', class: a.active === c.value ? 'on' : '', 'aria-pressed': a.active === c.value, title: `Paint with this colour (${k + 1})`, 'aria-label': `Paint ${c.name}` }, dotOf(c.value));
      const name = el('input', { value: c.name, maxlength: 40, 'aria-label': `Name of colour ${k + 1}` });
      const drop = el('button', { type: 'button', title: 'Remove this colour', 'aria-label': `Remove ${c.name}`, disabled: a.classes.length < 3 }, '×');
      pick.onclick = () => choose(c.value); drop.onclick = () => { if (!S.busy) remove(c.value); };
      name.onchange = () => { // the rows stay, because the next click may already be on its way to one of them
        c.name = name.value.trim(); pick.setAttribute('aria-label', `Paint ${c.name}`); drop.setAttribute('aria-label', `Remove ${c.name}`); show(false);
      };
      return el('li', {}, pick, name, drop);
    }));
    $('areaExclude').classList.toggle('on', a.active === EXCLUDED); $('areaExclude').setAttribute('aria-pressed', a.active === EXCLUDED);
    $('areaAdd').disabled = a.classes.length >= MAX_CLASSES;
  }

  function show(rebuild = true) {
    if (!S.img || !active()) return; // worked out when it is looked at
    const a = S.areas; if (rebuild) list();
    const { unit, total, none, painted, rows } = results(), any = a.paint.some((v) => v) || !!a.auto;
    $('areaUndo').disabled = !a.undo.length; $('areaClear').disabled = !any;
    $('areaResult').hidden = !painted; $('areaLayer').hidden = !any; $('areaNote').textContent = painted ? '' : 'No results yet. Paint a few strokes with each colour.';
    if (!any) $('showAreas').checked = true;
    if (painted) {
      $('areaCards').replaceChildren(...rows.map((r) => el('div', { class: 'card' }, el('span', {}, dotOf(r.value), r.name), el('b', { translate: 'no' }, percent(r.share)),
        el('span', { class: 'hint' }, `${fmt(r.area)} ${unit}²`), el('span', { class: 'hint' }, r.whole ? `${many(r.whole, 'whole patch')}, mean ${fmt(r.mean)}, largest ${fmt(r.max)} ${unit}²` : r.cut ? 'No whole patches' : 'Not in the image'))));
      const notes = [];
      if (none > 0) notes.push(`⚠ ${percent(none)} of the region has no colour yet.${a.auto ? ' Press Colour the rest again.' : ' Paint it, or press Colour the rest.'}`);
      if (a.auto && a.learned !== a.now) notes.push('Strokes or settings changed since the rest was coloured. The strokes count already; press Colour the rest again to learn from them.');
      if (a.auto && a.unsure > UNSURE) notes.push('⚠ Low reliability: the colours are hard to tell apart in this image. Compare them with the image, paint more examples, or raise Smoothing.');
      if (unit === 'px') notes.push('⚠ No scale is set, so areas are in square pixels.');
      if (pixelSize().read) notes.push(readNote(pixelSize()));
      const cut = rows.reduce((s, r) => s + r.cut, 0);
      if (cut) notes.push(`${many(cut, 'patch')} cut by the edge of the region or by something left out${a.auto && none > 0 ? ', or beside parts without a colour' : ''}: they count for the area and its share, but not for the number and size of patches.`);
      a.notes = notes;
      $('areaTotal').textContent = `Region: ${fmt(total)} ${unit}²${a.result.total < S.roi.w * S.roi.h ? ', without what is left out' : ''}`;
      $('areaWarnings').replaceChildren(...notes.map((n) => el('li', {}, n)));
    }
    view.render();
  }
  /** What is under the pointer. */
  function point(p) {
    if (S.tool !== 'pan' || !S.areas.map || !p) return;
    const { roi, map } = S.areas, x = Math.round(p[0]) - roi.x, y = Math.round(p[1]) - roi.y, v = x < 0 || y < 0 || x >= roi.w || y >= roi.h ? NONE : map[y * roi.w + x];
    $('status').textContent = v === EXCLUDED ? 'Left out' : v ? nameOf(v) : '';
  }

  // ---------- output ----------
  const number = (x) => (Number.isFinite(x) ? String(+x.toPrecision(6)) : '');
  $('areaCopy').onclick = () => {
    const { rows, unit } = results();
    copy($('areaCopy'), [['Name', 'Share (%)', `Area (${unit}²)`, 'Whole patches', `Mean patch (${unit}²)`, `Largest patch (${unit}²)`], ...rows.map((r) => [r.name, number(100 * r.share), number(r.area), r.whole, number(r.mean), number(r.max)])]);
  };
  $('areaCsv').onclick = () => {
    const { rows, unit, none, total } = results();
    download(`${base()}_areas.csv`, csv([['name', 'share', `area_${unit}2`, 'whole_patches', 'cut_patches', `mean_patch_area_${unit}2`, `largest_patch_area_${unit}2`],
      ...rows.map((r) => [r.name, r.share, r.area, r.whole, r.cut, r.mean, r.max]), ...(none > 0 ? [['(no colour)', none, none * total, '', '', '', '']] : [])]), 'text/csv');
  };
  $('areaPatches').onclick = () => {
    const { rows, unit } = results(), p = pixelSize(), k = p.sx * p.sy, { roi } = S.areas;
    download(`${base()}_patches.csv`, csv([['name', 'patch', `area_${unit}2`, `equivalent_diameter_${unit}`, 'x_px', 'y_px', 'cut'],
      ...rows.flatMap((r) => r.patches.map((q, i) => [r.name, i + 1, q.area * k, equivalentDiameter(q.area * k), roi.x + q.x, roi.y + q.y, q.cut ? 'yes' : 'no']))]), 'text/csv');
  };
  $('areaPng').onclick = async () => {
    update();
    const c = new OffscreenCanvas(S.img.w, S.img.h), t = c.getContext('2d');
    t.translate(0.5, 0.5); t.drawImage(S.img.canvas, -0.5, -0.5); drawMap(t);
    download(`${base()}_areas.png`, await c.convertToBlob({ type: 'image/png' }));
  };
  function report() {
    const a = S.areas, { rows, unit, none, painted, total } = results(), { least } = settings(), { smoothing, flatten } = a.used ?? settings();
    if (!painted) throw new Error('There is nothing to report yet. Paint the areas first.');
    return {
      title: 'Area report', kind: 'areas', notes: a.notes,
      results: [table(['Name', 'Share', `Area (${unit}²)`, 'Whole patches', 'Cut patches', `Mean patch (${unit}²)`, `Largest patch (${unit}²)`],
        rows.map((r) => [r.name, percent(r.share), fmt(r.area), r.whole, r.cut, fmt(r.mean), fmt(r.max)]), 'names')],
      paint(ctx, px) { drawMap(ctx); ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 1.5 * px; ctx.strokeRect(S.roi.x - 0.5, S.roi.y - 0.5, S.roi.w, S.roi.h); },
      key: legend(...rows.map((r) => el('span', {}, dotOf(r.value), r.name)), ...(a.result.total < S.roi.w * S.roi.h ? [el('span', {}, dotOf(EXCLUDED), 'Left out')] : [])),
      settings: [['Region', regionText(S.roi, S.img.w, S.img.h)], ['Area measured', `${fmt(total)} ${unit}²`], ['Colours', a.auto ? `learned from strokes, which count as painted${a.learned !== a.now ? '; strokes or settings were changed afterwards' : ''}` : 'painted by hand'],
        ...(a.auto ? [['Smoothing', `${smoothing} px`], ['Ignore patches smaller than', least > 1 ? `${least} px` : 'none left out'], ['Remove shading', flatten ? 'yes' : 'no']] : [])],
      terms: [['Share', `of the region, without what is left out${none > 0 ? ' and including what has no colour' : ''}`], ['Patch', 'connected part of one colour'],
        ['Cut patches', `reach the edge of the region or something left out${a.auto && none > 0 ? ', or lie beside parts without a colour' : ''}; they count for the area and its share, but not for the size of patches`]],
    };
  }

  // ---------- project files ----------
  function save() {
    const a = S.areas;
    return a.undo.length || a.auto || a.paint.some((v) => v) ? { classes: a.classes, paint: encodeLabels(a.paint), auto: a.auto && encodeLabels(a.auto), unsure: a.unsure, current: a.learned === lessons(), used: a.used, settings: Object.fromEntries(FIELDS.map((id) => [id, id === 'areaFlatten' ? $(id).checked : $(id).value])) } : undefined;
  }
  function load({ areas: p }) {
    if (!p || !Array.isArray(p.classes) || !Array.isArray(p.paint)) return;
    const n = S.img.w * S.img.h, a = fresh(n), seen = new Set();
    const classes = p.classes.filter((c) => Number.isInteger(c?.value) && c.value >= 1 && c.value <= MAX_CLASSES && !seen.has(c.value) && seen.add(c.value)).map((c) => ({ value: c.value, name: String(c.name ?? '').slice(0, 40) }));
    if (classes.length < 2) return;
    Object.assign(a, { classes, active: classes[1].value, paint: decodeLabels(p.paint, n, EXCLUDED), auto: Array.isArray(p.auto) ? decodeLabels(p.auto, n, MAX_CLASSES) : null, unsure: +p.unsure || 0, used: p.used?.smoothing > 0 ? { smoothing: +p.used.smoothing, flatten: !!p.used.flatten } : null });
    for (const id of FIELDS) if (p.settings?.[id] !== undefined) { if (id === 'areaFlatten') $(id).checked = !!p.settings[id]; else $(id).value = p.settings[id]; }
    S.areas = a; a.learned = p.current ? lessons() : '';
  }

  // ---------- controls ----------
  $('areaAdd').onclick = () => { if (!S.busy) add(); };
  $('areaExclude').onclick = () => choose(EXCLUDED);
  $('areaRun').onclick = colour;
  $('areaUndo').onclick = undo;
  $('areaClear').onclick = () => { if (S.busy) return; remember(); Object.assign(S.areas, { paint: new Uint8Array(S.img.w * S.img.h), auto: null }); changed(); };
  $('areaSize').oninput = () => { $('areaSizeOut').textContent = `${$('areaSize').value} px`; view.render(); };
  $('showAreas').onchange = () => view.render();
  for (const id of FIELDS) $(id).onchange = () => changed();
  /** Keys that belong to this mode besides those that choose a tool. */
  function key(e) {
    const c = /^[1-8]$/.test(e.key) && S.areas.classes[e.key - 1];
    if (c) choose(c.value); else if (e.key === 'x') choose(EXCLUDED);
    else if (e.key === '[' || e.key === ']') { $('areaSize').value = +$('areaSize').value + (e.key === ']' ? 2 : -2); $('areaSize').oninput(); } else return false;
    return true;
  }
  return { fresh, show, draw, down, move, up, leave, undo, point, key, report, save, load };
}
