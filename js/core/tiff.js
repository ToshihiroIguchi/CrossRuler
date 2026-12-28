// Minimal baseline TIFF reader: grey, RGB and palette images, 8/16/32 bit, uncompressed, LZW, PackBits or Deflate.

const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

export const isTiff = (buf) => {
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  return b.length === 4 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 42) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 42));
};

function readIfd(dv, off, le) {
  const tags = new Map(), n = dv.getUint16(off, le);
  for (let i = 0; i < n; i++) {
    const p = off + 2 + i * 12, tag = dv.getUint16(p, le), type = dv.getUint16(p + 2, le), count = dv.getUint32(p + 4, le);
    const size = (TYPE_SIZE[type] || 1) * count, at = size <= 4 ? p + 8 : dv.getUint32(p + 8, le);
    if (at + size > dv.byteLength) continue;
    tags.set(tag, { type, count, at });
  }
  return tags;
}

function lzw(src, size) {
  const out = new Uint8Array(size), prefix = new Uint16Array(4097), suffix = new Uint8Array(4097), len = new Uint16Array(4097);
  for (let i = 0; i < 256; i++) { suffix[i] = i; len[i] = 1; }
  let bits = 9, next = 258, prev = -1, o = 0, acc = 0, have = 0;
  const firstOf = (c) => { while (len[c] > 1) c = prefix[c]; return suffix[c]; };
  for (let i = 0; i < src.length && o < size;) {
    while (have < bits && i < src.length) { acc = ((acc << 8) | src[i++]) & 0xffffff; have += 8; }
    if (have < bits) break;
    const code = (acc >> (have - bits)) & ((1 << bits) - 1);
    have -= bits;
    if (code === 256) { bits = 9; next = 258; prev = -1; continue; }
    if (code === 257) break;
    if (code > next || (prev < 0 && code > 255)) throw new Error('Corrupt LZW data in TIFF');
    if (prev >= 0 && next < 4096) {
      prefix[next] = prev; suffix[next] = firstOf(code < next ? code : prev); len[next] = len[prev] + 1; next++;
    }
    const l = len[code];
    for (let c = code, k = o + l - 1; k >= o; k--) { if (k < size) out[k] = suffix[c]; c = prefix[c]; }
    o += l;
    prev = code;
    if (next >= (1 << bits) - 1 && bits < 12) bits++;
  }
  return out;
}

function packBits(src, size) {
  const out = new Uint8Array(size);
  for (let i = 0, o = 0; i < src.length && o < size;) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) for (let k = 0; k <= n && o < size; k++) out[o++] = src[i++];
    else if (n > -128) { out.fill(src[i++], o, Math.min(size, o + 1 - n)); o += 1 - n; }
  }
  return out;
}

async function inflate(src, size) {
  const stream = new Blob([src]).stream().pipeThrough(new DecompressionStream('deflate'));
  const data = new Uint8Array(await new Response(stream).arrayBuffer());
  const out = new Uint8Array(size);
  out.set(data.subarray(0, size));
  return out;
}

