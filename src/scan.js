// Walks a folder the way `du -skx` counts it: allocated blocks, a hard link once,
// symlinks not followed, other volumes not entered. Read-only. Unlike `du`,
// it walks the macOS Data volume once, not twice (see firmlinkAliases).
//
// Two walkers fill the same tree. By default workers list folders with
// getattrlistbulk (bulk.js), a batch at a time, breadth-first, and this thread
// folds their listings in. When those can't run (no node:ffi, a failed
// self-check, another file system, HEFT_WORKERS=0), libuv's pool does
// readdir + lstat per entry.
//
// Memory: the scan keeps folders only, as columns of typed arrays indexed by a
// folder's id (≈ 60 bytes and a name per folder); a folder's files are summed
// into its own count and size and forgotten. When the page shows a folder, its
// files are listed again, that one folder alone, and a few such lists are cached.

import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { bulkWorks, spawn, workerCount } from './pool.js';
import { volumeOf } from './volume.js';

const CONCURRENCY = 32; // folders listed at once
const CHUNK = 64;       // lstat calls in flight per folder
const MAX_ERRORS = 500; // error paths kept for display; the count goes on
const LISTINGS = 64;    // folders whose files stay cached for the page
const BATCH = 64;       // folders sent to a worker at once
const BULK_FS = new Set(['apfs', 'hfs', 'exfat']); // whose bulk listings were checked against du

const COLUMNS = {
  parent: Int32Array,   // -1 for the root
  child: Int32Array,    // first child folder, -1 if none
  next: Int32Array,     // next sibling, -1 if none
  size: Float64Array,   // bytes: the folder and everything under it
  count: Uint32Array,   // items under it
  ownSize: Float64Array, // bytes of its own files
  ownCount: Uint32Array, // its own files
  pending: Int32Array,  // its listing + unfinished child folders; 0 = done
};

export class Scan {
  // expect: the items a past scan of this root counted, for a progress in %.
  // workers: how many list in bulk, 0 for the old walker; check: whether
  // they can be trusted (pool.js). aliases: folders the old walker doesn't
  // enter, found by firmlinkAliases when not given.
  constructor(root, { concurrency = CONCURRENCY, expect = 0, workers = workerCount(), check = bulkWorks, aliases } = {}) {
    this.root = root;       // an absolute, real path
    this.expect = expect;
    this.aliases = aliases;
    this.diskUsed = 0;      // bytes in use on the disk, a ceiling for the total
    this.concurrency = concurrency;
    this.workers = workers;
    this.check = check;
    this.walker = '';       // 'bulk' or 'fs', once the scan runs
    this.used = 0;          // bytes in use on the volume, when the root is its mount point
    this.length = 0;        // folders so far
    this.capacity = 0;
    this.names = [];        // id → name; the root's is its absolute path
    this.errs = new Map();  // id → error code of a folder that couldn't be read
    this.seen = new Set();  // 64-bit (dev, ino) keys of hard-linked files already counted
    this.listings = new Map(); // id → its files, for the page (LRU)
    this.dev = 0;
    this.files = 0;
    this.errors = 0;
    this.errorList = [];
    this.current = '';      // the folder listed last
    this.done = false;
    this.aborted = false;
    this.startedAt = Date.now();
    this.finishedAt = 0;
    this.grow(1024);
  }

  async run() {
    const st = await lstat(this.root);
    if (!st.isDirectory()) throw Object.assign(new Error('not a folder'), { code: 'ENOTDIR' });
    this.dev = st.dev;
    const volume = await volumeOf(this.root);
    if (!this.expect) this.used = volume?.used ?? 0;
    this.diskUsed = volume?.disk ?? 0;
    const root = this.add(this.root, -1, st.blocks * 512);

    const queue = [root];
    this.walker = this.workers > 0 && BULK_FS.has(volume?.type) && await this.check() ? 'bulk' : 'fs';
    // Bulk listings show /System/Volumes/Data as a mount point and don't enter it.
    this.aliases ??= this.walker === 'fs' ? await firmlinkAliases(this.root) : new Set();
    await (this.walker === 'bulk' ? this.walkBulk(queue) : this.walk(queue));
    this.done = true;
    this.finishedAt = Date.now();
  }

