// Bubble messages (SRS §6.6 steps 6–7, design §7.9). Worker memory only: nothing here touches
// storage, settings or the log (X5).
import { MESSAGE_MAX_CHARS } from '../constants'
import type { BubbleMessage } from '../protocol'
import { sanitizeLine, truncateGraphemes } from '../shared/message-parser'
import type { RepAgent } from './fold'

export type MessageCandidate = {
  agent: string | null
  text: string
  source: BubbleMessage['source']
  attention: boolean
  /** When the first text of this agent state was seen: stateStartedAt, else lastActivityAt, else now. */
  firstSeenAt: number
  /** Identifies the agent state the text belongs to (terminal, state, stateStartedAt). */
  stateKey: string
  now: number
}

export type MessageStore = {
  /** Same text as the stored one → observedAt is kept (relative time never goes back). New text:
   *  the first text of a state → candidate.firstSeenAt; a later text change in the same state →
   *  candidate.now (SRS §6.6 step 7). Returns true when the stored message changed
   *  (text, agent, source or attention). null removes; returns whether one existed. */
  set(key: string, candidate: MessageCandidate | null): boolean
  /** Updates only agent and attention of the stored message; text, observedAt, source and the
   *  state it belongs to stay (fix pass 2 N4). Returns true when something changed. */
  restyle(key: string, agent: string | null, attention: boolean): boolean
  get(key: string): BubbleMessage | undefined
  all(): { key: string; message: BubbleMessage }[]
  /** removed keys */
  prune(keep: ReadonlySet<string>): string[]
}

export function createMessageStore(): MessageStore {
  const messages = new Map<string, BubbleMessage>()
  const stateKeys = new Map<string, string>()
  return {
    set(key, candidate) {
      if (candidate === null) {
        stateKeys.delete(key)
        return messages.delete(key)
      }
      const previous = messages.get(key)
      const sameText = previous !== undefined && previous.text === candidate.text
      const sameState = previous !== undefined && stateKeys.get(key) === candidate.stateKey
      messages.set(key, {
        agent: candidate.agent,
        text: candidate.text,
        observedAt: sameText ? previous.observedAt : sameState ? candidate.now : candidate.firstSeenAt,
        source: candidate.source,
        attention: candidate.attention
      })
      stateKeys.set(key, candidate.stateKey)
      return (
        !sameText ||
        previous.agent !== candidate.agent ||
        previous.source !== candidate.source ||
        previous.attention !== candidate.attention
      )
    },
    restyle(key, agent, attention) {
      const previous = messages.get(key)
      if (!previous || (previous.agent === agent && previous.attention === attention)) return false
      messages.set(key, { ...previous, agent, attention })
      return true
    },
    get: (key) => messages.get(key),
    all: () => [...messages].map(([key, message]) => ({ key, message })),
    prune(keep) {
      const removed: string[] = []
      for (const key of messages.keys()) {
        if (!keep.has(key)) {
          messages.delete(key)
          stateKeys.delete(key)
          removed.push(key)
        }
      }
      return removed
    }
  }
}

function clean(value: string | null): string | null {
  if (value === null) return null
  const text = truncateGraphemes(sanitizeLine(value), MESSAGE_MAX_CHARS)
  return text === '' ? null : text
}

/** terminal text → task.title → title → null (SRS §6.6.6). `firstSeenAt` = agent.stateStartedAt,
 *  else the workspace's lastActivityAt, else now. The agent name and titles get the parser's sanitizing and length cut. */
export function candidateFor(
  rep: RepAgent,
  parsed: string | null,
  lastActivityAt: number | null,
  now: number
): MessageCandidate | null {
  const { agent } = rep
  let text: string | null = parsed !== null && parsed !== '' ? parsed : null
  let source: BubbleMessage['source'] = 'terminal'
  if (text === null) {
    text = clean(agent.taskTitle)
    source = 'task'
  }
  if (text === null) {
    text = clean(agent.title)
    source = 'title'
  }
  if (text === null) return null
  return {
    agent: clean(agent.agent),
    text,
    source,
    attention: agent.state === 'blocked' || agent.state === 'waiting',
    firstSeenAt: agent.stateStartedAt > 0 ? agent.stateStartedAt : (lastActivityAt ?? now),
    stateKey: `${agent.terminalId ?? ''}|${agent.state}|${agent.stateStartedAt}`,
    now
  }
}
