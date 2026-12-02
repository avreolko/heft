# heft

A local web tool that shows what takes your disk's space: a folder as a treemap
of blocks, each block's area proportional to the space it takes. The blocks grow
live while the scan counts; click a folder to open it in place.

## Run

```sh
npm start          # → http://127.0.0.1:5757   (PORT=… npm start for another port)
npm test           # node --test, on a fixture tree in the temp folder
npm run bench -- ~/some/folder   # time a scan: duration, peak RSS, event-loop delay
```

Node 26+, macOS. No dependencies, no build step.

## What it does

- Scans the folder you type (the home folder by default), counting like
  `du -skx`: allocated blocks, a hard link once, symlinks not followed, other
  volumes not entered.
- Draws a squarified treemap; tiny items fold into one `⋯ N more` block.
- Click a folder to open it in place; `⤢ Zoom` makes it the whole map
  (breadcrumbs or `Esc` go back); `↗ Finder` reveals it in Finder.
- Shows the progress above the map: size, files and folders counted, how many of
  the root's folders are done, the folder being read, unreadable folders (click
  the `⚠` badge for the list).
- Three looks, switched at the top right: Paper, Night, Mosaic.

## How it holds up

- **Server memory.** The scan keeps folders only, as typed-array columns (≈ 60
  bytes and a name per folder); files are summed into their folder and
  forgotten. When the page shows a folder, its files are listed again, that
  folder alone, and the last 64 such lists are cached. A home folder of 543 GB,
  4.9 M files and 2.1 M folders: 2 min 11 s, peak RSS 425 MiB.
- **Page updates.** The server pushes progress over Server-Sent Events 5 times a
  second; on each, the page asks for the folders on screen only (the one in view
  and those open), at most 150 items each. The page never holds the tree.
  Blocks are keyed DOM nodes moved by CSS transitions.
- **iCloud placeholders.** Reading a "dataless" iCloud / File Provider folder
  asks its provider to download it; a provider that isn't running (iCloud inside
  a shut-down Simulator) never answers and the read hangs. heft turns that off
  for its process (`setiopolicy_np` through `node:ffi`, hence
  `--experimental-ffi` in `npm start`), as `du` does: such folders fail with
  `EDEADLK` and count as unreadable.

## Safety

- Listens on 127.0.0.1 only. The API answers only requests whose `Host` is its
  own and whose `Origin`, if any, is its own; POSTs must be JSON. Another site
  can't drive it.
- Reads the disk, never writes, deletes or moves.
- Reveal takes only a path inside the scanned folder (no `..`, no symlinked
  folder leading out) and runs `open -R <path>` with `execFile`: no shell sees
  the path.

## Limits

- The first scan of a folder can't know its total, so the bar sweeps and the
  root's folders count down; a rescan in the same server session shows a
  percentage against the last total.
- Sizes are allocated space, like `du`, and in decimal units like Finder
  (1 GB = 10⁹ bytes). A hard link counts once in totals, in whichever folder the
  scan met it first, but shows its size in every folder's list.
- Folders the system protects (Mail, Messages, …) are unreadable unless the
  terminal that runs heft has Full Disk Access.
- One scan at a time; a new one stops the previous.
