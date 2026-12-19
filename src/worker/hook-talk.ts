// Talk source from two observe-only hooks (SRS §6.5 option A, extended; FR-TALK).
//
// - `agent.tool.before` sees the SENDING agent run `orca orchestration send|ask|reply|dispatch`.
// - `agent.tool.before` also sees the RECEIVING agent run `orca orchestration check`. Orca does not
//   put mail into the receiver's prompt: it nudges the agent ("You have 1 orchestration message"),
//   and the agent reads it with `check` — so that call is the arrival (verified live, 2026-12-02).
// - `agent.prompt.before` with inputKind "orchestration" is kept for prompts Orca does inject
//   (names the receiving terminal and the text).
//
// Orca gives no sender for a message, so the sender is a guess:
// - a `check` pairs with the waiting sends of the TALK_CHECK_WINDOW_MS before it, from other
//   projects, only when they all come from one project (its oldest send is used up). A `check` with
//   no such send plays nothing: an agent may check an empty inbox.
// - a prompt pairs with a send in the TALK_PAIR_WINDOW_MS before it only when exactly one waits;
//   otherwise `from` is null and the panel plays the receive alone (FR-TALK-02).
// A wrong sender is worse than none.
//
// Claude Code sessions can also message each other directly with the `SendMessage` tool, which
// Orca never sees. Its receiver reads the message without a tool call, so that message plays at
// send time: the sender is the calling terminal, the receiver is the one local project whose folder
// (or a workspace's folder) matches the session name in `to`. Claude Code names a session after its
// folder ("shop-web", verified live 2026-12-19); older versions added a two-character suffix
// ("shop-web-32"). Either may carry a " [ref]". Only that folder part of `to` is kept; the message
// is never read. No match, or several, and nothing plays.
//
// Hook handlers (onPrompt, onTool) are synchronous and only copy a few fields (X4, I9). Mapping
// terminals to projects, cleaning the text and posting happen later, on a timer. Nothing here is
// stored or logged: tool inputs are scanned and dropped, message text lives only until posted.
import {
  MESSAGE_MAX_CHARS,
  TALK_CHECK_WINDOW_MS,
  TALK_PAIR_WINDOW_MS,
  TALK_PENDING_MAX,
  TALK_RESOLVE_RETRY_MS,
  TALK_RESOLVE_WAIT_MS,
  TALK_SENDS_MAX,
  TALK_TOOL_SCAN_CHARS
} from '../constants'
import type { TalkEvent } from '../protocol'
import { sameProject, type ProjectKey } from '../shared/canvas-model'
import type { Clock } from '../shared/clock'
import { sanitizeLine, truncateGraphemes } from '../shared/message-parser'
import type { TalkSource } from './talk-source'

export type TalkResolver = {
  /** The project a terminal belongs to, when the worker has seen it (agents.list or an event). */
  terminalProject(terminalId: string): ProjectKey | null
  /** The project a workspace (a workspace.list id) belongs to. */
  workspaceProject(workspaceId: string): ProjectKey | null
  /** The one local project whose folder (or a workspace's) has this lower-case name, else null. */
  sessionProject(folder: string): ProjectKey | null
}

export type HookTalk = TalkSource & {
  /** agent.prompt.before — must stay synchronous. */
  onPrompt(event: unknown): void
  /** agent.tool.before — must stay synchronous. */
  onTool(event: unknown): void
  /** Test and diagnostics view of what is waiting. */
  readonly waiting: { sends: number; receives: number }
}

type Send = { terminalId: string | null; workspaceId: string | null; at: number }
/** `prompt` is null for an arrival seen as a `check` call: its text is never read. */
type Receive = { terminalId: string | null; workspaceId: string | null; prompt: string | null; at: number }

/** A Claude Code `SendMessage` seen from its sender; `folders` is all that is kept of `to`. */
type Direct = { terminalId: string | null; workspaceId: string | null; folders: readonly string[]; at: number }

/** Claude Code's tool for messaging another session (`to` names it). */
const SEND_MESSAGE_TOOL = 'SendMessage'
/** A session name: one word (its folder), optionally followed by a ` [ref]`. */
const SESSION_NAME = /^\s*(\S+?)(?:\s*\[[0-9a-z]+\])?\s*$/i
/** The two-character suffix older Claude Code versions added to the folder ("shop-web-32"). */
const OLD_SUFFIX = /^(.+)-[0-9a-f]{2}$/
/** Longest `to` looked at. */
const SESSION_NAME_MAX = 120

/** The folders a Claude Code session name may stand for, lower-cased, most likely first:
 *  "shop-web [6c5c11]" → ["shop-web"]; "shop-web-32" → ["shop-web-32", "shop-web"]. The exact name
 *  comes first, so a folder that ends in two hex characters ("foo-db") still matches itself. */
