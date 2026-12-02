// Lists a folder with getattrlistbulk(2): one call returns the name, type,
// device, inode, link count and allocated size of many entries at once, so a
// file costs no call of its own (Apple's `du` reads folders so, through fts).
// Synchronous, through node:ffi: it runs on worker threads (bulk-worker.js),
// never on the main one.

import { dlopen, getInt32 } from 'node:ffi';
import { lstatSync } from 'node:fs';
import { constants } from 'node:os';
import path from 'node:path';

const BUFFER = 256 * 1024; // per worker, reused for every folder

const O_DIRECTORY = 0x100000;
const O_CLOEXEC = 0x1000000;
const ATTR_CMN_RETURNED_ATTRS = 0x80000000;
const ATTR_CMN_NAME = 0x1;
const ATTR_CMN_DEVID = 0x2;
const ATTR_CMN_OBJTYPE = 0x8;
const ATTR_CMN_FLAGS = 0x40000;
const ATTR_CMN_FILEID = 0x2000000;
const ATTR_CMN_ERROR = 0x20000000;
const ATTR_DIR_MOUNTSTATUS = 0x4;
const ATTR_DIR_ALLOCSIZE = 0x8;
const ATTR_FILE_LINKCOUNT = 0x1;
const ATTR_FILE_ALLOCSIZE = 0x4;
const FSOPT_PACK_INVAL_ATTRS = 0x8;
const DIR_MNTSTATUS_MNTPOINT = 0x1;
const VDIR = 2;
const SF_FIRMLINK = 0x800000;
const { EINTR, ENOENT, ENOTSUP } = constants.errno;

// A record, every attribute packed (FSOPT_PACK_INVAL_ATTRS); a folder carries
// the folder attributes, anything else the file ones, at the same offsets:
//  0 length u32 · 4 returned attributes 5 × u32 · 24 error u32
// 28 name: offset i32 from here, length u32 with the NUL · 36 device u32
// 40 type u32 · 44 flags u32 · 48 inode u64
// 56 folder: mount status u32 · file: link count u32 · 60 allocated bytes i64
const ERROR = 24, NAME = 28, DEV = 36, TYPE = 40, FLAGS = 44, INO = 48, MOUNT = 56, LINKS = 56, ALLOC = 60;

const NAMES = new Map();
for (const [name, n] of Object.entries(constants.errno)) if (!NAMES.has(n)) NAMES.set(n, name);
const errnoName = (n) => NAMES.get(n) ?? 'ERROR';

// → list(folder, dev): its files summed the way `du -skx` counts them, as
// { bytes, files, subs, other, hard, err, errs }:
//   subs   [name, bytes, …] folders to enter: on `dev`, not a mount point
//   other  [name, bytes, …] folders counted but not entered
//   hard   [key, bytes, …] files with more than one link, for the caller to
//          count once; key = 64-bit (dev, ino) as one BigInt
//   err    the folder's error code, '' if it was read
//   errs   [name, code, …] entries whose attributes couldn't be read
// null when its file system can't list in bulk (ENOTSUP).
export function makeLister(bufSize = BUFFER) {
  const { functions: f } = dlopen('/usr/lib/libSystem.B.dylib', {
    open: { arguments: ['string', 'int32', 'int32'], return: 'int32' },
    close: { arguments: ['int32'], return: 'int32' },
    getattrlistbulk: { arguments: ['int32', 'buffer', 'buffer', 'uint64', 'uint64'], return: 'int32' },
    __error: { arguments: [], return: 'pointer' },
  });
  const errno = f.__error(); // this thread's
  const attrs = Buffer.alloc(24);
  attrs.writeUInt16LE(5, 0); // bitmap count
  attrs.writeUInt32LE((ATTR_CMN_RETURNED_ATTRS | ATTR_CMN_NAME | ATTR_CMN_DEVID | ATTR_CMN_OBJTYPE | ATTR_CMN_FLAGS | ATTR_CMN_FILEID | ATTR_CMN_ERROR) >>> 0, 4);
  attrs.writeUInt32LE(ATTR_DIR_MOUNTSTATUS | ATTR_DIR_ALLOCSIZE, 12);
  attrs.writeUInt32LE(ATTR_FILE_LINKCOUNT | ATTR_FILE_ALLOCSIZE, 16);
  const buf = Buffer.alloc(bufSize);
  const size = BigInt(bufSize);
  const opts = BigInt(FSOPT_PACK_INVAL_ATTRS);

  return function list(dir, dev) {
    const out = { bytes: 0, files: 0, subs: [], other: [], hard: [], err: '', errs: [] };
    // A signal can cut a call short (seen on an app's container that holds
    // the open a few seconds): try again, as libuv does.
    let fd;
    do fd = f.open(dir, O_DIRECTORY | O_CLOEXEC, 0); while (fd < 0 && getInt32(errno) === EINTR);
    if (fd < 0) { out.err = errnoName(getInt32(errno)); return out; }
    let n;
    while ((n = f.getattrlistbulk(fd, attrs, buf, size, opts)) > 0 || (n < 0 && getInt32(errno) === EINTR)) {
      for (let i = 0, p = 0; i < n; i++, p += buf.readUInt32LE(p)) entry(out, buf, p, dir, dev);
    }
    const code = n < 0 ? getInt32(errno) : 0;
    f.close(fd);
    if (code === ENOTSUP) return null;
    if (code) out.err = errnoName(code);
    return out;
  };
}