  abort() { this.aborted = true; this.halt?.(); }

  // The old walker: readdir + lstat, `concurrency` folders at once.
  walk(queue) {
    let head = 0;
    let active = 0;
    return new Promise((resolve) => {
      const pump = () => {
        while (active < this.concurrency && head < queue.length && !this.aborted) {
          const id = queue[head++];
          active++;
          this.visit(id, queue).finally(() => {
            active--;
            if (head > 65536) { queue.splice(0, head); head = 0; }
            pump();
          });
        }
        if (active === 0) resolve();
      };
      pump();
    });
  }

  // Folders go to the workers in batches, breadth-first; their listings are
  // folded in on this thread, which alone keeps the tree.
  walkBulk(queue) {
    const workers = spawn(this.workers, this.dev).map((w) => ({ w, ids: null }));
    const idle = [];
    let head = 0;
    let busy = 0;
    return new Promise((resolve, reject) => {
      let over = false;
      const end = (err) => {
        if (over) return;
        over = true;
        this.halt = null;
        for (const { w } of workers) w.terminate();
        if (err) reject(err); else resolve();
      };
      this.halt = () => end();
      const feed = (job) => {
        const left = queue.length - head;
        if (!left) { idle.push(job); return; }
        const n = Math.max(1, Math.min(BATCH, Math.floor(left / workers.length)));
        job.ids = queue.slice(head, head + n);
        head += n;
        if (head > 65536) { queue.splice(0, head); head = 0; }
        const paths = job.ids.map((id) => this.pathOf(id));
        this.current = paths[n - 1];
        busy++;
        job.w.postMessage(paths);
      };
      const next = () => {
        if (over) return;
        if (this.aborted) { end(); return; }
        while (idle.length && head < queue.length) feed(idle.pop());
        if (!busy && head === queue.length) end();
      };
      for (const job of workers) {
        job.w.on('message', (out) => {
          busy--;
          for (let i = 0; i < out.length; i++) {
            if (out[i]) { this.fold(job.ids[i], out[i], queue); continue; }
            // Its file system can't list in bulk: the old way, that folder.
            busy++;
            this.visit(job.ids[i], queue).then(() => { busy--; next(); }, end);
          }
          if (!over && !this.aborted) feed(job);
          next();
        });
        job.w.on('error', end);
        job.w.on('exit', () => end(new Error('a scan worker quit')));
      }
      idle.push(...workers);
      next();
    });
  }

  // A worker's listing of one folder (bulk.js), counted as visit() counts.
  fold(id, r, queue) {
    if (r.err || r.errs.length) {
      const dirPath = this.pathOf(id);
      if (r.err) { this.errs.set(id, r.err); this.fail(dirPath, { code: r.err }); }
      for (let i = 0; i < r.errs.length; i += 2) this.fail(path.join(dirPath, r.errs[i]), { code: r.errs[i + 1] });
    }
    let bytes = r.bytes;
    let files = r.files;
    for (let i = 0; i < r.hard.length; i += 2) {
      if (this.seen.has(r.hard[i])) continue;
      this.seen.add(r.hard[i]);
      bytes += r.hard[i + 1];
      files++;
    }
    for (let i = 0; i < r.subs.length; i += 2) queue.push(this.add(r.subs[i], id, r.subs[i + 1]));
    for (let i = 0; i < r.other.length; i += 2) this.pending[this.add(r.other[i], id, r.other[i + 1])] = 0; // counted, not entered
    const subs = r.subs.length / 2;

    this.ownSize[id] = bytes;
    this.ownCount[id] = files;
    this.files += files;
    this.addUp(id, bytes, files + subs + r.other.length / 2);
    this.pending[id] += subs;
    this.settle(id);
  }

  grow(capacity) {
    for (const [key, Type] of Object.entries(COLUMNS)) {
      const next = new Type(capacity);
      if (this[key]) next.set(this[key]);
      this[key] = next;
    }
    this.capacity = capacity;
  }

