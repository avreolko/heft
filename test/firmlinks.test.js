// macOS shows the Data volume twice (/Users and /System/Volumes/Data/Users are
// one folder): a scan of / must count it once. A test can't make a firmlink,
// so a copy stands in for the second path; the scan must leave it out.
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Scan, firmlinkAliases } from '../src/scan.js';
import { duKiB } from './fixture.js';

let base;
let root;
let data;
let list;
before(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'heft-firmlinks-')));
  root = path.join(base, 'root');
  data = path.join(root, 'System', 'Volumes', 'Data');
  const file = (p, bytes) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, Buffer.alloc(bytes, 7)); };
  for (const top of [root, data]) {
    file(path.join(top, 'Users', 'someone', 'movie.mov'), 900_000);
    file(path.join(top, 'Applications', 'App.app', 'binary'), 300_000);
  }
  file(path.join(data, '.Spotlight-V100', 'index'), 200_000); // on the Data volume only
  file(path.join(root, 'bin', 'ls'), 50_000);                // on the system volume only
  list = path.join(base, 'firmlinks');
  writeFileSync(list, `${root}/Users\tUsers\n${root}/Applications\tApplications\n/elsewhere\tElsewhere\n`);
});
after(() => rmSync(base, { recursive: true, force: true }));

test('a firmlinked copy is an alias only when both of its paths are in the root', async () => {
  const at = (r) => firmlinkAliases(r, { list, data }).then((s) => [...s].sort());
  assert.deepEqual(await at(root), [path.join(data, 'Applications'), path.join(data, 'Users')]);
  assert.deepEqual(await at(data), []);                       // the Data volume alone: all of it
  assert.deepEqual(await at(path.join(root, 'Users')), []);   // a home folder: nothing to skip
  assert.deepEqual(await firmlinkAliases(root, { list: path.join(base, 'none'), data }).then((s) => [...s]), []);
});

test('a scan of the root counts the Data volume once', async () => {
  const scan = new Scan(root, { workers: 0, aliases: await firmlinkAliases(root, { list, data }) });
  await scan.run();
  const twice = duKiB(root);
  const copies = duKiB(path.join(data, 'Users')) + duKiB(path.join(data, 'Applications'));
  const kib = scan.snapshot().bytes / 1024;
  assert.ok(Math.abs(kib - (twice - copies)) <= (twice - copies) * 0.01, `heft ${kib} KiB, du without the copies ${twice - copies} KiB`);
  const system = (await scan.view(0)).items.find((it) => it.name === 'System');
  const names = (id) => scan.view(id).then((v) => v.items.map((it) => it.name));
  const volumes = (await scan.view(system.id)).items.find((it) => it.name === 'Volumes');
  const dataDir = (await scan.view(volumes.id)).items.find((it) => it.name === 'Data');
  assert.deepEqual(await names(dataDir.id), ['.Spotlight-V100']);
});

test('the snapshot carries what the disk holds, for the page to compare', async () => {
  const scan = new Scan(root, { workers: 0, aliases: new Set() });
  await scan.run();
  assert.ok(scan.snapshot().diskUsed > 0);
});

// The bulk walker needs no aliases: its listing marks /System/Volumes/Data as
// a mount point, so a scan of / reaches the Data volume through the firmlinks only.
test('a bulk listing enters the firmlinks of / but not /System/Volumes/Data', { skip: process.platform !== 'darwin' }, async () => {
  const { makeLister } = await import('../src/bulk.js');
  const list = makeLister();
  const dev = lstatSync('/').dev;
  const subs = (dir) => list(dir, dev).subs.filter((_, i) => i % 2 === 0);
  assert.ok(subs('/').includes('Users'));
  assert.ok(!subs('/System/Volumes').includes('Data'));
});
