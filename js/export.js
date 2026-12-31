// File output: CSV, project files and downloads.

/** Quote a CSV cell; text that a spreadsheet would run as a formula gets a leading apostrophe. */
export function cell(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? String(+v.toPrecision(8)) : '';
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
export const csv = (rows) => `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

/** Columns on interruptions in tables of layers and images. */
export const gapColumns = (unit) => [`length_checked_${unit}`, 'interruptions', `interrupted_length_${unit}`, 'interrupted_share', 'void_share', 'filled_share', 'unclear_share'];
/** Left empty where nothing could be checked. */
export const gapCells = (g) => (g.layers ? [g.length, g.count, g.gap, g.rate, g.voidShare, g.filledShare, g.unclearShare] : new Array(7).fill(''));

/** Run-length coding for the label map, as [value, count, value, count, ...]. */
export function encodeLabels(a) {
  const out = [];
  for (let i = 0; i < a.length;) { let j = i; while (j < a.length && a[j] === a[i]) j++; out.push(a[i], j - i); i = j; }
  return out;
}
export function decodeLabels(runs, n, most = 3) {
  const out = new Uint8Array(n);
  let p = 0;
  for (let i = 0; i + 1 < runs.length && p < n; i += 2) {
    const v = runs[i], c = runs[i + 1];
    if (!(v >= 0 && v <= most) || !(c > 0)) throw new Error('Damaged label data in project file');
    out.fill(v, p, p + c); p += c;
  }
  return out;
}

export function download(name, data, type) {
  const a = document.createElement('a'), url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
