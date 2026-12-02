// Result shapes of host methods newer than the installed typings (design §7.2, E3), as SRS §4.1 /
// §6.3 describe them — not verified against a running Orca (§15 U2). Every reader tolerates missing
// or wrong-typed fields and drops rows it cannot key. `path` is never read: it does not leave the
// host (S9, PD2).
import { keyString, normalizeHostId } from '../shared/canvas-model'

/** `folder` is the last part of the path, lower-cased — talk matches Claude Code session names
 *  with it (hook-talk.ts). The path itself is not kept. */
export type ProjectRow = { id: string; name: string; kind: 'git' | 'folder'; hostId: string; hidden: boolean; folder?: string | null }
export type WorkspaceRow = {
  id: string
  projectKey: string | null
  name: string
  state: string | null
  lastActivityAt: number | null
  /** Last part of the path, lower-cased (see ProjectRow.folder). */
  folder?: string | null
}
export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'
export type AgentRow = {
  terminalId: string | null
  agent: string | null
  title: string | null
  taskTitle: string | null
  state: AgentState
  stateStartedAt: number
}

const AGENT_STATES: readonly AgentState[] = ['working', 'blocked', 'waiting', 'done']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rows(result: unknown, field: string): unknown[] {
  if (!isRecord(result)) return []
  const list = result[field]
  return Array.isArray(list) ? list : []
}

function id(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** The last part of a path, lower-cased; null when there is none. */
export function folderName(path: unknown): string | null {
  if (typeof path !== 'string') return null
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0)
  const last = parts.length > 0 ? parts[parts.length - 1].toLowerCase() : ''
  return last.length > 0 ? last : null
}

export function readProjects(result: unknown): { projects: ProjectRow[]; truncated: boolean } {
  const projects: ProjectRow[] = []
  for (const row of rows(result, 'projects')) {
    if (!isRecord(row)) continue
    const projectId = id(row.id)
    if (projectId === null) continue
    projects.push({
      id: projectId,
      name: text(row.name) ?? '',
      kind: row.kind === 'folder' ? 'folder' : 'git',
      hostId: normalizeHostId(text(row.hostId)),
      hidden: row.hidden === true,
      folder: folderName(row.path)
    })
  }
  return { projects, truncated: isRecord(result) && result.truncated === true }
}

/** projectId null → projectKey null (PF3: belongs to no tile). hostId null → 'local'. */
export function readWorkspaces(result: unknown): {
  workspaces: WorkspaceRow[]
  truncated: boolean
  statusTruncated: boolean
} {
  const workspaces: WorkspaceRow[] = []
  for (const row of rows(result, 'workspaces')) {
    if (!isRecord(row)) continue
    const workspaceId = id(row.id)
    if (workspaceId === null) continue
    const projectId = id(row.projectId)
    const status = isRecord(row.status) ? row.status : null
    workspaces.push({
      id: workspaceId,
      projectKey:
        projectId === null ? null : keyString({ hostId: normalizeHostId(text(row.hostId)), projectId }),
      name: text(row.name) ?? '',
      state: status ? text(status.state) : null,
      lastActivityAt: status ? finite(status.lastActivityAt) : null,
      folder: folderName(row.path)
    })
  }
  return {
    workspaces,
    truncated: isRecord(result) && result.truncated === true,
    statusTruncated: isRecord(result) && result.statusTruncated === true
  }
}

export function readAgents(result: unknown): AgentRow[] {
  const agents: AgentRow[] = []
  for (const row of rows(result, 'agents')) {
    if (!isRecord(row)) continue
    const state = AGENT_STATES.find((s) => s === row.state)
    if (state === undefined) continue
    const task = isRecord(row.task) ? row.task : null
    agents.push({
      terminalId: id(row.terminalId),
      agent: text(row.agent),
      title: text(row.title),
      taskTitle: task ? text(task.title) : null,
      state,
      stateStartedAt: finite(row.stateStartedAt) ?? 0
    })
  }
  return agents
}

export function readTerminalLines(result: unknown): string[] {
  return rows(result, 'lines').filter((line): line is string => typeof line === 'string')
}

/** agent.status.changed: prefers a string `workspaceListId`, else `workspaceId`; both may be absent. */
export function readAgentEvent(payload: unknown): {
  workspaceId: string | null
  terminalId: string | null
  state: string | null
} {
  if (!isRecord(payload)) return { workspaceId: null, terminalId: null, state: null }
  return {
    workspaceId: id(payload.workspaceListId) ?? id(payload.workspaceId),
    terminalId: id(payload.terminalId),
    state: id(payload.state)
  }
}
