import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Scan } from '../src/scan.js';
import { duKiB, makeFixture } from './fixture.js';

// Each walker must count the same: bulk listings on workers (the default),
// and readdir + lstat (workers: 0), its fallback.
for (const walker of ['bulk', 'fs']) describe(`the ${walker} walker`, () => {
  let fx;
  let scan;
  before(async () => {
    fx = makeFixture();
    scan = new Scan(fx.root, walker === 'fs' ? { workers: 0 } : {});
    await scan.run();
  });
  after(() => fx.cleanup());

  test('runs', () => assert.equal(scan.walker, walker));

  const idOf = (rel) => {
    let id = 0;
    for (const part of rel.split('/')) {
      let c = scan.child[id];
      while (c >= 0 && scan.names[c] !== part) c = scan.next[c];
      assert.ok(c >= 0, `no folder ${rel}`);
      id = c;
    }
    return id;
  };
  const near = (actual, expected, what) => {
    assert.ok(Math.abs(actual - expected) <= expected * 0.01, `${what}: heft ${actual} KiB, du ${expected} KiB`);
  };

  test('the total matches du -skx within 1%', () => {
    const s = scan.snapshot();
    assert.equal(s.done, true);
    assert.equal(s.progress, 1);
    near(s.bytes / 1024, duKiB(fx.root), 'root');
  });

  // Not `links` or `other`: the hard link they share counts in whichever is met
  // first, and `du` on one of them alone always meets it there.
  test('each folder matches du -skx within 1%', () => {
    for (const rel of ['media', 'media/photos', 'code', 'many', 'empty']) {
      near(scan.size[idOf(rel)] / 1024, duKiB(path.join(fx.root, rel)), rel);
    }
  });

  test('a hard link counts once', () => {
    const links = scan.size[idOf('links')];
    const other = scan.size[idOf('other')];
    // one.bin's ≈ 400 KB land in one folder only
    assert.ok(links + other < 700_000, `${links} + ${other}`);
    assert.ok(links + other >= 400_000);
  });

  test('symlinks are not followed', () => {
    assert.ok(scan.size[0] < 3_000_000, 'the 3 MB file outside got counted');
    assert.equal(scan.child[idOf('links')], -1, 'a symlinked folder was entered');
  });

  test('an unreadable folder is an error, not the end', async () => {
    if (process.getuid?.() === 0) return; // root reads everything
    const locked = idOf('locked');
    assert.equal(scan.errs.get(locked), 'EACCES');
    assert.equal(scan.errors, 1);
    assert.equal(scan.errorList[0].path, path.join(fx.root, 'locked'));
    const v = await scan.view(0);
    assert.equal(v.items.find((it) => it.name === 'locked').err, 'EACCES');
  });

  test('a view lists folders and files by size, the tail folded', async () => {
    const v = await scan.view(idOf('many'), 10);
    assert.equal(v.items.length, 11);
    const sizes = v.items.slice(0, 10).map((it) => it.size);
    assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a));
    const rest = v.items.at(-1);
    assert.equal(rest.kind, 'rest');
    assert.equal(rest.count, 30);
    const sum = v.items.reduce((s, it) => s + it.size, 0);
    assert.equal(sum, scan.ownSize[idOf('many')], 'the items add up to the files the scan counted');
  });

  test('the root view carries its trail and done flags', async () => {
    const v = await scan.view(idOf('media/photos'));
    assert.deepEqual(v.trail.map((t) => t.name), ['root', 'media', 'photos']);
    assert.equal(v.done, true);
    assert.deepEqual(v.items.map((it) => it.name), ['a.jpg', 'b.jpg']);
  });
});
