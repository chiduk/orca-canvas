// Test doubles for the worker (design §7.11). Not a test file: imported by src/worker/*.test.ts.
// Worker tests use these instead of `orca/testing.mountWorker` (E7).
import type { PluginPanelEvents } from 'orca'
import type { Clock } from '../../shared/clock'
import type { WorkerDeps } from '../deps'
import { hostError, type HostCode } from '../errors'

type Timer = { id: number; at: number; seq: number; fn: () => void }

/** Lets every pending promise reaction run (one real macrotask turn). */
export function flush(): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 0))
}

export class FakeClock implements Clock {
  private current: number
  private timers: Timer[] = []
  private nextId = 1
  private seq = 0

  constructor(start = 1_000_000) {
    this.current = start
  }

  now(): number {
    return this.current
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++
    this.timers.push({ id, at: this.current + Math.max(0, ms), seq: this.seq++, fn })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((t) => t.id !== handle)
  }

  pending(): number {
    return this.timers.length
  }

  /** Runs due timers in time order, flushing microtasks after each, then lands on now + ms. */
  async advance(ms: number): Promise<void> {
    const target = this.current + ms
    await flush()
    for (;;) {
      const due = this.timers
        .filter((t) => t.at <= target)
        .sort((a, b) => a.at - b.at || a.seq - b.seq)[0]
      if (!due) break
      this.timers = this.timers.filter((t) => t !== due)
      this.current = Math.max(this.current, due.at)
      due.fn()
      await flush()
    }
    this.current = target
    await flush()
  }
}

type Responder = unknown | ((params: unknown) => unknown)

export const ALL_METHODS = [
  'project.list',
  'workspace.list',
  'agents.list',
  'terminal.read',
  'workspace.open',
  'commands.run'
] as const

export const ALL_GRANTS = [
  'workspace:read',
  'workspace:write',
  'agent:read',
  'terminal:read',
  'storage:own',
  'settings:own'
] as const

export type FakeHostOptions = {
  api?: { major: number; minor: number }
  granted?: readonly string[]
  methods?: readonly string[]
  settings?: Record<string, unknown>
  random?: () => number
}

export class FakeHost {
  readonly clock: FakeClock
  readonly calls: { method: string; params: unknown; at: number }[] = []
  readonly posts: { event: keyof PluginPanelEvents; payload: unknown }[] = []
  readonly logs: string[] = []
  settings: Record<string, unknown>
  readonly deps: WorkerDeps
  private responders = new Map<string, Responder>()
  private latencies = new Map<string, number>()

  constructor(options: FakeHostOptions = {}, clock = new FakeClock()) {
    this.clock = clock
    this.settings = options.settings ?? {}
    const methods = new Set(options.methods ?? ALL_METHODS)
    this.respond('project.list', { projects: [], truncated: false })
    this.respond('workspace.list', { workspaces: [], truncated: false, statusTruncated: false })
    this.respond('agents.list', { agents: [] })
    this.respond('terminal.read', { lines: [], truncated: false })
    this.respond('workspace.open', {})
    this.respond('commands.run', { ran: true })
    this.deps = {
      api: options.api ?? { major: 1, minor: 10 },
      granted: options.granted ?? ALL_GRANTS,
      has: (method) => methods.has(method),
      call: (method, params, callOptions) => this.call(method, params, callOptions?.signal),
      post: (event, payload) => {
        this.posts.push({ event, payload })
      },
      readSettings: async () => ({ ...this.settings }),
      log: (line) => {
        this.logs.push(line)
      },
      clock,
      random: options.random ?? (() => 0.5)
    }
  }

  /** A value, or a function of the params returning a value or a promise (it may throw). */
  respond(method: string, value: Responder): void {
    this.responders.set(method, value)
  }

  /** Every later call of `method` rejects with `code` until `respond` replaces it. */
  fail(method: string, code: HostCode, retryAfterMs?: number): void {
    this.respond(method, () => {
      const error = hostError(code) as Error & { code: HostCode; retryAfterMs?: number }
      if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs
      throw error
    })
  }

  /** Every later call of `method` answers `ms` (fake-clock) after it is made. */
  latency(method: string, ms: number): void {
    this.latencies.set(method, ms)
  }

  countOf(method: string, sinceMs?: number): number {
    return this.calls.filter((c) => c.method === method && (sinceMs === undefined || c.at >= sinceMs))
      .length
  }

  postsOf<K extends keyof PluginPanelEvents>(event: K): PluginPanelEvents[K][] {
    return this.posts.filter((p) => p.event === event).map((p) => p.payload as PluginPanelEvents[K])
  }

  private async call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    this.calls.push({ method, params, at: this.clock.now() })
    const delay = this.latencies.get(method) ?? 0
    if (delay > 0) await new Promise<void>((resolve) => this.clock.setTimeout(resolve, delay))
    const responder = this.responders.get(method)
    const result = typeof responder === 'function' ? (responder as (p: unknown) => unknown)(params) : responder
    if (!signal) return result
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(hostError('cancelled')), { once: true })
      Promise.resolve(result).then(resolve, reject)
    })
  }
}
