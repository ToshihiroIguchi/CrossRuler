// Fingerprint of the Rust sources. A test compares it with the one stored by the last build to notice a stale binary.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

export function sourceHash() {
  const crate = new URL('../wasm/', import.meta.url), hash = createHash('sha256');
  const files = ['Cargo.toml', '.cargo/config.toml', ...readdirSync(new URL('src/', crate)).sort().map((f) => `src/${f}`)];
  for (const f of files) hash.update(f).update(readFileSync(new URL(f, crate), 'utf8').replaceAll('\r\n', '\n'));
  return hash.digest('hex');
}
