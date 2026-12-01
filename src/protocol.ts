// The panel <-> worker contract (SRS §6.2), declared once: src/panel and src/worker.ts read it.
import type { ProjectKey, ProjectStatus } from './shared/canvas-model'

export type ProjectView = ProjectKey & {
  name: string
  kind: 'git' | 'folder'
  hidden: boolean
  status: ProjectStatus
  workspaceCount: number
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
  /** Null when the source cannot name the sender (SRS §6.5, OI-03). */
  from: ProjectKey | null
  to: ProjectKey
  text: string
  at: number
  source: 'hook' | 'cli' | 'event'
}

export type Snapshot = {
  rev: number
  fetchedAt: number
  projects: ProjectView[]
  truncated: boolean
  messages: { key: ProjectKey; message: BubbleMessage }[]
  features: {
    open: boolean
    agents: boolean
    terminal: boolean
    leftSidebarToggle: boolean
    talkSource: 'hook' | 'cli' | 'event' | 'none'
  }
}

export type OpenResult =
  | { opened: true; workspaceId: string }
  | { opened: false; reason: 'no_workspace' | 'needs_desktop' | 'not_granted' }

declare module 'orca' {
  interface PluginRequests {
    'canvas.snapshot': { output: Snapshot }
    'canvas.watch': {
      input: { messageKeys: ProjectKey[] }
      output: { leaseUntil: number; rev: number }
    }
    'canvas.open': { input: ProjectKey; output: OpenResult }
    'canvas.toggleLeftSidebar': { output: { ran: boolean } }
  }
  interface PluginPanelEvents {
    'canvas.projects.changed':
      | { rev: number; upserts: ProjectView[]; removed: ProjectKey[]; truncated: boolean }
      | { rev: number; full: true }
    'canvas.message.changed': { key: ProjectKey; message: BubbleMessage | null }
    'canvas.talk': TalkEvent
    'canvas.notice': { kind: 'delayed' | 'recovered' }
  }
}
