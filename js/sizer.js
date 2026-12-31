// Borders that change the size of the results below the image and of the summary beside it.
const $ = (id) => document.getElementById(id);
const KEY = 'crossruler.sizes';
const IMAGE_MIN = 220, BELOW_MIN = 80; // px; the first one is the min-height of #stage

function read() {
  try {
    const o = JSON.parse(localStorage.getItem(KEY));
    return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => Number.isFinite(v) && v > 0));
  } catch { return {}; } // no storage, or not readable: the usual sizes
}

export function initSizers() {
  const sizes = read(), root = document.documentElement;
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(sizes)); } catch { /* kept until the page is closed */ } };
  const apply = (name, value, unit) => {
    if (value === undefined) { delete sizes[name]; root.style.removeProperty(`--size-${name}`); }
    else { sizes[name] = value; root.style.setProperty(`--size-${name}`, value + unit); }
  };

  const work = $('work'), stage = $('stage'), side = $('side');
  /** The part below the image that is shown now. */
  const below = () => (document.body.matches('.grains') ? $('grainPanels') : $('panels'));
  const kinds = {
    // Shares of the height, so that they suit any window. The list of images needs more room than the details of one.
    sizeBelow: {
      axis: 'clientY', less: 'ArrowDown', more: 'ArrowUp', unit: '%', watch: [stage, $('panels'), $('grainPanels')],
      name: () => (document.body.matches('.grains') ? 'grains' : work.matches('.batch') ? 'batch' : 'details'),
      size: () => below().offsetHeight,
      limits() {
        let max = stage.offsetHeight + below().offsetHeight - IMAGE_MIN;
        if (below().id === 'grainPanels') max = Math.min(max, below().scrollHeight + 1); // never higher than the chart
        return [Math.min(BELOW_MIN, max), max];
      },
      value: (px) => (px / work.clientHeight) * 100,
    },
    sizeSide: {
      axis: 'clientX', less: 'ArrowRight', more: 'ArrowLeft', unit: 'px', watch: [side, work],
      name: () => 'side', size: () => side.offsetWidth,
      limits: () => [240, Math.min(480, Math.max(270, innerWidth - 690))], // as in style.css
      value: (px) => px,
    },
  };

  for (const [id, k] of Object.entries(kinds)) {
    const bar = $(id);
    const set = (px) => { const [lo, hi] = k.limits(); apply(k.name(), k.value(Math.max(lo, Math.min(hi, px))), k.unit); };
    const reset = () => { apply(k.name()); save(); };
    const tell = () => {
      if (!bar.offsetParent) return;
      const [lo, hi] = k.limits();
      for (const [key, v] of [['min', lo], ['max', hi], ['now', k.size()]]) bar.setAttribute(`aria-value${key}`, Math.round(v));
      bar.setAttribute('aria-valuetext', `${Math.round(k.size())} pixels`);
    };
    const observer = new ResizeObserver(tell);
    for (const e of k.watch) observer.observe(e);

    let drag = null;
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || drag) return;
      bar.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, at: e[k.axis], size: k.size(), moved: false };
    });
    bar.addEventListener('pointermove', (e) => {
      if (e.pointerId !== drag?.id || (!drag.moved && Math.abs(e[k.axis] - drag.at) < 3)) return;
      drag.moved = true; set(drag.size + drag.at - e[k.axis]);
    });
    bar.addEventListener('lostpointercapture', () => { if (drag?.moved) save(); drag = null; });
    bar.addEventListener('dblclick', reset);
    bar.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const [lo, hi] = k.limits();
      const px = { [k.less]: k.size() - 20, [k.more]: k.size() + 20, Home: lo, End: hi }[e.key];
      if (px === undefined && e.key !== 'Enter') return;
      e.preventDefault(); e.stopPropagation(); // the arrows also move points of a measurement
      if (px === undefined) reset(); else { set(px); save(); }
    });
  }
  for (const [name, v] of Object.entries(sizes)) apply(name, v, name === 'side' ? 'px' : '%');
}
