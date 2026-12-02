// Guarded host calls (design §7.4): feature flags, pause on rate_limited, in-flight coalescing,
// per-call timeout (N11), unavailable backoff, and the §7.15 log lines for failures.
import { HOST_CALL_TIMEOUT_MS, RATE_LIMIT_NOTICE_AFTER, RETRY_BASE_MS, RETRY_MAX } from '../constants'
import type { WorkerDeps } from './deps'
import { actionFor, backoffDelay, errorCode, hostError, retryAfterMs, type HostCode } from './errors'

export type Feature = 'projects' | 'workspaces' | 'agents' | 'terminal' | 'open' | 'leftSidebar'

export const METHOD_FEATURE: Readonly<Record<string, Feature>> = {
  'project.list': 'projects',
  'workspace.list': 'workspaces',
  'agents.list': 'agents',
  'terminal.read': 'terminal',
  'workspace.open': 'open',
  'commands.run': 'leftSidebar'
}

export type CallOptions = { retry: boolean; timeoutMs?: number }

export type HostClient = {
  /** Rejects with a coded error. Order: feature off → the code that turned it off (capability_denied
   *  when it was never on) without calling; paused →
   *  rate_limited without calling; identical (method + JSON params) in-flight call → shared promise;
   *  else host.call with an AbortSignal timeout (HOST_CALL_TIMEOUT_MS → code 'timeout'). */
  call(method: string, params: unknown, options: CallOptions): Promise<unknown>
  enabled(feature: Feature): boolean
  pausedUntil(method: string): number
  /** True while consent_required was the last answer; cleared by any success. */
  consentBlocked(): boolean
  onNotice(listener: (kind: 'delayed' | 'recovered') => void): void
  /** Clears pending retry and timeout timers, aborts live calls and rejects their callers with
   *  'cancelled' (W8). */
  dispose(): void
}

