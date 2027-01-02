import { Viewer } from './viewer.js';
import { isTinted, rgbaToGray, toRgba, frameToImage, normalizeAngle } from './core/image.js';
import { clampRoi } from './core/analyze.js';
import { itemResult, itemRoi, legendNotes } from './core/batch.js';
import { UNITS, acrossScale, alongScale, pixelSizeFromText } from './core/scale.js';
import { doubtfulOuterLayers, outerLayers, summarize, unusualLayers } from './core/stats.js';
import { addGaps, gapStats } from './core/gaps.js';
import { isTiff, decodeTiff } from './core/tiff.js';
import { chromaOf } from './core/drawn.js';
import { makeStack } from './core/synthetic.js';
import { el, fmt, hint, distributionCharts, layerChart } from './charts.js';
import { initBatch } from './batch-ui.js';
import { initDimensions } from './dimensions.js';
import { initGrains } from './grains.js';
import { initAreas } from './areas.js';
import { initSizers } from './sizer.js';
import { brushPixels } from './core/areas.js';
import { doubleNote, layerSettings, readNote, regionText, scaleText } from './core/report.js';
import { copyOf, dot, legend, printReport } from './report.js';
import { csv, gapCells, gapColumns, encodeLabels, decodeLabels, download } from './export.js';

const $ = (id) => document.getElementById(id);
const COLORS = { A: '#3987e5', B: '#eb6834' };
const GAP_COLORS = { void: '#ff3df2', filled: '#ffe600', unclear: '#ffffff' };
const LABEL_RGBA = [null, [57, 135, 229, 170], [235, 104, 52, 170], [150, 150, 150, 200]];
const VALUE = { A: 1, B: 2, ignore: 3, erase: 0 };

/** Numbers the changes that can be undone, so that strokes and measurements are taken back in the order they were made. */
let changes = 0;
const tick = () => ++changes;

const S = {
  img: null, scale: null, pixel: null, roi: null, angle: 0, labels: null, undo: [],
  tool: 'pan', drag: null, cursor: null, result: null, excluded: new Set(), hover: null, busy: false,
};

// ---------- worker ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const calls = new Map();
let callId = 0;
worker.onmessage = ({ data }) => {
  const c = calls.get(data.id);
  if (!c) return;
  if (data.progress !== undefined) { c.onProgress?.(data.progress, data.text); return; }
  calls.delete(data.id);
  if (data.error) c.reject(new Error(data.error)); else c.resolve(data.result);
};
worker.onerror = (e) => {
  for (const c of calls.values()) c.reject(new Error(e.message || 'The analysis worker could not start. Open the app through a web server.'));
  calls.clear();
};
const ask = (type, payload, onProgress) => new Promise((resolve, reject) => {
  calls.set(++callId, { resolve, reject, onProgress });
  worker.postMessage({ id: callId, type, payload });
});

// ---------- loading ----------
function fail(e) { $('error').textContent = e?.message || String(e); $('error').scrollIntoView({ block: 'nearest' }); }

/** Enable what can be used now. While an image of a batch is checked, the image behind it is only set aside. */
let editing = null;
function gate() {
  const checking = !!editing, stale = !S.result || signature() !== S.result.signature;
  $('run').disabled = $('grainRun').disabled = $('areaRun').disabled = S.busy;
  document.querySelectorAll('[data-mode]').forEach((b) => { b.disabled = checking && b.dataset.mode !== 'layers'; });
  for (const id of ['open', 'samples']) $(id).disabled = checking;
  for (const id of ['batchOpen', 'batchStart']) $(id).disabled = S.busy || checking;
  document.querySelectorAll('.check').forEach((b) => { b.disabled = S.busy || checking; });
  $('editSave').disabled = S.busy || stale; $('editCancel').disabled = S.busy;
}
function setBusy(v) { S.busy = v; gate(); }

/** Show the results of the current image or those of several images; the other ones stay a click away. */
let panel = 'results', details = false;
function showPanel(name = panel) {
  const has = { results: !!S.result, batch: batch.size() > 0 && !editing }, any = has.results || has.batch;
  panel = has[name] || !has[name === 'batch' ? 'results' : 'batch'] ? name : name === 'batch' ? 'results' : 'batch';
  for (const id of ['results', 'batch']) $(id).hidden = !has[id] || panel !== id;
  $('panels').hidden = !any || !details; $('detailBar').hidden = !any;
  $('detailBar').textContent = `${details ? '▾' : '▸'} Details${details ? '' : panel === 'batch' ? ': each image, distributions, files to save' : ': distributions, single layers, files to save'}`;
  $('detailBar').setAttribute('aria-expanded', details);
  $('tabs').hidden = !has.results || !has.batch;
  document.querySelectorAll('[data-panel]').forEach((b) => { b.classList.toggle('on', b.dataset.panel === panel); b.setAttribute('aria-pressed', b.dataset.panel === panel); });
  $('work').classList.toggle('batch', details && !$('batch').hidden);
  $('side').hidden = !S.img; $('noResult').hidden = any;
  showSummary();
}
document.querySelectorAll('[data-panel]').forEach((b) => { b.onclick = () => { showPanel(b.dataset.panel); $('panels').scrollTop = 0; }; });
$('detailBar').onclick = () => { details = !details; showPanel(); };
function foldSide(folded) {
  $('side').classList.toggle('folded', folded); $('sideBody').hidden = folded;
  labelSide();
}
/** The button that folds the summary. While it is folded, a sign tells that there are warnings in it. */
function labelSide() {
  const folded = $('sideBody').hidden, warn = folded && !document.body.matches('.dims, .grains, .areas') && (!$('stale').hidden || $('warnings').textContent.includes('⚠'));
  const text = folded ? `Show the summary${warn ? ', which has warnings' : ''}` : 'Hide the summary';
  $('sideToggle').textContent = folded ? `«${warn ? ' ⚠' : ''}` : '»'; $('sideToggle').title = text; $('sideToggle').classList.toggle('stale', warn);
  $('sideToggle').setAttribute('aria-label', text); $('sideToggle').setAttribute('aria-expanded', !folded);
}
$('sideToggle').onclick = () => foldSide(!$('side').classList.contains('folded'));
foldSide(false);
initSizers();

// ---------- menus of the header ----------
/** Open one of the menus, or close all of them. */
function popup(id = null) {
  const focus = document.activeElement;
  if (focus?.closest('.popup') && focus.closest('.popup').id !== id) focus.blur(); // takes over what was typed, which hiding alone may not
  document.querySelectorAll('[data-popup]').forEach((b) => { const on = b.dataset.popup === id; $(b.dataset.popup).hidden = !on; b.setAttribute('aria-expanded', on); });
}
document.querySelectorAll('[data-popup]').forEach((b) => { b.onclick = () => popup($(b.dataset.popup).hidden ? b.dataset.popup : null); });
addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.pop')) popup(); }, true);
/** The scale and the steps can be used once an image is loaded completely. */
function ready(v) { $('steps').disabled = $('tools').disabled = $('grainSteps').disabled = $('areaSteps').disabled = $('scaleOpen').disabled = !v; if (!v) popup(); }
document.querySelectorAll('[data-hint]').forEach((n) => hint(n, n.dataset.hint));

/** Read a file. `rgba`, the colours, is null for grey images, and `chroma`, how strong they are, also for images without strong colours. */
async function decode(blob) {
  const img = await readPixels(blob), chroma = img.rgba && chromaOf(img.rgba);
  return { ...img, chroma, rgba: img.rgba && isTinted(img.rgba) ? img.rgba : null };
}
async function readPixels(blob) {
  const buf = await blob.arrayBuffer();
  if (isTiff(buf)) return decodeTiff(buf);
  let bmp;
  try { bmp = await createImageBitmap(blob); } catch { throw new Error('This file could not be read as an image.'); }
  const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, bmp.width, bmp.height); g.drawImage(bmp, 0, 0);
  const rgba = g.getImageData(0, 0, bmp.width, bmp.height).data;
  return { gray: rgbaToGray(rgba, bmp.width, bmp.height), rgba, width: bmp.width, height: bmp.height, text: '' };
}

