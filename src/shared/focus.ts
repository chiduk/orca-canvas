// Focus projects, bubble visibility, what the panel asks the worker to keep fresh, and the open
// marker (design §6.5, §5.3). Pure; the panel feeds it from the store.
import { WATCH_KEYS_MAX } from '../constants'
import type { BubbleMode, ProjectView } from '../protocol'
import { keyString, type ProjectKey } from './canvas-model'

export type FocusFacts = {
  mode: BubbleMode
  view: 'canvas' | 'list'
  /** by keyString */
  projects: ReadonlyMap<string, ProjectView>
  visible: ReadonlySet<string>
  /** keys inside collapsed groups */
  collapsedMembers: ReadonlySet<string>
  hoverKey: string | null
  openKey: string | null
  selection: ReadonlySet<string>
}

/** FRS "초점 프로젝트": working | attention | hovered | selected | open. */
export function isFocusProject(key: string, facts: FocusFacts): boolean {
  const status = facts.projects.get(key)?.status
  return (
    status === 'working' ||
    status === 'attention' ||
    facts.hoverKey === key ||
    facts.selection.has(key) ||
    facts.openKey === key
  )
}

/** Canvas: off → false; collapsed member → false; all → true; active → isFocusProject. */
export function bubbleVisible(key: string, facts: FocusFacts): boolean {
  if (facts.mode === 'off') return false
  if (facts.collapsedMembers.has(key)) return false
  if (facts.mode === 'all') return true
  return isFocusProject(key, facts)
}

function priority(key: string, facts: FocusFacts): number {
  const status = facts.projects.get(key)?.status
  if (status === 'attention') return 0
  if (status === 'working') return 1
  if (facts.hoverKey === key) return 2
  if (facts.openKey === key) return 3
  if (facts.selection.has(key)) return 4
  return 5
}

/** What canvas.watch asks the worker to keep fresh. off → []. Keys with bubbleVisible, in priority
 *  order attention, working, hover, open, selected, rest; cut at WATCH_KEYS_MAX. In list view hover
 *  is ignored (FR-LIST-02 A3: the list never causes extra reads). */
export function messageKeysFor(facts: FocusFacts): ProjectKey[] {
  if (facts.mode === 'off') return []
  const effective: FocusFacts = facts.view === 'list' ? { ...facts, hoverKey: null } : facts
  const ranked: { key: string; rank: number; project: ProjectView }[] = []
  for (const key of effective.visible) {
    const project = effective.projects.get(key)
    if (!project || !bubbleVisible(key, effective)) continue
    ranked.push({ key, rank: priority(key, effective), project })
  }
  ranked.sort((a, b) => a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  return ranked
    .slice(0, WATCH_KEYS_MAX)
    .map(({ project }) => ({ hostId: project.hostId, projectId: project.projectId }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** §5.3. `context` is the workspace.changed payload's context, read loosely. Workspace id when
 *  present and unique, else a unique terminal-id match, else null (FR-OPEN-03 A1; no name match). */
export function resolveOpenProject(context: unknown, projects: Iterable<ProjectView>): string | null {
  if (!isRecord(context)) return null
  const list = [...projects]
  const workspaceId = context.workspaceId
  if (typeof workspaceId === 'string' && workspaceId) {
    const hits = list.filter((p) => p.workspaceIds.includes(workspaceId))
    if (hits.length === 1) return keyString(hits[0])
  }
  const terminals = Array.isArray(context.terminals) ? context.terminals : []
  const ids = new Set(
    terminals
      .map((t) => (isRecord(t) && typeof t.id === 'string' ? t.id : null))
      .filter((id): id is string => id !== null && id !== '')
  )
  if (ids.size > 0) {
    const hits = list.filter((p) => p.terminalIds.some((id) => ids.has(id)))
    if (hits.length === 1) return keyString(hits[0])
  }
  return null
}

/** Names that occur on more than one host: those tiles show their hostId unless it is 'local'. */
export function hostLabels(projects: Iterable<ProjectView>): Map<string, string> {
  const list = [...projects]
  const hostsByName = new Map<string, Set<string>>()
  for (const p of list) {
    const hosts = hostsByName.get(p.name) ?? new Set<string>()
    hosts.add(p.hostId)
    hostsByName.set(p.name, hosts)
  }
  const labels = new Map<string, string>()
  for (const p of list) {
    if ((hostsByName.get(p.name)?.size ?? 0) > 1 && p.hostId !== 'local') {
      labels.set(keyString(p), p.hostId)
    }
  }
  return labels
}