export function createHostClient(deps: WorkerDeps): HostClient {
  const { clock } = deps
  const granted = (kind: string) => deps.granted.includes(kind)
  const has = (method: string) => deps.has(method)
  const features: Record<Feature, boolean> = {
    projects: has('project.list') && granted('workspace:read'),
    workspaces: has('workspace.list') && granted('workspace:read'),
    agents: has('agents.list') && granted('agent:read') && deps.api.minor >= 10,
    terminal: has('terminal.read') && granted('terminal:read'),
    open: has('workspace.open') && granted('workspace:write'),
    leftSidebar: has('commands.run') && granted('workspace:write')
  }
  /** Code that turned a feature off during the run; later calls reject with it (e.g. not_permitted). */
  const offCodes = new Map<Feature, HostCode>()
  const paused = new Map<string, number>()
  const inFlight = new Map<string, Promise<unknown>>()
  const timers = new Set<unknown>()
  /** Pending backoff waits and live attempts, settled with 'cancelled' on dispose. */
  const cancellers = new Set<() => void>()
  const listeners: ((kind: 'delayed' | 'recovered') => void)[] = []
  let consent = false
  /** rate_limited in a row, per method (a success of another method does not reset it). */
  const rateStreak = new Map<string, number>()
  /** Methods whose streak reached RATE_LIMIT_NOTICE_AFTER and have not succeeded since. */
  const delayedMethods = new Set<string>()
  let delayedPosted = false
  let disposed = false

  function notice(kind: 'delayed' | 'recovered'): void {
    for (const listener of listeners) listener(kind)
  }

  function featureOff(feature: Feature, code: HostCode): void {
    features[feature] = false
    if (offCodes.has(feature)) return
    offCodes.set(feature, code)
    deps.log(`feature.off name=${feature} code=${code}`)
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const cancel = () => reject(hostError('cancelled'))
      cancellers.add(cancel)
      const handle = clock.setTimeout(() => {
        timers.delete(handle)
        cancellers.delete(cancel)
        resolve()
      }, ms)
      timers.add(handle)
    })
  }

  function attempt(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const controller = new AbortController()
    return new Promise((resolve, reject) => {
      const cancel = () => {
        controller.abort()
        reject(hostError('cancelled'))
      }
      cancellers.add(cancel)
      const handle = clock.setTimeout(() => {
        timers.delete(handle)
        cancellers.delete(cancel)
        controller.abort()
        reject(hostError('timeout'))
      }, timeoutMs)
      timers.add(handle)
      const settle = () => {
        clock.clearTimeout(handle)
        timers.delete(handle)
        cancellers.delete(cancel)
      }
      deps.call(method, params, { signal: controller.signal }).then(
        (value) => {
          settle()
          resolve(value)
        },
        (error: unknown) => {
          settle()
          reject(error)
        }
      )
    })
  }

  function onSuccess(method: string): void {
    consent = false
    rateStreak.delete(method)
    delayedMethods.delete(method)
    if (delayedPosted && delayedMethods.size === 0) {
      delayedPosted = false
      notice('recovered')
    }
  }

  /** Applies §7.3 for one failed attempt; returns the normalized code. */
  function onFailure(method: string, error: unknown, startedAt: number, attemptNo: number): HostCode {
    const code = errorCode(error)
    if (code === 'cancelled') return code
    if (code === 'rate_limited') {
      const delay = retryAfterMs(error) ?? RETRY_BASE_MS
      paused.set(method, clock.now() + delay)
      const streak = (rateStreak.get(method) ?? 0) + 1
      rateStreak.set(method, streak)
      deps.log(`call.rate method=${method} retryAfterMs=${delay} streak=${streak}`)
      if (streak >= RATE_LIMIT_NOTICE_AFTER) {
        delayedMethods.add(method)
        if (!delayedPosted) {
          delayedPosted = true
          notice('delayed')
        }
      }
      return code
    }
    deps.log(`call.fail method=${method} code=${code} ms=${clock.now() - startedAt} attempt=${attemptNo}`)
    if (code === 'consent_required') consent = true
    const feature = METHOD_FEATURE[method]
    if (actionFor(code) === 'feature_off' && feature) {
      featureOff(feature, code)
      // A method that is off will never succeed again; it must not hold `recovered` back.
      for (const [m, f] of Object.entries(METHOD_FEATURE)) {
        if (f !== feature) continue
        rateStreak.delete(m)
        delayedMethods.delete(m)
      }
    }
    return code
  }

  async function run(method: string, params: unknown, options: CallOptions): Promise<unknown> {
    const timeoutMs = options.timeoutMs ?? HOST_CALL_TIMEOUT_MS
    for (let n = 0; ; n++) {
      const startedAt = clock.now()
      try {
        const value = await attempt(method, params, timeoutMs)
        onSuccess(method)
        return value
      } catch (error) {
        const code = onFailure(method, error, startedAt, n)
        if (code === 'unavailable' && options.retry && n < RETRY_MAX && !disposed) {
          await wait(backoffDelay(n))
          if (disposed) throw hostError('cancelled')
          continue
        }
        throw hostError(code)
      }
    }
  }

  return {
    call(method, params, options) {
      if (disposed) return Promise.reject(hostError('cancelled'))
      const feature = METHOD_FEATURE[method]
      if (feature && !features[feature]) {
        return Promise.reject(hostError(offCodes.get(feature) ?? 'capability_denied'))
      }
      if ((paused.get(method) ?? 0) > clock.now()) return Promise.reject(hostError('rate_limited'))
      const key = `${method}\n${JSON.stringify(params ?? null)}`
      const existing = inFlight.get(key)
      if (existing) return existing
      const promise = run(method, params, options)
      inFlight.set(key, promise)
      const clear = () => {
        if (inFlight.get(key) === promise) inFlight.delete(key)
      }
      promise.then(clear, clear)
      return promise
    },
    enabled: (feature) => features[feature],
    pausedUntil: (method) => paused.get(method) ?? 0,
    consentBlocked: () => consent,
    onNotice(listener) {
      listeners.push(listener)
    },
    dispose() {
      disposed = true
      for (const handle of timers) clock.clearTimeout(handle)
      timers.clear()
      const cancels = [...cancellers]
      cancellers.clear()
      for (const cancel of cancels) cancel()
    }
  }
}
