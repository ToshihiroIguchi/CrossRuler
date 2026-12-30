// Calls into kernels.wasm, which is built from wasm/. Whoever imports the core has to await loadKernels first.
let wasm = null;

/** @param source bytes of kernels.wasm, or the module compiled from them, which is returned and can be sent to other workers */
export async function loadKernels(source) {
  const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
  wasm = (await WebAssembly.instantiate(module, { env: { log: Math.log } })).exports;
  return module;
}

function space(bytes) {
  if (!wasm) throw new Error('kernels.wasm is not loaded.');
  return wasm.alloc(bytes);
}

// Memory can move when it grows, so views of it are made anew for every copy.
const view = (p, a) => new Uint8Array(wasm.memory.buffer, p, a.byteLength);
const bytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/** Run fn with functions that copy an array in (put) and out (get), and release all memory afterwards. */
function using(fn) {
  const blocks = [], take = (n) => { const p = space(n); blocks.push([p, n]); return p; };
  const put = (a) => { const p = take(a.byteLength); view(p, a).set(bytes(a)); return p; };
  const get = (p, a) => { bytes(a).set(view(p, a)); return a; };
  const result = fn(put, get, take);
  for (const [p, n] of blocks) wasm.release(p, n);
  return result;
}

/** A blur shape is either { radii } of three box passes or { weights } of a kernel. */
const shapeArgs = (shape, put) => [...(shape.radii ?? [0, 0, 0]), shape.weights ? put(shape.weights) : 0, shape.weights?.length ?? 0];

/** Blur along rows and columns (null: not in this direction), then divide by the blurred mask `norm` if given. */
export function blurPlane(img, w, h, alongRows, alongColumns, norm = null) {
  return using((put, get) => {
    const p = put(img);
    [alongRows, alongColumns].forEach((shape, vertical) => { if (shape) wasm.blur(p, w, h, vertical, ...shapeArgs(shape, put)); });
    if (norm) wasm.normalise(p, put(norm), w * h);
    return get(p, new Float32Array(w * h));
  });
}

/** Most probable labels on a grid; see wasm/src/field.rs. */
export function solveField(evidence, w, h, across, along, sweeps) {
  return using((put, get, take) => {
    const n = w * h, belief = take(4 * n);
    wasm.solve_field(put(evidence), put(new Float32Array(4 * n)), belief, w, h, across, along, sweeps);
    return get(belief, new Float32Array(n));
  });
}

/**
 * Rounds of estimating distributions, shading and labels from the starting point { label, msg }, which is left unchanged.
 * msg are the messages of an earlier solution, or null. Returns null if one phase vanishes.
 */
export function runField({ raw, mask, norm }, { start, w, h, k, gw, shading, rounds, across, along, cost, shape }) {
  return using((put, get, take) => {
    const nodes = gw * h, label = put(start.label), msg = put(start.msg ?? new Float32Array(4 * nodes)), belief = take(4 * nodes), out = take(40);
    const ok = wasm.run_field(put(raw), put(mask), put(norm), label, msg, belief, w, h, k, gw, shading ? 1 : 0, rounds, across, along, cost, ...shapeArgs(shape, put), out);
    if (!ok) return null;
    const [gain, price, margin, len, info] = get(out, new Float64Array(5));
    return { label: get(label, new Uint8Array(w * h)), msg: get(msg, new Float32Array(4 * nodes)), gain, price, margin, len, info };
  });
}

/** Function that averages the planes over a band of columns, skipping invalid pixels; for as long as fn runs. */
export function withProfiles(planes, mask, w, h, fn) {
  return using((put, get, take) => {
    const at = new Map(planes.map((p) => [p, put(p)])), m = put(mask), out = take(8 * h), ok = take(h);
    return fn((wanted, u, half) => {
      const means = wanted.map((p) => { wasm.profile(at.get(p), m, w, h, u, half, out, ok); return get(out, new Float64Array(h)); });
      return { out: means, ok: get(ok, new Uint8Array(h)) };
    });
  });
}

/** Index of the track that takes in each track, or -1; see joinTracks in measure.js. */
export function findHosts(tracks, lines, maxGap) {
  const meta = Int32Array.from(tracks.flatMap((t) => [t.phase, t.samples.length])), samples = new Float64Array(3 * tracks.reduce((n, t) => n + t.samples.length, 0));
  let i = 0;
  for (const t of tracks) for (const s of t.samples) { samples[i++] = s.line; samples[i++] = s.start; samples[i++] = s.end; }
  return using((put, get, take) => {
    const host = take(4 * tracks.length);
    wasm.join_tracks(put(meta), put(samples), tracks.length, lines, maxGap, host);
    return get(host, new Int32Array(tracks.length));
  });
}

/** Output planes of a network for an image whose sides are multiples of 2^(levels - 1); see wasm/src/network.rs. */
export function runNetwork(img, w, h, { widths, planes, weights }) {
  return using((put, get, take) => {
    const out = take(4 * planes * w * h);
    wasm.network(put(img), w, h, put(Uint32Array.from(widths)), widths.length, put(weights), planes, out);
    return get(out, new Float32Array(planes * w * h));
  });
}