let loading = 0;
async function setImage({ gray, rgba = null, chroma = null, width: w, height: h, text }, name, project = null) {
  popup(); // what was typed there belongs to the previous image
  const token = ++loading;
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d').putImageData(new ImageData(toRgba({ gray, rgba }), w, h), 0, 0);
  const layer = new OffscreenCanvas(w, h);
  Object.assign(S, {
    img: { gray, rgba, chroma, w, h, name, canvas }, strokes: layer, labels: new Uint8Array(w * h), undo: [], dims: dims.fresh(), grains: null, areas: areas.fresh(w * h), scale: null, read: null, auto: false, pixel: null, fromFile: false, entered: false,
    roi: { x: 0, y: 0, w, h }, angle: 0, result: null, excluded: new Set(), hover: null, drag: null,
  });
  $('fileName').translate = false; $('fileName').textContent = `${name} · ${w} × ${h} px`;
  $('error').textContent = ''; $('drop').hidden = true; $('toolbar').hidden = false; ready(false); $('saveProject').disabled = $('reportOpen').disabled = false;
  showPanel('results'); $('barLength').value = ''; $('pixelSize').value = ''; $('stretchY').value = 1;
  view.setImage(w, h);
  await ask('image', { gray, chroma, w, h });
  if (project) applyProject(project);
  else {
    const size = pixelSizeFromText(text), bars = await ask('bars');
    if (token !== loading) return;
    if (size) {
      $('unit').value = size < 5e-8 ? 'nm' : 'µm';
      S.pixel = size / UNITS[$('unit').value]; S.fromFile = true;
    }
    if (bars.length) S.scale = bars[0]; // with a pixel size from the file it only serves for comparison
    const height = await ask('height', { bars }); // printed information stays out of the default region
    if (token !== loading) return;
    S.roi.h = height;
    const angle = await ask('angle', { roi: S.roi });
    if (token !== loading) return;
    S.angle = angle;
  }
  ready(true); // only now are the scale, region and angle settled
  setTool('pan');
  refresh();
  readLength();
}

async function openFile(file) {
  if (!file) return;
  $('error').textContent = '';
  try {
    if (/\.json$/i.test(file.name) || file.type === 'application/json') {
      const p = JSON.parse(await file.text());
      if (p.app !== 'CrossRuler' || !/^data:image\/png;base64,/.test(p.image || '')) throw new Error('This is not a CrossRuler project file.');
      await setImage(await decode(await (await fetch(p.image)).blob()), p.name || 'project', p);
    } else await setImage(await decode(file), file.name || 'pasted image');
  } catch (e) { fail(e); }
}

const OPTION_IDS = ['lines', 'lineWidth', 'minThickness', 'smoothAlong', 'flattenSigma', 'voidLevel', 'bright', 'double', 'nameA', 'nameB', 'unit', 'barLength', 'stretchY'];
const CHECK_IDS = ['flatten', 'blurCorrection'];

const fieldValues = () => Object.fromEntries([...OPTION_IDS.map((id) => [id, $(id).value]), ...CHECK_IDS.map((id) => [id, $(id).checked])]);
function setFields(v) {
  for (const id of OPTION_IDS) if (v?.[id] !== undefined) $(id).value = v[id];
  for (const id of CHECK_IDS) if (v?.[id] !== undefined) $(id).checked = !!v[id];
}

function applyProject(p) {
  const okLine = (l) => l && ['x1', 'y1', 'x2', 'y2'].every((k) => Number.isFinite(l[k]));
  if (okLine(p.scale)) S.scale = p.scale;
  if (p.pixel > 0) { S.pixel = p.pixel; S.fromFile = p.pixelFrom === 'file'; S.entered = p.pixelFrom === 'hand'; }
  if (p.roi && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(p.roi[k]))) S.roi = clampRoi(p.roi, S.img.w, S.img.h);
  if (Number.isFinite(p.angle)) S.angle = p.angle;
  setFields(p.options);
  for (const id of ['voidLevel', 'double']) $(id).value = p.options?.[id] ?? ''; // missing in older files
  S.auto = p.lengthFrom === 'read' && +$('barLength').value > 0;
  if (Array.isArray(p.labels)) { S.labels = decodeLabels(p.labels, S.img.w * S.img.h); paintLabels(0, 0, S.img.w, S.img.h); }
  dims.load(p); areas.load(p);
}

$('saveProject').onclick = async () => {
  const blob = await S.img.canvas.convertToBlob({ type: 'image/png' });
  const image = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
  download(`${base()}.crossruler.json`, JSON.stringify({
    app: 'CrossRuler', version: 1, name: S.img.name, scale: S.scale, pixel: S.pixel, pixelFrom: S.pixel ? (S.fromFile ? 'file' : S.entered ? 'hand' : undefined) : undefined, lengthFrom: S.auto ? 'read' : undefined, roi: S.roi, angle: S.angle, options: fieldValues(),
    measurements: dims.save(), areas: areas.save(), labels: encodeLabels(S.labels), image,
  }), 'application/json');
};
const base = () => S.img.name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '_') || 'image';

$('open').onclick = () => $('file').click();
$('file').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; openFiles(f); };
const isProject = (f) => /\.json$/i.test(f.name);
/** Open the first file, or a project among them, as the image to set up, and keep all images for the batch. */
async function openFiles(files) {
  if (editing) { fail(new Error('Finish checking this image first.')); return; }
  const first = files.find(isProject) ?? files[0], images = files.filter((f) => !isProject(f));
  if (files.length < 2) { openFile(first); return; }
  setMode('layers');
  batch.choose(images);
  await openFile(first);
  if (S.img) $('status').textContent = `Set up and analyze this image first. Then measure all ${images.length} chosen images in step 4.`;
}
async function openSample(v) {
  popup(); $('error').textContent = '';
  try {
    if (v === 'nacre') {
      const r = await fetch('samples/nacre.jpg');
      if (!r.ok) throw new Error('The sample image could not be loaded.');
      await setImage(await decode(await r.blob()), 'nacre.jpg');
      $('barLength').value = 2; $('unit').value = 'µm'; S.auto = false; refresh();
    } else if (v === 'grains') {
      await setImage({ ...await ask('sample', { width: 900, height: 640, size: 46, spread: 0.35, line: -40, stripes: 0.2, relief: 12, noise: 9, blurSigma: 1.2, shade: 60, seed: 3 }), text: '' }, 'synthetic grains');
      setMode('grains'); grains.setForm('packed');
    } else if (v === 'particles') {
      await setImage({ ...await ask('sample', { separate: true, width: 900, height: 640, size: 44, spread: 0.4, cover: 0.45, seed: 4 }), text: '' }, 'synthetic particles');
      setMode('grains'); grains.setForm('separate');
    } else if (v === 'areas') {
      const s = await ask('sample', { width: 900, height: 640, size: 15, noise: 12, seed: 6, classes: [{ rgb: [128, 126, 122] }, { rgb: [178, 160, 120], share: 0.14 }, { rgb: [78, 92, 118], share: 0.08 }] });
      await setImage({ ...s, chroma: chromaOf(s.rgba), text: '' }, 'synthetic areas');
      setMode('areas');
    } else if (v === 'synthetic') {
      const s = makeStack({ width: 900, height: 640, layers: 28, thicknessA: 12, thicknessB: 24, angle: 4, shadeX: 90, shadeY: 40, levelA: 150, levelB: 105, noise: 9, blurSigma: 2, gaps: 0.25,
        breaks: [[5, -210, 28], [9, 60, 45], [13, -90, 16], [17, 190, 34], [21, -30, 22]].map(([layer, from, size]) => ({ layer, from, to: from + size, level: 15 })) });
      await setImage({ ...s, text: '' }, 'synthetic stack');
    }
  } catch (err) { fail(err); }
}
document.querySelectorAll('[data-sample]').forEach((b) => { b.onclick = () => openSample(b.dataset.sample); });
addEventListener('dragover', (e) => { e.preventDefault(); $('stage').classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('stage').classList.remove('over'); });
addEventListener('drop', (e) => {
  e.preventDefault(); $('stage').classList.remove('over');
  const files = [...e.dataTransfer.files];
  if (files.length > 1 && S.img && !$('steps').disabled && !editing && !files.some(isProject)) { setMode('layers'); batch.choose(files); batch.review(); } else if (files.length) openFiles(files);
});
addEventListener('paste', (e) => { const f = [...e.clipboardData.files][0]; if (f) openFiles([f]); });

// ---------- scale ----------
/** Physical size of an image pixel, or pixels when no scale is known. `read` is the length it rests on if that was only read from the image. */
function pixelSize() {
  const sy = Math.max(0.01, +$('stretchY').value || 1);
  let p = S.pixel;
  if (!p && S.scale && +$('barLength').value > 0) {
    p = +$('barLength').value / Math.hypot(S.scale.x2 - S.scale.x1, S.scale.y2 - S.scale.y1);
  }
  return p > 0 && Number.isFinite(p) ? { sx: p, sy: p * sy, unit: $('unit').value, read: S.auto && !S.pixel ? `${$('barLength').value} ${$('unit').value}` : '' } : { sx: 1, sy, unit: 'px' };
}
const distance = (l, p = pixelSize()) => Math.hypot((l.x2 - l.x1) * p.sx, (l.y2 - l.y1) * p.sy);

