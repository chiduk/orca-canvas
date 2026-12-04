// All UI copy (design §6.2, OI-11). English, factual; no "please", "simply" or "just" (strings.test.ts).
// orca.locale is not read in v0.1: keeping every string here is the preparation for it.
import type { BubbleMode } from './protocol'
import type { ProjectStatus } from './shared/canvas-model'

type TileNameParts = {
  name: string
  status?: 'working' | 'attention'
  agent?: string | null
  message?: string
  group?: string
  host?: string
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

export const S = {
  header: {
    title: 'Projects',
    viewGroup: 'Project view',
    list: 'List',
    canvas: 'Canvas',
    // T3: never Hide/Show — the plugin cannot know the sidebar's state.
    toggleLeftList: 'Toggle Orca project list'
  },
  regions: { board: 'Project canvas', list: 'Project list' },
  footer: {
    hintAvatar: 'Double-click an avatar to change it',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    zoomReset: 'Reset zoom',
    partial: 'Showing part of your projects',
    delayed: 'Updates are delayed'
  },
  zoomPercent: (zoom: number): string => `${Math.round(zoom * 100)}%`,
  bubbleMode: { active: 'Active', all: 'All', off: 'Off' },
  bubbleModeLabel: (mode: BubbleMode): string => `Message bubbles: ${S.bubbleMode[mode]}`,
  talk: {
    on: 'Talk on',
    off: 'Talk off',
    label: 'Animate agent-to-agent messages',
    /** Sender's bubble while the message travels. */
    to: (name: string): string => `→ ${name}`,
    /** Receiver's bubble on arrival. */
    from: (name: string): string => `${name} · just now`,
    /** Receiver's bubble when the sender is unknown (FR-TALK-02). */
    received: 'Message received · just now',
    /** Bubble body when the message text is not read (an `orca orchestration check` arrival). */
    message: 'Message',
    announce: (from: string | null, to: string): string =>
      from === null ? `${to} received a message` : `${from} sent a message to ${to}`
  },
  status: { working: 'Agent working', attention: 'Needs you' },
  empty: { title: 'No projects yet', body: 'Add a project in Orca to see it here.' },
  loading: 'Loading projects',
  tile: {
    loadingName: 'Project, loading',
    /** FR-A11Y-02: name, status, agent: message, in group. Absent parts are omitted. */
    name: (p: TileNameParts): string => {
      const parts = [p.host ? `${p.name} (${p.host})` : p.name]
      if (p.status) parts.push(S.status[p.status])
      if (p.message) parts.push(p.agent ? `${p.agent}: ${p.message}` : p.message)
      if (p.group) parts.push(`in ${p.group}`)
      return parts.join(', ')
    },
    changeAvatar: (name: string): string => `Change avatar for ${name}`
  },
  /** 'Claude · 3m' | '3m' */
  bubbleMeta: (agent: string | null, relative: string): string =>
    agent ? `${agent} · ${relative}` : relative,
  /** FR-BUBBLE-01: < 60 s 'now', then '{n}m' · '{n}h' · '{n}d' (floor). */
  relative: (elapsedMs: number): string => {
    if (!(elapsedMs >= MINUTE_MS)) return 'now'
    if (elapsedMs < HOUR_MS) return `${Math.floor(elapsedMs / MINUTE_MS)}m`
    if (elapsedMs < DAY_MS) return `${Math.floor(elapsedMs / HOUR_MS)}h`
    return `${Math.floor(elapsedMs / DAY_MS)}d`
  },
  selection: { count: (n: number): string => `${n} selected`, group: 'Group', clear: 'Clear' },
  group: {
    defaultName: (n: number): string => `Group ${n}`,
    collapse: (name: string): string => `Collapse ${name}`,
    expand: (name: string): string => `Expand ${name}`,
    ungroup: (name: string): string => `Ungroup ${name}`,
    actions: 'Group actions',
    /** W4: the folder's name carries its status like a tile's; none/unknown are omitted. */
    folderWithStatus: (name: string, n: number, status: ProjectStatus): string =>
      status === 'working' || status === 'attention'
        ? `${name} · ${n}, ${S.status[status]}, Click to expand`
        : `${name} · ${n}, Click to expand`,
    header: (name: string, n: number): string => `${name}, ${n}`,
    nameInput: 'Group name'
  },
  menu: {
    rename: 'Rename',
    collapse: 'Collapse',
    expand: 'Expand',
    tidy: 'Tidy up',
    fit: 'Fit to tiles',
    ungroup: 'Ungroup',
    open: 'Open',
    changeAvatar: 'Change avatar',
    moveToGroup: 'Move to group',
    newGroup: 'New group',
    noGroup: 'No group'
  },
  picker: {
    title: (name: string): string => `Avatar for ${name}`,
    character: 'Character',
    colors: 'Colors',
    shuffle: 'Shuffle',
    done: 'Done',
    close: 'Close',
    custom: 'Custom color',
    current: (sprite: string, palette: string): string => `${sprite} · ${palette}`
  },
  /** A preset's name, or `Custom #rrggbb` for a picked colour. */
  paletteName: (palette: string): string =>
    palette.startsWith('#') ? `Custom ${palette}` : (S.palette[palette as keyof typeof S.palette] ?? palette),
  sprite: {
    orca: 'Orca',
    cat: 'Cat',
    robot: 'Robot',
    ghost: 'Ghost',
    slime: 'Slime',
    mushroom: 'Mushroom',
    frog: 'Frog',
    fox: 'Fox',
    alien: 'Alien',
    duck: 'Duck'
  },
  palette: {
    mono: 'Mono',
    ocean: 'Ocean',
    moss: 'Moss',
    ember: 'Ember',
    grape: 'Grape',
    sun: 'Sun',
    rose: 'Rose',
    teal: 'Teal',
    mint: 'Mint',
    slate: 'Slate',
    coral: 'Coral',
    lilac: 'Lilac'
  },
  list: { ungrouped: 'Ungrouped' },
  open: {
    noWorkspace: 'No workspace to open',
    needsDesktop: 'Open this project in the Orca desktop app',
    notGranted: 'Opening workspaces is not granted',
    failed: "Couldn't open this project"
  },
  error: {
    consent: "Approve Project Canvas in Orca's plugin settings to use it.",
    newerOrca: 'Project Canvas needs Orca 1.4.260 or newer.',
    workerUnreachable: "Can't reach the plugin worker",
    loadFailed: "Couldn't load projects",
    stale: (minutes: number): string => `Last updated ${minutes}m ago`,
    retry: 'Retry',
    layoutNewer:
      'This layout was saved by a newer version of Project Canvas. Changes here are not saved.',
    layoutSaveFailed: "Couldn't save the layout",
    layoutNotGranted: 'The layout is not saved: storage access is not granted.',
    layoutLoadFailed: "Couldn't read the saved layout. Changes here are not saved.",
    layoutTooLarge: 'The layout is too large to save. Changes are kept until the panel closes.',
    toggleFailed: "Couldn't toggle the Orca project list"
  },
  announce: { attention: (name: string): string => `${name} needs you` },
  /** mod = '⌘' | 'Ctrl+' */
  shortcut: { group: (mod: string): string => `${mod}G` }
} as const
