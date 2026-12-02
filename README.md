# Project Canvas

An Orca plugin that shows your projects as pixel-art avatars on a canvas you arrange and group,
with each agent's status and latest message.

It is a right-sidebar panel. Plugins cannot replace Orca's left project list, so the panel has a
button (and the command **Project Canvas: Toggle Orca project list**, shortcut **Mod+Shift+B** —
⌘⇧B on macOS, Ctrl+Shift+B elsewhere) that toggles it.

Requires Orca 1.4.260 or newer (`project.list`, `workspace.list` status and `agents.list` by
workspace arrived in host API 1.7–1.10).

## Layout

| Path | What |
| --- | --- |
| `orca-plugin.json` | Manifest: `trusted-worker`, one HTML panel, three events, five settings, six capabilities |
| `src/worker.ts`, `src/worker/` | Worker: reads projects, workspaces, agents and terminals; posts changes to the panel |
| `src/panel/` | Panel: shell, store, storage sync; `canvas/`, `list/`, `menu/`, `picker/` views |
| `src/protocol.ts` | Panel ↔ worker requests and posts, typed once |
| `src/shared/` | Pure code: layout model, message parser, talk state machine, settings |
| `src/constants.ts`, `src/strings.ts` | All tuning values and all UI copy |
| `scripts/build-panel.mjs` | Bundles the panel into one self-contained `dist/panel.html` |
| `docs/project-canvas-frs.md` | Functional requirements (Korean) |
| `docs/project-canvas-srs.md` | Software requirements: schema, protocol, host API use (Korean) |
| `docs/01-plan`, `docs/02-design`, `docs/03-gap` | v0.1 plan, design and gap reports |
| `docs/mockup/` | Source of the approved mockup |

## Develop

```sh
pnpm install
orca plugin types .        # writes .orca/types for the editor and tsc
pnpm check                 # build + typecheck + tests + validate
pnpm dev                   # rebuild the panel on change
orca plugin dev watch .    # loads the folder into Orca; Ctrl-C unloads it
```

The panel is bundled (esbuild); the worker is transpiled by Orca when it loads.

## Status (v0.1)

Built:
- Canvas: tiles for projects on every host, auto-placed, dragged, nudged, zoomed, saved; area select.
- Groups: group, drag in and out, move, collapse to a folder, rename, Ungroup, Tidy up.
- Avatars: stable default, picker (10 sprites × 12 palettes, or any custom colour).
- Status: working / needs you from workspace and agent state; open-project marker.
- Message bubbles from `terminal.read` (Active / All / Off; terminal reading can be turned off).
- List view with groups as sections and reorder by drag or keyboard.
- Orphan cleanup after the retention period, only on a complete snapshot.
- Error and degraded states, keyboard access, theme following, browser client (best effort).
- Session-to-session messages (FR-TALK): when one agent messages another with `orca orchestration
  send|ask`, the receiving tile pings and shows the message. Orca does not name the sender, so the
  plugin pairs the receive with a send it saw in an agent's tool call just before; only when that is
  unambiguous does the message visibly travel from the sender. Toggle with **Talk** in the footer.

Not done:
- Not yet verified in a running Orca (the live checks in `docs/02-design` §14).
