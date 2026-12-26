// Compile wasm/ to js/core/kernels.wasm, which is committed so that the app can be served without a build.
import { execFileSync } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { sourceHash } from './wasm-source.mjs';

const crate = new URL('../wasm/', import.meta.url);
execFileSync('cargo', ['build', '--release', '--locked'], { cwd: crate, stdio: 'inherit' });
copyFileSync(new URL('target/wasm32-unknown-unknown/release/kernels.wasm', crate), new URL('../js/core/kernels.wasm', import.meta.url));
writeFileSync(new URL('built-from.txt', crate), `${sourceHash()}\n`);
