// The bulk walker's guards: the self-check and the fallback it leads to, the
// worker count, mount points, hard links past 2^53, and a first scan's
// progress against the volume.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { after, before, test } from 'node:test';
import { makeLister } from '../src/bulk.js';
import { selfCheck, workerCount } from '../src/pool.js';
import { Scan } from '../src/scan.js';
import { volumeOf } from '../src/volume.js';
import { duKiB, makeFixture } from './fixture.js';

let fx;
before(() => { fx = makeFixture(); });
after(() => fx.cleanup());

const near = (actual, expected, what) => {
  assert.ok(Math.abs(actual - expected) <= expected * 0.01, `${what}: heft ${actual} KiB, du ${expected} KiB`);
};
const names = (pairs) => pairs.filter((_, i) => i % 2 === 0);

test('the self-check passes as npm test runs node', async () => {
  assert.equal(await selfCheck(), true);
});

test('a failed self-check falls back to the old walker, which counts as du does', async () => {
  // A listing no folder holds: every listing fails the check.
  const scan = new Scan(fx.root, { check: () => selfCheck({ entries: -1 }) });
  await scan.run();
  assert.equal(scan.walker, 'fs');
  near(scan.snapshot().bytes / 1024, duKiB(fx.root), 'root');
});

// Node 26.5's fast FFI calls corrupt getattrlistbulk. If this fails, a newer
// Node may have fixed them: then --no-turbo-fast-api-calls can go.
test('without --no-turbo-fast-api-calls the self-check fails and the old walker counts', () => {
  const script = `
    import { Scan } from ${JSON.stringify(new URL('../src/scan.js', import.meta.url).href)};
    const scan = new Scan(${JSON.stringify(fx.root)});
    await scan.run();
    console.log(JSON.stringify({ walker: scan.walker, bytes: scan.size[0] }));`;
  const out = spawnSync(process.execPath, ['--experimental-ffi', '--no-warnings', '--input-type=module', '-e', script], { encoding: 'utf8' });
  const { walker, bytes } = JSON.parse(out.stdout);
  assert.equal(walker, 'fs');
  near(bytes / 1024, duKiB(fx.root), 'root');
});

test('workers: min(16, 1.5 × cores), or HEFT_WORKERS for measuring', () => {
  const auto = Math.min(16, Math.ceil(1.5 * availableParallelism()));
  assert.equal(workerCount(''), auto);
  assert.equal(workerCount('0'), 0);
  assert.equal(workerCount('4'), 4);
  for (const bad of ['x', '-1', '2.5']) assert.equal(workerCount(bad), auto, bad);
});

test('a mount point is counted, not entered, though it shares the device', () => {
  const dev = lstatSync('/').dev;
  const r = makeLister()('/System/Volumes', dev);
  assert.equal(lstatSync('/System/Volumes/Data').dev, dev, 'the premise: / and the Data volume share a device');
  assert.ok(names(r.other).includes('Data'));
  assert.ok(!names(r.subs).includes('Data'));
});

// Inode numbers on the sealed system volume pass 2^53: as Numbers, distinct
// hard-linked files merged and /usr/share came out 8.8 % under du.
test('/usr/share matches du -skx within 1%, either walker', async () => {
  const du = duKiB('/usr/share');
  for (const workers of [undefined, 0]) {
    const scan = new Scan('/usr/share', { workers });
    await scan.run();
    near(scan.size[0] / 1024, du, `/usr/share, ${scan.walker}`);
  }
});

test('a first scan of a whole volume measures against its used space, below 100% until done', async () => {
  const root = await volumeOf('/');
  const data = await volumeOf('/System/Volumes/Data');
  assert.equal(root.type, 'apfs');
  assert.ok(data.used > 0);
  assert.ok(root.used > data.used, '/ counts the Data volume it walks through the firmlinks');
  assert.equal((await volumeOf(fx.root)).used, 0, 'a folder inside a volume');

  const scan = new Scan('/dev');
  await scan.run();
  assert.ok(scan.used > 0);
  scan.done = false;
  scan.used = scan.size[0] * 2;
  assert.equal(scan.snapshot().progress, 0.5);
  scan.used = scan.size[0] / 2; // more on disk than the volume says: clones
  assert.equal(scan.snapshot().progress, 0.99);
  scan.done = true;
  assert.equal(scan.snapshot().progress, 1);

  const inside = new Scan(fx.root);
  await inside.run();
  inside.done = false;
  assert.equal(inside.snapshot().progress, null, 'a folder: no percentage');
  const again = new Scan('/dev', { expect: 10 });
  await again.run();
  assert.equal(again.used, 0, 'a rescan measures against the last total');
});