function entry(out, b, p, dir, dev) {
  const error = b.readUInt32LE(p + ERROR);
  if (error) {
    if (error !== ENOENT) out.errs.push(nameAt(b, p), errnoName(error)); // ENOENT: gone meanwhile
    return;
  }
  // A firmlink (/Users at /) is listed as itself, not as the folder it leads to.
  if (b.readUInt32LE(p + FLAGS) & SF_FIRMLINK) return firmlink(out, nameAt(b, p), dir, dev);
  const bytes = b.readUInt32LE(p + ALLOC) + b.readUInt32LE(p + ALLOC + 4) * 2 ** 32;
  if (b.readUInt32LE(p + TYPE) === VDIR) {
    // A mount point is listed with the device of the folder it covers.
    const enter = !(b.readUInt32LE(p + MOUNT) & DIR_MNTSTATUS_MNTPOINT) && b.readUInt32LE(p + DEV) === dev;
    (enter ? out.subs : out.other).push(nameAt(b, p), bytes);
    return;
  }
  if (b.readUInt32LE(p + LINKS) > 1) {
    out.hard.push((BigInt(b.readUInt32LE(p + DEV)) << 64n) | b.readBigUInt64LE(p + INO), bytes);
    return;
  }
  out.bytes += bytes;
  out.files++;
}

function nameAt(b, p) {
  const start = p + NAME + b.readInt32LE(p + NAME);
  return b.toString('utf8', start, start + b.readUInt32LE(p + NAME + 4) - 1);
}

// lstat follows a firmlink to its target, as the old walker sees it.
function firmlink(out, name, dir, dev) {
  let st;
  try {
    st = lstatSync(path.join(dir, name), { bigint: true });
  } catch (err) {
    if (err.code !== 'ENOENT') out.errs.push(name, err.code ?? 'ERROR');
    return;
  }
  const bytes = Number(st.blocks) * 512;
  if (st.isDirectory()) (Number(st.dev) === dev ? out.subs : out.other).push(name, bytes);
  else if (st.nlink > 1n) out.hard.push((st.dev << 64n) | st.ino, bytes);
  else { out.bytes += bytes; out.files++; }
}

// Lists `dir` `calls` times; each listing must be whole and hold `entries`.
export function selfCheck(list, dir, calls, entries) {
  for (let i = 0; i < calls; i++) {
    const r = list(dir, 0);
    if (!r || r.err || r.errs.length || r.files + (r.subs.length + r.other.length + r.hard.length) / 2 !== entries) return false;
  }
  return true;
}