/** Take another scale line. A length that was only read belongs to the line before. */
function setLine(l) {
  S.scale = l;
  if (S.auto) { S.auto = false; $('barLength').value = ''; }
}
/** Read the length printed at the scale line. */
async function readLength() {
  const { img, scale } = S;
  S.read = null; showRead();
  if (!scale) return;
  const read = await ask('label', { line: scale }).catch(() => null); // it can still be entered
  if (S.img !== img || S.scale !== scale || !read) return;
  S.read = read; applyRead(); refresh();
}
/**
 * Use the length that was read until somebody confirms or changes it. Anything entered by hand and the size stated by the file go
 * first. An image of a batch that is being checked is there because its scale is in doubt, so it still has to be confirmed.
 */
function applyRead() {
  const field = $('barLength');
  if (!S.read || !S.scale || S.pixel || editing || field.value || field.validity.badInput) return;
  S.auto = true; $('unit').value = S.read.unit; field.value = S.read.value;
  if (document.activeElement === field) field.select(); // typing replaces it
}
/** The length read from the image, in the unit chosen. */
const readValue = () => +((S.read.value * UNITS[S.read.unit]) / UNITS[$('unit').value]).toPrecision(6);
/** Offer the length that was read, next to the text in the image, until it is entered or confirmed. */
function showRead() {
  const { read, img } = S, open = !!read && (S.auto || !(Math.abs(+$('barLength').value / readValue() - 1) < 1e-3));
  $('readRow').hidden = !open;
  if (!open) return;
  $('readUse').textContent = `${S.auto ? 'Confirm' : 'Use'} ${read.value} ${read.unit}`;
  // The box holds the middle of the letters only.
  const { x, y, w, h } = read.box, c = $('readPic'), sx = x - 1.2 * h, sy = y - h, sw = w + 2.4 * h, sh = 3 * h, k = Math.min(40 / sh, 180 / sw), dpr = devicePixelRatio || 1;
  c.width = Math.round(sw * k * dpr); c.height = Math.round(sh * k * dpr); c.style.width = `${sw * k}px`; c.style.height = `${sh * k}px`;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.drawImage(img.canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
}
$('readUse').onclick = () => {
  const { value, unit } = S.read;
  if (S.pixel) { if (S.fromFile) S.pixel *= UNITS[$('unit').value] / UNITS[unit]; else S.pixel = null; }
  $('unit').value = unit; $('barLength').value = value; S.auto = false;
  refresh(); popup();
};

$('detectBar').onclick = async () => {
  const bars = await ask('bars');
  if (!bars.length) { $('scaleInfo').textContent = 'No scale bar found. Draw the scale line by hand.'; return; }
  // Repeated clicks step through the candidates. A pixel size from the file stays, to be compared with each of them.
  const i = bars.findIndex((b) => S.scale && Math.abs(b.x1 - S.scale.x1) < 0.5 && Math.abs(b.y1 - S.scale.y1) < 0.5);
  setLine(bars[(i + 1) % bars.length]); if (!S.fromFile) S.pixel = null; refresh(); $('barLength').focus(); readLength();
};
for (const id of ['barLength', 'unit', 'stretchY']) {
  $(id).oninput = () => {
    if (id !== 'stretchY') S.auto = false;
    if (id === 'barLength' && !S.fromFile) S.pixel = null; // a pixel size from the file is only compared with this length
    if (id === 'unit' && S.pixel && S.unit) S.pixel *= UNITS[S.unit] / UNITS[$('unit').value];
    refresh();
  };
}
for (const id of ['barLength', 'pixelSize']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { $(id).blur(); popup(); } });
$('pixelSize').onchange = () => { S.pixel = +$('pixelSize').value > 0 ? +$('pixelSize').value : null; S.fromFile = false; S.entered = !!S.pixel; applyRead(); refresh(); };

// ---------- region and angle ----------
for (const id of ['fullRoi', 'grainFullRoi', 'areaFullRoi']) $(id).onclick = () => { S.roi = { x: 0, y: 0, w: S.img.w, h: S.img.h }; refresh(); };
$('angle').onchange = () => { S.angle = normalizeAngle(+$('angle').value || 0); refresh(); };
$('autoAngle').onclick = async () => { S.angle = await ask('angle', { roi: S.roi }); refresh(); };

// ---------- tools ----------
const HELP = {
  pan: '', scale: 'Drag from one end of the scale bar to the other. Hold Shift for a horizontal line.', roi: 'Drag a rectangle around the area to measure.',
  direction: 'Drag a line along one layer.', A: 'Paint inside a few layers of phase A.', B: 'Paint inside a few layers of phase B.',
  areaBrush: 'Paint inside an area with the chosen colour.', areaOutline: 'Drag around an area to fill it with the chosen colour.', areaErase: 'Take away what was painted.',
  ignore: 'Paint over defects or areas to leave out.', erase: 'Erase strokes.',
  distance: 'Click two points, or drag.', perpendicular: 'Drag along a line or click two points of it, then click the point to measure.', horizontals: 'Click where each of the two horizontal lines goes, or drag from one to the other.', verticals: 'Click where each of the two vertical lines goes, or drag from one to the other.',
  path: 'Click along the path. Double-click or press Enter to finish.',
  angle: 'Click a point on one line, the corner, then a point on the other line.', circle: 'Click three points on the circle.',
  ellipse: 'Click the two ends of the longest diameter, then the two ends of the shortest one, or drag along each.', join: 'Drag from one grain or particle into the next to make them one.', split: 'Drag a line across a grain or particle to cut it in two.', omit: 'Click grains or particles to leave them out, or to count them again.', exclude: 'Drag a rectangle around lettering, a scale bar or dirt. Click one to take it away.', area: 'Click around the outline. Click the first point again, double-click or press Enter to finish.',
};
const ONCE = ['pan', 'scale', 'roi', 'direction']; // these end by themselves
/** Without a tool, which is called 'pan', dragging moves the image and a click selects. */
function setTool(t) {
  if (t !== S.tool) { dims.leave(); areas.leave(); }
  S.tool = t; view.panTool = t === 'pan';
  document.querySelectorAll('[data-tool]').forEach((b) => { b.classList.toggle('on', b.dataset.tool === t); b.setAttribute('aria-pressed', b.dataset.tool === t); });
  $('view').style.cursor = t === 'pan' ? 'grab' : 'crosshair';
  $('status').textContent = ONCE.includes(t) ? HELP[t] : `${HELP[t]} To stop, press Esc or the button again.`;
  if (mode === 'grains') grains.point(S.cursor, true);
  if (t === 'scale') popup(); // the menu would cover the image; it comes back when the line is drawn
  if (t === 'A' || t === 'B') $('paint').open = true; // also when chosen by key
  showBrush(); view.render();
}
document.querySelectorAll('[data-tool]').forEach((b) => { b.onclick = () => setTool(S.tool === b.dataset.tool ? 'pan' : b.dataset.tool); });

const isBrush = () => S.tool in VALUE;
/** The brush controls only matter while painting, or when there are strokes to change. */
function showBrush() { $('brushTools').hidden = !(isBrush() || S.undo.length || S.labels?.some((v) => v)); }

function paintLabels(x0, y0, w, h) {
  if (w <= 0 || h <= 0) return;
  const g = S.strokes.getContext('2d'), d = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = LABEL_RGBA[S.labels[(y0 + y) * S.img.w + x0 + x]];
    if (c) d.data.set(c, (y * w + x) * 4);
  }
  g.putImageData(d, x0, y0);
}

function stamp(a, b) {
  const box = brushPixels(a, b, +$('brush').value / 2, S.img.w, S.img.h, (i) => { S.labels[i] = VALUE[S.tool]; });
  paintLabels(box.x, box.y, box.w, box.h);
}

const line = (a, b) => ({ x1: a[0], y1: a[1], x2: b[0], y2: b[1] });

