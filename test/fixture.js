// A small tree in the temp folder with the cases `du` and heft must agree on.
import { spawnSync } from 'node:child_process';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const METACHAR_DIR = 'a; touch PWNED $(touch PWNED2) `touch PWNED3` | & > out \' "';

export function makeFixture() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'heft-test-')));
  const root = path.join(base, 'root');
  const outside = path.join(base, 'outside');
  const file = (p, bytes) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, Buffer.alloc(bytes, 7)); };

  file(path.join(outside, 'huge.bin'), 3_000_000);
  file(path.join(root, 'media', 'movie.mov'), 900_000);
  file(path.join(root, 'media', 'photos', 'a.jpg'), 120_000);
  file(path.join(root, 'media', 'photos', 'b.jpg'), 80_000);
  file(path.join(root, 'code', 'deep', 'er', 'still', 'x.js'), 50_000);
  for (let i = 0; i < 40; i++) file(path.join(root, 'many', `f${i}.txt`), 100 + i * 1000);
  mkdirSync(path.join(root, 'empty'));
  file(path.join(root, 'README.md'), 3_000);

  // a hard link: two names, one file, counted once
  file(path.join(root, 'links', 'one.bin'), 400_000);
  mkdirSync(path.join(root, 'other'));
  linkSync(path.join(root, 'links', 'one.bin'), path.join(root, 'other', 'two.bin'));

  // symlinks, not followed: to a big file and to a folder outside
  symlinkSync(path.join(outside, 'huge.bin'), path.join(root, 'links', 'to-huge'));
  symlinkSync(outside, path.join(root, 'links', 'to-outside'));

  // a folder whose name a shell would act on
  file(path.join(root, METACHAR_DIR, 'inside.txt'), 10_000);

  // an unreadable folder
  file(path.join(root, 'locked', 'secret.bin'), 200_000);
  chmodSync(path.join(root, 'locked'), 0o000);

  return {
    base,
    root,
    outside,
    cleanup() {
      chmodSync(path.join(root, 'locked'), 0o755);
      rmSync(base, { recursive: true, force: true });
    },
  };
}

// `du -skx`, in KiB; it exits 1 over the unreadable folder but still prints.
export function duKiB(p) {
  const out = spawnSync('du', ['-skx', p], { encoding: 'utf8' }).stdout;
  return Number(out.split('\t')[0]);
}
