import { squarify } from './treemap.js';

// ── Looks: geometry here, everything else in style.css ─────────────────────
const LOOKS = {
  paper: { gap: 4, pad: 5, head: 26, minArea: 1500, color: paperColor },
  night: { gap: 2, pad: 3, head: 20, minArea: 1100, color: nightColor },
  mosaic: { gap: 6, pad: 7, head: 32, minArea: 2000, color: mosaicColor, stagger: true },
};
const OPEN_MIN_W = 130;
const OPEN_MIN_H = 100;

const $ = (id) => document.getElementById(id);
const map = $('map');
const els = new Map(); // key → element on screen

const state = {
  scan: null,           // { id, root }
  view: 0,              // id of the folder that fills the map
  expanded: new Set(),  // ids of folders open in place
  nodes: new Map(),     // id → the server's view of that folder
  snap: null,           // last progress
  events: null,         // EventSource
  fetching: false,
  again: false,
};
let look = LOOKS.mosaic;

// ── Formatting ─────────────────────────────────────────────────────────────
const nf = new Intl.NumberFormat('en-US');
const count = (n, one, many = `${one}s`) => `${nf.format(n)} ${n === 1 ? one : many}`;
function bytes(n) {
  if (n < 1000) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < units.length - 1);
  return `${n >= 99.95 ? n.toFixed(0) : n >= 9.995 ? n.toFixed(1) : n.toFixed(2)} ${units[i]}`;
}
function clock(ms) {
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}
function tail(p, n = 64) { return p.length > n ? '…' + p.slice(p.length - n + 1) : p; }

// ── Kinds and colours ──────────────────────────────────────────────────────
const KINDS = {
  image: ['◩', 330, 'png jpg jpeg gif heic webp tiff tif bmp svg psd raw cr2 nef dng ico icns'],
  video: ['▶', 290, 'mov mp4 m4v mkv avi webm'],
  audio: ['♪', 200, 'mp3 m4a aac wav flac aiff aif ogg'],
  archive: ['◫', 70, 'zip gz tgz xz bz2 7z rar tar dmg iso xip pkg zst'],
  code: ['❯', 160, 'js mjs cjs ts tsx jsx swift m mm h c cc cpp rs go py rb java kt json yml yaml toml xml html css sh'],
  doc: ['≡', 245, 'pdf txt md rtf doc docx pages key numbers xls xlsx ppt pptx csv epub'],
  data: ['◇', 25, 'db sqlite sqlite3 realm log dat bin car ipa a o dylib so jar wasm vmdk qcow2 img'],
};
const EXT = new Map();
for (const [kind, [, , list]] of Object.entries(KINDS)) for (const e of list.split(' ')) EXT.set(e, kind);
function kindOf(it) {
  if (it.kind !== 'file') return it.kind;
  const dot = it.name.lastIndexOf('.');
  return (dot > 0 && EXT.get(it.name.slice(dot + 1).toLowerCase())) || 'other';
}
function glyphOf(b) {
  if (b.it.err) return '⚠';
  if (b.it.kind === 'dir') return ''; // a folder opens by its header, no toggle
  if (b.it.kind === 'rest') return '⋯';
  return KINDS[b.kind]?.[0] ?? '◦';
}
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// Paper: each top folder in view keeps a hue; deeper is lighter, files paler.
const PAPER_HUES = [40, 145, 85, 255, 320, 195, 62, 12, 110, 285];
function paperColor(b) {
  const h = PAPER_HUES[hash(b.branch) % PAPER_HUES.length];
  const d = Math.min(b.depth, 4);
  const l = 0.845 + d * 0.022;
  const c = 0.058 - d * 0.008;
  if (b.it.kind === 'rest') return [`oklch(0.9 0.012 ${h})`, `oklch(0.6 0.03 ${h})`];
  if (b.it.kind === 'file') return [`oklch(${l + 0.045} ${c * 0.55} ${h})`, `oklch(0.6 0.08 ${h})`];
  if (b.open) return [`oklch(${l - 0.075} ${c + 0.01} ${h})`, `oklch(0.5 0.09 ${h})`];
  return [`oklch(${l} ${c} ${h})`, `oklch(0.55 0.1 ${h})`];
}

// Night: colour by the share of the folder in view, indigo → magenta → amber.
function nightColor(b) {
  const share = b.it.size / (b.viewSize || 1);
  const t = Math.max(0, Math.min(1, 1 + Math.log10(share || 1e-9) / 3.2));
  const h = (272 + 118 * t) % 360;
  if (b.it.kind === 'rest') return ['oklch(0.27 0.02 272)', 'oklch(0.5 0.04 272)'];
  const c = (0.09 + 0.1 * t) * (b.it.kind === 'file' ? 0.6 : 1);
  if (b.open) return [`oklch(0.2 0.03 ${h})`, `oklch(0.72 ${c + 0.03} ${h})`];
  return [`oklch(${0.36 + 0.24 * t} ${c} ${h})`, `oklch(0.8 ${c} ${h})`];
}

