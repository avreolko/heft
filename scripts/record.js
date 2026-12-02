// Records the README's screenshots and demo animation on the demo tree.
// Usage: node scripts/demo-tree.js && node scripts/record.js [folder]
//
// Needs Google Chrome (or CHROME=/path/to/chrome) and img2webp from libwebp
// (`brew install webp`); nothing is added to package.json. Runs its own server
// on a free port and drives a headless Chrome over the DevTools protocol.
//
// The demo tree scans in under a second, too fast to watch, so this process
// slows each folder read by READ_DELAY ms: the grid builds as it does on a
// real home folder, only sooner. The scan itself is unchanged.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fs.realpathSync(process.argv[2] ?? '/tmp/heft-demo');
const OUT = fileURLToPath(new URL('../media/', import.meta.url));
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 1280;
const H = 800;
const VIDEO_W = 800; // the animation is scaled down to this width
const READ_DELAY = 140;
const FPS = 10;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Slow folder reads, for this process only (see the header).
const readdir = fs.promises.readdir;
fs.promises.readdir = async (...args) => { await sleep(READ_DELAY); return readdir(...args); };
syncBuiltinESMExports();
const { createServer } = await import('../src/server.js');

const server = createServer({ opener: async () => {} });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ── Chrome over the DevTools protocol ──────────────────────────────────────
const profile = mkdtempSync(path.join(tmpdir(), 'heft-chrome-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
  '--hide-scrollbars', '--force-color-profile=srgb', `--window-size=${W},${H}`, 'about:blank',
], { stdio: 'ignore' });
process.on('exit', () => chrome.kill()); // on a failure: a clone may stay behind
let port;
for (let i = 0; !port && i < 300; i++) {
  await sleep(100);
  try { port = readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {}
}
if (!port) throw new Error(`Chrome didn't start: ${CHROME}`);
const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const waiting = new Map();
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  const w = waiting.get(msg.id);
  if (!w) return;
  waiting.delete(msg.id);
  msg.error ? w.reject(new Error(msg.error.message)) : w.resolve(msg.result);
};
const cdp = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  waiting.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const js = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;

await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await cdp('Page.navigate', { url: `${base}/?look=mosaic` });
await sleep(800);

// A drawn pointer: headless screenshots have none.
await js(`{
  const c = document.createElement('div');
  c.id = 'demo-pointer';
  c.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.5 14 L10.5 20.5 L13.5 19 L10.5 12.8 L16.5 12.8 Z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
  Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: 99999, pointerEvents: 'none', translate: '-100px -100px' });
  document.body.append(c);
  addEventListener('mousemove', (e) => { c.style.translate = (e.clientX - 3) + 'px ' + (e.clientY - 2) + 'px'; }, true);
}`);

let mouse = { x: W / 2, y: H / 2 };
async function moveTo(x, y, ms = 450) {
  const steps = Math.max(1, Math.round(ms / 30));
  const from = mouse;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    mouse = { x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e };
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...mouse });
    await sleep(30);
  }
}
async function click() {
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse, button: 'left', clickCount: 1 });
}
// The centre of an element, or of a point inside it: fx, fy are fractions.
async function at(selector, fx = 0.5, fy = 0.5) {
  const r = await js(`(() => { const r = (${selector})?.getBoundingClientRect(); return r && { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  if (!r) throw new Error(`not on the page: ${selector}`);
  return [r.x + r.w * fx, r.y + r.h * fy];
}
const inFolder = (name) => `[...document.querySelectorAll('.blk')].find((b) => b._b?.parent.trail.at(-1).name === ${JSON.stringify(name)} && b._b.it.kind === 'dir')`;
const block = (name) => `[...document.querySelectorAll('.blk')].find((b) => b._b?.it.name === ${JSON.stringify(name)} && !b.classList.contains('gone'))`;
const look = (name) => `document.querySelector('.looks [data-look="${name}"]')`;
async function shot(name) {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'));
}

// ── Frames: up to FPS screenshots a second, each with its time ────────────
const framesDir = mkdtempSync(path.join(tmpdir(), 'heft-frames-'));
const frames = [];
let recording = true;
const recorder = (async () => {
  while (recording) {
    const t = performance.now();
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    const file = path.join(framesDir, `${String(frames.length).padStart(5, '0')}.png`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    frames.push({ file, t });
    await sleep(Math.max(0, 1000 / FPS - (performance.now() - t)));
  }
})();

// ── The scene ──────────────────────────────────────────────────────────────
mkdirSync(OUT, { recursive: true });
await js(`document.getElementById('root').value = ${JSON.stringify(ROOT)}`);
await sleep(600);
await moveTo(...await at(`document.getElementById('scan-btn')`), 700);
await sleep(250);
await click();
while (!(await js(`document.getElementById('st-pct').textContent`)).includes('Done')) await sleep(100);
await sleep(1200);

// Open three folders in place, hovering each first: its buttons show.
for (const name of ['Developer', 'Pictures', 'Library']) {
  await moveTo(...await at(block(name), 0.45, 0.55), 700);
  await sleep(900);
  await click();
  await sleep(1300);
}
await moveTo(...await at(inFolder('Developer'), 0.5, 0.6), 700);
await sleep(1300);
await shot('hero.png');

for (const name of ['paper', 'night', 'mosaic']) {
  await moveTo(...await at(look(name)), 600);
  await sleep(150);
  await click();
  await sleep(1400);
  if (name !== 'mosaic') {
    await js(`document.getElementById('demo-pointer').hidden = true`);
    await shot(`look-${name}.png`);
    await js(`document.getElementById('demo-pointer').hidden = false`);
  }
}
await sleep(600);
recording = false;
await recorder;

// ── Encode: each frame shown until the next one was taken. Lossless: lossy
// frames leave ghosts of moved blocks on the white cards.
const args = ['-loop', '0'];
const last = frames.length - 1;
for (let i = 0; i <= last; i++) {
  const ms = i < last ? Math.max(20, Math.round(frames[i + 1].t - frames[i].t)) : 2000;
  const small = frames[i].file.replace('.png', '.small.png');
  spawnSync('magick', [frames[i].file, '-resize', `${VIDEO_W}x`, small]);
  args.push('-d', String(ms), '-lossless', '-m', '6', small);
}
const encoded = spawnSync('img2webp', [...args, '-o', path.join(OUT, 'demo.webp')], { encoding: 'utf8' });
if (encoded.status !== 0) throw new Error(`img2webp: ${encoded.stderr}`);

console.log(`${frames.length} frames → media/demo.webp, hero.png, look-paper.png, look-night.png`);
// Quit Chrome, don't kill it: on each launch it makes an APFS clone of its
// app bundle (in $TMPDIR/../X) and removes it only on a clean exit.
const exited = new Promise((r) => chrome.once('exit', r));
await Promise.race([cdp('Browser.close').catch(() => {}), sleep(2000)]);
await Promise.race([exited, sleep(10_000)]);
ws.close();
server.close();
rmSync(framesDir, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
