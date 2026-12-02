import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createServer, makeOpener } from '../src/server.js';
import { METACHAR_DIR, makeFixture } from './fixture.js';

let fx;
let server;
let base;
let calls; // file the stub opener appends its argv to

before(async () => {
  fx = makeFixture();
  calls = path.join(fx.base, 'calls.jsonl');
  // A stand-in for `open -R`: a real program run by execFile, which records
  // the argv it got. If a shell were involved, the metacharacters would run.
  const stub = path.join(fx.base, 'stub.mjs');
  writeFileSync(stub, `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
  server = createServer({ opener: makeOpener(process.execPath, [stub, '-R']) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  const { id } = await post('/api/scan', { root: fx.root }).then((r) => r.json());
  for (;;) {
    const cur = await fetch(`${base}/api/current`).then((r) => r.json());
    if (cur.id === id && cur.done) break;
    await new Promise((r) => setTimeout(r, 20));
  }
});
after(() => { server.close(); fx.cleanup(); });

function post(url, body, headers = {}) {
  return fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
const reveal = (p) => post('/api/reveal', { path: p });
const recorded = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('reveals a folder and a file inside the root', async () => {
  for (const p of [fx.root, path.join(fx.root, 'media'), path.join(fx.root, 'media', 'movie.mov')]) {
    const res = await reveal(p);
    assert.equal(res.status, 200, p);
  }
  assert.deepEqual(recorded().slice(-3), [['-R', fx.root], ['-R', path.join(fx.root, 'media')], ['-R', path.join(fx.root, 'media', 'movie.mov')]]);
});

test('refuses a path outside the root', async () => {
  const before = recorded().length;
  const cases = [
    fx.outside,
    path.join(fx.outside, 'huge.bin'),
    path.dirname(fx.root),
    '/etc/hosts',
    `${fx.root}/../outside/huge.bin`,      // climbs out
    `${fx.root}-sibling`,                  // a prefix, not a parent
    path.join(fx.root, 'links', 'to-outside', 'huge.bin'), // through a symlinked folder
  ];
  for (const p of cases) assert.equal((await reveal(p)).status, 403, p);
  for (const p of ['relative/path', '', 42, null, `${fx.root}/a\0b`]) assert.equal((await reveal(p)).status, 400, String(p));
  assert.equal((await reveal(path.join(fx.root, 'nope'))).status, 404);
  assert.equal(recorded().length, before, 'the opener ran for a refused path');
});

test('shell metacharacters in a path do no harm', async () => {
  const p = path.join(fx.root, METACHAR_DIR);
  const res = await reveal(p);
  assert.equal(res.status, 200);
  assert.deepEqual(recorded().at(-1), ['-R', p], 'the path reached the program as one argument, unchanged');
  for (const dir of [fx.base, fx.root, process.cwd()]) {
    assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('PWNED') || n === 'out'), [], `something ran in ${dir}`);
  }
});

test('other sites and hosts cannot call the API', async () => {
  assert.equal((await post('/api/reveal', { path: fx.root }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${base}/api/home`, { headers: { origin: 'http://localhost:1' } })).status, 403);
  const text = await fetch(`${base}/api/reveal`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ path: fx.root }) });
  assert.equal(text.status, 403, 'a form-style POST without JSON content type');
});

test('the page and its scripts are served, nothing else', async () => {
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal((await fetch(base + '/app.js')).status, 200);
  assert.equal((await fetch(base + '/..%2fpackage.json')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/src/server.js')).status, 404);
});

test('scanning a missing folder or a file is refused', async () => {
  assert.equal((await post('/api/scan', { root: path.join(fx.root, 'nope') })).status, 404);
  assert.equal((await post('/api/scan', { root: path.join(fx.root, 'README.md') })).status, 400);
  assert.equal((await post('/api/scan', { root: 'relative' })).status, 400);
});
