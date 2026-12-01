# Project Canvas

An Orca plugin that shows your projects as pixel-art avatars on a canvas you arrange and group,
with each agent's status and latest message.

It is a right-sidebar panel. Plugins cannot replace Orca's left project list, so the panel has a
button (and the command **Project Canvas: Show or hide the project list**) that hides it.

Requires Orca 1.4.260 or newer (`project.list` and `workspace.list` status arrived in host API 1.7).

## Layout

| Path | What |
| --- | --- |
| `orca-plugin.json` | Manifest: `trusted-worker`, one HTML panel, settings, capabilities |
| `src/worker.ts` | Worker: reads projects, workspaces and status; answers the panel |
| `src/panel/` | Panel page: canvas, tiles, drag, zoom, pixel avatars |
| `src/protocol.ts` | Panel ↔ worker requests and posts, typed once |
| `src/shared/canvas-model.ts` | Stored layout (`canvas.v1`), status and placement rules |
| `docs/project-canvas-frs.md` | Functional requirements (Korean) |
| `docs/project-canvas-srs.md` | Software requirements: schema, protocol, host API use (Korean) |
| `docs/mockup/` | Source of the approved mockup |

Orca transpiles the TypeScript when it loads, so there is no build step.

## Develop

```sh
orca plugin types .        # writes .orca/types for the editor and tsc
tsc -p .                   # typecheck
orca plugin test .         # runs src/**/*.test.ts
orca plugin validate .
orca plugin dev watch .    # loads the folder into Orca; Ctrl-C unloads it
```

## Status

Scaffolded:
- Projects on every host as tiles, auto-placed, dragged and saved.
- Status dot (working, needs you).
- Opening a project's representative workspace.
- Zoom, keyboard nudge and open.
- Double-click cycles the avatar.

Not built yet (see the FRS):
- Groups and folders, and the list view.
- The avatar picker.
- Message bubbles (`terminal.read`, SRS §6.6).
- The session-to-session animation (source undecided, SRS OI-03).
- Agent-level status (`agents.list`).
- Orphan cleanup.
