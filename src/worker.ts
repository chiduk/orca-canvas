// The plugin worker (SRS §3.2, design §7.1): a thin adapter from Orca's worker API to the core in
// src/worker/core.ts. It never writes the layout; the panel owns `canvas.v1`. No state survives
// outside createCanvasWorker: a restarted worker rebuilds from the host (W8, R2).
import type { OrcaWorkerApi } from 'orca/worker'
import { systemClock } from './shared/clock'
import { createCanvasWorker } from './worker/core'
import type { CanvasWorker, WorkerDeps } from './worker/deps'

// Methods newer than the installed typings are called loosely; the core guards each one with
// `has(name)`, the granted capabilities and `api.minor` first (host-client.ts).
type LooseCaller = {
  call(name: string, params?: unknown, options?: { signal?: AbortSignal }): Promise<unknown>
}

let worker: CanvasWorker | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const loose = orca.host as unknown as LooseCaller
  const deps: WorkerDeps = {
    api: { major: orca.api.major, minor: orca.api.minor },
    granted: orca.grantedCapabilities,
    has: (method) => orca.host.has(method),
    call: (method, params, options) => loose.call(method, params, options),
    post: (event, payload) => orca.panels.post(event, payload),
    readSettings: () => orca.settings.get(),
    log: (line) => orca.log(line),
    clock: systemClock,
    random: () => Math.random(),
    talkHooks: typeof (orca as { hooks?: { on?: unknown } }).hooks?.on === 'function'
  }
  const core = createCanvasWorker(deps)
  worker = core
  // `orca plugin dev request` has no panel; its requests share the id 'dev'.
  const panelId = (context: { panel?: { id?: string } } | undefined) => context?.panel?.id ?? 'dev'

  orca.panels.handle('canvas.snapshot', (_input, context) => core.snapshot(panelId(context)))
  orca.panels.handle('canvas.watch', (input, context) => core.watch(panelId(context), input))
  orca.panels.handle('canvas.open', (input) => core.open(input))
  orca.panels.handle('canvas.toggleLeftSidebar', () => core.toggleLeftSidebar())

  orca.events.on('agent.status.changed', (payload) => core.onEvent('agent.status.changed', payload))
  orca.events.on('workspace.created', (payload) => core.onEvent('workspace.created', payload))
  orca.events.on('workspace.removed', (payload) => core.onEvent('workspace.removed', payload))

  // Talk (FR-TALK): observe only. Each handler copies the event synchronously and hands it on
  // unchanged — never rewrites, denies or awaits (X3, X4, I9). Orca waits at most 2 s for a hook
  // and passes on a throw; core.onHook does not throw.
  if (deps.talkHooks) {
    orca.hooks.on('agent.prompt.before', (event, next) => {
      core.onHook('agent.prompt.before', event)
      return next(event)
    })
    orca.hooks.on('agent.tool.before', (event, next) => {
      core.onHook('agent.tool.before', event)
      return next(event)
    })
  }

  const settings = orca.settings as { onDidChange?: unknown }
  if (typeof settings.onDidChange === 'function') {
    try {
      orca.settings.onDidChange(() => core.onSettingsChanged())
    } catch {
      // Settings are re-read every SETTINGS_REFRESH_MS anyway (OI-14).
    }
  }
}

/** Clears every timer (W8). */
export function deactivate(): void {
  worker?.dispose()
  worker = null
}
