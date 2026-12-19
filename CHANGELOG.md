# Changelog

Each release is a `vX.Y.Z` tag on `main`. The same notes are published as a GitHub Release on that
tag.

## 1.0.4 — 2026-12-19

- **Talk:** messages between Claude Code sessions animate again. Claude Code now names a session
  after its folder alone (`shop-web`, or `shop-web [6c5c11]`), and Project Canvas had only
  recognised the older `shop-web-32` form, so those messages played nothing. Both forms work now.

## 1.0.3 — 2026-12-15

- **Group drag:** while you drag a group, it stays in place and a dotted outline shows where it
  will land. The group moves there when you release. Esc still cancels the drag.

## 1.0.2 — 2026-12-04

- **Resizable group frames:** drag an edge or corner of an expanded group's frame to resize it.
  The frame always encloses its tiles, so it never cuts one off.
- **Keyboard:** Alt+arrows on a group's title resize its frame.
- **Group menu:** a new **Fit to tiles** item shrinks the frame back to its tiles.
- A resized frame moves with its group, sets where the folder appears when the group is
  collapsed, and widens the area that accepts dropped tiles.

## 1.0.1 — 2026-12-03

- **Plugin page:** a cover image and three screenshots (groups, status, talk) for the plugin's
  listing.
- **README:** a looping demo GIF.

## 1.0.0 — 2026-12-02

First release.

- **Canvas:** one pixel-art avatar tile per project, on every host. Drag, nudge, zoom and
  area-select; the layout is saved.
- **Groups:** group tiles, drag them in and out, collapse a group to a folder, rename, ungroup or
  tidy up.
- **Avatars:** each project gets a stable avatar; double-click one to pick from 10 sprites and
  12 palettes, or any colour.
- **Status:** a dot shows whether a project's agent is working or needs you.
- **Message bubbles:** each agent's latest message, read from its terminal.
- **Talk:** when one agent messages another, a small avatar flies from sender to receiver.
- **List view:** the same projects and groups as a list, reorderable by drag or keyboard.
- **Toggle Orca project list** command (Mod+Shift+B) to hide or show Orca's left sidebar.
- Installable straight from the repository with `orca plugin install chiduk/orca-canvas`.
