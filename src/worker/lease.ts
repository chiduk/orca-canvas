// Per-panel lease (design §7.6; SRS W6, I10): every periodic read happens only while some panel's
// lease is unexpired. Memory only.
import { WATCH_LEASE_MS } from '../constants'
import type { WatchInput } from '../protocol'
import { keyString, type ProjectKey } from '../shared/canvas-model'

export type Lease = {
  /** returns leaseUntil = now + WATCH_LEASE_MS */
  renew(panelId: string, input: WatchInput, now: number): number
  /** any panel's lease unexpired */
  active(now: number): boolean
  /** latest unexpired expiry */
  expiresAt(now: number): number | null
  /** Union over unexpired leases: keyString → hovered by any panel. */
  messageKeys(now: number): Map<string, { key: ProjectKey; hover: boolean }>
}

type Entry = { until: number; input: WatchInput }

export function createLease(): Lease {
  const panels = new Map<string, Entry>()

  function live(now: number): Entry[] {
    for (const [id, entry] of panels) if (entry.until <= now) panels.delete(id)
    return [...panels.values()]
  }

  return {
    renew(panelId, input, now) {
      const until = now + WATCH_LEASE_MS
      panels.set(panelId, { until, input })
      return until
    },
    active: (now) => live(now).length > 0,
    expiresAt(now) {
      const entries = live(now)
      return entries.length === 0 ? null : Math.max(...entries.map((e) => e.until))
    },
    messageKeys(now) {
      const out = new Map<string, { key: ProjectKey; hover: boolean }>()
      for (const { input } of live(now)) {
        const hover = input.hoverKey ? keyString(input.hoverKey) : null
        for (const key of input.messageKeys) {
          const k = keyString(key)
          const previous = out.get(k)
          out.set(k, {
            key: { hostId: key.hostId, projectId: key.projectId },
            hover: (previous?.hover ?? false) || k === hover
          })
        }
      }
      return out
    }
  }
}
