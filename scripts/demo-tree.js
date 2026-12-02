// Builds a made-up home folder to scan for screenshots and the demo video, so
// that no real folder's names ever reach a published image.
// Usage: node scripts/demo-tree.js [folder]   (default: /tmp/heft-demo)
//
// Sizes are what the scan counts, allocated blocks, so the files are really
// written: ≈ 6 GB in ≈ 85,000 files; remove the folder when done. The same
// tree every time (a seeded random). A folder made by an earlier run is
// replaced; any other existing folder is left alone.

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? '/tmp/heft-demo');
const MARK = '.heft-demo';
if (existsSync(root)) {
  if (!existsSync(path.join(root, MARK))) {
    console.error(`${root} exists and wasn't made by this script: pick another folder`);
    process.exit(1);
  }
  rmSync(root, { recursive: true, force: true });
}

let seed = 42;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const between = (lo, hi) => Math.round(lo + (hi - lo) * rnd() ** 2); // skewed small, like real files
const pick = (list) => list[Math.floor(rnd() * list.length)];

const block = Buffer.alloc(8 << 20, 0x5a);
let files = 0;
let bytes = 0;
function file(rel, size) {
  const p = path.join(root, rel);
  size = Math.round(size);
  mkdirSync(path.dirname(p), { recursive: true });
  if (size <= block.length) writeFileSync(p, block.subarray(0, size));
  else {
    const chunks = [];
    for (let left = size; left > 0; left -= block.length) chunks.push(block.subarray(0, Math.min(left, block.length)));
    writeFileSync(p, Buffer.concat(chunks));
  }
  files++;
  bytes += size;
}
const MB = 1e6;
const KB = 1e3;

mkdirSync(root, { recursive: true });
writeFileSync(path.join(root, MARK), '');

// Movies: a few large files.
file('Movies/Lake trip 2025.mov', 620 * MB);
file('Movies/Birthday party.mov', 310 * MB);
file('Movies/Exports/Lake trip - cut.mp4', 180 * MB);
file('Movies/Exports/Teaser.mp4', 42 * MB);
file('Movies/Screen recordings/Demo walkthrough.mov', 95 * MB);

// Pictures: a photo library sharded like the real ones.
for (let i = 0; i < 700; i++) {
  const shard = '0123456789ABCDEF'[i % 16];
  file(`Pictures/Photos Library.photoslibrary/originals/${shard}/IMG_${4100 + i}.heic`, between(300 * KB, 2.4 * MB));
}
for (let i = 0; i < 700; i++) file(`Pictures/Photos Library.photoslibrary/resources/derivatives/${i % 16}/IMG_${4100 + i}_thumb.jpg`, between(20 * KB, 90 * KB));
file('Pictures/Photos Library.photoslibrary/database/Photos.sqlite', 64 * MB);
for (let i = 0; i < 40; i++) file(`Pictures/Wallpapers/wall-${i + 1}.jpg`, between(800 * KB, 4 * MB));
for (let i = 0; i < 25; i++) file(`Pictures/Scans/scan-${String(i + 1).padStart(3, '0')}.png`, between(1 * MB, 6 * MB));

// Music: albums of tracks.
const albums = ['Northern Lights', 'Paper Planes', 'Low Tide', 'City at Night', 'Field Notes', 'Long Weekend'];
for (const album of albums) {
  for (let t = 1; t <= 11; t++) file(`Music/Library/Various Artists/${album}/${String(t).padStart(2, '0')} Track ${t}.m4a`, between(4 * MB, 11 * MB));
}
for (let i = 0; i < 6; i++) file(`Music/Podcasts/Episode ${120 + i}.mp3`, between(25 * MB, 60 * MB));

// Developer: projects with dependency folders, many small files.
const projects = ['weather-app', 'blog', 'pixel-editor', 'todo-api', 'notes-sync', 'landing-page'];
const pkgs = ['react', 'lodash', 'typescript', 'webpack', 'eslint', 'babel-core', 'rxjs', 'date-fns', 'chalk', 'express', 'zod', 'vite', 'esbuild', 'jest', 'prettier', 'postcss'];
for (const project of projects) {
  for (let i = 0; i < 60; i++) file(`Developer/${project}/src/${pick(['components', 'lib', 'routes', 'utils'])}/module-${i}.ts`, between(1 * KB, 14 * KB));
  file(`Developer/${project}/package.json`, 1.2 * KB);
  file(`Developer/${project}/README.md`, 3 * KB);
  for (const pkg of pkgs) {
    const n = between(150, 1400);
    for (let i = 0; i < n; i++) file(`Developer/${project}/node_modules/${pkg}/${pick(['dist', 'lib', 'esm', 'cjs'])}/${pick(['index', 'util', 'core', 'chunk'])}-${i}.js`, between(300, 24 * KB));
  }
  for (let i = 0; i < 30; i++) file(`Developer/${project}/.git/objects/pack/pack-${i}.pack`, between(100 * KB, 9 * MB));
}
file('Developer/vm-images/ubuntu-24.04.qcow2', 480 * MB);

// Documents: work and paperwork.
for (let i = 0; i < 120; i++) file(`Documents/Work/${pick(['Reports', 'Slides', 'Contracts', 'Notes'])}/doc-${i + 1}.${pick(['pdf', 'docx', 'key', 'xlsx', 'md'])}`, between(30 * KB, 6 * MB));
for (let i = 0; i < 60; i++) file(`Documents/Home/${pick(['Taxes', 'Insurance', 'Manuals', 'Recipes'])}/file-${i + 1}.pdf`, between(80 * KB, 6 * MB));
file('Documents/Books/Field Guide to Birds.epub', 38 * MB);
file('Documents/Books/Cooking Basics.pdf', 64 * MB);

// Downloads: installers and archives.
file('Downloads/Editor-3.2.dmg', 210 * MB);
file('Downloads/Photos backup 2024.zip', 160 * MB);
file('Downloads/Fonts.zip', 24 * MB);
for (let i = 0; i < 40; i++) file(`Downloads/attachment-${i + 1}.${pick(['pdf', 'jpg', 'png', 'zip', 'csv'])}`, between(20 * KB, 8 * MB));

// Library: caches and app data, the long tail.
const apps = ['com.example.browser', 'com.example.mail', 'com.example.music', 'com.example.chat', 'com.example.maps'];
for (const app of apps) {
  const n = between(1500, 9000);
  for (let i = 0; i < n; i++) file(`Library/Caches/${app}/Cache_Data/${(i % 64).toString(16).padStart(2, '0')}/f_${i}`, between(200, 60 * KB));
}
for (const app of apps) file(`Library/Application Support/${app}/store.db`, between(4 * MB, 120 * MB));
for (let i = 0; i < 400; i++) file(`Library/Logs/DiagnosticReports/report-${i}.log`, between(2 * KB, 120 * KB));
file('Library/Mail/V10/Mailboxes/Inbox.mbox/messages.db', 140 * MB);

// Desktop: a little of everything.
file('Desktop/Screenshot 1.png', 2.1 * MB);
file('Desktop/Screenshot 2.png', 1.7 * MB);
file('Desktop/todo.txt', 2 * KB);

console.log(`${root}: ${files.toLocaleString('en-US')} files, ${(bytes / 1e9).toFixed(2)} GB`);