// Mosaic: white cards; folders carry a hue by name, files their kind's.
function mosaicColor(b) {
  if (b.it.kind === 'rest') return ['oklch(0.95 0.005 250)', 'oklch(0.7 0.01 250)'];
  if (b.it.kind === 'dir') {
    const h = hash(b.it.name) % 360;
    return [b.open ? `oklch(0.965 0.018 ${h})` : 'oklch(0.995 0 0)', `oklch(0.66 0.15 ${h})`];
  }
  const h = KINDS[b.kind]?.[1] ?? 250;
  const c = b.kind === 'other' ? 0.01 : 0.05;
  return [`oklch(0.94 ${c} ${h})`, `oklch(0.62 ${c * 2.6} ${h})`];
}

// ── Layout ─────────────────────────────────────────────────────────────────
// Items too small to see fold into one "⋯" block, so areas stay proportional.
function visibleItems(node, area) {
  let total = 0;
  for (const it of node.items) total += it.size;
  if (!(total > 0) || !(area > 0)) return [];
  const out = [];
  let rest = null;
  for (const it of node.items) {
    if (!(it.size > 0)) continue;
    if (it.kind !== 'rest' && (it.size / total) * area >= look.minArea) { out.push(it); continue; }
    rest ??= { kind: 'rest', count: 0, size: 0 };
    rest.count += it.kind === 'dir' ? it.count + 1 : it.kind === 'rest' ? it.count : 1;
    rest.size += it.size;
  }
  if (rest) out.push(rest);
  return out.sort((a, b) => b.size - a.size);
}

function layout(node, r, depth, branch, viewSize, out) {
  const items = visibleItems(node, r.w * r.h);
  for (const q of squarify(items, r.x, r.y, r.w, r.h)) {
    const it = q.item;
    const key = it.kind === 'dir' ? `d${it.id}` : it.kind === 'rest' ? `r${node.id}` : `f${node.id}/${it.name}`;
    const b = { key, it, parent: node, x: q.x, y: q.y, w: q.w, h: q.h, depth, viewSize, branch: depth === 0 ? it.name ?? '⋯' : branch };
    b.kind = kindOf(it);
    const child = it.kind === 'dir' && state.expanded.has(it.id) && state.nodes.get(it.id);
    b.open = !!child && q.w >= OPEN_MIN_W && q.h >= OPEN_MIN_H;
    out.push(b);
    if (b.open) {
      const p = look.pad + look.gap / 2;
      layout(child, { x: q.x + p, y: q.y + look.head, w: q.w - 2 * p, h: q.h - look.head - p }, depth + 1, b.branch, viewSize, out);
    }
  }
}

// ── Rendering: keyed blocks, moved by CSS transitions ──────────────────────
// While the pointer is over the map the layout holds: a live update would
// slide the blocks (and the header under the pointer) every 200 ms.
let hovering = false;
let laidOut = '';
let frame = 0;
function schedule() { frame ||= requestAnimationFrame(() => { frame = 0; render(); }); }

function render() {
  const node = state.nodes.get(state.view);
  const out = [];
  if (node) layout(node, { x: 0, y: 0, w: map.clientWidth, h: map.clientHeight }, 0, '', node.size, out);
  const seen = new Set();
  const born = [];
  const running = state.snap && !state.snap.done;
  // Held: the blocks on screen keep their boxes and get the new numbers only;
  // none is added or removed. Anything the user did (open, zoom, look, size)
  // changes the signature and lays the map out at once.
  const sig = [state.scan?.id, state.view, [...state.expanded].filter((id) => state.nodes.has(id)), document.documentElement.dataset.look, map.clientWidth, map.clientHeight].join('|');
  const held = hovering && els.size > 0 && sig === laidOut;
  laidOut = sig;
  if (held) {
    for (const b of out) {
      const el = els.get(b.key);
      if (!el?._b) continue;
      const { x, y, w, h, open } = el._b;
      update(el, { ...b, x, y, w, h, open }, running);
    }
    return;
  }
  for (const b of out) {
    let el = els.get(b.key);
    if (!el) { el = create(b); els.set(b.key, el); map.append(el); born.push(el); }
    update(el, b, running);
    seen.add(b.key);
  }
  for (const [key, el] of els) {
    if (seen.has(key)) continue;
    els.delete(key);
    el.classList.add('gone');
    setTimeout(() => el.remove(), 400);
  }
  if (look.stagger && born.length > 1) {
    born.forEach((el, i) => { el.style.transitionDelay = `${Math.min(i, 30) * 18}ms`; });
    setTimeout(() => born.forEach((el) => { el.style.transitionDelay = ''; }), 1200);
  }
  $('empty').hidden = !!node || !!state.scan;
  renderCrumbs(node);
}

