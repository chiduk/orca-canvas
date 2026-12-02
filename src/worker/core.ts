// The worker's behaviour (design §7.12): snapshot, lease-gated refresh, agent folding, bubble
// messages and the post budget. Memory only — a restarted worker rebuilds everything from the host
// with a new epoch (W8, R2). Every host read goes through `host` (the guarded HostClient); the
// method names below are string literals so `orca plugin validate` can see them (design §7.11).
import {
  AGENTS_LIST_BUDGET,
  AGENTS_LIST_CONCURRENCY,
  BUDGET_WINDOW_MS,
  EVENT_DEBOUNCE_MS,
  MESSAGE_POST_DEBOUNCE_MS,
  POST_BUDGET,
  SETTINGS_REFRESH_MS,
  SNAPSHOT_AGENTS_WAIT_MS,
  SNAPSHOT_POLL_MS,
  STATUS_MAX_LAG_MS,
  TERMINAL_READ_BUDGET,
  TERMINAL_READ_CONCURRENCY,
  TERMINAL_READ_LINES,
  TERMINAL_READ_MIN_INTERVAL_MS,
  WATCH_KEYS_MAX
} from '../constants'
import type { PluginPanelEvents } from 'orca'
import type {
  BubbleMessage,
  Features,
  OpenResult,
  PluginSettings,
  ProjectView,
  ProjectsChanged,
  Snapshot,
  WatchInput
} from '../protocol'
import { keyString, type ProjectKey } from '../shared/canvas-model'
import { extractMessage } from '../shared/message-parser'
import { DEFAULT_SETTINGS, readSettings } from '../shared/settings'
import type { CanvasWorker, WorkerDeps } from './deps'
import { diffProjects, projectsPost } from './diff'
import { actionFor, errorCode, hostError } from './errors'
import { foldProjects, neededWorkspaces, type AgentsEntry, type RepAgent } from './fold'
import { createHostClient } from './host-client'
import {
  readAgentEvent,
  readAgents,
  readProjects,
  readTerminalLines,
  readWorkspaces,
  type ProjectRow,
  type WorkspaceRow
} from './host-types'
import { createLease } from './lease'
import { candidateFor, createMessageStore, type MessageCandidate } from './messages'
import { createScheduler, type Priority } from './scheduler'
import { createHookTalk } from './hook-talk'
import { noneTalkSource, type TalkSource } from './talk-source'

type RefreshKind = 'full' | 'status'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeKey(value: unknown): ProjectKey | null {
  if (!isRecord(value)) return null
  const { hostId, projectId } = value
  if (typeof hostId !== 'string' || hostId === '' || typeof projectId !== 'string' || projectId === '') return null
  return { hostId, projectId }
}

/** canvas.watch input: malformed keys dropped, at most WATCH_KEYS_MAX kept (design §5.1). */
export function sanitizeWatch(input: unknown): WatchInput {
  const record = isRecord(input) ? input : {}
  const keys = Array.isArray(record.messageKeys) ? record.messageKeys : []
  return {
    messageKeys: keys
      .map(sanitizeKey)
      .filter((key): key is ProjectKey => key !== null)
      .slice(0, WATCH_KEYS_MAX),
    hoverKey: sanitizeKey(record.hoverKey)
  }
}

function makeEpoch(random: () => number): string {
  const value = Math.min(0xffffffff, Math.max(0, Math.floor(random() * 0x100000000)))
  return value.toString(16).padStart(8, '0')
}

const mergeKind = (a: RefreshKind | null, b: RefreshKind): RefreshKind =>
  a === 'full' || b === 'full' ? 'full' : 'status'

/** Terminals remembered from status events for talk (oldest dropped first). */
const TERMINAL_MAP_MAX = 500

