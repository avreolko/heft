# Changelog

All notable changes to heft are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-02

### Changed

- Scans are faster and take less CPU: worker threads list each folder with
  `getattrlistbulk`, which returns every entry's size in one call where the old
  walk made one `lstat` per entry. Their number is `min(16, 1.5 × cores)`;
  `HEFT_WORKERS` sets it, and `0` brings back the old walk. `npm start` now
  also passes `--no-turbo-fast-api-calls`: without it Node 26.5 corrupts the
  call, and a self-check at start-up sends heft back to the old walk.
- A first scan of a whole volume (`/`, `/System/Volumes/Data`, `/Volumes/…`)
  shows a percentage against the space the volume holds in use, at most 99 %
  until it is done. A folder inside a volume still counts down its top folders.
- While the pointer is over the map, the blocks hold their places during a
  scan and only their numbers change; the map catches up when the pointer
  leaves or after a click, a zoom, a look switch or a resize.
- A folder has no expand toggle before its name: its header opens and closes
  it, and from the keyboard `Tab` reaches it and `Enter` or `Space` toggles it.
- A hovered block shows an outline in its colour as well as its shadow.

### Fixed

- Different hard-linked files on the system volume counted as one: their inode
  numbers pass 2⁵³ and merged as JavaScript numbers, so `/usr/share` came out
  8.8 % under `du`. They are now told apart by their 64-bit device and inode.
- The header of an open folder no longer slides from under a resting pointer
  while a scan runs, so the cursor stops flipping between the arrow and the
  hand.
- The shadows of the blocks along the map's edges are no longer cut off.
- The map no longer lays itself out again when the pointer comes onto it: the
  footer's height changed with its text and resized the map, so the block
  under the pointer jumped and its header flickered. Blocks still moving when
  the pointer arrives stop where they are.
- A scan of `/` counted the Data volume twice, once through the firmlinks
  (`/Users`, `/Applications`, …) and once at `/System/Volumes/Data`. The page
  now also says when clones make a total pass what the disk holds.
- The header of an open folder inside another open folder flickered under
  the pointer: hovered, it dropped below its parent, which took the hover
  and showed its own Zoom and Finder buttons, then gave it back, and so on.
  A hovered open folder now keeps its layer.
- A long name in an open folder's header ran under its size; it now ends in
  an ellipsis before it.
- "1 item", "1 file", "1 folder" for one.

## [0.1.0] - 2026-12-02

The first release.

### Added

- A local web page on 127.0.0.1 that scans a folder and draws it as a live
  treemap: blocks grow while the scan counts.
- The scan counts like `du -skx` (allocated blocks, a hard link once, symlinks
  not followed, other volumes not entered) and keeps folders only, in
  typed-array columns.
- Progress over Server-Sent Events: size, files and folders counted, the root's
  folders done, the folder being read, unreadable folders.
- Folders open in place, zoom with breadcrumbs and `Esc`, reveal in Finder.
- Three looks: Mosaic (the default), Paper and Night.
- iCloud and File Provider placeholders aren't downloaded (`setiopolicy_np`
  through `node:ffi`), so they can't stall a scan.
- The API answers only its own page: `Host` and `Origin` checked, JSON POSTs.
- `scripts/demo-tree.js` and `scripts/record.js`: a made-up home folder and the
  README's screenshots and animation recorded on it.

[Unreleased]: https://github.com/avreolko/heft/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/avreolko/heft/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/avreolko/heft/releases/tag/v0.1.0