function create(b) {
  const el = document.createElement('div');
  el.className = 'blk';
  const acts = b.it.kind === 'dir'
    ? '<button data-act="zoom" title="Zoom into this folder">⤢<span> Zoom</span></button><button data-act="reveal" title="Show in Finder">↗<span> Finder</span></button>'
    : '<button data-act="reveal" title="Show in Finder">↗<span> Finder</span></button>';
  el.innerHTML = `<div class="head"><span class="g"></span><span class="nm"></span></div><span class="sz"></span><span class="pct"></span><div class="acts">${acts}</div>`;
  el.classList.add(b.it.kind);
  if (b.it.kind === 'dir') { el.tabIndex = 0; el.setAttribute('role', 'button'); }
  return el;
}

function update(el, b, running) {
  const prev = el._b;
  el._b = b;
  const g = look.gap / 2;
  const w = Math.max(0, b.w - 2 * g);
  const h = Math.max(0, b.h - 2 * g);
  if (!prev || prev.x !== b.x || prev.y !== b.y || prev.w !== b.w || prev.h !== b.h) {
    el.style.translate = `${b.x + g}px ${b.y + g}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
  }
  const [fill, accent] = look.color(b);
  if (el._fill !== fill) { el.style.setProperty('--fill', fill); el._fill = fill; }
  if (el._accent !== accent) { el.style.setProperty('--accent', accent); el._accent = accent; }
  el.style.zIndex = String(b.depth + 1);

  const cls = el.classList;
  cls.toggle('open', b.open);
  cls.toggle('err', !!b.it.err);
  cls.toggle('counting', running && b.it.kind === 'dir' && !b.it.done);
  cls.toggle('bare', w < 44 || h < 24);
  cls.toggle('compact', w < 84 || h < 46);
  cls.toggle('xl', w > 230 && h > 140);
  el.dataset.kind = b.kind;
  if (b.it.kind === 'dir') el.setAttribute('aria-expanded', String(b.open));

  const name = b.it.kind === 'rest' ? `${nf.format(b.it.count)} more` : b.it.name;
  const size = b.it.err ? 'no access' : bytes(b.it.size);
  const pct = b.parent.size ? `${((100 * b.it.size) / b.parent.size).toFixed(b.it.size / b.parent.size < 0.1 ? 1 : 0)}%` : '';
  setText(el, '.g', glyphOf(b));
  setText(el, '.nm', name);
  setText(el, '.sz', size);
  setText(el, '.pct', pct);
}

function setText(el, sel, text) {
  const n = el.querySelector(sel);
  if (n.textContent === text) return;
  // Change the text node in place: a new one under the pointer makes the
  // browser send fresh pointerover/mouseover events on every update.
  if (n.firstChild?.nodeType === Node.TEXT_NODE && !n.firstChild.nextSibling) n.firstChild.nodeValue = text;
  else n.textContent = text;
}

function renderCrumbs(node) {
  const crumbs = $('crumbs');
  const trail = node?.trail ?? [];
  const sig = trail.map((t) => t.id).join(',');
  if (crumbs.dataset.sig === sig) return;
  crumbs.dataset.sig = sig;
  crumbs.replaceChildren(...trail.flatMap((t, i) => {
    const last = i === trail.length - 1;
    const b = document.createElement(last ? 'span' : 'button');
    b.textContent = i === 0 ? `⌂ ${t.name}` : t.name;
    b.className = last ? 'here' : '';
    if (!last) b.onclick = () => zoom(t.id);
    if (i === 0) return [b];
    const sep = document.createElement('span');
    sep.className = 'sep';
    sep.textContent = '›';
    return [sep, b];
  }));
}

// ── Talking to the server ──────────────────────────────────────────────────
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// Fetch the folders on screen; one request at a time, the latest wins.
async function refresh(extra = []) {
  if (!state.scan) return;
  if (state.fetching) { state.again = true; return; }
  state.fetching = true;
  try {
    const ids = [...new Set([state.view, ...state.expanded, ...extra])].slice(0, 64);
    const { nodes } = await api('GET', `/api/nodes?id=${state.scan.id}&ids=${ids.join(',')}`);
    for (const [id, n] of Object.entries(nodes)) state.nodes.set(Number(id), n);
    schedule();
  } catch (err) {
    flash(err.message);
  } finally {
    state.fetching = false;
    if (state.again) { state.again = false; refresh(); }
  }
}

function attach(scan, snap) {
  state.events?.close();
  for (const el of els.values()) el.remove();
  els.clear();
  Object.assign(state, { scan, view: 0, expanded: new Set(), nodes: new Map(), snap: snap ?? null });
  $('root').value = scan.root;
  showProgress();
  const es = new EventSource(`/api/events?id=${scan.id}`);
  state.events = es;
  const on = (e) => { state.snap = JSON.parse(e.data); showProgress(); refresh(); };
  es.addEventListener('progress', on);
  es.addEventListener('done', (e) => { es.close(); on(e); });
}

async function startScan(root) {
  try {
    const scan = await api('POST', '/api/scan', { root });
    attach(scan);
  } catch (err) {
    flash(err.message);
  }
}

// ── Progress ───────────────────────────────────────────────────────────────
function showProgress() {
  const s = state.snap;
  const box = $('progress');
  box.classList.toggle('idle', !s);
  box.classList.toggle('running', !!s && !s.done);
  box.classList.toggle('finished', !!s && s.done);
  $('stop-btn').hidden = !s || s.done;
  if (!s) return;
  // A first scan can't know its total: the bar sweeps and the root's folders
  // count down. A rescan of the same root measures against the last total.
  const known = s.progress != null;
  box.classList.toggle('unknown', !known);
  $('fill').style.transform = `scaleX(${known ? s.progress : 0})`;
  $('st-pct').textContent = s.done ? (s.aborted ? '■ Stopped' : '✓ Done') : known ? `${Math.floor(s.progress * 100)}%` : 'Counting';
  $('st-size').textContent = bytes(s.bytes);
  const top = s.top && !s.done ? ` · ${nf.format(s.topDone)} of ${nf.format(s.top)} top folders done` : '';
  $('st-items').textContent = `${count(s.files, 'file')} · ${count(s.dirs, 'folder')}${top}`;
  $('st-time').textContent = s.done ? `in ${clock(s.elapsed)}` : clock(s.elapsed);
  $('st-current').textContent = s.done ? '' : tail(s.current.slice(state.scan.root.length) || '/');
  const errs = $('st-errors');
  errs.hidden = !s.errors;
  errs.textContent = `⚠ ${nf.format(s.errors)} unreadable`;
  // APFS clones share their blocks but each is counted in full, as `du`
  // counts it: then a total can pass what the disk holds. Say so.
  const over = $('st-over');
  over.hidden = !(s.diskUsed && s.bytes > s.diskUsed);
  over.textContent = `⚠ more than the disk holds: ${bytes(s.diskUsed)} in use`;
}

async function toggleErrors() {
  const pop = $('errors-pop');
  if (!pop.hidden) { pop.hidden = true; return; }
  const { total, errors } = await api('GET', `/api/errors?id=${state.scan.id}`);
  const rows = errors.map((e) => `<li><code>${esc(e.code)}</code> ${esc(e.path.slice(state.scan.root.length) || '/')}</li>`).join('');
  const tcc = errors.some((e) => e.code === 'EPERM')
    ? '<p class="muted">EPERM on macOS: the folder is privacy-protected. Give the terminal that runs heft Full Disk Access to count it.</p>' : '';
  pop.innerHTML = `${tcc}<ul>${rows}</ul>${total > errors.length ? `<p class="muted">…and ${nf.format(total - errors.length)} more</p>` : ''}`;
  pop.hidden = false;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`); }