/** Decode the first page. Returns grey values scaled to 0..255, the coloured pixels of a colour image (else null) and any text metadata. */
export async function decodeTiff(buf) {
  if (!isTiff(buf)) throw new Error('Not a TIFF file');
  const dv = new DataView(buf), le = dv.getUint8(0) === 0x49;
  const tags = readIfd(dv, dv.getUint32(4, le), le);
  const nums = (tag, dflt) => {
    const t = tags.get(tag);
    if (!t) return dflt;
    const out = [];
    for (let i = 0; i < t.count; i++) {
      out.push(t.type === 3 ? dv.getUint16(t.at + 2 * i, le) : t.type === 4 ? dv.getUint32(t.at + 4 * i, le) : dv.getUint8(t.at + i));
    }
    return out;
  };
  const w = nums(256)?.[0], h = nums(257)?.[0], bps = nums(258, [1])[0], comp = nums(259, [1])[0], photo = nums(262, [1])[0];
  const spp = nums(277, [1])[0], planar = nums(284, [1])[0], pred = nums(317, [1])[0], fmt = nums(339, [1])[0];
  if (!w || !h || w * h > 4e8) throw new Error('TIFF has an unsupported size');
  if (![8, 16, 32].includes(bps)) throw new Error(`TIFF with ${bps} bits per sample is not supported`);
  if (![1, 5, 8, 32946, 32773].includes(comp)) throw new Error(`TIFF compression ${comp} is not supported`);
  if (planar !== 1 && spp > 1) throw new Error('Planar TIFF files are not supported');
  if (![0, 1, 2, 3].includes(photo)) throw new Error('TIFF colour space is not supported');
  if (pred === 3) throw new Error('TIFF floating-point predictor is not supported');
  const tiled = tags.has(322), bw = tiled ? nums(322)[0] : w, bh = tiled ? nums(323)[0] : Math.min(h, nums(278, [h])[0]);
  const offs = nums(tiled ? 324 : 273), lens = nums(tiled ? 325 : 279, [w * h * spp * (bps / 8)]);
  if (!offs) throw new Error('TIFF contains no image data');
  const cols = Math.ceil(w / bw), bytes = bps / 8, gray = new Float32Array(w * h), map = photo === 3 ? nums(320) : null;
  const colour = photo === 2 && spp >= 3, rgb = colour || map ? new (bps === 8 ? Uint8Array : Float32Array)(3 * w * h) : null, c3 = new Float64Array(3);

  for (let b = 0; b < offs.length; b++) {
    const bx = (b % cols) * bw, by = Math.floor(b / cols) * bh;
    if (by >= h) break;
    const rows = tiled ? bh : Math.min(bh, h - by), size = bw * rows * spp * bytes;
    const raw = new Uint8Array(buf, offs[b], Math.min(lens[b], buf.byteLength - offs[b]));
    let d = comp === 5 ? lzw(raw, size) : comp === 32773 ? packBits(raw, size) : comp === 1 ? raw : await inflate(raw, size);
    if (d.length < size) { const t = new Uint8Array(size); t.set(d); d = t; }
    const s = new DataView(d.buffer, d.byteOffset, size);
    const get = bps === 8 ? (i) => d[i] : bps === 16 ? (i) => s.getUint16(i * 2, le) : fmt === 3 ? (i) => s.getFloat32(i * 4, le) : (i) => s.getUint32(i * 4, le);
    const px = new Float64Array(spp), lim = 2 ** bps;
    for (let y = 0; y < rows && by + y < h; y++) {
      px.fill(0);
      for (let x = 0; x < bw; x++) {
        const i = (y * bw + x) * spp;
        for (let c = 0; c < spp; c++) px[c] = pred === 2 ? (px[c] + get(i + c)) % lim : get(i + c);
        if (bx + x >= w) continue;
        const at = (by + y) * w + bx + x;
        if (rgb) {
          for (let c = 0; c < 3; c++) rgb[3 * at + c] = c3[c] = map ? map[(c * map.length) / 3 + px[0]] / 257 : px[c];
          gray[at] = 0.299 * c3[0] + 0.587 * c3[1] + 0.114 * c3[2];
        } else gray[at] = px[0];
      }
    }
  }
  if (bps > 8) { // stretch to the occupied range; many cameras store 12 bits in 16
    let lo = Infinity, hi = -Infinity;
    for (const g of gray) { if (g < lo) lo = g; if (g > hi) hi = g; }
    const k = hi > lo ? 255 / (hi - lo) : 1;
    for (let i = 0; i < gray.length; i++) gray[i] = (gray[i] - lo) * k;
    if (rgb) for (let i = 0; i < rgb.length; i++) rgb[i] = (rgb[i] - lo) * k;
  }
  if (photo === 0) for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];
  const rgba = rgb && new Uint8ClampedArray(4 * w * h).fill(255);
  if (rgb) for (let i = 0, j = 0; j < rgba.length; j++) if (j % 4 < 3) rgba[j] = rgb[i++];
  let text = '';
  for (const [tag, t] of tags) {
    if (t.type !== 2 && !(tag >= 32768 && (t.type === 1 || t.type === 7))) continue;
    text += `${new TextDecoder('latin1').decode(new Uint8Array(buf, t.at, Math.min(t.count, 200000)))}\n`;
  }
  return { gray, rgba, width: w, height: h, text };
}
