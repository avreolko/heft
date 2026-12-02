// The bulk walker's workers: how many, and whether they can be trusted.

import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

const WORKER = new URL('./bulk-worker.js', import.meta.url);

// min(16, 1.5 × cores): past 16 the threads only contend in APFS. HEFT_WORKERS
// sets it for measuring; 0 walks the old way, readdir + lstat on libuv's pool.
export function workerCount(env = process.env.HEFT_WORKERS) {
  const n = Number(env);
  if (env && Number.isInteger(n) && n >= 0) return n;
  return Math.min(16, Math.ceil(1.5 * availableParallelism()));
}

export function spawn(count, dev) {
  return Array.from({ length: count }, () => new Worker(WORKER, { workerData: { dev } }));
}

// node:ffi in Node 26.5 corrupts getattrlistbulk once TurboFan optimises the
// call (EBADF after ≈ 2,400 calls) unless node runs with
// --no-turbo-fast-api-calls, as `npm start` does. So a worker first lists a
// small folder 5,000 times, and every listing must be whole; if one isn't, or
// node:ffi isn't there (no --experimental-ffi), scans walk the old way.
// entries: what each listing must hold; by default what readdir finds.
export function selfCheck({ dir = '/usr', calls = 5000, entries } = {}) {
  return new Promise((resolve) => {
    const w = new Worker(WORKER, { workerData: { check: { dir, calls, entries } } });
    w.once('message', (ok) => resolve(ok === true));
    w.once('error', () => resolve(false));
    w.once('exit', () => resolve(false));
  });
}

let checked;
export const bulkWorks = () => (checked ??= selfCheck());
