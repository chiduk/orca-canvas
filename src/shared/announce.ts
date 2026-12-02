// Live-region gate (design §6.6, FR-A11Y-02 A1): at most one announcement per ANNOUNCE_MIN_GAP_MS;
// while waiting only the latest text is kept.
import { ANNOUNCE_MIN_GAP_MS } from '../constants'

export type AnnounceGate = { lastAt: number; pending: string | null }
export const ANNOUNCE_IDLE: AnnounceGate = { lastAt: -Infinity, pending: null }

type AnnounceInput = { type: 'offer'; text: string } | { type: 'tick' }

/** offer(text): emit now when now - lastAt >= ANNOUNCE_MIN_GAP_MS, else keep only the latest as
 *  pending. tick: emit the pending text once the gap has passed. */
export function announceReduce(
  gate: AnnounceGate,
  input: AnnounceInput,
  now: number
): { gate: AnnounceGate; emit: string | null } {
  const open = now - gate.lastAt >= ANNOUNCE_MIN_GAP_MS
  if (input.type === 'offer') {
    if (open) return { gate: { lastAt: now, pending: null }, emit: input.text }
    return { gate: { lastAt: gate.lastAt, pending: input.text }, emit: null }
  }
  if (gate.pending !== null && open) {
    return { gate: { lastAt: now, pending: null }, emit: gate.pending }
  }
  return { gate, emit: null }
}

/** When the caller must send the next tick: only while a text is pending. */
export function announceWakeAt(gate: AnnounceGate): number | null {
  return gate.pending === null ? null : gate.lastAt + ANNOUNCE_MIN_GAP_MS
}
