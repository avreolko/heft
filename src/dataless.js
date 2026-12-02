// macOS keeps iCloud and File Provider items as "dataless" placeholders. Opening
// one asks the provider to download it, and a provider that isn't running (an
// iCloud folder inside a shut-down Simulator) never answers: the read hangs,
// and with it a libuv thread for good. `du` opts out of that download; so do we,
// for the whole process: such a folder then fails at once with EDEADLK and is
// counted as unreadable, as `du` counts it.
//
// The switch is setiopolicy_np(), reached through node:ffi (Node 26+, behind
// --experimental-ffi, which `npm start` passes). Returns whether it took.

const IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES = 3;
const IOPOL_SCOPE_PROCESS = 0;
const IOPOL_MATERIALIZE_DATALESS_FILES_OFF = 1;

export async function skipDataless() {
  if (process.platform !== 'darwin') return true;
  try {
    const { dlopen } = await import('node:ffi');
    const { functions } = dlopen('/usr/lib/libSystem.B.dylib', {
      setiopolicy_np: { arguments: ['int32', 'int32', 'int32'], return: 'int32' },
    });
    return functions.setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_PROCESS, IOPOL_MATERIALIZE_DATALESS_FILES_OFF) === 0;
  } catch {
    return false;
  }
}