export function sessionFolders(to: unknown): string[] {
  if (typeof to !== 'string' || to.length > SESSION_NAME_MAX) return []
  const match = SESSION_NAME.exec(to)
  if (!match) return []
  const name = match[1].toLowerCase()
  const old = OLD_SUFFIX.exec(name)
  return old ? [name, old[1]] : [name]
}

/** Subcommands that send another agent a message (`orca orchestration --help`). */
const SEND_COMMAND = /\borca\s+orchestration\s+(?:send|ask|reply|dispatch)\b/
/** The subcommand an agent runs to read its mail after Orca nudges it. */
const CHECK_COMMAND = /\borca\s+orchestration\s+check\b/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function idOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** True when a tool input runs `orca orchestration send|ask|reply|dispatch`. Only a bounded prefix is looked at. */
export function isOrchestrationSend(input: unknown): boolean {
  return SEND_COMMAND.test(commandPrefix(input))
}

/** True when a tool input runs `orca orchestration check`. Only a bounded prefix is looked at. */
export function isOrchestrationCheck(input: unknown): boolean {
  return CHECK_COMMAND.test(commandPrefix(input))
}

/** The first TALK_TOOL_SCAN_CHARS of a tool input's command; dropped by the caller after a test. */
function commandPrefix(input: unknown): string {
  let text: string
  if (typeof input === 'string') text = input
  else if (isRecord(input) && typeof input.command === 'string') text = input.command
  else {
    try {
      text = JSON.stringify(input) ?? ''
    } catch {
      return ''
    }
  }
  return text.slice(0, TALK_TOOL_SCAN_CHARS)
}

/** One line of at most MESSAGE_MAX_CHARS, control and escape sequences removed (I7). */
export function talkText(prompt: string): string {
  const flat = sanitizeLine(prompt.slice(0, MESSAGE_MAX_CHARS * 8).replace(/[\r\n]+/g, ' '))
  return truncateGraphemes(flat, MESSAGE_MAX_CHARS)
}

