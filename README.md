# heft

See what takes your Mac's disk space: a local web page that draws a folder as
a treemap, live, while it counts.

![heft showing a home folder as a treemap: three folders open in place, the pointer over one of them with its Zoom and Finder buttons](media/hero.png)

Each block is a folder or a file, its area proportional to the space it takes.
The blocks grow while the scan counts; click a folder to open it in place.

## Demo

![A scan of a home folder: the blocks appear and settle while the counter runs, three folders open in place, then the page switches between its three looks](media/demo.webp)

The scan, a folder opened in place, the buttons a block shows on hover, and the
three looks: Mosaic, Paper and Night. Recorded on a made-up home folder
(`scripts/demo-tree.js`), its reads slowed so the build can be seen.

| Paper | Night |
| --- | --- |
| ![The Paper look: warm light blocks, each top folder in its own hue](media/look-paper.png) | ![The Night look: dark blocks coloured by their share of the folder](media/look-night.png) |

## Requirements

- **macOS.** heft reveals items in Finder and handles iCloud placeholders the
  macOS way; the scan itself is plain Node and may work elsewhere, untested.
- **Node 26 or later**, for `node:ffi`. No dependencies to install, no build
  step.
- **`--experimental-ffi`**, which `npm start` passes for you. macOS keeps iCloud
  and File Provider items as "dataless" placeholders, and reading one asks its
  provider to download it. A provider that isn't running (iCloud inside a
  shut-down Simulator, say) never answers, and the read hangs for good. `du`
  turns that download off for itself; heft does the same through
  `setiopolicy_np`, a C function it reaches with `node:ffi`, still experimental
  in Node 26. Without the flag heft warns and runs, but such a folder can stall
  a scan.
- **`--no-turbo-fast-api-calls`**, which `npm start` passes too. The fast scan
  lists folders with `getattrlistbulk` through `node:ffi`, and Node 26.5's
  optimised FFI calls corrupt that call after a few thousand uses. A self-check
  at start-up catches it; without the flag heft warns and scans the slow way.

## Run

```sh
git clone https://github.com/avreolko/heft.git
cd heft
npm start            # → http://127.0.0.1:5757
PORT=8080 npm start  # another port
```

Open the address, check the folder (your home folder by default) and press
**Scan**.

- Click a folder to open it in place; click its header to close it. From the
  keyboard: `Tab` to a folder, `Enter` or `Space` to open or close it.
- **⤢ Zoom** makes a folder the whole map; the breadcrumbs or `Esc` go back.
- **↗ Finder** reveals the item in Finder.
- The **⚠ unreadable** badge lists the folders the scan couldn't read.
- Paper, Night and Mosaic, at the top right, switch the look.

```sh
npm test                          # node --test, on a small tree in the temp folder
npm run bench -- /path/to/folder  # time a scan: duration, peak memory, event-loop delay
HEFT_WORKERS=0 npm run bench -- /path/to/folder  # the same with the old walk
```

## How it works

- **The scan** counts like `du -skx`: allocated blocks, a hard link once,
  symlinks not followed, other volumes not entered. Worker threads,
  `min(16, 1.5 × cores)`, list folders a batch at a time, breadth-first, with
  `getattrlistbulk`: one call returns many entries' sizes, so a file costs no
  call of its own. Where that can't run (FAT, a failed self-check,
  `HEFT_WORKERS=0`), libuv's pool makes one `lstat` per entry. One difference
  from du: macOS shows its Data volume twice on one device, at
  `/System/Volumes/Data` and through firmlinks at `/Users`, `/Applications`
  and the rest, so `du -x /` counts it twice; heft counts it once, at the
  firmlinks. It keeps folders only, as typed-array columns (≈ 60 bytes and a
  name per folder); files are summed into their folder and forgotten. A home
  folder of 512 GB, 4.8 M files and 2.1 M folders took 68 s at a peak of
  624 MiB on an M2 Max; one `lstat` per entry, 100 s and 478 MiB.
- **The page** never holds the tree. The server pushes progress over
  Server-Sent Events five times a second; on each, the page asks for the
  folders on screen only (the one in view and those open), at most 150 items
  each. A folder's files are listed again when the page shows it, and the last
  64 such lists are cached.
- **The map** is a squarified treemap; items too small to see fold into one
  `⋯ N more` block. Blocks are keyed DOM nodes moved by CSS transitions.
  While the pointer is over the map, the blocks hold their places and only
  their numbers change, so nothing slides from under it; the map catches up
  when the pointer leaves or you open, zoom or switch the look.

## Limits

- The first scan of a folder can't know its total, so the bar sweeps and the
  root's folders count down; a rescan in the same server session shows a
  percentage against the last total. A first scan of a whole volume (`/`,
  `/Volumes/…`) measures against the space the volume holds in use, which also
  holds snapshots, purgeable and unreadable files, so it stops at 99 % until
  done.
- Sizes are allocated space, like `du`, in decimal units like Finder
  (1 GB = 10⁹ bytes). A hard link counts once in totals, in whichever folder the
  scan met it first, but shows its size in every folder's list.
- Folders macOS protects (Mail, Messages, …) are unreadable unless the terminal
  that runs heft has Full Disk Access.
- APFS clones (a copy made by Finder or `cp -c`) share their blocks, but each
  is counted in full, as `du` counts it. When that makes the total pass what
  the disk holds in use, the page says so next to the total.
- One scan at a time: a new one stops the previous.
- Placeholders of iCloud and other File Provider folders count as unreadable;
  their contents aren't on the disk anyway.

## Privacy and safety

- **Local only.** The server listens on 127.0.0.1; the page loads nothing from
  the internet and nothing leaves your Mac. The API answers only requests whose
  `Host` is its own and whose `Origin`, if any, is its own, and POSTs must be
  JSON, so another site can't drive it.
- **Read only.** heft reads the disk and never writes, deletes or moves
  anything.
- **Reveal** takes only a path inside the scanned folder (no `..`, no symlinked
  folder leading out) and runs `open -R <path>` with `execFile`: no shell ever
  sees the path.

## Releases

Versions follow [Semantic Versioning](https://semver.org); the changes are in
[CHANGELOG.md](CHANGELOG.md). To cut a release:

1. Move the changes under **Unreleased** in `CHANGELOG.md` to a new
   `## [x.y.z] - YYYY-MM-DD` section.
2. Set `"version"` in `package.json` to `x.y.z`.
3. `npm test`, then commit both as `chore: release vx.y.z`.
4. `git tag -a vx.y.z -m "heft x.y.z"` on that commit, then
   `git push --follow-tags`.

## Recording the media

The screenshots and the demo animation come from a made-up home folder, never
a real one:

```sh
node scripts/demo-tree.js   # ≈ 6 GB of files in /tmp/heft-demo
node scripts/record.js      # writes media/*.png and media/demo.webp
rm -rf /tmp/heft-demo
```

`record.js` needs Google Chrome and `img2webp` (`brew install webp`); neither is
a dependency of heft.

## License

[MIT](LICENSE)
