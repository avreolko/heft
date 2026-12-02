// What a scan needs to know of the volume its root is on, through
// getattrlist(2) and node:ffi: null without node:ffi.
//
// - type: its file system ('apfs', 'hfs', 'msdos', …), since not every one
//   reports sizes right in a bulk listing (msdos gives 0 for every file).
// - used: the space it holds in use, as the denominator of a first scan's
//   progress; only when the root is the volume's mount point, since a folder
//   inside holds an unknown part of it, else 0. A scan of / also walks the
//   Data volume, through the firmlinks, so its space counts too.
// - disk: the space in use on the volume the root is on, inside or not (and
//   the Data volume's for /), a ceiling no scan of it can pass.
//
// Not statfs(): on APFS its blocks and free blocks are the container's, shared
// by all its volumes. ATTR_VOL_SPACEUSED is the volume's own, what `df` shows
// as Used.

const ATTR_VOL_INFO = 0x80000000;
const ATTR_VOL_MOUNTPOINT = 0x1000;
const ATTR_VOL_SPACEUSED = 0x800000;
const ATTR_VOL_FSTYPENAME = 0x100000;
const DATA = '/System/Volumes/Data';

let getattrlist;

export async function volumeOf(root) {
  if (process.platform !== 'darwin') return null;
  try {
    if (!getattrlist) {
      const { dlopen } = await import('node:ffi');
      ({ getattrlist } = dlopen('/usr/lib/libSystem.B.dylib', {
        getattrlist: { arguments: ['string', 'buffer', 'buffer', 'uint64', 'uint64'], return: 'int32' },
      }).functions);
    }
    const space = (p) => {
      try { return attr(attr(p, ATTR_VOL_MOUNTPOINT), ATTR_VOL_SPACEUSED); } catch { return 0; }
    };
    let mount = '';
    try { mount = attr(root, ATTR_VOL_MOUNTPOINT); } catch {}
    const disk = space(root) + (root === '/' ? space(DATA) : 0);
    return {
      type: attr(root, ATTR_VOL_FSTYPENAME),
      used: mount === root ? disk : 0,
      disk,
    };
  } catch {
    return null;
  }
}

// One attribute a call: the kernel doesn't pack volume attributes in bit order.
// The answer: length u32, then a string as its offset i32 from there and its
// length u32 with the NUL, or a number as i64.
function attr(p, which) {
  const attrs = Buffer.alloc(24);
  attrs.writeUInt16LE(5, 0);
  attrs.writeUInt32LE((ATTR_VOL_INFO | which) >>> 0, 8);
  const buf = Buffer.alloc(4 + 8 + 1024);
  if (getattrlist(p, attrs, buf, BigInt(buf.length), 0n) !== 0) throw new Error(`getattrlist ${p}`);
  if (which === ATTR_VOL_SPACEUSED) return Number(buf.readBigInt64LE(4));
  const start = 4 + buf.readInt32LE(4);
  return buf.toString('utf8', start, start + buf.readUInt32LE(8) - 1);
}