  add(name, parent, bytes) {
    if (this.length === this.capacity) this.grow(Math.ceil(this.capacity * 1.5));
    const id = this.length++;
    this.names.push(name);
    this.parent[id] = parent;
    this.child[id] = -1;
    this.pending[id] = 1;
    if (parent >= 0) {
      this.next[id] = this.child[parent];
      this.child[parent] = id;
    } else {
      this.next[id] = -1;
    }
    this.addUp(id, bytes, 0);
    return id;
  }

  addUp(id, bytes, count) {
    for (let d = id; d >= 0; d = this.parent[d]) { this.size[d] += bytes; this.count[d] += count; }
  }

  pathOf(id) {
    const parts = [];
    for (let d = id; d >= 0; d = this.parent[d]) parts.push(this.names[d]);
    return path.join(...parts.reverse());
  }

  fail(where, err) {
    this.errors++;
    if (this.errorList.length < MAX_ERRORS) this.errorList.push({ path: where, code: codeOf(err) });
  }

  async visit(id, queue) {
    const dirPath = this.pathOf(id);
    this.current = dirPath;
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch (err) {
      this.errs.set(id, codeOf(err));
      this.fail(dirPath, err);
      entries = [];
    }

    const subdirs = [];
    let bytes = 0;
    let files = 0;
    let folders = 0;
    for (let i = 0; i < entries.length && !this.aborted; i += CHUNK) {
      const slice = entries.slice(i, i + CHUNK);
      const stats = await Promise.all(slice.map((e) => statOf(path.join(dirPath, e.name))));
      for (let k = 0; k < slice.length; k++) {
        const st = stats[k];
        if (st instanceof Error) {
          if (st.code !== 'ENOENT') this.fail(path.join(dirPath, slice[k].name), st); // ENOENT: gone meanwhile
          continue;
        }
        if (st.isDirectory()) {
          if (this.aliases.size && this.aliases.has(path.join(dirPath, slice[k].name))) continue; // counted at its firmlink
          const child = this.add(slice[k].name, id, st.blocks * 512);
          folders++;
          if (st.dev === this.dev) subdirs.push(child);
          else this.pending[child] = 0; // a mount point: counted, not entered
          continue;
        }
        if (st.nlink > 1) {
          if (this.seen.has(st.key)) continue;
          this.seen.add(st.key);
        }
        bytes += st.blocks * 512;
        files++;
      }
    }

    this.ownSize[id] = bytes;
    this.ownCount[id] = files;
    this.files += files;
    this.addUp(id, bytes, files + folders);

    for (const child of subdirs) queue.push(child);
    this.pending[id] += subdirs.length;
    this.settle(id);
  }

  // One unit of a folder's work is over: when nothing is left, it is done,
  // and so one unit of its parent's.
  settle(id) {
    for (let d = id; d >= 0 && --this.pending[d] === 0; d = this.parent[d]);
  }

  // How far along: a subtree's bulk can't be known before it is walked, so
  // a percentage only against a past scan of the same root, or for a first
  // scan of a whole volume against the space it holds in use (never reached:
  // snapshots, purgeable and unreadable files count there too); always, how
  // many of the root's folders are done.
  snapshot() {
    const items = this.length ? this.count[0] : 0;
    const bytes = this.length ? this.size[0] : 0;
    let top = 0;
    let topDone = 0;
    for (let c = this.length ? this.child[0] : -1; c >= 0; c = this.next[c]) { top++; if (this.pending[c] === 0) topDone++; }
    return {
      bytes,
      items,
      files: this.files,
      dirs: this.length,
      errors: this.errors,
      progress: this.done ? 1 : this.expect ? Math.min(0.99, items / this.expect) : this.used ? Math.min(0.99, bytes / this.used) : null,
      top,
      topDone,
      elapsed: (this.finishedAt || Date.now()) - this.startedAt,
      current: this.current,
      done: this.done,
      aborted: this.aborted,
      diskUsed: this.diskUsed,
    };
  }

