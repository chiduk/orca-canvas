// The latest agent message from terminal lines (SRS §6.6, design §7.13). Pure and host-free. The
// rules depend on each CLI's screen shape (OI-02): common rules plus Claude Code and Codex fixtures.
// The output is plain text and is not HTML-escaped: the panel renders it with textContent (S4).
import { MESSAGE_MAX_CHARS, MESSAGE_SCAN_LINES } from '../constants'

export type LineKind = 'blank' | 'rule' | 'progress' | 'input' | 'tool' | 'choice' | 'text'

/** OSC, DCS, SOS, PM, APC (ESC ] P X ^ _ or their C1 bytes) up to BEL, ST or — when unterminated —
 *  the end of the line. */
const STRING_SEQ = /(?:\u001b[\]PX^_]|[\u009d\u0090\u0098\u009e\u009f])[\s\S]*?(?:\u0007|\u001b\\|\u009c|$)/g
const CSI = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g
/** nF escapes: ESC, intermediates 0x20–0x2F, final 0x30–0x7E (e.g. ESC ( B). */
const NF = /\u001b[ -/]+[0-~]/g
const ESC_PAIR = /\u001b[\s\S]?/g
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g
/** Invisible format characters (fix pass 1 I13, pass 2): soft hyphen, Arabic letter mark,
 *  Mongolian vowel separator, zero-width space, LRM/RLM, bidi embeddings, overrides and isolates,
 *  word joiner and invisible operators (U+2060–2064), BOM, and tag characters (U+E0000–E007F).
 *  ZWNJ (U+200C) and ZWJ (U+200D) are kept: emoji sequences and Persian/Indic text need them. */
const INVISIBLE = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu

/** Strips OSC/DCS/SOS/PM/APC strings (to BEL, ST or the end of the line), CSI (ESC [ or U+009B,
 *  params, final byte), nF escapes, other two-character ESC sequences, then every U+0000–U+001F
 *  except TAB, U+007F, U+0080–U+009F, invisible format characters (ZWJ and ZWNJ kept); TAB → space; runs of
 *  whitespace → one space; trim. */
export function sanitizeLine(line: string): string {
  return line
    .replace(STRING_SEQ, '')
    .replace(CSI, '')
    .replace(NF, '')
    .replace(ESC_PAIR, '')
    .replace(CONTROL, '')
    .replace(INVISIBLE, '')
    .replace(/\t/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const FRAME_LEFT = /^[│┃|]\s*/
const FRAME_RIGHT = /\s*[│┃|]$/
const RULE = /^[─-╿\-=_*·•~ ]+$/
const CHOICE = /^(?:[❯›>]\s*)?\d{1,2}[.)]\s/
const INPUT = /^[>❯›$▌]/
const SPINNERS = new Set(['✻', '✽', '✶', '✳', '✢', '⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏', '◐', '◓', '◑', '◒'])
const PROGRESS = [
  /\besc to (?:interrupt|cancel)\b/i,
  /\bctrl\+c to\b/i,
  /^\? for shortcuts/i,
  /\d+% context left/i,
  /^(?:working|thinking)(?:…|\.\.\.)?(?:\s|\(|$)/i,
  /^[•●⏺]\s+working\b/i
]
const TOOL = [
  /^[●⏺✓✔•]\s+[A-Z][A-Za-z]*\(/,
  /^[●⏺✓✔•]\s+(?:Ran|Edited|Read|Explored|Updated|Added|Deleted|Searched|Listed|Viewed|Applied)(?:\s|$)/
]
const TEXT_MARKER = /^[⏺●•] ?/

/** First match wins (design §7.13 table); `clean` is already sanitized. */
export function classifyLine(clean: string): { kind: LineKind; text: string } {
  if (clean === '') return { kind: 'blank', text: '' }
  const first = clean.charAt(0)
  if (first === '⎿' || first === '└') return { kind: 'tool', text: clean }
  const line = clean.replace(FRAME_LEFT, '').replace(FRAME_RIGHT, '')
  if (line === '') return { kind: 'blank', text: '' }
  if (RULE.test(line)) return { kind: 'rule', text: line }
  if (CHOICE.test(line)) return { kind: 'choice', text: line }
  if (INPUT.test(line)) return { kind: 'input', text: line }
  const head = String.fromCodePoint(line.codePointAt(0) ?? 0)
  if (SPINNERS.has(head) || PROGRESS.some((re) => re.test(line))) return { kind: 'progress', text: line }
  if (TOOL.some((re) => re.test(line))) return { kind: 'tool', text: line }
  return { kind: 'text', text: line.replace(TEXT_MARKER, '') }
}

type SegmenterLike = { segment(input: string): Iterable<{ segment: string }> }
type SegmenterCtor = new (locale?: string, options?: { granularity: 'grapheme' }) => SegmenterLike

/** The first `limit` clusters; stops iterating there (fix pass 1 I14). */
function graphemes(text: string, limit: number): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter
  const source: Iterable<{ segment: string } | string> =
    typeof Segmenter === 'function' ? new Segmenter(undefined, { granularity: 'grapheme' }).segment(text) : text
  const out: string[] = []
  for (const part of source) {
    if (out.length >= limit) break
    out.push(typeof part === 'string' ? part : part.segment)
  }
  return out
}

/** Cut to max grapheme clusters (Intl.Segmenter when present, code points otherwise); when cut, the
 *  result is max - 1 clusters + '…'. */
export function truncateGraphemes(text: string, max: number): string {
  const parts = graphemes(text, max + 1)
  if (parts.length <= max) return text
  return parts.slice(0, Math.max(0, max - 1)).join('') + '…'
}

/** null when no text line is found. */
export function extractMessage(lines: readonly string[], options: { needsPerson: boolean }): string | null {
  const classified = lines.map((line) => classifyLine(sanitizeLine(line)))
  let start = classified.length - 1
  if (options.needsPerson) {
    let bottom = -1
    for (let i = classified.length - 1; i >= 0; i--) {
      if (classified[i].kind === 'choice') {
        bottom = i
        break
      }
    }
    if (bottom >= 0) {
      let top = bottom
      while (top > 0 && classified[top - 1].kind === 'choice') top--
      start = top - 1
    }
  }
  let i = start
  while (i >= 0 && classified[i].kind !== 'text') i--
  if (i < 0) return null
  const collected: string[] = []
  while (i >= 0 && classified[i].kind === 'text' && collected.length < MESSAGE_SCAN_LINES) {
    collected.unshift(classified[i].text)
    i--
  }
  const message = collected.join(' ')
  return message === '' ? null : truncateGraphemes(message, MESSAGE_MAX_CHARS)
}