// ── Interaction ────────────────────────────────────────────────────────────
function pathOf(b) {
  if (b.it.kind === 'rest') return b.parent.path;
  return b.parent.path.endsWith('/') ? b.parent.path + b.it.name : `${b.parent.path}/${b.it.name}`;
}

async function toggle(b) {
  const id = b.it.id;
  if (state.expanded.has(id)) {
    state.expanded.delete(id);
    for (const other of [...state.expanded]) {
      if (state.nodes.get(other)?.trail.some((t) => t.id === id)) state.expanded.delete(other);
    }
    schedule();
    return;
  }
  if (b.w < OPEN_MIN_W || b.h < OPEN_MIN_H) return zoom(id);
  state.expanded.add(id);
  if (!state.nodes.has(id)) await refresh([id]);
  else schedule();
}

async function zoom(id) {
  state.view = id;
  if (!state.nodes.has(id)) await refresh([id]);
  else schedule();
}

map.addEventListener('click', (e) => {
  const el = e.target.closest('.blk');
  if (!el || el.classList.contains('gone')) return;
  const b = el._b;
  const act = e.target.closest('button[data-act]')?.dataset.act;
  if (act === 'reveal') {
    api('POST', '/api/reveal', { path: pathOf(b) }).catch((err) => flash(err.message));
  } else if (act === 'zoom') {
    zoom(b.it.id);
  } else if (b.it.kind === 'dir' && !b.it.err) {
    toggle(b);
  }
});

