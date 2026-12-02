// Project status folding, representative workspace and session (SRS §4.2, §4.3; design §7.7, G9).
import type { ProjectView } from '../protocol'
import {
  aggregateStatus,
  keyString,
  representativeWorkspace,
  type ProjectStatus,
  type WorkspaceForOpen
} from '../shared/canvas-model'
import type { AgentRow, ProjectRow, WorkspaceRow } from './host-types'

export type AgentsEntry = { ok: true; agents: AgentRow[]; at: number } | { ok: false; at: number }
export type RepAgent = { workspaceId: string; agent: AgentRow }

export type FoldInput = {
  projects: readonly ProjectRow[]
  workspaces: readonly WorkspaceRow[]
  /** includeStatus used and !statusTruncated */
  statusKnown: boolean
  /** by workspace id; absent = not asked */
  agents: ReadonlyMap<string, AgentsEntry>
  openEnabled: boolean
}

export type Folded = {
  /** in project.list order */
  views: ProjectView[]
  /** project key → workspace id */
  openTargets: Map<string, string>
  /** project key → representative session */
  repAgents: Map<string, RepAgent>
}

const NEEDS_PERSON = new Set(['blocked', 'waiting'])

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function agentRank(state: string): number {
  return NEEDS_PERSON.has(state) ? 0 : state === 'working' ? 1 : 2
}

export function foldProjects(input: FoldInput): Folded {
  const byProject = new Map<string, WorkspaceRow[]>()
  for (const workspace of input.workspaces) {
    if (workspace.projectKey === null) continue
    const list = byProject.get(workspace.projectKey) ?? []
    list.push(workspace)
    byProject.set(workspace.projectKey, list)
  }

  const views: ProjectView[] = []
  const openTargets = new Map<string, string>()
  const repAgents = new Map<string, RepAgent>()
  for (const project of input.projects) {
    const key = { hostId: project.hostId, projectId: project.id }
    const k = keyString(key)
    const workspaces = byProject.get(k) ?? []
    const candidates: WorkspaceForOpen[] = []
    const agentStates: string[] = []
    const sessions: RepAgent[] = []
    const terminalIds = new Set<string>()
    let failed = false
    for (const workspace of workspaces) {
      const entry = input.agents.get(workspace.id)
      if (entry && !entry.ok) failed = true
      const agents = entry?.ok ? entry.agents : []
      for (const agent of agents) {
        agentStates.push(agent.state)
        sessions.push({ workspaceId: workspace.id, agent })
        if (agent.terminalId !== null) terminalIds.add(agent.terminalId)
      }
      candidates.push({
        id: workspace.id,
        name: workspace.name,
        state: workspace.state,
        lastActivityAt: workspace.lastActivityAt,
        needsPerson: agents.some((a) => NEEDS_PERSON.has(a.state))
      })
    }
    const target = representativeWorkspace(candidates)
    if (target) openTargets.set(k, target.id)
    const rep = representativeAgent(sessions)
    if (rep) repAgents.set(k, rep)

    const folded = aggregateStatus(
      workspaces.map((w) => w.state ?? ''),
      agentStates
    )
    const status: ProjectStatus =
      folded === 'attention' ? 'attention' : !input.statusKnown || failed ? 'unknown' : folded

    views.push({
      hostId: project.hostId,
      projectId: project.id,
      name: project.name,
      kind: project.kind,
      hidden: project.hidden,
      status,
      workspaceCount: workspaces.length,
      workspaceIds: workspaces.map((w) => w.id).sort(compareText),
      terminalIds: [...terminalIds].sort(compareText),
      canOpen: target !== null && input.openEnabled
    })
  }
  return { views, openTargets, repAgents }
}

/** blocked|waiting, then working, then done; then stateStartedAt descending; then terminalId
 *  ascending (null last). null-terminal agents are candidates. */
export function representativeAgent(agents: readonly RepAgent[]): RepAgent | null {
  const sorted = [...agents].sort((a, b) => {
    const rank = agentRank(a.agent.state) - agentRank(b.agent.state)
    if (rank !== 0) return rank
    const at = b.agent.stateStartedAt - a.agent.stateStartedAt
    if (at !== 0) return at
    const ta = a.agent.terminalId
    const tb = b.agent.terminalId
    if (ta !== tb) {
      if (ta === null) return 1
      if (tb === null) return -1
      return compareText(ta, tb)
    }
    return compareText(a.workspaceId, b.workspaceId)
  })
  return sorted[0] ?? null
}

const NEEDED_STATES = new Set(['working', 'permission'])
const NEEDED_HINTS = new Set(['blocked', 'waiting', 'working'])

/** N3: workspace ids whose state is working|permission, or that have a hint in
 *  blocked|waiting|working, or that are the open target of a project in messageKeys. Sorted.
 *  Workspaces that belong to no project (PF3) are never needed. */
export function neededWorkspaces(
  workspaces: readonly WorkspaceRow[],
  openTargets: ReadonlyMap<string, string>,
  messageKeys: ReadonlySet<string>,
  hints: ReadonlyMap<string, string>
): string[] {
  const watchedTargets = new Set<string>()
  for (const key of messageKeys) {
    const target = openTargets.get(key)
    if (target !== undefined) watchedTargets.add(target)
  }
  const needed = new Set<string>()
  for (const workspace of workspaces) {
    if (workspace.projectKey === null) continue
    const hint = hints.get(workspace.id)
    if (
      NEEDED_STATES.has(workspace.state ?? '') ||
      (hint !== undefined && NEEDED_HINTS.has(hint)) ||
      watchedTargets.has(workspace.id)
    ) {
      needed.add(workspace.id)
    }
  }
  return [...needed].sort(compareText)
}
