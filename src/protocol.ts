// The panel <-> worker contract (SRS §6.2, design §5), declared once: src/panel and src/worker read it.
import type { ProjectKey, ProjectStatus } from './shared/canvas-model'

export type BubbleMode = 'active' | 'all' | 'off'

/** contributes.settings, parsed (src/shared/settings.ts). */
export type PluginSettings = {
  bubbleMode: BubbleMode
  talkAnimation: boolean
  readTerminalOutput: boolean
  showHiddenProjects: boolean
  orphanRetentionDays: number
}

export type ProjectView = ProjectKey & {
  name: string
  kind: 'git' | 'folder'
  hidden: boolean
  status: ProjectStatus
  workspaceCount: number
  /** workspace.list ids of this project (OI-08). */
  workspaceIds: string[]
  /** Terminal ids of agents the worker has seen in this project (OI-08 fallback). */
  terminalIds: string[]
  canOpen: boolean
}

export type BubbleMessage = {
  agent: string | null
  text: string
  observedAt: number
  source: 'terminal' | 'task' | 'title'
  attention: boolean
}

export type TalkEvent = {
  id: string
  from: ProjectKey | null
  to: ProjectKey
  text: string
  at: number
  source: 'hook' | 'cli' | 'event'
}

export type Features = {
  /** project.list exists and workspace:read is granted. False = Orca too old. */
  projects: boolean
  open: boolean
  agents: boolean
  terminal: boolean
  leftSidebarToggle: boolean
  talkSource: 'hook' | 'cli' | 'event' | 'none'
}

export type Snapshot = {
  /** Random per worker activation; a different value means the worker restarted. */
  epoch: string
  rev: number
  fetchedAt: number
  projects: ProjectView[]
  truncated: boolean
  messages: { key: ProjectKey; message: BubbleMessage }[]
  features: Features
}

export type OpenResult =
  | { opened: true; workspaceId: string }
  | { opened: false; reason: 'no_workspace' | 'needs_desktop' | 'not_granted' }

export type WatchInput = { messageKeys: ProjectKey[]; hoverKey: ProjectKey | null }
export type WatchOutput = { leaseUntil: number; rev: number; epoch: string }

export type ProjectsChanged =
  | { epoch: string; rev: number; upserts: ProjectView[]; removed: ProjectKey[]; truncated: boolean }
  | { epoch: string; rev: number; full: true }

export type MessagesChanged = {
  epoch: string
  changes: { key: ProjectKey; message: BubbleMessage | null }[]
}

declare module 'orca' {
  interface PluginRequests {
    'canvas.snapshot': { output: Snapshot }
    'canvas.watch': { input: WatchInput; output: WatchOutput }
    'canvas.open': { input: ProjectKey; output: OpenResult }
    'canvas.toggleLeftSidebar': { output: { ran: boolean } }
  }
  interface PluginPanelEvents {
    'canvas.projects.changed': ProjectsChanged
    'canvas.message.changed': MessagesChanged
    'canvas.talk': TalkEvent
    'canvas.notice': { kind: 'delayed' | 'recovered' }
  }
}
