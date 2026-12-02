// heft's server: serves the page, runs one scan at a time, reveals in Finder.
// Listens on 127.0.0.1 only and never writes to the disk it scans.
//
// The page gets updates so: POST /api/scan starts a scan; GET /api/events streams
// its progress (Server-Sent Events, 5 a second); on each event the page asks
// GET /api/nodes for the folders it shows — the one in view and those expanded.
// The page never holds the tree, only what is on screen.

import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { skipDataless } from './dataless.js';
import { bulkWorks } from './pool.js';
import { Scan } from './scan.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const TICK = 200;

// Runs a program with the path as one argument: no shell ever sees it.
export function makeOpener(cmd, args) {
  return (target) => new Promise((resolve, reject) => {
    execFile(cmd, [...args, target], { timeout: 10_000 }, (err) => (err ? reject(err) : resolve()));
  });
}

// Is `p` the root or under it, lexically?
export function inside(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

export function createServer({ opener = makeOpener('open', ['-R']) } = {}) {
  let scan = null;
  let seq = 0;
  const totals = new Map(); // root → items its last full scan counted, for the next one's %

  const api = {
    'GET /api/home': async () => ({ home: homedir() }),

    'GET /api/current': async () => (scan ? { id: scan.id, root: scan.root, ...scan.snapshot() } : {}),

    'POST /api/scan': async (req) => {
      const { root } = await body(req);
      if (typeof root !== 'string' || !root.trim()) throw status(400, 'Give a folder to scan');
      let p = root.trim();
      if (p === '~' || p.startsWith('~/')) p = path.join(homedir(), p.slice(1));
      if (!path.isAbsolute(p)) throw status(400, 'Give an absolute path');
      try { p = await realpath(p); } catch { throw status(404, 'No such folder'); }
      const st = await lstat(p);
      if (!st.isDirectory()) throw status(400, 'Not a folder');
      scan?.abort();
      scan = new Scan(p, { expect: totals.get(p) });
      scan.id = ++seq;
      const s = scan;
      s.run().then(
        () => { if (!s.aborted) totals.set(p, s.count[0]); },
        (err) => { s.fail(p, err); s.done = true; },
      );
      return { id: s.id, root: s.root };
    },

    'POST /api/stop': async () => { scan?.abort(); return {}; },

    'GET /api/nodes': async (req, url) => {
      const s = current(url);
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean).slice(0, 64).map(Number);
      const nodes = {};
      for (const id of ids) { const v = Number.isInteger(id) && await s.view(id); if (v) nodes[id] = v; }
      return { nodes };
    },

    'GET /api/errors': async (req, url) => {
      const s = current(url);
      return { total: s.errors, errors: s.errorList };
    },

    'POST /api/reveal': async (req) => {
      const { path: p } = await body(req);
      if (!scan) throw status(409, 'Nothing scanned');
      if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw status(400, 'Give an absolute path');
      const target = path.normalize(p);
      if (!inside(scan.root, target)) throw status(403, 'Outside the scanned folder');
      // Symlinked folders on the way must not lead out of the root either.
      let parent;
      try { await lstat(target); parent = await realpath(path.dirname(target)); } catch { throw status(404, 'No such file'); }
      if (target !== scan.root && !inside(scan.root, parent)) throw status(403, 'Outside the scanned folder');
      await opener(target);
      return {};
    },
  };

  function current(url) {
    if (!scan || String(scan.id) !== url.searchParams.get('id')) throw status(404, 'No such scan');
    return scan;
  }

  function events(req, res, url) {
    const s = current(url);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    const send = () => {
      const snap = s.snapshot();
      res.write(`event: ${snap.done ? 'done' : 'progress'}\ndata: ${JSON.stringify(snap)}\n\n`);
      if (snap.done) { clearInterval(timer); res.end(); }
    };
    const timer = setInterval(send, TICK);
    req.on('close', () => clearInterval(timer));
    send();
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (!url.pathname.startsWith('/api/')) return await serveStatic(url, res);
      if (!trusted(req, server)) throw status(403, 'Forbidden');
      if (req.method === 'GET' && url.pathname === '/api/events') return events(req, res, url);
      const handler = api[`${req.method} ${url.pathname}`];
      if (!handler) throw status(404, 'Not found');
      const out = await handler(req, url);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(out));
    } catch (err) {
      const code = err.status ?? 500;
      if (code === 500) console.error(err);
      if (!res.headersSent) res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: code === 500 ? 'Internal error' : err.message }));
    }
  });
  return server;
}

// Only this page may call the API: the Host must be ours (no DNS rebinding),
// and an Origin, when a browser sends one, too (no other site's requests).
function trusted(req, server) {
  const port = server.address().port;
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(req.headers.host)) return false;
  const origin = req.headers.origin;
  if (origin && !hosts.some((h) => origin === `http://${h}`)) return false;
  if (req.method === 'POST' && !String(req.headers['content-type']).startsWith('application/json')) return false;
  return true;
}

async function serveStatic(url, res) {
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const file = path.join(PUBLIC, rel);
  const type = TYPES[path.extname(file)];
  if (!type || !inside(PUBLIC, file)) throw status(404, 'Not found');
  let data;
  try { data = await readFile(file); } catch { throw status(404, 'Not found'); }
  res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
  res.end(data);
}

function status(code, message) {
  return Object.assign(new Error(message), { status: code });
}

async function body(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 65536) throw status(413, 'Too large');
  }
  try { return JSON.parse(raw || '{}') ?? {}; } catch { throw status(400, 'Bad JSON'); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!(await skipDataless())) console.warn('⚠ iCloud placeholders can stall a scan: run with node --experimental-ffi (Node 26+)');
  if (!(await bulkWorks())) console.warn('⚠ Scans take the slow way: the fast one needs node --experimental-ffi --no-turbo-fast-api-calls, as npm start runs it');
  const port = Number(process.env.PORT ?? 5757);
  const server = createServer();
  server.on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is taken: PORT=<other> npm start` : err.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => console.log(`heft → http://127.0.0.1:${port}`));
}
