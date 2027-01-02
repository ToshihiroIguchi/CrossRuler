// The local server: it sends every file of the app, and nothing else from the folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { request } from 'node:http';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const python = ['python', 'python3', 'py'].find((p) => spawnSync(p, ['-c', 'import sys; sys.exit(sys.version_info < (3, 8))']).status === 0);

/** Status and type of a path, sent exactly as given (fetch would resolve the dots). */
const get = (port, path) => new Promise((resolve, reject) => {
  request({ host: '127.0.0.1', port, path, agent: false }, (r) => { r.resume(); r.on('end', () => resolve([r.statusCode, r.headers['content-type']])); }).on('error', reject).end();
});

test('serve.py sends the app and nothing else', { skip: !python && 'needs Python', timeout: 30000 }, async () => {
  const server = spawn(python, ['serve.py', '--no-browser'], { cwd: root });
  try {
    const port = await new Promise((resolve, reject) => {
      let out = '';
      server.stdout.on('data', (d) => { out += d; const m = /localhost:(\d+)\//.exec(out); if (m) resolve(+m[1]); });
      server.on('exit', () => reject(new Error('the server stopped')));
    });
    const files = ['css', 'js', 'js/core', 'samples'].flatMap((d) => readdirSync(new URL(`../${d}`, import.meta.url), { withFileTypes: true }).filter((f) => f.isFile()).map((f) => `/${d}/${f.name}`));
    for (const path of ['/', '/index.html', '/favicon.ico', '/icon.svg', '/js/app.js?x=1', ...files]) assert.equal((await get(port, path))[0], 200, path);
    assert.equal((await get(port, '/js/app.js'))[1], 'text/javascript');
    assert.equal((await get(port, '/js/core/kernels.wasm'))[1], 'application/wasm');
    for (const path of ['/.git/config', '/.git/', '/data/', '/serve.py', '/tests/serve.test.mjs', '/js/', '/js/../serve.py', '/js/%2e%2e/serve.py', '/js/..%5cserve.py', '//serve.py', '/./serve.py', '/js/NUL', '/NUL']) assert.equal((await get(port, path))[0], 404, path);
    assert.notEqual((await get(port, '/js%5c..%5cserve.py'))[0], 200); // on Windows a redirect to the start page
  } finally { server.kill(); }
});