const view = new Viewer($('view'), {
  draw,
  grab: (p) => dims.grab(p), click: (p) => (mode === 'grains' ? grains : dims).click(p), overlay: (ctx) => dims.loupe(ctx),
  down(p, e) {
    if (dims.down(p, e) || areas.down(p)) return;
    S.drag = { a: p, b: p };
    if (isBrush()) {
      S.undo.push({ at: tick(), labels: encodeLabels(S.labels) });
      if (S.undo.length > 30) S.undo.shift();
      stamp(p, p);
    }
    view.render();
  },
  move(p, e) {
    if (dims.move(p, e) || areas.move(p)) return;
    if (!S.drag) return;
    if (isBrush()) { stamp(S.drag.b, p); S.drag.b = p; } else {
      S.drag.b = e.shiftKey && !['roi', 'exclude'].includes(S.tool) ? (Math.abs(p[0] - S.drag.a[0]) > Math.abs(p[1] - S.drag.a[1]) ? [p[0], S.drag.a[1]] : [S.drag.a[0], p[1]]) : p;
    }
    view.render();
  },
  up(p, e) {
    if (dims.up(p, e) || areas.up(p)) return;
    const d = S.drag;
    S.drag = null;
    if (!d) return;
    if (isBrush()) { refresh(); return; }
    if (grains.drag(d.a, p)) { view.render(); return; }
    const l = line(d.a, d.b), len = Math.hypot(l.x2 - l.x1, l.y2 - l.y1);
    if (p === null) { view.render(); return; }
    if (len >= 3) {
      if (S.tool === 'scale') { setLine(l); S.pixel = null; S.fromFile = false; popup('scaleMenu'); $('barLength').focus(); readLength(); }
      if (S.tool === 'direction') S.angle = Math.round(normalizeAngle((Math.atan2(l.y2 - l.y1, l.x2 - l.x1) * 180) / Math.PI) * 100) / 100;
      if (S.tool === 'roi') S.roi = clampRoi({ x: Math.min(l.x1, l.x2), y: Math.min(l.y1, l.y2), w: Math.abs(l.x2 - l.x1) + 1, h: Math.abs(l.y2 - l.y1) + 1 }, S.img.w, S.img.h);
      setTool('pan');
    }
    refresh();
  },
  hover(p, e) { S.cursor = p; dims.hover(p, e); if (mode === 'grains') grains.point(p); if (mode === 'areas') { areas.point(p); view.render(); } if (isBrush()) view.render(); },
});
const dims = initDimensions({ $, S, view, pixelSize, segment, tag, copy, base, tick });
const grains = initGrains({ $, S, view, ask, pixelSize, setBusy, fail, copy, base, tick, token: () => loading });
const areas = initAreas({ $, S, view, ask, pixelSize, setBusy, fail, copy, base, tick, token: () => loading });

// ---------- what to measure ----------
let mode = 'layers';
function setMode(m) {
  mode = m;
  for (const c of ['dims', 'grains', 'areas']) document.body.classList.toggle(c, m === c);
  document.querySelectorAll('[data-mode]').forEach((b) => { b.classList.toggle('on', b.dataset.mode === m); b.setAttribute('aria-pressed', b.dataset.mode === m); });
  setTool('pan'); labelSide();
  if (S.img && m === 'grains') grains.show();
  if (S.img && m === 'areas') areas.show();
  if (S.img && m === 'dims') $('status').textContent = 'Choose on the left what to measure.';
}
document.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });
$('view').addEventListener('pointerleave', () => { S.cursor = null; if (mode === 'grains') grains.point(null); view.render(); });

$('undo').onclick = undo;
function undo() {
  if (!S.undo.length) return;
  S.labels = decodeLabels(S.undo.pop().labels, S.img.w * S.img.h);
  paintLabels(0, 0, S.img.w, S.img.h); refresh();
}
$('clear').onclick = () => { S.undo.push({ at: tick(), labels: encodeLabels(S.labels) }); S.labels.fill(0); paintLabels(0, 0, S.img.w, S.img.h); refresh(); };
$('brush').oninput = () => { $('brushOut').textContent = `${$('brush').value} px`; };
$('zoomIn').onclick = () => view.zoomAt(1.4);
$('zoomOut').onclick = () => view.zoomAt(1 / 1.4);
$('fit').onclick = () => view.fit();
for (const id of ['showLines', 'showGaps', 'showClasses', 'showStrokes']) $(id).onchange = () => view.render();