export function createHookTalk(options: {
  clock: Clock
  resolver: TalkResolver
  /** Talk on, a lease, consent: otherwise the hooks copy nothing. */
  isOn(): boolean
  random(): number
  /** Counts and codes only (W11, S5): never ids, names or text. */
  log?(line: string): void
}): HookTalk {
  const { clock, resolver } = options
  let emit: ((event: TalkEvent) => void) | null = null
  let timer: unknown = null
  let seq = 0
  let sends: Send[] = []
  let receives: Receive[] = []
  let directs: Direct[] = []

  function schedule(ms: number): void {
    if (timer !== null || emit === null) return
    timer = clock.setTimeout(() => {
      timer = null
      flush()
    }, ms)
  }

  function pruneSends(now: number): void {
    const keep = Math.max(TALK_PAIR_WINDOW_MS, TALK_CHECK_WINDOW_MS)
    sends = sends.filter((s) => now - s.at <= keep)
  }

  function projectOf(at: { terminalId: string | null; workspaceId: string | null }): ProjectKey | null {
    return (
      (at.terminalId !== null ? resolver.terminalProject(at.terminalId) : null) ??
      (at.workspaceId !== null ? resolver.workspaceProject(at.workspaceId) : null)
    )
  }

  /** Why a receive has or lacks a sender — logged as a code so a live run shows where pairing fails. */
  type SenderCode = 'paired' | 'nosend' | 'several' | 'unmapped'

  /** Prompt arrival: the sender's project, when exactly one waiting send fits before it. */
  function senderForPrompt(receive: Receive): { key: ProjectKey | null; code: SenderCode } {
    const fits = sends.filter((s) => s.at <= receive.at && receive.at - s.at <= TALK_PAIR_WINDOW_MS)
    if (fits.length === 0) return { key: null, code: 'nosend' }
    if (fits.length > 1) return { key: null, code: 'several' }
    const send = fits[0]
    const key = projectOf(send)
    if (key === null) return { key: null, code: 'unmapped' }
    sends = sends.filter((s) => s !== send)
    return { key, code: 'paired' }
  }

  /** `check` arrival: the one other project with sends waiting in the window; its oldest is used up. */
  function senderForCheck(receive: Receive, to: ProjectKey): { key: ProjectKey | null; code: SenderCode } {
    const fits = sends.filter(
      (s) =>
        s.at <= receive.at &&
        receive.at - s.at <= TALK_CHECK_WINDOW_MS &&
        !(s.terminalId !== null && s.terminalId === receive.terminalId)
    )
    let key: ProjectKey | null = null
    let first: Send | null = null
    for (const send of fits) {
      const from = projectOf(send)
      if (from === null) return { key: null, code: 'unmapped' }
      // Mail inside one project has nothing to travel between.
      if (sameProject(from, to)) continue
      if (key !== null && !sameProject(key, from)) return { key: null, code: 'several' }
      key ??= from
      first ??= send
    }
    if (key === null || first === null) return { key: null, code: 'nosend' }
    const used = first
    sends = sends.filter((s) => s !== used)
    return { key, code: 'paired' }
  }

  function flush(): void {
    if (emit === null) return
    const now = clock.now()
    pruneSends(now)
    const later: Receive[] = []
    for (const receive of receives) {
      const to = projectOf(receive)
      if (to === null) {
        // The receiving agent usually reports `working` right away, which maps its terminal.
        if (now - receive.at < TALK_RESOLVE_WAIT_MS) later.push(receive)
        else options.log?.('talk.drop reason=to_unmapped')
        continue
      }
      const viaCheck = receive.prompt === null
      const sender = viaCheck ? senderForCheck(receive, to) : senderForPrompt(receive)
      options.log?.(`talk.${viaCheck ? 'check' : 'prompt'} from=${sender.code} sends=${sends.length}`)
      // A check with no sender may have read an empty inbox: nothing to play.
      if (viaCheck && sender.key === null) continue
      seq += 1
      emit({
        id: `t-${seq.toString(36)}-${Math.floor(options.random() * 0xffff).toString(16)}`,
        from: sender.key,
        to,
        // A check's mail is never read (S4): the panel shows a fixed label for empty text.
        text: receive.prompt === null ? '' : talkText(receive.prompt),
        at: receive.at,
        source: 'hook'
      })
    }
    receives = later

    const waitingDirects: Direct[] = []
    for (const direct of directs) {
      const from = projectOf(direct)
      if (from === null) {
        if (now - direct.at < TALK_RESOLVE_WAIT_MS) waitingDirects.push(direct)
        else options.log?.('talk.direct to=skip reason=from_unmapped')
        continue
      }
      let to: ProjectKey | null = null
      for (const folder of direct.folders) {
        to = resolver.sessionProject(folder)
        if (to !== null) break
      }
      if (to === null || sameProject(from, to)) {
        options.log?.(`talk.direct to=${to === null ? 'nomatch' : 'same'}`)
        continue
      }
      options.log?.('talk.direct to=matched')
      seq += 1
      emit({
        id: `t-${seq.toString(36)}-${Math.floor(options.random() * 0xffff).toString(16)}`,
        from,
        to,
        text: '',
        at: direct.at,
        source: 'hook'
      })
    }
    directs = waitingDirects
    if (receives.length > 0 || directs.length > 0) schedule(TALK_RESOLVE_RETRY_MS)
  }

  return {
    kind: 'hook',
    start(next) {
      emit = next
    },
    stop() {
      emit = null
      if (timer !== null) clock.clearTimeout(timer)
      timer = null
      sends = []
      receives = []
      directs = []
    },
    onTool(event) {
      if (emit === null || !isRecord(event) || !options.isOn()) return
      const where = { terminalId: idOf(event.terminalId), workspaceId: idOf(event.workspaceId) }
      if (event.tool === SEND_MESSAGE_TOOL) {
        // Only the folder part of `to` is copied; the message is not looked at.
        const folders = isRecord(event.input) ? sessionFolders(event.input.to) : []
        if (folders.length === 0 || (where.terminalId === null && where.workspaceId === null)) return
        directs.push({ ...where, folders, at: clock.now() })
        if (directs.length > TALK_PENDING_MAX) directs.shift()
        schedule(0)
        return
      }
      if (isOrchestrationSend(event.input)) {
        sends.push({ ...where, at: clock.now() })
        if (sends.length > TALK_SENDS_MAX) sends.shift()
        return
      }
      if (!isOrchestrationCheck(event.input)) return
      if (where.terminalId === null && where.workspaceId === null) return
      receives.push({ ...where, prompt: null, at: clock.now() })
      if (receives.length > TALK_PENDING_MAX) receives.shift()
      // Pairing and mapping happen outside the hook (X4).
      schedule(0)
    },
    onPrompt(event) {
      if (emit === null || !isRecord(event) || !options.isOn()) return
      if (event.inputKind !== 'orchestration') return
      const terminalId = idOf(event.terminalId)
      if (terminalId === null || typeof event.prompt !== 'string') return
      receives.push({ terminalId, workspaceId: null, prompt: event.prompt, at: clock.now() })
      if (receives.length > TALK_PENDING_MAX) receives.shift()
      // Pairing and mapping happen outside the hook (X4).
      schedule(0)
    },
    get waiting() {
      return { sends: sends.length, receives: receives.length + directs.length }
    }
  }
}
