// Agent-to-agent message playback on the canvas (FR-TALK-01/02, SRS §4.7, mockup Main). Draws what
// the talk state machine (shared/talk-machine.ts) says is playing; it keeps no timing of its own.
//
// travel  (sender known and drawn): the sender hops, a dashed link marches along a bowed curve
//         between the two avatars, a small copy of the sender's avatar travels it with three
//         trailing dots, and the sender's bubble reads "→ {to}".
// arrived: the receiver pings, its bubble pops with "{from} · just now" (or "Message received ·
//         just now" when the sender is unknown) and the link fades.
//
// Message text is drawn with textContent only (S4). Under prefers-reduced-motion nothing moves:
// no march, no travel, no hop, ping or pop (CSS).
import {
  TALK_HOP_COUNT,
  TALK_HOP_MS,
  TALK_HOP_PX,
  TALK_LINK_DASH,
  TALK_LINK_FADE_MS,
  TALK_LINK_MARCH_MS,
  TALK_LINK_WIDTH,
  TALK_PING_COUNT,
  TALK_PING_MS,
  TALK_PING_SCALE,
  TALK_POP_MS,
  TALK_TRAIL_DELAYS_MS,
  TALK_TRAIL_OPACITY,
  TALK_TRAVEL_MS
} from '../../constants'
import { S } from '../../strings'
import { keyString, type AvatarPalette, type Point, type ProjectKey, type SpriteId } from '../../shared/canvas-model'
import { talkCurve, type TalkState } from '../../shared/talk-machine'
import { avatarElement, shadesOf } from '../avatars'
import { el } from '../dom'

/** Avatar centre inside a tile: (TILE_W / 2, top padding 4 + avatar 48 / 2). */
const AVATAR_CENTER: Point = { x: 36, y: 28 }
const SVG_NS = 'http://www.w3.org/2000/svg'
/** The ping ring is the 48 px avatar plus 3 px on each side (mockup `.ping { inset: -3px }`). */
const PING_HALF = 27
/** A bubble's bottom edge sits this far above the tile slot's top (CSS `.bubble { bottom: 88px }`
 *  in an 84 px slot). */
const BUBBLE_GAP_ABOVE = 4

export type TalkFacts = {
  /** Where a drawn tile is (canvas units), or null when it is not drawn. */
  at(key: string): Point | null
  name(key: string): string
  avatar(key: string): { sprite: SpriteId; palette: AvatarPalette } | null
  /** The tile's slot, for the sender's hop and to hide its own bubble while talking. */
  slot(key: string): HTMLElement | null
  /** The top of the area scrolled into view (canvas units): a bubble above it flips below. */
  viewTop(): number
}

export type TalkLayer = {
  readonly root: HTMLDivElement
  update(talk: TalkState, facts: TalkFacts): void
  dispose(): void
}

/** Timings from constants.ts (SRS §7.3), handed to the CSS as custom properties. Set on the canvas
 *  layer, so the sender's tile (outside the talk overlay) can hop with them. */
export const TALK_CSS_VARS: Readonly<Record<string, string>> = {
  '--talk-travel': `${TALK_TRAVEL_MS}ms`,
  '--talk-hop': `${TALK_HOP_MS}ms`,
  '--talk-hop-px': `-${TALK_HOP_PX}px`,
  '--talk-hop-count': String(TALK_HOP_COUNT),
  '--talk-ping': `${TALK_PING_MS}ms`,
  '--talk-ping-count': String(TALK_PING_COUNT),
  '--talk-ping-scale': String(TALK_PING_SCALE),
  '--talk-pop': `${TALK_POP_MS}ms`,
  '--talk-march': `${TALK_LINK_MARCH_MS}ms`,
  '--talk-fade': `${TALK_LINK_FADE_MS}ms`
}