const KEYS = {
  layers: { a: 'A', b: 'B', x: 'ignore', e: 'erase', r: 'roi' },
  grains: { r: 'roi', j: 'join', x: 'split', o: 'omit', e: 'exclude' },
  areas: { r: 'roi', b: 'areaBrush', o: 'areaOutline', e: 'areaErase' },
  dims: { d: 'distance', p: 'perpendicular', h: 'horizontals', v: 'verticals', l: 'path', a: 'angle', o: 'circle', e: 'ellipse', g: 'area' },
};
$('helpOpen').onclick = () => { $('help').showModal(); $('help').scrollTop = 0; };
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.querySelector('.popup:not([hidden])')) { popup(); return; }
  if (!S.img || document.querySelector('dialog[open]') || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
  if (e.code === 'Space' && e.target === $('view')) { view.space = true; e.preventDefault(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { if (mode === 'grains') grains.undo(); else if (mode === 'areas') areas.undo(); else if (mode === 'dims' || dims.changed() > (S.undo.at(-1)?.at ?? 0)) dims.undo(); else undo(); e.preventDefault(); }
  if (e.ctrlKey || e.metaKey || e.altKey || $('steps').disabled) return;
  if (dims.key(e)) { e.preventDefault(); return; }
  if (mode === 'areas' && areas.key(e)) return;
  if (mode === 'grains' && grains.key(e)) { e.preventDefault(); return; }
  if (mode === 'dims' && e.key === 'n') { $('snap').click(); return; }
  const t = { ...KEYS[mode], ...(['grains', 'areas'].includes(mode) ? {} : { c: 'distance' }), s: 'scale', Escape: 'pan' }[e.key];
  if (t) setTool(t);
  if (mode !== 'layers') return;
  if (e.key === '[' || e.key === ']') { $('brush').value = +$('brush').value + (e.key === ']' ? 2 : -2); $('brush').oninput(); view.render(); }
});
addEventListener('keyup', (e) => { if (e.code === 'Space') view.space = false; });

// ---------- drawing ----------
function segment(ctx, l, color, px, ends = true) {
  const n = Math.atan2(l.y2 - l.y1, l.x2 - l.x1) + Math.PI / 2, c = 6 * px * Math.cos(n), s = 6 * px * Math.sin(n);
  for (const [w, col] of [[4, '#000a'], [2, color]]) {
    ctx.beginPath(); ctx.moveTo(l.x1, l.y1); ctx.lineTo(l.x2, l.y2);
    if (ends) for (const [x, y] of [[l.x1, l.y1], [l.x2, l.y2]]) { ctx.moveTo(x - c, y - s); ctx.lineTo(x + c, y + s); }
    ctx.lineWidth = w * px; ctx.strokeStyle = col; ctx.stroke();
  }
}
function tag(ctx, text, x, y, px) {
  ctx.font = `${13 * px}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width;
  ctx.fillStyle = '#000b'; ctx.fillRect(x, y - 15 * px, w + 10 * px, 20 * px);
  ctx.fillStyle = '#fff'; ctx.fillText(text, x + 5 * px, y);
}

function drawLines(ctx, r, l, width) {
  ctx.beginPath();
  for (const s of l.samples) { ctx.moveTo(...frameToImage(r.frame, s.u, s.start)); ctx.lineTo(...frameToImage(r.frame, s.u, s.end)); }
  ctx.lineWidth = width; ctx.strokeStyle = COLORS[l.phase]; ctx.stroke();
}

/** Interruptions as bars along the layer, coloured by what fills them. */
function drawGaps(ctx, r, l, width) {
  for (const p of (l.interruptions?.gaps ?? []).flatMap((g) => g.parts)) {
    for (const [w, color] of [[width * 1.7, '#000b'], [width, GAP_COLORS[p.kind]]]) {
      ctx.beginPath(); ctx.moveTo(...frameToImage(r.frame, p.start, p.v0)); ctx.lineTo(...frameToImage(r.frame, p.end, p.v1));
      ctx.lineWidth = w; ctx.strokeStyle = color; ctx.stroke();
    }
  }
}

function drawResult(ctx, px, highlight) {
  const r = S.result;
  if ($('showClasses').checked) {
    const f = r.frame;
    ctx.save();
    ctx.translate(f.cx, f.cy); ctx.rotate((f.angle * Math.PI) / 180); ctx.scale(f.scale, f.scale);
    ctx.globalAlpha = 0.35; ctx.imageSmoothingEnabled = false;
    ctx.drawImage(r.classCanvas, -f.w / 2, -f.h / 2); ctx.restore();
  }
  if ($('showLines').checked || highlight) drawLayers(ctx, px, highlight);
  if ($('showGaps').checked) for (const l of r.layers) if (highlight ? highlight === l.id : !S.excluded.has(l.id)) drawGaps(ctx, r, l, 3.5 * px);
}

function drawLayers(ctx, px, highlight) {
  const r = S.result;
  for (const l of r.layers) {
    const on = highlight === l.id;
    if (highlight ? !on && !$('showLines').checked : S.excluded.has(l.id)) continue;
    ctx.globalAlpha = highlight && !on ? 0.25 : 1;
    drawLines(ctx, r, l, (on ? 4 : 1.5) * px);
  }
  ctx.globalAlpha = 1;
}

/** The region, the direction and the result of the layer analysis. */
function drawSetup(ctx, px) {
  const { img, roi } = S;
  ctx.fillStyle = '#0007';
  ctx.beginPath(); ctx.rect(-0.5, -0.5, img.w, img.h); ctx.rect(roi.x - 0.5, roi.y - 0.5, roi.w, roi.h); ctx.fill('evenodd');
  if (S.result) drawResult(ctx, px, S.hover);
  if ($('showStrokes').checked) ctx.drawImage(S.strokes, -0.5, -0.5);
  ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 1.5 * px; ctx.strokeRect(roi.x - 0.5, roi.y - 0.5, roi.w, roi.h);
  if (S.result) return;
  // Direction guide, shown until there is a result to look at.
  const a = (S.angle * Math.PI) / 180, L = roi.w + roi.h;
  ctx.save(); ctx.beginPath(); ctx.rect(roi.x, roi.y, roi.w, roi.h); ctx.clip(); ctx.setLineDash([8 * px, 6 * px]);
  ctx.beginPath();
  for (const f of [-0.25, 0, 0.25]) {
    const o = f * Math.min(roi.w, roi.h), x = roi.x + roi.w / 2 - o * Math.sin(a), y = roi.y + roi.h / 2 + o * Math.cos(a);
    ctx.moveTo(x - L * Math.cos(a), y - L * Math.sin(a)); ctx.lineTo(x + L * Math.cos(a), y + L * Math.sin(a));
  }
  ctx.stroke(); ctx.restore();
}

function drawScale(ctx, px) {
  if (!S.scale) return;
  const p = pixelSize();
  segment(ctx, S.scale, '#7dff9b', px);
  if (p.unit !== 'px' && !S.pixel) tag(ctx, `${$('barLength').value} ${p.unit}`, S.scale.x1, Math.min(S.scale.y1, S.scale.y2) - 12 * px, px);
}

function draw(ctx, px) {
  const { img } = S;
  if (!img) return;
  ctx.imageSmoothingEnabled = px > 0.5;
  ctx.drawImage(img.canvas, -0.5, -0.5);
  if (mode === 'layers') drawSetup(ctx, px); else if (mode === 'grains') grains.draw(ctx, px); else if (mode === 'areas') areas.draw(ctx, px);
  drawScale(ctx, px);
  dims.draw(ctx, px);
  if (S.drag && ['scale', 'direction'].includes(S.tool)) segment(ctx, line(S.drag.a, S.drag.b), S.tool === 'scale' ? '#7dff9b' : '#ffd34d', px);
  if (S.drag && S.tool === 'roi') { const { a, b } = S.drag; ctx.setLineDash([6 * px, 4 * px]); ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 1.5 * px; ctx.strokeRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])); ctx.setLineDash([]); }
  if (S.cursor && isBrush()) { ctx.beginPath(); ctx.arc(...S.cursor, Math.max(0.5, +$('brush').value / 2), 0, 7); ctx.strokeStyle = '#fff'; ctx.lineWidth = px; ctx.stroke(); }
}

// ---------- analysis ----------
const options = () => ({
  lines: Math.min(2000, Math.max(1, Math.round(+$('lines').value) || 200)), lineWidth: Math.max(1, +$('lineWidth').value || 5),
  minThickness: Math.max(0, +$('minThickness').value || 0), smoothAlong: Math.max(0, +$('smoothAlong').value || 0),
  flatten: $('flatten').checked, flattenSigma: Math.max(0, +$('flattenSigma').value || 0), voidLevel: Math.max(0, +$('voidLevel').value || 0),
  blurCorrection: $('blurCorrection').checked, brightIsA: $('bright').value === '1', double: $('double').value,
});
/** Identifies the inputs of an analysis, to tell when a result is out of date. */
let labelVersion = 0;
const signature = () => JSON.stringify([S.roi, S.angle, options(), labelVersion]);

$('run').onclick = analyzeImage;
async function analyzeImage() {
  if (S.busy) return;
  const token = loading, bar = $('progress');
  setBusy(true); $('error').textContent = ''; bar.hidden = false;
  const sig = signature();
  try {
    const labels = S.labels.some((x) => x) ? S.labels : null;
    const r = await ask('analyze', { roi: S.roi, angle: S.angle, labels, options: options(), inBatch: !!editing }, (v, t) => { bar.firstElementChild.value = v; bar.lastElementChild.textContent = t; });
    if (token !== loading) return;
    if (!r.layers.length) throw new Error('No continuous layers were found. Check the region and the layer angle, or paint a few strokes for each phase. Images of fractured or very blurred stacks may not be measurable.');
    const c = new OffscreenCanvas(r.frame.w, r.frame.h), g = c.getContext('2d'), d = g.createImageData(r.frame.w, r.frame.h);
    r.classes.forEach((v, i) => { if (v) { const q = LABEL_RGBA[v]; d.data.set([q[0], q[1], q[2], 255], i * 4); } });
    g.putImageData(d, 0, 0);
    delete r.classes;
    const aside = [...r.open, ...r.others];
    S.result = { ...r, classCanvas: c, signature: sig }; S.outer = outerLayers(scaled().layers, aside); S.hover = null;
    S.excluded = new Set(editing ? batch.leftOut(scaled().layers, aside) : S.outer);
    showPanel('results'); $('status').textContent = HELP[S.tool];
    refresh();
  } catch (e) { fail(e); } finally { setBusy(false); bar.hidden = true; }
}

// ---------- results ----------
const names = () => ({ A: $('nameA').value.trim() || 'Phase A', B: $('nameB').value.trim() || 'Phase B' });

function scaled() {
  const p = pixelSize(), k = acrossScale(S.result.frame, p.sx, p.sy), ku = alongScale(S.result.frame, p.sx, p.sy);
  const layers = S.result.layers.map((l) => ({
    id: l.id, phase: l.phase, continuity: l.continuity, roughness: l.roughness * k, samples: l.samples, interruptions: l.interruptions, gaps: gapStats([l], ku), gapResolution: l.interruptions ? l.interruptions.resolution * ku : NaN,
    values: l.samples.map((s) => s.thickness * k), ...summarize(l.samples.map((s) => s.thickness * k)),
  }));
  return { layers, unit: p.unit, k, ku };
}

const head = (cells) => el('thead', {}, el('tr', {}, ...cells.map((c) => el('th', { scope: 'col' }, c))));
const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)} %` : '–');
const row = (cells) => el('tr', {}, ...cells.map((c) => el('td', {}, c)));

function showResults() {
  const { layers, unit, ku } = scaled(), nm = names(), used = layers.filter((l) => !S.excluded.has(l.id));
  const body = el('tbody'), gapBody = el('tbody'), charts = $('charts');
  charts.replaceChildren();
  for (const p of ['A', 'B']) {
    const ls = used.filter((l) => l.phase === p), v = ls.flatMap((l) => l.values), s = summarize(v), m = summarize(ls.map((l) => l.mean));
    const cont = ls.reduce((t, l) => t + l.continuity, 0) / ls.length;
    const name = el('span', {}, el('i', { class: `dot ${p.toLowerCase()}` }), nm[p]);
    body.append(row([name, `${ls.length}`, `${s.n}`, fmt(s.mean), fmt(s.sd), `${fmt(s.cv * 100, 3)} %`, fmt(m.sd), fmt(s.min), fmt(s.p5), fmt(s.median), fmt(s.p95), fmt(s.max), pct(cont)]));
    const g = addGaps(ls.map((l) => l.gaps));
    gapBody.append(row([name.cloneNode(true), `${g.layers}`, fmt(g.length), `${g.count}`, pct(g.rate), fmt(g.meanLength), pct(g.voidShare), pct(g.filledShare), pct(g.unclearShare)]));
    if (v.length) charts.append(distributionCharts(v, nm[p], `f${p.toLowerCase()}`, unit, s));
  }
  $('summary').replaceChildren(head([`Thickness (${unit})`, 'Layers', 'Measurements', 'Mean', 'SD', 'CV', 'SD of layer means', 'Min', '5 %', 'Median', '95 %', 'Max', 'Continuity']), body);
  const kind = (k, text) => el('span', {}, el('i', { class: `dot ${k}` }), text);
  $('gaps').replaceChildren(head([`Interruptions (${unit})`, 'Layers', 'Length checked', 'Interruptions', 'Interrupted', 'Mean length', kind('void', 'Void'), kind('filled', 'Filled'), kind('unclear', 'Unclear')]), gapBody);
  const gh = $('gaps').querySelectorAll('th');
  hint(gh[2], 'Total length of the layers between their first and last measurement, and of voids in which they leave the region'); hint(gh[4], 'Interrupted length divided by the length checked');
  hint(gh[6], 'Share of the interrupted length that is void'); hint(gh[7], 'Share of the interrupted length that is filled by something other than the layer'); hint(gh[8], 'Share of the interrupted length that could not be judged');
  if (used.length) charts.append(layerChart(used, nm, unit, highlight));

  const tb = el('tbody');
  for (const l of layers) {
    const off = S.excluded.has(l.id), box = el('input', { type: 'checkbox', 'aria-label': `Include ${l.id}` });
    box.checked = !off;
    box.onchange = () => { if (box.checked) S.excluded.delete(l.id); else S.excluded.add(l.id); const i = layers.indexOf(l); showResults(); $('layers').querySelectorAll('tbody input')[i]?.focus(); view.render(); };
    const r = row([el('label', {}, box, ` ${l.id}`), el('span', {}, el('i', { class: `dot ${l.phase.toLowerCase()}` }), nm[l.phase]), `${l.n}`, fmt(l.mean), fmt(l.sd), fmt(l.min), fmt(l.max), fmt(l.roughness, 3), pct(l.continuity), pct(l.gaps.rate), pct(l.gaps.voidShare)]);
    r.classList.toggle('off', off);
    r.onpointerenter = () => highlight(l.id); r.onpointerleave = () => highlight(null);
    tb.append(r);
  }
  $('layers').replaceChildren(head(['Layer', 'Phase', 'Measurements', `Mean (${unit})`, 'SD', 'Min', 'Max', 'Interface roughness', 'Continuity', 'Interrupted', 'Void share']), tb);
  const ths = $('layers').querySelectorAll('th');
  hint(ths[7], 'RMS deviation of the interfaces from a straight line'); hint(ths[8], 'Share of measurement lines on which the layer is present, also counting lines beyond its ends');
  hint(ths[9], 'Interrupted share of the layer between its ends'); hint(ths[10], 'Share of the interrupted length that is void');

  const r = S.result, notes = [r.drawn === 'used' ? 'Measured between the coloured lines in the image. Their centres are taken as the interfaces.' : r.trained ? 'Phases learned from your strokes.' : r.reused ? 'Phases learned from the strokes on the reference image.' : r.quality.reasons.includes('network') ? '⚠ The phases are too much alike in brightness, so a neural network followed the layers. The interfaces themselves were measured by brightness. Compare the overlay with the image.' : 'Phases separated automatically by brightness.'];
  if (unit === 'px') notes.push('⚠ No scale is set, so lengths are in pixels.');
  if (pixelSize().read) notes.push(readNote(pixelSize()));
  if (r.drawn === 'removed') notes.push('Coloured marks in the region were ignored, because they do not outline the layers. The layers were measured by brightness.');
  if (r.blurSigma) {
    notes.push(`Image blur: ${fmt(r.blurSigma, 2)} px (Gaussian σ).`);
    const thin = Math.min(...layers.map((l) => l.median)) / scaled().k;
    if (thin < 2.5 * r.blurSigma) notes.push('⚠ Some layers are thinner than 2.5 times the blur, so their thickness is uncertain. Use a sharper or more magnified image if you can.');
  }
  if (r.quality.level === 'poor') notes.push(`⚠ Low reliability: on average a layer could be followed through only ${Math.round(r.quality.coverage * 100)} % of the region. Compare the overlay with the image, choose a region with continuous layers, or paint strokes.`);
  if (r.inside) notes.push('Only the stack of fine layers was measured. Its thicker surroundings were left out.');
  if (r.surrounded) {
    const out = r.others.filter((id) => S.excluded.has(id));
    notes.push(`Surroundings with a grey level of their own were ${r.others.length && !out.length ? 'recognised' : 'left out'}${out.length ? `: ${out.join(', ')}. Tick the box in the layer table to include them` : ''}.`);
  }
  const { reasons, striped, coverage, double } = r.quality;
  if (double) notes.push(`⚠ ${doubleNote(double)}. If these are single layers, choose phase ${double.phase} at “Layers that look double” under Phases and analyze again.`);
  if (r.joined) notes.push(`${r.joined} layers that look double were measured as one layer each, from edge to edge.`);
  if (r.joined === 0) notes.push('No layer was found in two parts. Layers with an uneven middle were measured by the brightness of their edges.');
  if (reasons.includes('stripes')) notes.push(`⚠ Layers were probably missed: a regular pattern of thinner layers shows ${striped.length ? `inside ${striped.slice(0, 8).join(', ')}${striped.length > 8 ? ', …' : ''}` : 'where nothing was measured'}. Choose a region inside the stack without its surroundings, or paint strokes on the thin layers.`);
  if (reasons.includes('gaps')) notes.push(`⚠ On average a layer could be followed through only ${Math.round(coverage * 100)} % of the region. Compare the overlay with the image.`);
  if (r.quality.level === 'check' && reasons.includes('phases')) notes.push('⚠ The two phases are hard to tell apart in this image. Compare the overlay with the image, or paint strokes.');
  if (r.gapResolution) {
    const worse = used.filter((l) => l.interruptions?.resolution > r.gapResolution), most = Math.max(...worse.map((l) => l.interruptions.resolution));
    notes.push(`Interruptions shorter than about ${fmt(r.gapResolution * ku, 2)} ${unit} can be missed${worse.length ? `, and up to ${fmt(most * ku, 2)} ${unit} in ${worse.slice(0, 8).map((l) => l.id).join(', ')}${worse.length > 8 ? ', …' : ''}` : ''}.`);
  }
  if (used.some((l) => !l.gaps.layers || l.interruptions.faint || l.interruptions.onlyVoids)) notes.push('⚠ Interruptions could not be judged in some layers or parts of them, because their contrast is too low.');
  if (!r.blurSure) notes.push('⚠ The blur of the image could not be determined. Thicknesses are not corrected for it, and short interruptions are uncertain.');
  if (!r.voids && used.some((l) => l.gaps.count)) notes.push('⚠ Voids cannot be told from the darker phase, so interruptions are listed as unclear. Set a grey level for voids in Settings if you can see a difference.');
  if (r.hiddenThin) notes.push(`⚠ ${r.hiddenThin === 1 ? 'One continuous layer is' : `${r.hiddenThin} continuous layers are`} thinner than the limit in Settings and not measured. Clear “Ignore layers thinner than” to set the limit automatically.`);
  const outer = S.outer.filter((id) => S.excluded.has(id) && !r.open.includes(id) && !r.others.includes(id));
  if (r.open.length) notes.push(`⚠ Probably surroundings of the stack, because no interface is visible on the outer side: ${r.open.join(', ')}${r.open.every((id) => S.excluded.has(id)) ? ' (left out)' : ''}. Check that the layers beside it do not include a part of the surroundings; if they do, choose a region closer to the stack.`);
  if (outer.length) notes.push(`Thick outermost layers left out: ${outer.join(', ')}. Tick the box in the layer table to include them.`);
  const unsure = doubtfulOuterLayers(scaled().layers, [...r.open, ...r.others]).filter((id) => !S.excluded.has(id));
  if (unsure.length) notes.push(`⚠ Check the outermost layers ${unsure.join(', ')}: with so few layers, a cover of a similar grey level cannot be told from a layer of the stack. Clear the box in the layer table if they are not part of it.`);
  // Outermost layers left out by default still count as layers of their phase, so that small stacks are checked too.
  const odd = unusualLayers(layers.filter((l) => !S.excluded.has(l.id) || S.outer.includes(l.id)), S.outer).filter((id) => !S.excluded.has(id));
  if (odd.length) notes.push(`⚠ Unusual thickness: ${odd.slice(0, 8).join(', ')}${odd.length > 8 ? ', …' : ''}. Clear the box in the layer table if this is not part of the stack.`);
  if (r.fragments) notes.push(`${r.fragments} short layer fragments were left out.${r.fragments > layers.length ? ' Try more smoothing along the layers in Settings, or paint strokes.' : ''}`);
  $('notes').textContent = notes.join(' ');
  S.summary = { unit, notes, warnings: notes.filter((n) => n.startsWith('⚠')), phases: ['A', 'B'].map((p) => {
    const all = layers.filter((l) => l.phase === p), ls = all.filter((l) => used.includes(l)), { n, mean, sd } = summarize(ls.flatMap((l) => l.values));
    return { phase: p, layers: ls.length, left: all.length - ls.length, n, mean, sd, gaps: addGaps(ls.map((l) => l.gaps)) };
  }) };
  showSummary();
}

/** The interrupted share of a phase, and how much of it is void where that could be judged. */
function interruptedLine({ gaps: g }) {
  const line = el('span', { class: 'interrupted' }, 'Interrupted ', el('strong', { translate: 'no' }, pct(g.rate)), g.count && g.unclear < g.gap ? ` · ${pct(g.voidShare)} of it void` : '');
  hint(line, 'Interrupted length of the layers divided by the length checked, from the first to the last measurement of each layer and through a void at the border of the region. Details has the number and kinds of interruptions.');
  return line;
}

/** Thickness and interruptions beside the image, of the current image or of all images of the batch. */
function showSummary() {
  const s = panel === 'batch' ? batch.summary() : S.result && S.summary, nm = names(), many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  $('summaryBox').hidden = !s; $('stale').hidden = $('staleDetails').hidden = panel === 'batch' || !S.result || signature() === S.result.signature;
  $('cards').replaceChildren(...(s ? s.phases.map((c) => el('div', { class: 'card' },
    el('span', {}, el('i', { class: `dot ${c.phase.toLowerCase()}` }), nm[c.phase]),
    el('b', { translate: 'no' }, c.n ? `${fmt(c.mean)} ± ${fmt(c.sd, 3)} ${s.unit}` : '–'),
    ...(c.n ? [interruptedLine(c)] : []),
    el('span', { class: 'hint' }, `${c.images === undefined ? '' : `${many(c.images, 'image')} · `}${many(c.layers, 'layer')} · ${many(c.n, 'measurement')}${c.left ? ` · ${c.left} left out` : ''}`))) : []));
  $('warnings').replaceChildren(...(s?.warnings ?? []).map((w) => el('li', {}, w)));
  labelSide();
}
$('copySummary').onclick = async () => {
  const s = panel === 'batch' ? batch.summary() : S.summary, nm = names(), number = (x) => (Number.isFinite(x) ? String(+x.toPrecision(6)) : '');
  const rows = [['Phase', `Mean (${s.unit})`, `SD (${s.unit})`, 'Interrupted (%)', 'Void share (%)', 'Layers', 'Measurements'], ...s.phases.map((c) => [nm[c.phase], number(c.mean), number(c.sd), number(c.gaps.rate * 100), number(c.gaps.voidShare * 100), c.layers, c.n])];
  copy($('copySummary'), rows);
};
/** Put a table on the clipboard, in the form that spreadsheets take over as cells. */
async function copy(button, rows) {
  const text = button.dataset.text ??= button.textContent;
  const table = rows.map((r) => r.join('\t')).join('\n');
  let done;
  // Browsers offer navigator.clipboard on HTTPS and localhost only, not on a plain address in the local network.
  try { if (navigator.clipboard) { await navigator.clipboard.writeText(table); done = true; } else done = copySelected(button, table); } catch { done = false; }
  button.textContent = done ? 'Copied' : 'Copying is not allowed here';
  setTimeout(() => { button.textContent = text; }, 1500);
}
/** Copy text by selecting it in a field that exists only for this moment. Returns whether it worked. */
function copySelected(button, text) {
  const field = el('textarea', { readonly: '', style: 'position:fixed;top:0;left:0;opacity:0' });
  field.value = text;
  button.after(field);
  field.select();
  try { return document.execCommand('copy'); } finally { field.remove(); button.focus(); }
}
function highlight(id) { if (S.hover !== id) { S.hover = id; view.render(); } }

$('csvLayers').onclick = () => {
  const { layers, unit } = scaled(), nm = names();
  download(`${base()}_layers.csv`, csv([['layer', 'phase', 'included', 'measurements', `mean_${unit}`, `sd_${unit}`, `min_${unit}`, `median_${unit}`, `max_${unit}`, `interface_roughness_${unit}`, 'continuity', ...gapColumns(unit), `reliable_from_${unit}`],
    ...layers.map((l) => [l.id, nm[l.phase], S.excluded.has(l.id) ? 'no' : 'yes', l.n, l.mean, l.sd, l.min, l.median, l.max, l.roughness, l.continuity, ...gapCells(l.gaps), l.gapResolution])]), 'text/csv');
};
$('csvAll').onclick = () => {
  const { layers, unit } = scaled(), nm = names(), f = S.result.frame;
  const rows = [['layer', 'phase', 'included', `thickness_${unit}`, 'x_start_px', 'y_start_px', 'x_end_px', 'y_end_px']];
  for (const l of layers) l.samples.forEach((s, i) => rows.push([l.id, nm[l.phase], S.excluded.has(l.id) ? 'no' : 'yes', l.values[i], ...frameToImage(f, s.u, s.start), ...frameToImage(f, s.u, s.end)]));
  download(`${base()}_measurements.csv`, csv(rows), 'text/csv');
};
$('csvGaps').onclick = () => {
  const { layers, unit, ku } = scaled(), nm = names(), f = S.result.frame;
  const rows = [['layer', 'phase', 'included', 'interruption', 'kind', `length_${unit}`, 'x_start_px', 'y_start_px', 'x_end_px', 'y_end_px']];
  for (const l of layers) l.interruptions?.gaps.forEach((g, i) => { for (const p of g.parts) rows.push([l.id, nm[l.phase], S.excluded.has(l.id) ? 'no' : 'yes', i + 1, p.kind, (p.end - p.start) * ku, ...frameToImage(f, p.start, p.v0), ...frameToImage(f, p.end, p.v1)]); });
  download(`${base()}_interruptions.csv`, csv(rows), 'text/csv');
};
$('png').onclick = async () => {
  const c = new OffscreenCanvas(S.img.w, S.img.h), g = c.getContext('2d');
  g.translate(0.5, 0.5); g.drawImage(S.img.canvas, -0.5, -0.5);
  drawResult(g, Math.max(0.6, S.img.w / 1600), null);
  download(`${base()}_annotated.png`, await c.convertToBlob({ type: 'image/png' }));
};

const batch = initBatch({
  $, ask, decode, names, drawLines, drawGaps,
  busy: { get: () => S.busy, set: setBusy }, gate, check, show: () => { details = true; showPanel('batch'); }, changed: () => { if (panel === 'batch') showSummary(); },
  /** Whether the current image has a result that belongs to its present settings. */
  analyzed: () => !!S.result && signature() === S.result.signature,
  setup() {
    // For other images, a length that was only read is none that was entered: theirs are then read and have to be confirmed.
    const p = pixelSize(), fields = fieldValues(), each = $('batchScale').value === 'each';
    if (S.auto) fields.barLength = '';
    return {
      reference: S.img.name, ref: { w: S.img.w, h: S.img.h }, fields, labels: S.labels.some((v) => v) ? S.labels.slice() : null, refAngle: S.angle, roi: S.roi, options: options(),
      angle: $('batchAngle').value === 'same' ? S.angle : null,
      scaling: {
        mode: $('batchScale').value, pixel: p.sx, refPixel: p.unit === 'px' ? null : p.sx, stretchY: p.sy / p.sx,
        unit: each ? $('unit').value : p.unit, barLength: each && S.auto ? 0 : +$('barLength').value || 0, read: p.read,
      },
    };
  },
});

// ---------- report ----------
const TERMS = [
  ['SD', 'standard deviation of all single measurements of a phase, within and between its layers'], ['Continuity', 'share of the measurement lines on which a layer is present, also counting lines beyond its ends'],
  ['Interrupted', 'interrupted length of the layers divided by the length checked, from the first to the last measurement of each layer and through a void at the border of the region'], ['Void share', 'share of the interrupted length that is void'],
];
const layerKey = () => { const nm = names(); return legend(dot('a', nm.A), dot('b', nm.B), 'Interruptions:', dot('void', 'Void'), dot('filled', 'Filled'), dot('unclear', 'Unclear')); };
function reportLayers() {
  if (!S.result) throw new Error('There is nothing to report yet. Press Analyze first.');
  if (signature() !== S.result.signature) throw new Error('Settings changed since this analysis. Analyze again before you make a report.');
  const r = S.result, seen = new Set(S.labels), layers = copyOf($('layers')), left = r.layers.some((l) => S.excluded.has(l.id));
  layers.className = 'second';
  return {
    title: 'Layer thickness report', kind: 'layers', notes: S.summary.notes, results: [copyOf($('summary')), copyOf($('gaps'))],
    paint(ctx, px) {
      const used = r.layers.filter((l) => !S.excluded.has(l.id));
      for (const l of used) drawLines(ctx, r, l, 0.8 * px);
      for (const l of used) drawGaps(ctx, r, l, 2.5 * px);
      ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 1.5 * px; ctx.strokeRect(S.roi.x - 0.5, S.roi.y - 0.5, S.roi.w, S.roi.h);
    },
    key: layerKey(), more: [['Distributions', copyOf($('charts'))], ['Layers', ...(left ? [el('p', { class: 'hint' }, '✕: left out of the statistics and of the image')] : []), layers]],
    settings: [['Region', regionText(S.roi, S.img.w, S.img.h)], ['Angle of the layers', `${S.angle}°`], ...layerSettings(options(), { phases: r.drawn === 'used' ? seen.has(VALUE.A) && seen.has(VALUE.B) : r.trained || r.reused, ignored: seen.has(VALUE.ignore) }, r.drawn === 'used')],
    terms: [...TERMS, ['Interface roughness', 'RMS deviation of the interfaces of a layer from a straight line']],
  };
}
/** The image as it is printed: sharp enough for paper, with lines and text of the same size whatever the size of the image. */
async function reportPicture(paint) {
  const { w, h, canvas } = S.img, k = 1800 / Math.max(w, h), c = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))), g = c.getContext('2d');
  const px = 0.8 / Math.min(680 / w, 450 / h); // the space on the page, see the style sheet
  g.scale(k, k); g.imageSmoothingEnabled = k < 2; g.imageSmoothingQuality = 'high';
  g.translate(0.5, 0.5); g.drawImage(canvas, -0.5, -0.5);
  drawScale(g, px); paint(g, px);
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
}
/** Report what is shown now: one of the ways to measure, or the results of several images. One report at a time. */
let reporting = false;
$('reportOpen').onclick = async () => {
  if (reporting) return;
  reporting = true;
  $('error').textContent = '';
  try {
    if (S.busy) throw new Error('Wait until the measurement has finished.');
    if (mode === 'layers' && !$('batch').hidden) { await printReport(batch.report(layerKey(), TERMS)); return; }
    const r = mode === 'grains' ? grains.report() : mode === 'areas' ? areas.report() : mode === 'dims' ? dims.report() : reportLayers(), { w, h, name } = S.img;
    const scale = scaleText(pixelSize(), { fromFile: S.pixel && S.fromFile, entered: S.pixel && S.entered, bar: !S.pixel && S.scale && Math.hypot(S.scale.x2 - S.scale.x1, S.scale.y2 - S.scale.y1), barLength: $('barLength').value });
    await printReport({ ...r, file: `${base()}_${r.kind}_report`, facts: [['Image', `${name}, ${w} × ${h} px`], ['Scale', scale]], picture: await reportPicture(r.paint) });
  } catch (e) { fail(e); } finally { reporting = false; }
};

