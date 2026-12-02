# Changelog

All notable changes to heft are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- While the pointer is over the map, the blocks hold their places during a
  scan and only their numbers change; the map catches up when the pointer
  leaves or after a click, a zoom, a look switch or a resize.
- A folder has no expand toggle before its name: its header opens and closes
  it, and from the keyboard `Tab` reaches it and `Enter` or `Space` toggles it.
- A hovered block shows an outline in its colour as well as its shadow.

### Fixed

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

[Unreleased]: https://github.com/avreolko/heft/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/avreolko/heft/releases/tag/v0.1.0