export function createTalkLayer(options: { announce(text: string): void }): TalkLayer {
  const root = el('div', { class: 'talk', attrs: { 'aria-hidden': 'true' } })

  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'talk-links')
  const link = document.createElementNS(SVG_NS, 'path')
  link.setAttribute('class', 'talk-link')
  link.setAttribute('stroke-dasharray', TALK_LINK_DASH)
  link.setAttribute('stroke-width', String(TALK_LINK_WIDTH))
  svg.append(link)

  const trails = TALK_TRAIL_DELAYS_MS.map((delay, i) => {
    const dot = el('span', { class: 'talk-packet trail' })
    dot.style.animationDelay = `${delay}ms`
    dot.style.setProperty('--talk-trail-opacity', String(TALK_TRAIL_OPACITY[i]))
    return dot
  })
  const head = el('span', { class: 'talk-packet head' })
  const ping = el('span', { class: 'talk-ping' })
  const meta = el('span', { class: 'bubble-meta' })
  const text = el('span', { class: 'bubble-text' })
  const bubble = el('div', { class: 'bubble talk-bubble' }, [meta, text])
  const bubbleSlot = el('div', { class: 'talk-bubble-slot' }, [bubble])
  root.append(svg, ...[...trails].reverse(), head, ping, bubbleSlot)

  let shown = ''
  let hopSlot: HTMLElement | null = null
  let quietSlot: HTMLElement | null = null

  function setHop(slot: HTMLElement | null, parity: string): void {
    hopSlot?.classList.remove('talk-hop-A', 'talk-hop-B')
    hopSlot = slot
    slot?.classList.add(`talk-hop-${parity}`)
  }

  function setQuiet(slot: HTMLElement | null): void {
    quietSlot?.classList.remove('talking')
    quietSlot = slot
    slot?.classList.add('talking')
  }

  function clear(): void {
    root.hidden = true
    setHop(null, 'A')
    setQuiet(null)
    shown = ''
  }

  function placeBubble(at: Point, lead: string, body: string, parity: string, pop: boolean, viewTop: number): void {
    bubbleSlot.style.transform = `translate(${at.x}px, ${at.y}px)`
    meta.textContent = lead
    text.textContent = body
    bubble.classList.remove('talk-pop-A', 'talk-pop-B')
    if (pop) bubble.classList.add(`talk-pop-${parity}`)
    bubbleSlot.hidden = false
    // Above the tile unless that would cut it off at the top of the view; then below it.
    // offsetHeight ignores the pop's scale, so this is the settled height.
    bubbleSlot.classList.remove('below')
    if (at.y - BUBBLE_GAP_ABOVE - bubble.offsetHeight < viewTop) bubbleSlot.classList.add('below')
  }

  function update(talk: TalkState, facts: TalkFacts): void {
    const current = talk.current
    if (talk.phase === 'idle' || current === null) {
      if (shown !== '') clear()
      return
    }
    const event = current.event
    // A message read with `orca orchestration check` carries no text (worker/hook-talk.ts).
    const body = event.text === '' ? S.talk.message : event.text
    const toKey = keyString(event.to)
    const fromKey = event.from === null ? null : keyString(event.from)
    const to = facts.at(toKey)
    if (to === null) {
      clear()
      return
    }
    // Each play flips parity, so the same phase of a new message restarts its animations.
    const id = `${event.id}:${talk.phase}:${talk.parity}`
    const from = fromKey === null ? null : facts.at(fromKey)
    // Positions can change (scroll, drag) while a message plays: keep the geometry current.
    drawGeometry(from, to, fromKey, facts)
    if (id === shown) return
    shown = id
    root.hidden = false
    const parity = talk.parity

    if (talk.phase === 'travel' && current.travel && from !== null && fromKey !== null) {
      root.classList.remove('arrived')
      root.classList.add('travel')
      restart(link, `talk-link march`)
      for (const node of [...trails, head]) restart(node, `talk-packet ${node === head ? 'head' : 'trail'} go-${parity}`)
      ping.hidden = true
      setHop(facts.slot(fromKey), parity)
      setQuiet(facts.slot(fromKey))
      placeBubble(from, S.talk.to(facts.name(toKey)), body, parity, false, facts.viewTop())
      return
    }

    // arrived (or a receive with no travel: unknown or hidden sender, same project)
    root.classList.remove('travel')
    root.classList.add('arrived')
    setHop(null, parity)
    for (const node of [...trails, head]) node.className = `talk-packet ${node === head ? 'head' : 'trail'}`
    link.setAttribute('class', current.travel ? 'talk-link fade' : 'talk-link off')
    // left/top, not transform: the ping's own animation scales it.
    ping.style.left = `${to.x + AVATAR_CENTER.x - PING_HALF}px`
    ping.style.top = `${to.y + AVATAR_CENTER.y - PING_HALF}px`
    restart(ping, `talk-ping ping-${parity}`)
    ping.hidden = false
    setQuiet(facts.slot(toKey))
    const lead = fromKey === null ? S.talk.received : S.talk.from(facts.name(fromKey))
    placeBubble(to, lead, body, parity, true, facts.viewTop())
    options.announce(S.talk.announce(fromKey === null ? null : facts.name(fromKey), facts.name(toKey)))
  }

  function drawGeometry(from: Point | null, to: Point, fromKey: string | null, facts: TalkFacts): void {
    if (from === null || fromKey === null) {
      link.setAttribute('d', '')
      return
    }
    const a = { x: from.x + AVATAR_CENTER.x, y: from.y + AVATAR_CENTER.y }
    const b = { x: to.x + AVATAR_CENTER.x, y: to.y + AVATAR_CENTER.y }
    const { path } = talkCurve(a, b)
    if (link.getAttribute('d') !== path) {
      link.setAttribute('d', path)
      for (const node of [...trails, head]) node.style.setProperty('offset-path', `path('${path}')`)
    }
    const avatar = facts.avatar(fromKey)
    if (avatar) {
      const color = shadesOf(avatar.palette).a
      link.style.stroke = color
      for (const dot of trails) dot.style.background = color
      if (head.dataset.avatar !== `${avatar.sprite}/${avatar.palette}`) {
        head.dataset.avatar = `${avatar.sprite}/${avatar.palette}`
        head.replaceChildren(avatarElement(avatar.sprite, avatar.palette))
        head.style.boxShadow = `0 0 12px ${color}`
      }
    }
  }

  clear()
  return {
    root,
    update,
    dispose() {
      clear()
      root.remove()
    }
  }
}

/** Sets classes and forces the browser to restart a CSS animation on the element. */
function restart(node: Element, classes: string): void {
  node.setAttribute('class', '')
  void (node as HTMLElement).getBoundingClientRect?.()
  node.setAttribute('class', classes)
}

export type { ProjectKey }
