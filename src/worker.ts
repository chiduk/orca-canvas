// The plugin worker (SRS §3.2): reads projects, workspaces and status from Orca and answers the
// panel. It never writes the layout; the panel owns `canvas.v1`.
import type { OrcaWorkerApi } from 'orca/worker'
import type { OpenResult, ProjectView, Snapshot } from './protocol'
import {
  aggregateStatus,
  keyString,
  normalizeHostId,
  representativeWorkspace,
  type ProjectKey,
  type WorkspaceForOpen
} from './shared/canvas-model'

type ProjectRow = {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  path: string
  hidden?: boolean
}
type WorkspaceRow = {
  id: string
  name: string
  projectId?: string | null
  hostId: string | null
  status?: { state: string; unread: boolean; lastActivityAt: number | null }
}

// Installed typings follow the running Orca; methods newer than it are typed here and guarded
// with `orca.host.has` before each call.
type LooseHost = { call(name: string, params?: unknown): Promise<unknown> }

const LEASE_MS = 60_000

export default function activate(orca: OrcaWorkerApi): void {
  const host = orca.host as unknown as LooseHost
  let rev = 0
  let openTargets = new Map<string, string>()

  async function snapshot(): Promise<Snapshot> {
    const has = (name: string) => orca.host.has(name as Parameters<typeof orca.host.has>[0])
    const features: Snapshot['features'] = {
      open: has('workspace.open'),
      agents: has('agents.list'),
      terminal: has('terminal.read'),
      leftSidebarToggle: has('commands.run'),
      talkSource: 'none'
    }
    if (!has('project.list')) {
      orca.log('project.list is missing: Orca 1.4.259 or newer is needed')
      return { rev: ++rev, fetchedAt: Date.now(), projects: [], truncated: true, messages: [], features }
    }

    const projectResult = (await host.call('project.list', {})) as {
      projects: ProjectRow[]
      truncated: boolean
    }
    const withStatus = orca.api.minor >= 7
    const workspaceResult = (await host.call(
      'workspace.list',
      withStatus ? { includeStatus: true } : {}
    )) as { workspaces: WorkspaceRow[]; truncated: boolean; statusTruncated?: boolean }

    const byProject = new Map<string, WorkspaceRow[]>()
    for (const workspace of workspaceResult.workspaces) {
      if (!workspace.projectId) continue
      const id = keyString({ hostId: normalizeHostId(workspace.hostId), projectId: workspace.projectId })
      const list = byProject.get(id) ?? []
      list.push(workspace)
      byProject.set(id, list)
    }

    const nextTargets = new Map<string, string>()
    const projects: ProjectView[] = projectResult.projects.map((row) => {
      const key: ProjectKey = { hostId: normalizeHostId(row.hostId), projectId: row.id }
      const workspaces = byProject.get(keyString(key)) ?? []
      const candidates: WorkspaceForOpen[] = workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        state: w.status?.state ?? null,
        lastActivityAt: w.status?.lastActivityAt ?? null,
        needsPerson: false
      }))
      const target = representativeWorkspace(candidates)
      if (target) nextTargets.set(keyString(key), target.id)
      const statusKnown = withStatus && !workspaceResult.statusTruncated
      return {
        ...key,
        name: row.name,
        kind: row.kind,
        hidden: row.hidden === true,
        // TODO(SRS §4.2): fold in agents.list blocked/waiting/working per workspace.
        status: statusKnown
          ? aggregateStatus(workspaces.map((w) => w.status?.state ?? ''))
          : 'unknown',
        workspaceCount: workspaces.length,
        canOpen: target !== null && features.open
      }
    })
    openTargets = nextTargets

    return {
      rev: ++rev,
      fetchedAt: Date.now(),
      projects,
      truncated: projectResult.truncated || workspaceResult.truncated,
      // TODO(SRS §6.6, OI-02): latest message per watched project from terminal.read.
      messages: [],
      features
    }
  }

  orca.panels.handle('canvas.snapshot', () => snapshot())

  // TODO(SRS §6.2): keep the lease and push canvas.message.changed for the watched keys.
  orca.panels.handle('canvas.watch', () => ({ leaseUntil: Date.now() + LEASE_MS, rev }))

  orca.panels.handle('canvas.open', async (key): Promise<OpenResult> => {
    let workspaceId = openTargets.get(keyString(key))
    if (!workspaceId) {
      await snapshot()
      workspaceId = openTargets.get(keyString(key))
    }
    if (!workspaceId) return { opened: false, reason: 'no_workspace' }
    try {
      await host.call('workspace.open', { workspaceId })
      return { opened: true, workspaceId }
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === 'capability_denied' || code === 'consent_required') {
        return { opened: false, reason: 'not_granted' }
      }
      if (code === 'not_permitted') return { opened: false, reason: 'needs_desktop' }
      throw error
    }
  })

  orca.panels.handle('canvas.toggleLeftSidebar', async () => {
    await host.call('commands.run', { action: 'sidebar.left.toggle' })
    return { ran: true }
  })
}