// ---------- one image of a batch ----------
/** Open an image of the batch with the inputs it was measured with, to look at it, correct it and measure it again. */
async function check(it, s) {
  if (S.busy || editing) return;
  const { nameA, nameB } = fieldValues(), back = { state: { ...S }, fields: fieldValues() };
  setBusy(true); $('batchError').textContent = '';
  let ready = false;
  try {
    const img = await decode(it.file), r = it.result, sc = s.scaling;
    const inputs = it.own ?? {
      roi: r?.roi ?? itemRoi(s, img.width, img.height), angle: r?.angle ?? s.angle, scale: r?.bar, options: s.fields,
      pixel: sc.unit === 'px' ? null : r?.pixel ?? (sc.mode === 'same' ? sc.pixel : null), labels: r?.own && s.labels ? encodeLabels(s.labels) : null,
    };
    editing = { it, s, back };
    $('editName').textContent = it.name; $('editBar').hidden = false;
    await setImage(img, it.name, { ...inputs, options: { ...inputs.options, nameA, nameB } });
    S.fromFile = false;
    if (!Number.isFinite(inputs.angle)) S.angle = await ask('angle', { roi: S.roi });
    if (sc.mode === 'each' && !S.pixel && !S.scale) { S.scale = (await ask('bars'))[0] ?? null; readLength(); }
    refresh();
    ready = true;
  } catch (e) { $('batchError').textContent = e.message; $('batchError').scrollIntoView({ block: 'nearest' }); } finally { setBusy(false); }
  if (!ready) { if (editing) await leave(); return; }
  await analyzeImage();
  if (it.own && S.result) { S.excluded = new Set(it.own.excluded); refresh(); }
}