export function createCanvasWorker(deps: WorkerDeps): CanvasWorker {
  const { clock } = deps
  const epoch = makeEpoch(deps.random)
  const budgetLoggedAt = new Map<string, number>()
  const budgetWait = (lane: string, queued: number) => {
    const now = clock.now()
    const last = budgetLoggedAt.get(lane)
    if (last !== undefined && now - last < BUDGET_WINDOW_MS) return
    budgetLoggedAt.set(lane, now)
    deps.log(`budget.wait lane=${lane} queued=${queued}`)
  }
  const host = createHostClient(deps)
  const scheduler = createScheduler(
    clock,
    {
      agents: { limit: AGENTS_LIST_BUDGET, windowMs: BUDGET_WINDOW_MS, concurrency: AGENTS_LIST_CONCURRENCY },
      terminal: { limit: TERMINAL_READ_BUDGET, windowMs: BUDGET_WINDOW_MS, concurrency: TERMINAL_READ_CONCURRENCY }
    },
    budgetWait
  )
  const lease = createLease()
  const store = createMessageStore()
  /** Terminal → workspace.list id, from agent.status.changed (talk needs the receiver's project
   *  before agents.list may have run for it). */
  const terminalWorkspace = new Map<string, string>()
  function projectOfWorkspace(workspaceId: string): ProjectKey | null {
    const projectKey = workspaceById.get(workspaceId)?.projectKey ?? null
    if (projectKey === null) return null
    const view = lastViews.get(projectKey)
    return view ? { hostId: view.hostId, projectId: view.projectId } : null
  }
  function projectOfTerminal(terminalId: string): ProjectKey | null {
    const known = terminalWorkspace.get(terminalId)
    if (known !== undefined) return projectOfWorkspace(known)
    for (const [workspaceId, entry] of agentsCache) {
      if (entry.ok && entry.agents.some((a) => a.terminalId === terminalId)) return projectOfWorkspace(workspaceId)
    }
    return null
  }
  /** The one local project whose folder, or one of whose workspaces' folder, is named `folder`. */
  function projectOfFolder(folder: string): ProjectKey | null {
    const keys = new Set<string>()
    for (const project of projects ?? []) {
      if (project.folder === folder) keys.add(keyString({ hostId: project.hostId, projectId: project.id }))
    }
    for (const workspace of workspaces) {
      if (workspace.folder === folder && workspace.projectKey !== null) keys.add(workspace.projectKey)
    }
    const local = [...keys].map((key) => lastViews.get(key)).filter((view) => view?.hostId === 'local')
    if (local.length !== 1 || keys.size !== 1) return null
    const view = local[0] as ProjectView
    return { hostId: view.hostId, projectId: view.projectId }
  }
  const hookTalk = deps.talkHooks
    ? createHookTalk({
        clock,
        resolver: {
          terminalProject: projectOfTerminal,
          workspaceProject: projectOfWorkspace,
          sessionProject: projectOfFolder
        },
        isOn: () =>
          !disposed && settings.talkAnimation && lease.active(clock.now()) && !host.consentBlocked(),
        random: deps.random,
        log: (line) => deps.log(line)
      })
    : null
  const talk: TalkSource = hookTalk ?? noneTalkSource

  // --- host caches -------------------------------------------------------------------------
  let projects: ProjectRow[] | null = null
  let projectsTruncated = false
  let workspaces: WorkspaceRow[] = []
  let workspaceById = new Map<string, WorkspaceRow>()
  let workspacesLoaded = false
  let workspacesTruncated = false
  let statusTruncated = false
  let statusKnown = false
  let fetchedAt: number | null = null
  const agentsCache = new Map<string, AgentsEntry>()
  const agentsPending = new Set<string>()
  const agentJobs = new Set<Promise<void>>()
  const hints = new Map<string, string>()
  const hintAt = new Map<string, number>()
  /** Terminals an event named since their last read (N4 trigger ①). */
  const terminalHits = new Set<string>()
  const lastReadAt = new Map<string, number>()
  const readOnce = new Set<string>()
  const readsPending = new Set<string>()
  /** Agent state the terminal's last read was parsed for; a different state is a read trigger (W2). */
  const readState = new Map<string, string>()
  /** After a failed read, no retry before this time (W1). */
  const retryAt = new Map<string, number>()

  // --- derived -----------------------------------------------------------------------------
  let rev = 0
  let lastViews = new Map<string, ProjectView>()
  let viewList: ProjectView[] = []
  let lastTruncated = false
  let openTargets = new Map<string, string>()
  let repAgents = new Map<string, RepAgent>()
  let snapshotted = false

  let settings: PluginSettings = { ...DEFAULT_SETTINGS }
  let settingsReadAt = -Infinity
  let started = false
  let disposed = false

  // --- timers ------------------------------------------------------------------------------
  let pollTimer: unknown = null
  let leaseTimer: unknown = null
  let debounceTimer: unknown = null
  let debounceFirstAt: number | null = null
  let debounceKind: RefreshKind | null = null
  let messageTimer: unknown = null
  let postTimer: unknown = null

  function clearTimer(handle: unknown): null {
    if (handle !== null) clock.clearTimeout(handle)
    return null
  }

  // --- post budget (N7) --------------------------------------------------------------------
  let postTimes: number[] = []
  let pendingFull = false
  const pendingMessages = new Map<string, { key: ProjectKey; message: BubbleMessage | null }>()

  function postRoom(): boolean {
    const now = clock.now()
    postTimes = postTimes.filter((at) => at > now - BUDGET_WINDOW_MS)
    return postTimes.length < POST_BUDGET
  }

  function send<K extends keyof PluginPanelEvents>(event: K, payload: PluginPanelEvents[K]): void {
    postTimes.push(clock.now())
    deps.post(event, payload)
  }

  function waitForPostRoom(): void {
    if (disposed) return
    budgetWait('post', (pendingFull ? 1 : 0) + pendingMessages.size)
    if (postTimer !== null) return
    const wait = Math.max(0, (postTimes[0] ?? clock.now()) + BUDGET_WINDOW_MS - clock.now())
    postTimer = clock.setTimeout(() => {
      postTimer = null
      flushPosts()
    }, wait)
  }

  function postProjects(post: ProjectsChanged): void {
    if (pendingFull || !postRoom()) {
      pendingFull = true
      waitForPostRoom()
      return
    }
    send('canvas.projects.changed', post)
  }

  function flushPosts(): void {
    if (disposed) return
    if (pendingFull) {
      if (!postRoom()) return waitForPostRoom()
      pendingFull = false
      send('canvas.projects.changed', { epoch, rev, full: true })
    }
    flushMessages()
  }

  function queueMessage(key: ProjectKey, message: BubbleMessage | null): void {
    if (disposed) return
    pendingMessages.set(keyString(key), { key, message })
    if (messageTimer !== null) return
    messageTimer = clock.setTimeout(() => {
      messageTimer = null
      flushMessages()
    }, MESSAGE_POST_DEBOUNCE_MS)
  }

  function flushMessages(): void {
    if (disposed || pendingMessages.size === 0) return
    if (!postRoom()) return waitForPostRoom()
    const changes = [...pendingMessages.values()]
    pendingMessages.clear()
    send('canvas.message.changed', { epoch, changes })
  }

  function setMessage(key: ProjectKey, candidate: MessageCandidate | null): void {
    const k = keyString(key)
    if (store.set(k, candidate)) queueMessage(key, store.get(k) ?? null)
  }

  host.onNotice((kind) => send('canvas.notice', { kind }))
  talk.start((event) => {
    if (settings.talkAnimation && lease.active(clock.now()) && postRoom()) send('canvas.talk', event)
  })

  // --- failures ----------------------------------------------------------------------------
  /** Forgets which terminals were read, so the next lease reads each watched session again (W3). */
  function forgetReads(): void {
    terminalHits.clear()
    readOnce.clear()
    lastReadAt.clear()
    readState.clear()
    retryAt.clear()
  }

  /** consent_required: every timer stops and queues clear until a panel request succeeds. */
  function stopAll(): void {
    pollTimer = clearTimer(pollTimer)
    leaseTimer = clearTimer(leaseTimer)
    debounceTimer = clearTimer(debounceTimer)
    debounceFirstAt = null
    debounceKind = null
    scheduler.clear()
    hints.clear()
    hintAt.clear()
    forgetReads()
  }

  function afterFailure(): void {
    if (host.consentBlocked()) stopAll()
  }

  // --- settings ----------------------------------------------------------------------------
  async function readSettingsNow(): Promise<void> {
    const before = settings
    try {
      settings = readSettings(await deps.readSettings())
    } catch {
      // keep the previous values
    }
    settingsReadAt = clock.now()
    if (disposed) return
    const terminalTurnedOff = before.readTerminalOutput && !settings.readTerminalOutput
    const bubblesOff = settings.bubbleMode === 'off'
    if (!terminalTurnedOff && !bubblesOff) return
    scheduler.clear('terminal')
    // Turning either back on reads every watched session again.
    forgetReads()
    // Terminal text leaves the store: bubbles off drops it (fix pass 1 I8); reading off swaps in the
    // title (FR-BUBBLE-04).
    const now = clock.now()
    for (const { key: k, message } of store.all()) {
      if (message.source !== 'terminal') continue
      const view = lastViews.get(k)
      const rep = repAgents.get(k)
      const key = view ? { hostId: view.hostId, projectId: view.projectId } : null
      if (key === null) {
        store.set(k, null)
        continue
      }
      setMessage(key, !bubblesOff && rep ? candidateFor(rep, null, activityOf(rep.workspaceId), now) : null)
    }
  }

  async function readSettingsIfStale(): Promise<void> {
    if (clock.now() - settingsReadAt >= SETTINGS_REFRESH_MS) await readSettingsNow()
  }

  // --- folding -----------------------------------------------------------------------------
  function activityOf(workspaceId: string): number | null {
    return workspaceById.get(workspaceId)?.lastActivityAt ?? null
  }

  function recompute(): void {
    const folded = foldProjects({
      projects: projects ?? [],
      workspaces,
      statusKnown,
      agents: agentsCache,
      openEnabled: host.enabled('open')
    })
    openTargets = folded.openTargets
    repAgents = folded.repAgents
    const diff = diffProjects(lastViews, folded.views)
    const truncated = projectsTruncated || workspacesTruncated || statusTruncated
    const post = projectsPost(epoch, rev + 1, diff, truncated, truncated !== lastTruncated)
    if (post !== null) {
      rev += 1
      postProjects(post)
    }
    lastViews = new Map(folded.views.map((view) => [keyString(view), view]))
    viewList = folded.views
    lastTruncated = truncated
    for (const key of diff.removed) setMessage(key, null)
  }

  // --- refresh (single-flight) ---------------------------------------------------------------
  let refreshRun: Promise<void> | null = null
  let refreshKind: RefreshKind | null = null
  let refreshRetry = false

  function refresh(kind: RefreshKind, retry: boolean): Promise<void> {
    if (disposed) return Promise.reject(hostError('cancelled'))
    refreshKind = mergeKind(refreshKind, kind)
    refreshRetry = refreshRetry || retry
    if (refreshRun === null) refreshRun = refreshLoop()
    return refreshRun
  }

  async function refreshLoop(): Promise<void> {
    let failure: unknown = null
    let failed = false
    try {
      while (refreshKind !== null && !disposed) {
        const kind: RefreshKind = refreshKind
        const retry = refreshRetry
        refreshKind = null
        refreshRetry = false
        try {
          await readLists(kind, retry)
          failed = false
        } catch (error) {
          failed = true
          failure = error
        }
      }
    } finally {
      refreshRun = null
    }
    if (failed) throw failure
  }

  async function readLists(kind: RefreshKind, retry: boolean): Promise<void> {
    if (!host.enabled('projects')) return
    if (kind === 'full' || projects === null) {
      const read = readProjects(await host.call('project.list', {}, { retry }))
      projects = read.projects
      projectsTruncated = read.truncated
    }
    if (host.enabled('workspaces')) {
      const withStatus = deps.api.minor >= 7
      const read = readWorkspaces(
        await host.call('workspace.list', withStatus ? { includeStatus: true } : {}, { retry })
      )
      workspaces = read.workspaces
      workspacesTruncated = read.truncated
      statusTruncated = read.statusTruncated
      statusKnown = withStatus && !read.statusTruncated
    } else {
      workspaces = []
      workspacesTruncated = false
      statusTruncated = false
      statusKnown = false
    }
    workspaceById = new Map(workspaces.map((w) => [w.id, w]))
    workspacesLoaded = true
    fetchedAt = clock.now()
    if (disposed) return
    recompute()
    planAgents()
    planReads()
    pruneReadState()
  }

  /** Drops hints of workspaces and read state of terminals the host no longer lists (I7). */
  function pruneReadState(): void {
    for (const id of [...hints.keys()]) {
      if (!workspaceById.has(id)) {
        hints.delete(id)
        hintAt.delete(id)
      }
    }
    const terminals = new Set<string>()
    for (const entry of agentsCache.values()) {
      if (!entry.ok) continue
      for (const agent of entry.agents) if (agent.terminalId !== null) terminals.add(agent.terminalId)
    }
    for (const map of [lastReadAt, readState, retryAt]) {
      for (const id of [...map.keys()]) if (!terminals.has(id) && !readsPending.has(id)) map.delete(id)
    }
    for (const id of [...readOnce]) if (!terminals.has(id) && !readsPending.has(id)) readOnce.delete(id)
    for (const id of [...terminalHits]) if (!terminals.has(id)) terminalHits.delete(id)
  }

  // --- agents.list (N3) --------------------------------------------------------------------
  function planAgents(): void {
    if (disposed || host.consentBlocked()) return
    if (!host.enabled('agents')) {
      if (agentsCache.size > 0) {
        agentsCache.clear()
        recompute()
      }
      return
    }
    const now = clock.now()
    const watched = new Set(lease.messageKeys(now).keys())
    const needed = neededWorkspaces(workspaces, openTargets, watched, hints)
    const neededSet = new Set(needed)
    let dropped = false
    for (const id of [...agentsCache.keys()]) {
      if (!neededSet.has(id)) {
        agentsCache.delete(id)
        dropped = true
      }
    }
    if (dropped) recompute()

    for (const id of needed) {
      if (agentsPending.has(id)) continue
      const entry = agentsCache.get(id)
      const hintedAt = hintAt.get(id)
      // Fresh enough when younger than a poll minus the event debounce: host latency before the
      // planning pass must not push a refresh past the next poll (fix pass 2 N1).
      const fresh = entry !== undefined && now - entry.at < SNAPSHOT_POLL_MS - EVENT_DEBOUNCE_MS
      if (fresh && (hintedAt === undefined || entry.at >= hintedAt)) continue
      const hint = hints.get(id)
      const state = workspaceById.get(id)?.state
      const priority: Priority =
        hint === 'blocked' || hint === 'waiting' || state === 'permission'
          ? 0
          : hint === 'working' || state === 'working'
            ? 1
            : 3
      agentsPending.add(id)
      // Stamped with the planned time, so the next poll finds it stale even with host latency (W6).
      const plannedAt = now
      const job = scheduler
        .enqueue({
          lane: 'agents',
          id,
          priority,
          run: () => host.call('agents.list', { workspaceId: id }, { retry: false })
        })
        .then(
          (result) => {
            agentsCache.set(id, { ok: true, agents: readAgents(result), at: plannedAt })
            return true
          },
          (error: unknown) => {
            const code = errorCode(error)
            if (code === 'cancelled') return false
            // rate_limited keeps the last value (§7.3)
            if (code !== 'rate_limited' || !agentsCache.has(id)) agentsCache.set(id, { ok: false, at: plannedAt })
            afterFailure()
            return true
          }
        )
        .then((changed) => {
          agentsPending.delete(id)
          if (!changed || disposed) return
          recompute()
          planReads()
        })
      agentJobs.add(job)
      void job.then(() => agentJobs.delete(job))
    }
  }

  /** The SNAPSHOT_AGENTS_WAIT_MS timers of pending snapshots; dispose ends them (W4). */
  const agentWaits = new Map<unknown, () => void>()

  async function waitForAgents(): Promise<void> {
    if (agentJobs.size === 0 || disposed) return
    let handle: unknown = null
    const timeout = new Promise<void>((resolve) => {
      handle = clock.setTimeout(() => {
        agentWaits.delete(handle)
        resolve()
      }, SNAPSHOT_AGENTS_WAIT_MS)
      agentWaits.set(handle, resolve)
    })
    await Promise.race([Promise.allSettled([...agentJobs]), timeout])
    agentWaits.delete(handle)
    clearTimer(handle)
  }

  // --- terminal.read and messages (N4, N5, N6) ---------------------------------------------
  /** Every agents entry of the project's workspaces is in and none failed. */
  function agentsSettled(k: string): boolean {
    const view = lastViews.get(k)
    if (!view) return true
    const entries = view.workspaceIds.map((id) => agentsCache.get(id)).filter((e) => e !== undefined)
    return entries.length > 0 && entries.every((e) => e.ok)
  }

  function planReads(): void {
    if (disposed || host.consentBlocked() || settings.bubbleMode === 'off') return
    const now = clock.now()
    const reading = host.enabled('terminal') && settings.readTerminalOutput
    for (const [k, { key, hover }] of lease.messageKeys(now)) {
      const rep = repAgents.get(k)
      if (!rep) {
        if (store.get(k) && agentsSettled(k)) setMessage(key, null)
        continue
      }
      const terminalId = rep.agent.terminalId
      if (!reading || terminalId === null) {
        setMessage(key, candidateFor(rep, null, activityOf(rep.workspaceId), now))
        continue
      }
      const due =
        !readsPending.has(terminalId) &&
        (retryAt.get(terminalId) ?? -Infinity) <= now &&
        (terminalHits.has(terminalId) ||
          !readOnce.has(terminalId) ||
          readState.get(terminalId) !== rep.agent.state ||
          (rep.agent.state === 'working' &&
            now - (lastReadAt.get(terminalId) ?? -Infinity) >= TERMINAL_READ_MIN_INTERVAL_MS))
      if (!due) {
        // W2: the text stays, but agent and attention follow the current session. Only those two
        // change: the stored state stays, so the first text of a new state still gets its
        // stateStartedAt (fix pass 2 N4).
        const stored = store.get(k)
        if (stored) {
          const text = stored.source === 'terminal' ? stored.text : null
          const candidate = candidateFor(rep, text, activityOf(rep.workspaceId), now)
          if (candidate !== null && candidate.text === stored.text) {
            if (store.restyle(k, candidate.agent, candidate.attention)) queueMessage(key, store.get(k) ?? null)
          } else {
            setMessage(key, candidate)
          }
        }
        continue
      }
      terminalHits.delete(terminalId)
      readOnce.add(terminalId)
      lastReadAt.set(terminalId, now)
      readsPending.add(terminalId)
      const attention = rep.agent.state === 'blocked' || rep.agent.state === 'waiting'
      const priority: Priority = attention ? 0 : rep.agent.state === 'working' ? 1 : hover ? 2 : 3
      /** State the read was parsed for; set when the job starts. */
      let usedState: string | null = null
      let succeeded = false
      void scheduler
        .enqueue({
          lane: 'terminal',
          id: terminalId,
          priority,
          // The raw lines stay inside this function; only the parsed message leaves it.
          run: async () => {
            // needsPerson from the session as it is when the read starts, not when it was planned (W2).
            const current = repAgents.get(k)
            const state = current?.agent.terminalId === terminalId ? current.agent.state : rep.agent.state
            readState.set(terminalId, state)
            usedState = state
            const result = await host.call(
              'terminal.read',
              { terminalId, maxLines: TERMINAL_READ_LINES },
              { retry: false }
            )
            return extractMessage(readTerminalLines(result), { needsPerson: state === 'blocked' || state === 'waiting' })
          }
        })
        .then(
          (parsed) => {
            succeeded = true
            retryAt.delete(terminalId)
            const current = repAgents.get(k)
            if (disposed || settings.bubbleMode === 'off' || current?.agent.terminalId !== terminalId) return
            const text = settings.readTerminalOutput ? parsed : null
            setMessage(key, candidateFor(current, text, activityOf(current.workspaceId), clock.now()))
          },
          (error: unknown) => {
            const code = errorCode(error)
            if (code === 'cancelled') {
              readOnce.delete(terminalId)
              return
            }
            if (actionFor(code) !== 'feature_off') {
              // W1: the trigger stays; the retry waits the minimum interval or the method's pause.
              terminalHits.add(terminalId)
              const at = clock.now()
              lastReadAt.set(terminalId, at)
              retryAt.set(terminalId, Math.max(at + TERMINAL_READ_MIN_INTERVAL_MS, host.pausedUntil('terminal.read')))
            }
            // After the restore, so stopAll()'s forgetReads() wins on consent_required.
            afterFailure()
            const current = repAgents.get(k)
            if (disposed || !current || store.get(k)) return
            setMessage(key, candidateFor(current, null, activityOf(current.workspaceId), clock.now()))
          }
        )
        .then(() => {
          readsPending.delete(terminalId)
          // The session changed state while the read ran: read again for the new state now, not
          // after the next poll (fix pass 2 N2).
          const current = repAgents.get(k)
          if (succeeded && !disposed && current?.agent.terminalId === terminalId && current.agent.state !== usedState) {
            planReads()
          }
        })
    }
  }

  // --- timers: poll, events, lease -----------------------------------------------------------
  function ensurePoll(): void {
    if (pollTimer !== null || disposed || host.consentBlocked()) return
    pollTimer = clock.setTimeout(() => {
      pollTimer = null
      if (!lease.active(clock.now()) || host.consentBlocked()) return
      ensurePoll()
      refresh('full', false).catch(afterFailure)
    }, SNAPSHOT_POLL_MS)
  }

  function scheduleRefresh(kind: RefreshKind): void {
    const now = clock.now()
    debounceKind = mergeKind(debounceKind, kind)
    if (debounceFirstAt === null) debounceFirstAt = now
    const due = Math.min(now + EVENT_DEBOUNCE_MS, debounceFirstAt + STATUS_MAX_LAG_MS / 2)
    debounceTimer = clearTimer(debounceTimer)
    debounceTimer = clock.setTimeout(() => {
      const runKind = debounceKind ?? 'status'
      debounceTimer = null
      debounceFirstAt = null
      debounceKind = null
      if (!lease.active(clock.now()) || host.consentBlocked()) return
      refresh(runKind, false).catch(afterFailure)
    }, Math.max(0, due - now))
  }

  function endLease(): void {
    pollTimer = clearTimer(pollTimer)
    debounceTimer = clearTimer(debounceTimer)
    debounceFirstAt = null
    debounceKind = null
    scheduler.clear()
    hints.clear()
    hintAt.clear()
    forgetReads()
  }

  function armLease(): void {
    leaseTimer = clearTimer(leaseTimer)
    if (disposed) return
    const now = clock.now()
    const until = lease.expiresAt(now)
    if (until === null) return endLease()
    leaseTimer = clock.setTimeout(() => {
      leaseTimer = null
      if (lease.active(clock.now())) armLease()
      else endLease()
    }, until - now)
  }

  // --- requests ----------------------------------------------------------------------------
  function logStart(): void {
    if (started) return
    started = true
    deps.log(`start api=${deps.api.major}.${deps.api.minor} caps=${deps.granted.join(',')} talk=${talk.kind}`)
  }

  function features(): Features {
    return {
      projects: host.enabled('projects'),
      open: host.enabled('open'),
      agents: host.enabled('agents'),
      terminal: host.enabled('terminal'),
      leftSidebarToggle: host.enabled('leftSidebar'),
      talkSource: talk.kind
    }
  }

  function buildSnapshot(): Snapshot {
    const on = host.enabled('projects')
    const messages: Snapshot['messages'] = []
    if (on) {
      for (const { key: k, message } of store.all()) {
        const view = lastViews.get(k)
        if (view) messages.push({ key: { hostId: view.hostId, projectId: view.projectId }, message })
      }
    }
    return {
      epoch,
      rev,
      fetchedAt: fetchedAt ?? clock.now(),
      projects: on ? viewList : [],
      truncated: on ? lastTruncated : false,
      messages,
      features: features()
    }
  }

  function resumeIfLeased(): void {
    if (disposed || host.consentBlocked() || !lease.active(clock.now())) return
    if (leaseTimer === null) armLease()
    ensurePoll()
  }

  return {
    async snapshot(_panelId) {
      logStart()
      await readSettingsIfStale()
      if (host.enabled('projects')) {
        try {
          await refresh('full', true)
        } catch (error) {
          const code = errorCode(error)
          afterFailure()
          if (!(code === 'rate_limited' && snapshotted)) throw hostError(code)
        }
        await waitForAgents()
        // I6: without a lease nobody watches the rest; jobs not started yet are dropped.
        if (!lease.active(clock.now())) scheduler.clear('agents')
      }
      snapshotted = true
      resumeIfLeased()
      return buildSnapshot()
    },

    async watch(panelId, input) {
      if (disposed) throw hostError('cancelled')
      logStart()
      const leaseUntil = lease.renew(panelId, sanitizeWatch(input), clock.now())
      if (!host.consentBlocked()) armLease()
      ensurePoll()
      await readSettingsIfStale()
      planAgents()
      planReads()
      return { leaseUntil, rev, epoch }
    },

    async open(input): Promise<OpenResult> {
      logStart()
      const key = sanitizeKey(input)
      if (key === null) return { opened: false, reason: 'no_workspace' }
      const k = keyString(key)
      let target = openTargets.get(k)
      if (target === undefined && !workspacesLoaded && host.enabled('projects')) {
        try {
          await refresh('full', false)
        } catch (error) {
          afterFailure()
          throw hostError(errorCode(error))
        }
        target = openTargets.get(k)
      }
      if (target === undefined) return { opened: false, reason: 'no_workspace' }
      try {
        await host.call('workspace.open', { workspaceId: target }, { retry: false })
        return { opened: true, workspaceId: target }
      } catch (error) {
        const code = errorCode(error)
        if (!host.enabled('open')) recompute()
        if (code === 'capability_denied') return { opened: false, reason: 'not_granted' }
        if (code === 'not_permitted') return { opened: false, reason: 'needs_desktop' }
        afterFailure()
        throw hostError(code)
      }
    },

    async toggleLeftSidebar() {
      logStart()
      if (!host.enabled('leftSidebar')) return { ran: false }
      try {
        await host.call('commands.run', { action: 'sidebar.left.toggle' }, { retry: false })
        return { ran: true }
      } catch (error) {
        const code = errorCode(error)
        if (code === 'not_permitted' || code === 'capability_denied') return { ran: false }
        afterFailure()
        throw hostError(code)
      }
    },

    onEvent(name, payload) {
      if (disposed) return
      const now = clock.now()
      // I10: no lease → ignored, no read.
      if (!lease.active(now) || host.consentBlocked()) return
      if (name === 'agent.status.changed') {
        const event = readAgentEvent(payload)
        if (event.terminalId !== null && event.workspaceId !== null) {
          terminalWorkspace.delete(event.terminalId)
          terminalWorkspace.set(event.terminalId, event.workspaceId)
          if (terminalWorkspace.size > TERMINAL_MAP_MAX) {
            terminalWorkspace.delete(terminalWorkspace.keys().next().value as string)
          }
        }
        if (event.workspaceId !== null && event.state !== null) {
          hints.set(event.workspaceId, event.state)
          hintAt.set(event.workspaceId, now)
        }
        if (event.terminalId !== null) terminalHits.add(event.terminalId)
        scheduleRefresh('status')
      } else {
        scheduleRefresh('full')
      }
    },

    onHook(name, event) {
      // Synchronous copy only; never throws into Orca's prompt or tool path (X3, X4, I9).
      try {
        if (name === 'agent.prompt.before') hookTalk?.onPrompt(event)
        else hookTalk?.onTool(event)
      } catch {
        // A malformed event is ignored.
      }
    },

    onSettingsChanged() {
      if (disposed) return
      void readSettingsNow().then(() => planReads())
    },

    dispose() {
      disposed = true
      pollTimer = clearTimer(pollTimer)
      leaseTimer = clearTimer(leaseTimer)
      debounceTimer = clearTimer(debounceTimer)
      messageTimer = clearTimer(messageTimer)
      postTimer = clearTimer(postTimer)
      const waits = [...agentWaits]
      agentWaits.clear()
      for (const [handle, resolve] of waits) {
        clock.clearTimeout(handle)
        resolve()
      }
      scheduler.dispose()
      host.dispose()
      talk.stop()
    }
  }
}
