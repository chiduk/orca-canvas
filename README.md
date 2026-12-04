# Project Canvas

An [Orca](https://orca.dev) plugin that shows your projects as pixel-art avatars on a canvas you
arrange and group, with each agent's status and latest message.

<p align="center">
  <img src="media/demo.gif" width="400" alt="Project Canvas: one agent's avatar flies across the canvas to another, status dots change and message bubbles appear">
</p>

- **Canvas:** one tile per project, on every host. Drag, nudge, zoom and area-select; the layout is
  saved.
- **Groups:** group tiles, drag them in and out, resize a group's frame by its border (Alt+arrows
  on the title), collapse a group to a folder, rename, ungroup or tidy up.
- **Avatars:** each project gets a stable avatar; double-click one to pick from 10 sprites and
  12 palettes, or any colour.
- **Status:** a dot shows whether a project's agent is working or needs you.
- **Message bubbles:** each agent's latest message, read from its terminal.
- **Talk:** when one agent messages another, a small avatar flies from sender to receiver
  (`orca orchestration send`, `ask`, `reply` and `dispatch`, and Claude Code's `SendMessage`).
- **List view:** the same projects and groups as a list, reorderable by drag or keyboard.

It is a right-sidebar panel. Plugins cannot replace Orca's left project list, so the panel has a
button, and the command **Project Canvas: Toggle Orca project list** (**Mod+Shift+B**: ⌘⇧B on
macOS, Ctrl+Shift+B elsewhere), to hide or show it.

Requires Orca 1.4.260 or newer.

## Install

Project Canvas is listed in the Orca community plugins. In Orca, open **Settings → Plugins**, add
the marketplace `https://github.com/stablyai/orca-community-plugins.git` (ref `main`) if you have
not already, and install **Project Canvas**. Or install straight from this repository:

```sh
orca plugin install chiduk/orca-canvas
```

Orca shows the access below and asks you to approve it before the plugin runs.

## Access it asks for

The plugin runs a worker (`trusted-worker`) with six capabilities:

| Capability | Used for |
| --- | --- |
| `workspace:read` | Listing your projects and workspaces and their status |
| `workspace:write` | Opening a project when you click its tile |
| `agent:read` | Each agent's status, and which terminal an agent runs in |
| `terminal:read` | Reading an agent's latest message for its bubble (can be turned off) |
| `storage:own` | Saving the canvas layout |
| `settings:own` | The plugin's own settings |

It also observes two hooks, `agent.prompt.before` and `agent.tool.before`, only to spot agents
messaging each other. It never changes or blocks a prompt or tool call.

**Privacy:** the plugin makes no network requests. Terminal text and messages stay in memory on
your computer: they are never saved, logged or sent anywhere. For Talk, only the fact that a
message was sent is used; the message itself is never read.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Message bubbles | Active | Which projects show their agent's latest message: Active, All or Off |
| Animate agent-to-agent messages | On | The Talk animation; also toggled with **Talk** in the panel footer |
| Read terminal output for message bubbles | On | Turn off to stop reading terminals at all |
| Show projects hidden in Orca | Off | Include projects you hid in Orca's sidebar |
| Remember missing projects for (days) | 30 | How long a project's place is kept after it disappears, e.g. while its host is offline |

## Develop

```sh
pnpm install
orca plugin types .        # writes .orca/types for the editor and tsc
pnpm check                 # build + typecheck + tests + validate
pnpm dev                   # rebuild the panel on change
orca plugin dev watch .    # loads the folder into Orca; Ctrl-C unloads it
```

The panel is bundled by esbuild into one self-contained `dist/panel.html`, which is committed
because Orca installs from the repository without building. Run `pnpm build` and commit
`dist/panel.html` before tagging a release. The worker is transpiled by Orca when it loads.

| Path | What |
| --- | --- |
| `orca-plugin.json` | Manifest |
| `src/worker.ts`, `src/worker/` | Worker: reads projects, workspaces, agents and terminals; posts changes to the panel |
| `src/panel/` | Panel: shell, store, storage sync; `canvas/`, `list/`, `menu/`, `picker/` views |
| `src/protocol.ts` | Panel ↔ worker requests and posts |
| `src/shared/` | Pure code: layout model, message parser, talk state machine, settings |
| `src/constants.ts`, `src/strings.ts` | Tuning values and UI copy |
| `scripts/build-panel.mjs` | The panel bundler |

## License

MIT © Chiduk Song
