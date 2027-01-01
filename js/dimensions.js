// Dimensions measured by hand: placing and correcting points, the list beside the image, and output.
import { KINDS, distanceTo, perimeterOf, readMeasurements, shapeOf, statistics, unitOf, valueNames, valueOf, valuesOf } from './core/dimensions.js';
import { snapPoint } from './core/snap.js';
import { el, fmt } from './charts.js';
import { csv, download } from './export.js';
import { readNote } from './core/report.js';
import { table } from './report.js';

const COLOR = '#ffffff', ACTIVE = '#ffd34d', EDGE = '#5fe3ff';
const SAME = 4, HANDLE = 9, LINE = 7, SNAP = 8; // how close the pointer must be, in pixels of the screen
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/**
 * The state is kept in `S.dims`, so that it is set aside and brought back together with its image: the measurements in
 * `list`, `pending` while points are being placed, and the `selected` id with the number of its active `point`. `aim` is
 * where the first point would go, and `aimed` the circumstances in which the next point was last looked for.
 */
export function initDimensions({ $, S, view, pixelSize, segment, tag, copy, base, tick }) {
  const fresh = () => ({ list: [], undo: [], pending: null, aim: null, aimed: '', shift: false, selected: null, point: 0, hover: null, grabbed: null, done: null, id: 0 });
  S.dims = fresh();

  const near = (a, b, r = SAME) => Math.hypot(a[0] - b[0], a[1] - b[1]) * view.k <= r;
  /** The same for point q of a measurement: a horizontal or vertical line is as near as the closest part of it. */
  const reach = ({ kind }, p, q) => { const { across: c } = KINDS[kind]; return c === undefined ? Math.hypot(q[0] - p[0], q[1] - p[1]) : Math.abs(q[c] - p[c]); };
  const inside = ([x, y]) => [Math.min(S.img.w - 0.5, Math.max(-0.5, x)), Math.min(S.img.h - 0.5, Math.max(-0.5, y))];
  /** With Shift, a point is placed exactly beside or above the previous one. */
  const place = (p, from, e) => inside(!e?.shiftKey || !from ? p : Math.abs(p[0] - from[0]) > Math.abs(p[1] - from[1]) ? [p[0], from[1]] : [from[0], p[1]]);
  const snapping = () => $('snap').checked && document.body.classList.contains('dims');
  /**
   * Where point `i` of a measurement goes: `raw` is where it is set, and `at` also takes edges into account if that is
   * wanted. Only a distance can follow an edge and keep the direction that Shift gives it. The caliper of the layers never does, because it is there to check the edges found by the analysis.
   */
  function aim(p, m, i, from, e) {
    if (KINDS[m.kind].across !== undefined) return { raw: inside(p), at: inside(p), edge: false }; // the line has its direction already, and follows the middle of an uneven edge
    const raw = place(p, from, e), wanted = snapping() && !(e?.shiftKey && from && m.kind !== 'distance');
    const at = wanted && snapPoint(S.img, m, i, raw, Math.min(24, SNAP / view.k), pixelSize());
    return { raw, at: at || raw, edge: !!at };
  }
  const circumstances = () => `${view.k} ${S.tool} ${snapping()} ${S.dims.pending?.points.length}`;
  const target = (t, p, e) => { const { at, edge } = aim(p, t, t.points.length, previous(t), e); t.at = at; t.edge = edge; };
  function add(t, { raw, at, edge }) { t.points.push(at); t.raw.push(raw); t.snapped.push(edge); t.at = null; t.edge = false; S.dims.aimed = circumstances(); }
  function drop(t) { t.points.pop(); t.raw.pop(); t.snapped.pop(); }
  /** Whether the next point starts the second diameter of an ellipse, which can be dragged like the first. */
  const starts = (t) => t.kind === 'ellipse' && t.points.length === 2;
  const previous = (t) => (starts(t) ? null : t.points.at(-1));
  const selected = () => S.dims.list.find((m) => m.id === S.dims.selected);
  const enough = ({ kind, points }) => points.length >= KINDS[kind].points;
  const text = (m, p) => { const v = valuesOf(m, p); return v.every(Number.isFinite) ? `${v.map((x) => fmt(x)).join(' × ')}${m.kind === 'angle' ? '' : ' '}${unitOf(m.kind, p.unit)}` : '–'; };

  function remember() { S.dims.undo.push({ at: tick(), list: JSON.stringify(S.dims.list) }); if (S.dims.undo.length > 100) S.dims.undo.shift(); }
  function select(id, point = 0) { S.dims.selected = id; S.dims.point = point; mark(); view.render(); }

  // ---------- placing points ----------
  function finish() {
    const d = S.dims, { kind, points, snapped } = d.pending;
    let n = 1;
    while (d.list.some((m) => m.name === `${KINDS[kind].name} ${n}`)) n++;
    remember();
    d.list.push({ id: ++d.id, kind, name: `${KINDS[kind].name} ${n}`, points, ...(snapped.includes(true) && { snapped }) });
    d.pending = null; d.selected = d.id; d.point = points.length - 1; d.done = S.cursor; d.aimed = circumstances();
    $('showDims').checked = true;
    show();
  }
  /** Another tool is chosen: keep a path or an area that is complete enough, drop anything else. */
  function leave() {
    const d = S.dims;
    if (!d.pending) return;
    if (KINDS[d.pending.kind].open && enough(d.pending)) finish(); else d.pending = null;
  }

  // The first point is set where the button goes down and every other one where it is released, so that both clicking
  // from point to point and dragging work. All of these return whether the pointer was used here.
  function down(p, e) {
    const d = S.dims;
    if (d.grabbed) return true;
    if (!(S.tool in KINDS)) return false;
    const t = d.pending;
    if (t && starts(t) && !near(p, t.points[1])) { add(t, aim(p, t, 2)); t.begun = true; }
    else if (t) target(t, p, e);
    else {
      d.selected = null; mark();
      d.pending = { kind: S.tool, points: [], raw: [], snapped: [], at: null, edge: false }; d.aim = null;
      add(d.pending, aim(p, d.pending, 0));
    }
    view.render();
    return true;
  }
  function setSnapped(m, i, edge) {
    if (!m.snapped && !edge) return;
    m.snapped ??= m.points.map(() => false); m.snapped[i] = edge;
    if (!m.snapped.includes(true)) delete m.snapped;
  }
  function move(p, e) {
    const { grabbed: g } = S.dims;
    if (!g) return S.tool in KINDS;
    if (!g.moved && near(p, g.from, 2)) return true;
    if (!g.moved) { remember(); g.moved = true; }
    const { at, edge } = aim([p[0] + g.offset[0], p[1] + g.offset[1]], g.m, g.i, g.m.points[g.m.kind === 'ellipse' ? g.i ^ 1 : g.i ? g.i - 1 : 1], e);
    g.m.points[g.i] = at; setSnapped(g.m, g.i, edge);
    view.render();
    return true;
  }
  function up(p, e) {
    const d = S.dims, t = d.pending;
    if (d.grabbed) { const { moved, line } = d.grabbed; d.grabbed = null; if (p && line && !moved) click(p, true); show(); return true; }
    if (!(S.tool in KINDS)) return false;
    if (!t) return true;
    if (p === null) { t.at = null; if (t.begun) { drop(t); t.begun = false; } if (t.points.length === 1) d.pending = null; view.render(); return true; } // a second finger came down
    t.begun = false;
    const last = t.raw.at(-1), q = aim(p, t, t.points.length, t.points.at(-1), e), { // compared where it was set, not where the edge is
      open, points } = KINDS[t.kind];
    if (reach(t, KINDS[t.kind].across === undefined ? p : q.raw, last) * view.k <= SAME || (t.kind === 'area' && enough(t) && near(p, t.points[0]))) { if (open && enough(t)) finish(); return true; }
    add(t, q);
    if (!open && t.points.length === points) finish(); else view.render();
    return true;
  }
  /** Find out where the next point would go. */
  function look(p, e) {
    const d = S.dims, t = d.pending;
    if (t) target(t, p, e);
    d.aim = !t && S.tool in KINDS ? aim(p, { kind: S.tool, points: [] }, 0) : null;
    d.shift = !!e?.shiftKey; d.aimed = circumstances();
  }
  /** The same without a movement of the pointer, after zooming, taking back a point or choosing something else. */
  function lookAgain() {
    const d = S.dims, t = d.pending;
    if (d.aimed === circumstances()) return;
    if (S.cursor) { look(S.cursor, { shiftKey: d.shift }); return; }
    if (t?.edge) { t.at = null; t.edge = false; }
    d.aim = null; d.aimed = circumstances();
  }
  function hover(p, e) {
    const { pending: t } = S.dims;
    look(p, e);
    if (t || S.tool in KINDS || S.tool === 'scale') view.render();
  }

  // ---------- correcting ----------
  const shown = () => document.body.classList.contains('dims') || (!document.body.matches('.grains, .areas') && $('showDims').checked);
  /** Take hold of a point of the selected measurement. */
  function grab(p) {
    const m = shown() && selected();
    if (!m) return false;
    const { across } = KINDS[m.kind];
    let i = m.points.findIndex((a) => near(p, a, HANDLE)), line = false;
    if (across !== undefined) { // the closer line, which can be held anywhere
      const far = m.points.map((a) => reach(m, p, a)), least = Math.min(...far), j = far.indexOf(least);
      if (least * view.k <= LINE) { i = j; line = !near(p, m.points[i], HANDLE); }
    }
    if (i < 0) return false;
    const q = !line ? m.points[i] : across ? [p[0], m.points[i][1]] : [m.points[i][0], p[1]]; // the point of a line comes along to the pointer
    S.dims.point = i;
    S.dims.grabbed = { m, i, line, from: p, offset: [q[0] - p[0], q[1] - p[1]], moved: false };
    view.render();
    return true;
  }
  /** Select the measurement at a point of the image, or none. With `other`, one that is not selected yet comes first. */
  function click(p, other = false) {
    if (!shown()) return;
    const size = pixelSize(), hits = S.dims.list.map((x) => [x, distanceTo(x, p, size, S.img) * view.k]), others = other ? hits.filter(([x, far]) => x !== selected() && far < LINE) : [];
    const [m, away] = (others.length ? others : hits).reduce((a, b) => (b[1] < a[1] ? b : a), [null, LINE]);
    if (!m || away >= LINE) { select(null); return; }
    const far = m.points.map((q) => reach(m, p, q));
    select(m.id, far.indexOf(Math.min(...far)));
  }
  function remove(id) {
    if (!S.dims.list.some((m) => m.id === id)) return;
    remember();
    S.dims.list = S.dims.list.filter((m) => m.id !== id); S.dims.hover = null;
    show();
  }
  function undo() {
    const d = S.dims;
    if (d.pending) { drop(d.pending); if (!d.pending.points.length) d.pending = null; view.render(); return; }
    if (!d.undo.length) return;
    d.list = JSON.parse(d.undo.pop().list); d.grabbed = null; d.hover = null;
    show();
  }
  /** When the last change was made that can be undone; points being placed come first. */
  const changed = () => (S.dims.pending ? Infinity : S.dims.undo.at(-1)?.at ?? 0);
  /** Handle a key; returns whether it was used. Only Esc works away from the image, where keys scroll or press buttons. */
  function key(e) {
    const d = S.dims, m = shown() && selected();
    if (e.key === 'Escape' && (d.pending || m)) { if (d.pending) d.pending = null; else d.selected = null; mark(); view.render(); return true; }
    if (document.activeElement !== view.canvas) return false;
    if (e.key === 'Enter' && d.pending) { if (KINDS[d.pending.kind].open && enough(d.pending)) finish(); return true; }
    if (e.key === 'Backspace' && d.pending) { undo(); return true; }
    if (d.pending || d.grabbed || !m) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') { remove(m.id); return true; }
    if (!ARROWS[e.key]) return false;
    const step = e.shiftKey ? 0.1 : 1, i = Math.min(d.point, m.points.length - 1);
    if (!e.repeat) remember(); // holding a key down is one change
    m.points[i] = inside(m.points[i].map((v, j) => v + step * ARROWS[e.key][j]));
    setSnapped(m, i, false);
    show();
    return true;
  }

  // ---------- drawing ----------
  function lines(ctx, list, color, px, dash, thin) {
    for (const [w, c] of dash ? [[1.5, color]] : thin ? [[2.5, '#000a'], [1, color]] : [[4, '#000a'], [2, color]]) {
      ctx.beginPath();
      for (const l of list) l.forEach((q, i) => (i ? ctx.lineTo(...q) : ctx.moveTo(...q)));
      ctx.setLineDash(dash ? [5 * px, 4 * px] : []); ctx.lineWidth = w * px; ctx.strokeStyle = c; ctx.lineJoin = 'round'; ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  function drawOne(ctx, m, px, p, active, named = $('showNames').checked) {
    const { main, guide, label } = shapeOf(m, p, S.img), color = active ? ACTIVE : COLOR, parallel = KINDS[m.kind].across !== undefined;
    lines(ctx, guide, color, px, !parallel, parallel);
    if (m.kind === 'distance' || m.kind === 'perpendicular' || parallel) {
      for (const [a, b] of main) if (b) segment(ctx, { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, color, px);
    } else lines(ctx, main, color, px);
    if (enough(m)) tag(ctx, `${named && m.name ? `${m.name}: ` : ''}${text(m, p)}`, label[0] + 8 * px, label[1] - 11 * px, px);
  }
  /** Points as circles, or as squares where they lie on an edge that was found. */
  function handles(ctx, points, px, point, snapped = []) {
    points.forEach((q, i) => {
      const r = (i === point ? 5 : 4) * px;
      ctx.beginPath(); if (snapped[i]) ctx.rect(q[0] - r, q[1] - r, 2 * r, 2 * r); else ctx.arc(q[0], q[1], r, 0, 7);
      ctx.fillStyle = i === point ? ACTIVE : '#000a'; ctx.fill(); ctx.lineWidth = 1.5 * px; ctx.strokeStyle = i === point ? '#000' : ACTIVE; ctx.stroke();
    });
  }
  function draw(ctx, px) {
    lookAgain();
    const d = S.dims, p = pixelSize(), t = d.pending;
    /** The edge that the next point would go to. */
    const found = ([x, y]) => { for (const [w, c] of [[4, '#000a'], [2, EDGE]]) { ctx.lineWidth = w * px; ctx.strokeStyle = c; ctx.strokeRect(x - 6 * px, y - 6 * px, 12 * px, 12 * px); } };
    if (shown()) {
      for (const m of d.list) drawOne(ctx, m, px, p, m.id === d.selected || m.id === d.hover);
      const m = selected();
      if (m) handles(ctx, m.points, px, d.point, m.snapped);
    }
    if (!t && d.aim?.edge && S.cursor && S.tool in KINDS) found(d.aim.at);
    if (!t && S.cursor && KINDS[S.tool]?.across !== undefined) drawOne(ctx, { kind: S.tool, points: [inside(S.cursor)] }, px, p, true); // the first line follows the pointer
    if (!t) return;
    drawOne(ctx, { kind: t.kind, points: t.at && !near(t.at, t.points.at(-1), 1) ? [...t.points, t.at] : t.points }, px, p, true);
    handles(ctx, t.points, px, -1, t.snapped);
    if (t.at && t.edge) found(t.at);
  }

  /** Where the magnifier looks: at the point being moved, or where the next one would go. */
  function loupeAt() {
    const { grabbed: g, pending: t, done } = S.dims;
    if (!$('loupe').checked || view.k >= 12) return null;
    if (!g && !t && done && S.cursor && near(done, S.cursor, 15)) return null; // do not cover the value just measured
    if (g) return g.moved ? g.m.points[g.i] : null;
    return S.tool in KINDS || S.tool === 'scale' ? t?.at ?? (S.cursor && S.dims.aim?.edge ? S.dims.aim.at : S.cursor) : null;
  }
  /** Magnified surroundings of the pointer, drawn beside it. `ctx` is in pixels of the page. */
  function loupe(ctx) {
    const at = loupeAt();
    if (!at) return;
    const R = 66, away = R + 26, zoom = Math.min(16, Math.max(4, view.k * 4));
    const x = (at[0] + 0.5) * view.k + view.tx, y = (at[1] + 0.5) * view.k + view.ty;
    const cx = x + away + R > view.cssW ? x - away : x + away, cy = y - away - R < 0 ? y + away : y - away;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fillStyle = '#2a2a2a'; ctx.fill(); ctx.clip();
    ctx.translate(cx, cy); ctx.scale(zoom, zoom); ctx.translate(-at[0], -at[1]);
    ctx.imageSmoothingEnabled = false; ctx.drawImage(S.img.canvas, -0.5, -0.5);
    ctx.restore();
    for (const [w, c] of [[3, '#000a'], [1, ACTIVE]]) {
      ctx.beginPath();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(cx + 5 * dx, cy + 5 * dy); ctx.lineTo(cx + 26 * dx, cy + 26 * dy); }
      ctx.moveTo(cx + R, cy); ctx.arc(cx, cy, R, 0, 7);
      ctx.lineWidth = w; ctx.strokeStyle = c; ctx.stroke();
    }
  }

  // ---------- list ----------
  function mark() {
    const { selected: id } = S.dims;
    for (const r of $('dimList').children) r.classList.toggle('on', +r.dataset.id === id);
    $('dimDelete').disabled = !selected();
  }
  function show() {
    if (!S.img) return;
    const { list, undo: steps } = S.dims, p = pixelSize();
    $('dimNote').textContent = !list.length ? 'No measurements yet. Choose a tool on the left.' : p.unit === 'px' ? '⚠ No scale is set, so lengths are in pixels.' : readNote(p);
    $('dimCards').replaceChildren(...statistics(list, p).map(({ kind, name, n, mean, sd }) => {
      const u = `${kind === 'angle' ? '' : ' '}${unitOf(kind, p.unit)}`, value = n > 1 ? `${fmt(mean)} ± ${fmt(sd, 3)}${u}` : n ? `${fmt(mean)}${u}` : '–';
      return el('div', { class: 'card' }, el('span', {}, name), el('b', { translate: 'no' }, value), el('span', { class: 'hint' }, n > 1 ? `Mean ± SD of ${n} measurements` : `${n} measurement${n === 1 ? '' : 's'}`));
    }));
    $('dimList').replaceChildren(...list.map((m) => {
      const name = el('input', { value: m.name, maxlength: 60, 'aria-label': 'Name' }), drop = el('button', { 'aria-label': `Delete ${m.name}`, title: 'Delete' }, '×');
      const r = el('li', { 'data-id': m.id }, name, el('span', { translate: 'no' }, text(m, p)), drop);
      if (!Number.isFinite(valueOf(m, p))) r.title = m.kind === 'area' ? 'The edges cross, so there is no area.' : 'These points do not define a value.';
      name.onchange = () => { remember(); m.name = name.value.trim(); $('dimUndo').disabled = false; view.render(); };
      name.onkeydown = (e) => { if (e.key === 'Enter') name.blur(); };
      drop.onclick = (e) => { e.stopPropagation(); remove(m.id); };
      r.onclick = (e) => { select(m.id); if (e.target !== name) view.canvas.focus({ preventScroll: true }); }; // for the keys
      r.onpointerenter = () => { S.dims.hover = m.id; view.render(); }; r.onpointerleave = () => { S.dims.hover = null; view.render(); };
      return r;
    }));
    $('dimUndo').disabled = !steps.length;
    for (const id of ['dimClear', 'dimCopy', 'dimCsv', 'dimPng']) $(id).disabled = !list.length;
    $('dimLayer').hidden = !list.length;
    mark();
    // Scroll the summary only: in a narrow window the page itself would scroll, moving the image away from the pointer.
    const row = $('dimList').querySelector('.on')?.getBoundingClientRect(), side = $('side'), box = side.getBoundingClientRect();
    if (row) side.scrollTop += row.bottom > box.bottom ? row.bottom - box.bottom : Math.min(0, row.top - box.top);
    view.render();
  }

  $('dimUndo').onclick = undo;
  $('dimDelete').onclick = () => remove(S.dims.selected);
  $('dimClear').onclick = () => { remember(); S.dims.list = []; S.dims.hover = null; show(); };
  for (const id of ['showNames', 'showDims', 'snap']) $(id).onchange = () => view.render();
  const number = (x) => (Number.isFinite(x) ? String(+x.toPrecision(6)) : '');
  /** One row per value, so an ellipse has two. */
  const rows = (p, row) => S.dims.list.flatMap((m) => valuesOf(m, p).map((v, i) => row(m, valueNames(m.kind)[i], v)));
  $('dimCopy').onclick = () => {
    const p = pixelSize(), plain = (s) => s.replace(/\s+/g, ' ').replace(/^[=+\-@]/, "'$&");
    copy($('dimCopy'), [['Name', 'Kind', 'Value', 'Unit'], ...rows(p, (m, kind, v) => [plain(m.name), kind, number(v), unitOf(m.kind, p.unit)])]);
  };
  $('dimCsv').onclick = () => {
    const p = pixelSize();
    download(`${base()}_dimensions.csv`, csv([['name', 'kind', 'value', 'unit', `perimeter_${p.unit}`, 'points_px', 'snapped_points'],
      ...rows(p, (m, kind, v) => [m.name, kind, v, unitOf(m.kind, p.unit), m.kind === 'area' ? perimeterOf(m, p) : '', m.points.map((q) => q.map((v) => +v.toFixed(2)).join(' ')).join('; '), (m.snapped ?? []).flatMap((v, i) => (v ? [i + 1] : [])).join(' ')])]), 'text/csv');
  };
  $('dimPng').onclick = async () => {
    const c = new OffscreenCanvas(S.img.w, S.img.h), g = c.getContext('2d'), p = pixelSize(), px = Math.max(0.6, S.img.w / 1600);
    g.translate(0.5, 0.5); g.drawImage(S.img.canvas, -0.5, -0.5);
    for (const m of S.dims.list) drawOne(g, m, px, p, false);
    download(`${base()}_dimensions.png`, await c.convertToBlob({ type: 'image/png' }));
  };

  /** The parts of a report. The names are drawn in its image, because they link it to the table. */
  function report() {
    const { list } = S.dims, p = pixelSize(), areas = list.some((m) => m.kind === 'area'), edges = list.reduce((n, m) => n + (m.snapped ?? []).filter(Boolean).length, 0);
    if (!list.length) throw new Error('There is nothing to report yet. Measure something first.');
    return {
      title: 'Dimension report', kind: 'dimensions', notes: p.unit === 'px' ? ['⚠ No scale is set, so lengths are in pixels.'] : p.read ? [readNote(p)] : [],
      results: [table(['Kind', 'Number', 'Mean', 'SD', 'Min', 'Max', 'Unit'], statistics(list, p).map((s) => [s.name, s.n, fmt(s.mean), fmt(s.sd, 3), fmt(s.min), fmt(s.max), unitOf(s.kind, p.unit)]))],
      paint(ctx, px) { for (const m of list) drawOne(ctx, m, px, p, false, true); },
      more: [['Measurements', table(['Name', 'Kind', 'Value', 'Unit', ...(areas ? [`Perimeter (${p.unit})`] : [])],
        rows(p, (m, kind, v) => [m.name, kind, fmt(v), unitOf(m.kind, p.unit), ...(areas ? [m.kind === 'area' ? fmt(perimeterOf(m, p)) : ''] : [])]), 'names second')]],
      settings: [['Method', edges ? `points set by hand, ${edges} of ${list.reduce((n, m) => n + m.points.length, 0)} moved to the nearest edge` : 'points set by hand']],
    };
  }

  return {
    report, fresh, leave, down, move, up, hover, grab, click, key, undo, changed, draw, loupe, show,
    load(project) { const d = S.dims; d.list = readMeasurements(project).map((m) => ({ id: ++d.id, ...m, name: m.name || `${KINDS[m.kind].name} ${d.id}` })); },
    save: () => S.dims.list.map(({ kind, name, points, snapped }) => ({ kind, name, points, snapped })),
  };
}
