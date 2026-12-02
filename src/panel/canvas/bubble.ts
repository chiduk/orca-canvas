// Message bubble above a tile (FR-BUBBLE-01, design §10.2). Text is untrusted terminal output and
// is only ever set with textContent (S4). The tile's accessible name already carries the agent and
// the message (FR-A11Y-02), so the bubble itself is hidden from assistive technology; a press on
// it is handled by pointer.ts as a press on its tile (FR-BUBBLE-01 A2).
import { S } from '../../strings'
import type { BubbleMessage } from '../../protocol'
import { el } from '../dom'

export type BubbleHandle = {
  readonly root: HTMLDivElement
  update(message: BubbleMessage, attention: boolean, now: number): void
}

export function createBubble(): BubbleHandle {
  const meta = el('span', { class: 'bubble-meta' })
  const text = el('span', { class: 'bubble-text' })
  const root = el('div', { class: 'bubble', attrs: { 'aria-hidden': 'true' } }, [meta, text])
  return {
    root,
    update(message, attention, now) {
      const metaText = S.bubbleMeta(message.agent, S.relative(now - message.observedAt))
      if (meta.textContent !== metaText) meta.textContent = metaText
      if (text.textContent !== message.text) text.textContent = message.text
      root.classList.toggle('attention', attention)
    }
  }
}
