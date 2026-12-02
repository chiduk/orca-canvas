// What the worker core needs from Orca, injected so tests run it against a FakeHost (design §7.11).
import type { PluginPanelEvents } from 'orca'
import type { OpenResult, Snapshot, WatchOutput } from '../protocol'
import type { Clock } from '../shared/clock'

export type WorkerDeps = {
  api: { major: number; minor: number }
  granted: readonly string[]
  has(method: string): boolean
  call(method: string, params?: unknown, options?: { signal?: AbortSignal }): Promise<unknown>
  post<K extends keyof PluginPanelEvents>(event: K, payload: PluginPanelEvents[K]): void
  readSettings(): Promise<unknown>
  log(line: string): void
  clock: Clock
  random(): number
  /** The adapter registered agent.prompt.before / agent.tool.before: talk comes from hooks. */
  talkHooks?: boolean
}

export type CanvasWorker = {
  snapshot(panelId: string): Promise<Snapshot>
  watch(panelId: string, input: unknown): Promise<WatchOutput>
  open(key: unknown): Promise<OpenResult>
  toggleLeftSidebar(): Promise<{ ran: boolean }>
  onEvent(name: 'agent.status.changed' | 'workspace.created' | 'workspace.removed', payload: unknown): void
  /** A hook event, forwarded synchronously by the adapter (observe only). */
  onHook(name: 'agent.prompt.before' | 'agent.tool.before', event: unknown): void
  onSettingsChanged(): void
  dispose(): void
}
