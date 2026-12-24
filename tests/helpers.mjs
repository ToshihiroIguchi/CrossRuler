import { analyze } from '../js/core/analyze.js';
import { makeStack } from '../js/core/synthetic.js';
import { LABEL } from '../js/core/segment.js';

/** Analyse a synthetic stack and pair every interior layer with its true thickness. */
export function run(spec, { roi, angle = spec.angle ?? 0, labels, options } = {}) {
  const s = makeStack(spec);
  const box = roi ?? { x: 20, y: 20, w: s.width - 40, h: s.height - 40 };
  const res = analyze({ gray: s.gray, w: s.width, h: s.height, roi: box, angle, labels: labels?.(s), options });
  return { s, res };
}

export function errors(s, res) {
  // Match on the position across the stack, measured from the image centre in both frames.
  let e = 0;
  const pos = s.truth.map((t) => { const p = e + t.thickness / 2 - s.total / 2; e += t.thickness; return p; });
  return res.layers.map((l) => {
    const v = (l.center - (res.frame.h - 1) / 2) * res.frame.scale;
    let k = 0;
    pos.forEach((p, i) => { if (Math.abs(p - v) < Math.abs(pos[k] - v)) k = i; });
    return { id: l.id, phase: l.phase, truePhase: s.truth[k].phase, k, truth: s.truth[k].thickness, got: l.stats.mean * res.frame.scale };
  });
}

/** Short strokes along a few layers, like a user would paint them. */
export function strokes(count = 3, length = 60, at = 0) {
  return (s) => {
    const lab = new Uint8Array(s.width * s.height), a = (s.angle * Math.PI) / 180;
    const mid = Math.floor(s.truth.length / 2);
    let e = 0;
    s.truth.forEach((t, i) => {
      const v = e + t.thickness / 2 - s.total / 2; e += t.thickness;
      if (Math.abs(i - mid) >= count) return;
      for (let q = -length / 2; q < length / 2; q += 0.5) for (let d = -1; d <= 1; d++) {
        const u = q + at, vv = v + d;
        const x = Math.round((s.width - 1) / 2 + u * Math.cos(a) - vv * Math.sin(a));
        const y = Math.round((s.height - 1) / 2 + u * Math.sin(a) + vv * Math.cos(a));
        if (x >= 0 && y >= 0 && x < s.width && y < s.height) lab[y * s.width + x] = t.phase === 'A' ? LABEL.A : LABEL.B;
      }
    });
    return lab;
  };
}