/** Return to the image that was set aside. */
async function leave() {
  const { back } = editing, { nameA, nameB } = fieldValues();
  editing = null; loading++; setBusy(true); // nothing can be started before the image is back
  Object.assign(S, back.state, { busy: true, hover: null, drag: null });
  setFields({ ...back.fields, nameA, nameB });
  const { gray, chroma, w, h, name } = S.img;
  $('editBar').hidden = true; $('error').textContent = ''; $('fileName').textContent = `${name} · ${w} × ${h} px`;
  view.setImage(w, h);
  await ask('image', { gray, chroma, w, h });
  setTool('pan'); refresh(); setBusy(false); showPanel('batch');
}

$('editCancel').onclick = async () => { const { it } = editing; await leave(); batch.reveal(it); };
$('editSave').onclick = async () => {
  const { it, s } = editing, p = pixelSize(), { unit } = s.scaling, stretchY = p.sy / p.sx;
  if (unit !== 'px' && p.unit === 'px') { fail(new Error('Set the scale of this image first.')); popup('scaleMenu'); $('barLength').focus(); return; }
  const pixel = unit === 'px' ? 1 : (p.sx * UNITS[p.unit]) / UNITS[unit], { img, roi, angle } = S;
  const result = itemResult(S.result, { roi, angle, pixel, stretchY, bar: unit === 'px' ? null : S.scale, warnings: legendNotes(img, roi) });
  const own = { roi, angle, scale: S.scale, pixel: S.pixel, labels: encodeLabels(S.labels), options: fieldValues(), excluded: new Set(S.excluded) };
  await leave();
  await batch.update(it, { gray: img.gray, rgba: img.rgba, width: img.w, height: img.h }, result, own);
};

