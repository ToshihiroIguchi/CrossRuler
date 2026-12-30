// Pan and zoom canvas. Coordinates handed to callbacks are image pixels (pixel centres on integers).

export class Viewer {
  constructor(canvas, { draw, down, move, up, hover, grab, click, overlay }) {
    Object.assign(this, { canvas, draw, overlay, k: 1, tx: 0, ty: 0, size: null, pointers: new Map(), space: false, panTool: true });
    this.ctx = canvas.getContext('2d');
    new ResizeObserver(() => this.resize()).observe(canvas);
    const at = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const img = (p) => [(p[0] - this.tx) / this.k - 0.5, (p[1] - this.ty) / this.k - 0.5];
    let mode = null, last = null, pinch = null, start = null;
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.size) return;
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, at(e));
      if (this.pointers.size === 2) {
        if (mode === 'tool') up(null);
        start = null; mode = 'pinch'; pinch = this.pinchState();
        return;
      }
      last = at(e);
      const plain = e.button === 0 && !this.space;
      mode = !plain || (this.panTool && !grab(img(last))) ? 'pan' : 'tool';
      start = plain && mode === 'pan' ? last : null; // still a click unless the image is moved
      if (mode === 'tool') down(img(last), e);
      e.preventDefault();
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = at(e);
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
      if (mode === 'pinch' && this.pointers.size === 2) {
        const q = this.pinchState();
        this.tx += q.x - pinch.x; this.ty += q.y - pinch.y;
        this.zoomAt(q.d / pinch.d, q.x, q.y); pinch = q;
      } else if (mode === 'pan') {
        if (start && Math.hypot(p[0] - start[0], p[1] - start[1]) < 4) return;
        start = null;
        this.tx += p[0] - last[0]; this.ty += p[1] - last[1]; last = p; this.fitted = false; this.render();
      } else if (mode === 'tool') move(img(p), e);
      if (this.size) hover(img(p), e);
    });
    const end = (e) => {
      if (!this.pointers.delete(e.pointerId)) return;
      if (mode === 'tool') up(e.type === 'pointerup' ? img(at(e)) : null, e);
      if (mode === 'pan' && start && e.type === 'pointerup') click(img(start));
      if (mode !== 'pinch' || this.pointers.size === 0) mode = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); const p = at(e); this.zoomAt(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), ...p); }, { passive: false });
  }

  pinchState() {
    const [a, b] = [...this.pointers.values()];
    return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.max(10, Math.hypot(a[0] - b[0], a[1] - b[1])) };
  }

  resize() {
    const r = this.canvas.getBoundingClientRect(), d = devicePixelRatio || 1;
    const w = Math.round(r.width * d), h = Math.round(r.height * d);
    if (!w || !h) return;
    const first = !this.cssW;
    this.cssW = r.width; this.cssH = r.height; this.dpr = d;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    if (first || this.fitted) this.fit(); else this.render();
  }

  setImage(w, h) { this.size = [w, h]; this.fit(); }

  fit() {
    if (!this.size || !this.cssW) return;
    const [w, h] = this.size, top = 54, pad = 10;
    this.k = Math.max(1e-3, Math.min((this.cssW - 2 * pad) / w, (this.cssH - top - pad) / h));
    this.tx = (this.cssW - w * this.k) / 2; this.ty = top + (this.cssH - top - pad - h * this.k) / 2;
    this.render();
    this.fitted = true;
  }

  zoomAt(f, x = this.cssW / 2, y = this.cssH / 2) {
    if (!this.size) return;
    const k = Math.min(60, Math.max(0.02, this.k * f)), g = k / this.k;
    this.tx = x - (x - this.tx) * g; this.ty = y - (y - this.ty) * g; this.k = k;
    this.fitted = false;
    this.render();
  }

  render() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      const { ctx, dpr = 1 } = this;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      if (!this.size) return;
      const s = dpr * this.k;
      ctx.setTransform(s, 0, 0, s, dpr * this.tx + s / 2, dpr * this.ty + s / 2);
      this.draw(ctx, 1 / this.k);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.overlay(ctx);
    });
  }
}