map.addEventListener('mouseover', (e) => {
  const b = e.target.closest('.blk')?._b;
  if (b) showInfo(b);
});
map.addEventListener('mouseleave', () => showInfo(null));
map.addEventListener('pointerenter', () => { hovering = true; freeze(); });
map.addEventListener('pointerleave', () => { hovering = false; schedule(); });

// Blocks still moving to their last places stop where they are when the
// pointer comes in: else the one it lands on slides on under it for up to
// --move (520 ms), and the cursor flips as its header passes.
function freeze() {
  const g = look.gap / 2;
  for (const el of els.values()) {
    if (!el._b || !el.getAnimations().some((a) => ['translate', 'width', 'height'].includes(a.transitionProperty))) continue;
    const cs = getComputedStyle(el);
    const [tx, ty = 0] = cs.translate.split(' ').map(parseFloat);
    const w = parseFloat(cs.width);
    const h = parseFloat(cs.height);
    el.style.translate = `${tx}px ${ty}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    el._b = { ...el._b, x: tx - g, y: ty - g, w: w + 2 * g, h: h + 2 * g };
  }
}

// A folder is a button: Tab reaches it, Enter or Space opens and closes it.
map.addEventListener('keydown', (e) => {
  if ((e.key !== 'Enter' && e.key !== ' ') || !e.target.matches('.blk.dir')) return;
  const b = e.target._b;
  if (!b || b.it.err || e.target.classList.contains('gone')) return;
  e.preventDefault();
  toggle(b);
});

function showInfo(b) {
  const info = $('info');
  if (!b) { info.textContent = ''; return; }
  const view = state.nodes.get(state.view);
  const share = view?.size ? ((100 * b.it.size) / view.size).toFixed(1) : '0';
  const what = b.it.kind === 'rest' ? `${count(b.it.count, 'smaller item')} in ${tail(b.parent.path, 80)}` : tail(pathOf(b), 90);
  const parts = [`<b>${esc([glyphOf(b), what].filter(Boolean).join(' '))}</b>`, bytes(b.it.size), `${share}% of ${esc(view?.trail.at(-1)?.name ?? '')}`];
  if (b.it.kind === 'dir') parts.push(count(b.it.count, 'item'));
  if (b.it.err) parts.push(`⚠ ${esc(b.it.err)}`);
  info.innerHTML = parts.join('<span class="dot">·</span>');
}

let flashTimer = 0;
function flash(text) {
  const info = $('info');
  info.innerHTML = `<span class="warn">⚠ ${esc(text)}</span>`;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { if (info.querySelector('.warn')) info.textContent = ''; }, 4000);
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.target.tagName === 'INPUT') return;
  const trail = state.nodes.get(state.view)?.trail;
  if (trail?.length > 1) zoom(trail.at(-2).id);
});

$('scan-form').addEventListener('submit', (e) => { e.preventDefault(); startScan($('root').value); });
$('stop-btn').addEventListener('click', () => api('POST', '/api/stop').catch((err) => flash(err.message)));
$('st-errors').addEventListener('click', () => toggleErrors().catch((err) => flash(err.message)));

function setLook(name) {
  if (!LOOKS[name]) name = 'mosaic';
  look = LOOKS[name];
  document.documentElement.dataset.look = name;
  for (const b of document.querySelectorAll('.looks button')) b.setAttribute('aria-checked', String(b.dataset.look === name));
  localStorage.setItem('heft.look', name);
  for (const el of els.values()) el._b = null;
  schedule();
}
for (const b of document.querySelectorAll('.looks button')) b.addEventListener('click', () => setLook(b.dataset.look));

new ResizeObserver(schedule).observe(map);

// ── Start ──────────────────────────────────────────────────────────────────
setLook(new URLSearchParams(location.search).get('look') ?? localStorage.getItem('heft.look') ?? 'mosaic');
const current = await api('GET', '/api/current').catch(() => ({}));
if (current.id) attach({ id: current.id, root: current.root });
else $('root').value = (await api('GET', '/api/home').catch(() => ({}))).home ?? '';
render();