  // A folder for the page: its largest items, the tail folded into one.
  async view(id, limit = 150) {
    if (!(id >= 0 && id < this.length)) return null;
    const items = [];
    for (let c = this.child[id]; c >= 0; c = this.next[c]) {
      items.push({ id: c, kind: 'dir', name: this.names[c], size: this.size[c], count: this.count[c], done: this.pending[c] === 0, err: this.errs.get(c) });
    }
    const listed = await this.listing(id);
    items.push(...listed.files);
    let restCount = listed.restCount;
    let restSize = listed.restSize;
    items.sort((a, b) => b.size - a.size);
    if (items.length > limit) {
      for (const it of items.splice(limit)) { restCount += it.kind === 'dir' ? it.count + 1 : 1; restSize += it.size; }
    }
    if (restCount) items.push({ kind: 'rest', count: restCount, size: restSize });

    const trail = [];
    for (let d = id; d >= 0; d = this.parent[d]) trail.push({ id: d, name: d ? this.names[d] : path.basename(this.root) || this.root });
    return {
      id,
      path: this.pathOf(id),
      size: this.size[id],
      count: this.count[id],
      done: this.pending[id] === 0,
      err: this.errs.get(id),
      trail: trail.reverse(),
      items,
    };
  }

  // The folder's own files, largest first: listed again once the scan has
  // counted them (ownCount > 0), then cached. The rest is what's left of the
  // folder's own total. A hard link shows its size in every folder it is in,
  // though totals count it once.
  async listing(id, keep = 150) {
    const none = { files: [], restCount: 0, restSize: 0 };
    if (!this.ownCount[id]) return none;
    let cached = this.listings.get(id);
    if (cached) { this.listings.delete(id); this.listings.set(id, cached); return cached; }
    const dirPath = this.pathOf(id);
    const files = [];
    try {
      const entries = await readdir(dirPath, { withFileTypes: true });
      for (let i = 0; i < entries.length; i += CHUNK) {
        const slice = entries.slice(i, i + CHUNK).filter((e) => !e.isDirectory());
        const stats = await Promise.all(slice.map((e) => lstat(path.join(dirPath, e.name)).catch(() => null)));
        stats.forEach((st, k) => { if (st && !st.isDirectory()) files.push({ kind: 'file', name: slice[k].name, size: st.blocks * 512 }); });
      }
    } catch {
      return none;
    }
    files.sort((a, b) => b.size - a.size);
    const kept = files.slice(0, keep);
    let shown = 0;
    for (const f of kept) shown += f.size;
    cached = {
      files: kept,
      restCount: Math.max(0, this.ownCount[id] - kept.length),
      restSize: Math.max(0, this.ownSize[id] - shown),
    };
    this.listings.set(id, cached);
    if (this.listings.size > LISTINGS) this.listings.delete(this.listings.keys().next().value);
    return cached;
  }
}

// macOS shows its Data volume twice, on one device with the same inodes: at
// /System/Volumes/Data, and through the firmlinks of /usr/share/firmlinks at
// /Users, /Applications, /Library and the rest. A walk of / that enters both,
// as `du -x /` does, counts every file there twice. Returns the copies under
// the Data volume whose firmlink is inside the root too: those aren't entered.
export async function firmlinkAliases(root, { list = '/usr/share/firmlinks', data = '/System/Volumes/Data' } = {}) {
  let text;
  try { text = await readFile(list, 'utf8'); } catch { return new Set(); }
  const aliases = new Set();
  for (const line of text.split('\n')) {
    const [link, rel] = line.split('\t');
    if (!link || !rel) continue;
    const copy = path.join(data, rel);
    if (within(root, link) && within(root, copy)) aliases.add(copy);
  }
  return aliases;
}

function within(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

// lstat, and for a file with more than one link its 64-bit (dev, ino) as one
// key: inode numbers on the system volume pass 2^53, where Numbers merge them.
async function statOf(p) {
  try {
    const st = await lstat(p);
    if (st.nlink > 1 && !st.isDirectory()) {
      const big = await lstat(p, { bigint: true });
      st.key = (big.dev << 64n) | big.ino;
    }
    return st;
  } catch (err) {
    return err;
  }
}

// libuv has no name for macOS's EDEADLK, which a dataless placeholder returns.
function codeOf(err) {
  if (process.platform === 'darwin' && err.errno === -11) return 'EDEADLK';
  return err.code || 'ERROR';
}