/** What a known pixel size means for the scale line, and how that agrees with the printed length if it was entered. */
function compareScale(p) {
  const length = distance(S.scale, p), entered = S.auto ? 0 : +$('barLength').value, printed = entered > 0 ? entered : S.read ? readValue() : 0;
  const source = entered > 0 ? 'the length you entered' : `the length read from the image, ${S.read?.value} ${S.read?.unit}`;
  const text = `The green line would then be about ${+length.toPrecision(3)} ${p.unit} long.`;
  if (!(S.fromFile && printed > 0)) return `${text} Compare this with the length printed at the scale bar.`;
  const off = 100 * (length / printed - 1);
  return Math.abs(off) <= 5 ? `${text} This agrees with ${source}.`
    : `⚠ ${text} This differs by ${Math.abs(off).toFixed(0)} % from ${source}. If the line marks the scale bar, the file is wrong: clear the pixel size below to use the bar instead.`;
}

// ---------- state to screen ----------
function refresh() {
  if (!S.img) return;
  const p = pixelSize();
  S.unit = $('unit').value;
  $('angle').value = S.angle;
  $('pixelSize').value = p.unit === 'px' ? '' : +p.sx.toPrecision(6);
  document.querySelectorAll('.unit').forEach((u) => { u.textContent = `${S.unit} per px`; });
  $('scaleInfo').textContent = p.unit !== 'px' ? `1 px = ${fmt(p.sx)} ${p.unit}${S.pixel && S.fromFile ? ' (read from the file)' : ''}${S.pixel && S.scale ? `. ${compareScale(p)}` : ''}${p.read ? `. Read from the image: the green line stands for ${p.read}. Check that it covers the scale bar and compare the length with the picture, then confirm it or enter another one.` : ''}`
    : S.scale ? `Scale line: ${fmt(Math.hypot(S.scale.x2 - S.scale.x1, S.scale.y2 - S.scale.y1))} px. ${S.read ? `The length printed there was read as ${S.read.value} ${S.read.unit}. Compare it with the picture, then use it or enter another one.` : 'Enter the length it stands for.'}` : 'No scale yet: results will be in pixels.';
  showRead();
  const has = [0, 0, 0, 0];
  for (const v of S.labels) has[v]++;
  $('undo').disabled = !S.undo.length; $('clear').disabled = !(has[1] || has[2] || has[3]); showBrush();
  // Only offer to hide what is there. New strokes must not start out hidden.
  $('resultLayers').hidden = !S.result; $('strokeLayer').hidden = $('clear').disabled;
  if ($('clear').disabled) $('showStrokes').checked = true;
  const learned = !!editing?.s.labels?.some((v) => v === 1 || v === 2);
  $('mode').textContent = learned && !(has[1] && has[2]) ? 'Phases are learned from the strokes on the reference image. Paint both phases here to replace them.' : has[1] && has[2] ? 'Phases will be learned from your strokes.' : has[1] || has[2] ? `Now paint some of ${names()[has[1] ? 'B' : 'A']} too.` : 'Phases are split by brightness.';
  $('autoRow').hidden = learned || !!(has[1] || has[2]);
  let hash = 0;
  if (has[1] || has[2] || has[3]) for (let i = 0; i < S.labels.length; i++) if (S.labels[i]) hash = (Math.imul(hash, 31) + i * 4 + S.labels[i]) | 0;
  labelVersion = hash;
  batch.rename(); gate();
  $('scaleOpen').textContent = p.unit === 'px' ? (S.read ? `⚠ Confirm scale: ${S.read.value} ${S.read.unit}?` : '⚠ Set scale') : `1 px = ${fmt(p.sx)} ${p.unit}${p.read ? ' (auto)' : ''}`; $('scaleOpen').classList.toggle('stale', p.unit === 'px' || !!p.read);
  $('scaleOpen').title = p.read ? `Read from the image: ${p.read}. Check it here.` : '';
  if (S.result) showResults(); else showSummary();
  dims.show(); grains.show(); areas.show();
  view.render();
}
for (const id of [...OPTION_IDS.filter((i) => !['barLength', 'unit', 'stretchY'].includes(i)), ...CHECK_IDS]) $(id).addEventListener('change', refresh);
setMode('layers');
