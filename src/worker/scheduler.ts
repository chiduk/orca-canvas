// Budgets and a priority queue for agents.list and terminal.read (design §7.5; SRS N3, N4, N6).
// A job starts when running < concurrency and starts in the last windowMs < limit; otherwise one
// timer waits for the oldest start to leave the window. Order: effective priority, then FIFO, where
// a job's effective priority drops by one for every windowMs it has waited (aging, fix pass 1 W5),
// so a steady stream of urgent jobs cannot starve the rest. Jobs are never dropped for budget
// reasons.
import type { Clock } from '../shared/clock'
import { hostError } from './errors'

export type Lane = 'agents' | 'terminal'
/** 0 attention, 1 working, 2 pointer over, 3 other */
export type Priority = 0 | 1 | 2 | 3
export type Job<T> = { lane: Lane; id: string; priority: Priority; run(): Promise<T> }
export type LaneLimits = { limit: number; windowMs: number; concurrency: number }

export type Scheduler = {
  /** Same lane + id already queued or running → the existing promise (priority raised to the more
   *  urgent of the two). Otherwise queued; never dropped for budget reasons (N6). */
  enqueue<T>(job: Job<T>): Promise<T>
  /** Rejects every queued job (of `lane`, or of every lane) with code 'cancelled'; running jobs
   *  finish. */
  clear(lane?: Lane): void
  queued(lane: Lane): number
  /** total starts, for tests */
  started(lane: Lane): number
  dispose(): void
}

type Entry = {
  id: string
  priority: Priority
  seq: number
  enqueuedAt: number
  run: () => Promise<unknown>
  promise: Promise<unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

type LaneState = {
  limits: LaneLimits
  queue: Entry[]
  running: Map<string, Promise<unknown>>
  starts: number[]
  started: number
  timer: unknown
}

const LANES: readonly Lane[] = ['agents', 'terminal']

export function createScheduler(
  clock: Clock,
  lanes: Readonly<Record<Lane, LaneLimits>>,
  onWait?: (lane: Lane, queued: number) => void
): Scheduler {
  const state = {} as Record<Lane, LaneState>
  for (const lane of LANES) {
    state[lane] = { limits: lanes[lane], queue: [], running: new Map(), starts: [], started: 0, timer: null }
  }
  let seq = 0
  let disposed = false

  function pump(lane: Lane): void {
    if (disposed) return
    const s = state[lane]
    const now = clock.now()
    s.starts = s.starts.filter((at) => at > now - s.limits.windowMs)
    const effective = (e: Entry) => e.priority - Math.floor((now - e.enqueuedAt) / s.limits.windowMs)
    while (s.queue.length > 0 && s.running.size < s.limits.concurrency && s.starts.length < s.limits.limit) {
      let best = 0
      for (let i = 1; i < s.queue.length; i++) {
        const a = effective(s.queue[i])
        const b = effective(s.queue[best])
        if (a < b || (a === b && s.queue[i].seq < s.queue[best].seq)) best = i
      }
      const [entry] = s.queue.splice(best, 1)
      start(lane, entry, now)
    }
    if (s.queue.length > 0 && s.starts.length >= s.limits.limit && s.timer === null) {
      onWait?.(lane, s.queue.length)
      const wait = Math.max(0, s.starts[0] + s.limits.windowMs - now)
      s.timer = clock.setTimeout(() => {
        s.timer = null
        pump(lane)
      }, wait)
    }
  }

  function start(lane: Lane, entry: Entry, now: number): void {
    const s = state[lane]
    s.starts.push(now)
    s.started += 1
    s.running.set(entry.id, entry.promise)
    let result: Promise<unknown>
    try {
      result = entry.run()
    } catch (error) {
      result = Promise.reject(error)
    }
    result
      .then(entry.resolve, entry.reject)
      .then(() => {
        s.running.delete(entry.id)
        pump(lane)
      })
  }

  function clearLane(lane: Lane): void {
    const s = state[lane]
    const queue = s.queue
    s.queue = []
    for (const entry of queue) entry.reject(hostError('cancelled'))
    if (s.timer !== null) {
      clock.clearTimeout(s.timer)
      s.timer = null
    }
  }

  return {
    enqueue<T>(job: Job<T>): Promise<T> {
      if (disposed) return Promise.reject(hostError('cancelled'))
      const s = state[job.lane]
      const running = s.running.get(job.id)
      if (running) return running as Promise<T>
      const queued = s.queue.find((e) => e.id === job.id)
      if (queued) {
        if (job.priority < queued.priority) queued.priority = job.priority
        return queued.promise as Promise<T>
      }
      let resolve: (value: unknown) => void = () => {}
      let reject: (error: unknown) => void = () => {}
      const promise = new Promise<unknown>((res, rej) => {
        resolve = res
        reject = rej
      })
      s.queue.push({
        id: job.id,
        priority: job.priority,
        seq: seq++,
        enqueuedAt: clock.now(),
        run: job.run,
        promise,
        resolve,
        reject
      })
      pump(job.lane)
      return promise as Promise<T>
    },
    clear(lane) {
      for (const l of lane ? [lane] : LANES) clearLane(l)
    },
    queued: (lane) => state[lane].queue.length,
    started: (lane) => state[lane].started,
    dispose() {
      for (const lane of LANES) clearLane(lane)
      disposed = true
    }
  }
}
