import { assert, test } from 'orca/testing'
import { MESSAGE_MAX_CHARS, MESSAGE_SCAN_LINES } from '../constants'
import { CLAUDE_PERMISSION, CLAUDE_WORKING } from './fixtures/claude-code'
import { CODEX_APPROVAL, CODEX_WORKING } from './fixtures/codex'
import { EXPECTED } from './fixtures/expected'
import { CHOICE_BELOW, HOSTILE, LONG_LINE } from './fixtures/hostile'
import { classifyLine, extractMessage, sanitizeLine, truncateGraphemes } from './message-parser'

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

function graphemeCount(text: string): number {
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (l?: string, o?: { granularity: 'grapheme' }) => { segment(s: string): Iterable<unknown> }
  }).Segmenter
  return Segmenter ? Array.from(new Segmenter(undefined, { granularity: 'grapheme' }).segment(text)).length : Array.from(text).length
}

test('fixture: Claude Code working', () => {
  assert.equal(extractMessage(CLAUDE_WORKING, { needsPerson: false }), EXPECTED.claudeWorking)
})

test('fixture: Claude Code permission', () => {
  assert.equal(extractMessage(CLAUDE_PERMISSION, { needsPerson: true }), EXPECTED.claudePermission)
})

test('fixture: Codex working', () => {
  assert.equal(extractMessage(CODEX_WORKING, { needsPerson: false }), EXPECTED.codexWorking)
})

test('fixture: Codex approval', () => {
  assert.equal(extractMessage(CODEX_APPROVAL, { needsPerson: true }), EXPECTED.codexApproval)
})

test('fixture: hostile input is stripped of sequences and kept as plain text', () => {
  assert.equal(extractMessage(HOSTILE, { needsPerson: false }), EXPECTED.hostile)
})

test('needsPerson prefers the run above the choices', () => {
  assert.equal(extractMessage(CHOICE_BELOW, { needsPerson: true }), EXPECTED.choiceBelowNeedsPerson)
  assert.equal(extractMessage(CHOICE_BELOW, { needsPerson: false }), EXPECTED.choiceBelowIdle)
  // with no choice block, needsPerson reads from the bottom
  assert.equal(extractMessage(['hello', 'world'], { needsPerson: true }), 'hello world')
})

test('I7: output has no control characters and at most MESSAGE_MAX_CHARS graphemes', () => {
  const fixtures = [CLAUDE_WORKING, CLAUDE_PERMISSION, CODEX_WORKING, CODEX_APPROVAL, HOSTILE, LONG_LINE, CHOICE_BELOW]
  const generated: string[][] = []
  const pieces = ['\u001b[1m', '\u001b]8;;x\u0007', '\u009b2J', '\u0000', '\u0007', '\t', '\u007f', '\u0085', 'é', '👩\u200d👩\u200d👧', 'word ', '⏺ ', '│']
  let seed = 7
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648)
  for (let n = 0; n < 50; n++) {
    const lines: string[] = []
    for (let l = 0; l < 20; l++) {
      let line = ''
      for (let p = next() % 40; p > 0; p--) line += pieces[next() % pieces.length]
      lines.push(line)
    }
    generated.push(lines)
  }
  for (const lines of [...fixtures, ...generated]) {
    for (const needsPerson of [false, true]) {
      const out = extractMessage(lines, { needsPerson })
      if (out === null) continue
      assert.equal(CONTROL.test(out), false, JSON.stringify(out))
      assert.ok(graphemeCount(out) <= MESSAGE_MAX_CHARS, `${graphemeCount(out)} graphemes`)
    }
  }
  const long = extractMessage(LONG_LINE, { needsPerson: false })
  assert.ok(long !== null && long.endsWith('…'))
  assert.equal(graphemeCount(long ?? ''), MESSAGE_MAX_CHARS)
})

test('sanitizeLine strips OSC, CSI, C0 and C1 and folds whitespace', () => {
  assert.equal(sanitizeLine('\u001b]0;t\u001b\\a\u001b[38;5;1mb\u001b[0m\t\tc\u001bM'), 'ab c')
  assert.equal(sanitizeLine('  x \u0085 y  '), 'x y')
})

test('classifyLine kinds', () => {
  const kinds = (s: string) => classifyLine(sanitizeLine(s)).kind
  assert.equal(kinds(''), 'blank')
  assert.equal(kinds('│        │'), 'blank')
  assert.equal(kinds('⎿  Read 84 lines'), 'tool')
  assert.equal(kinds('────────'), 'rule')
  assert.equal(kinds('❯ 1. Yes'), 'choice')
  assert.equal(kinds('$ ls'), 'input')
  assert.equal(kinds('⠋ Thinking'), 'progress')
  assert.equal(kinds('Thinking…'), 'progress')
  assert.equal(kinds('⏺ Bash(ls)'), 'tool')
  assert.equal(kinds('• Ran pnpm test'), 'tool')
  assert.deepEqual(classifyLine('⏺ Hello there'), { kind: 'text', text: 'Hello there' })
})

test('at most MESSAGE_SCAN_LINES text lines are joined', () => {
  const lines = Array.from({ length: MESSAGE_SCAN_LINES + 5 }, (_, i) => `l${i}`)
  const out = extractMessage(lines, { needsPerson: false })
  assert.equal(out?.split(' ').length, MESSAGE_SCAN_LINES)
  assert.ok(out?.endsWith(`l${MESSAGE_SCAN_LINES + 4}`))
  assert.equal(extractMessage(['', '───', '> typed'], { needsPerson: false }), null)
})

test('truncateGraphemes keeps clusters whole', () => {
  assert.equal(truncateGraphemes('abc', 3), 'abc')
  assert.equal(truncateGraphemes('abcd', 3), 'ab…')
  const family = '👩\u200d👩\u200d👧'
  assert.equal(truncateGraphemes(family.repeat(5), 3), family + family + '…')
})

test('sanitizeLine: nF escapes, unterminated OSC/DCS, bidi and zero-width characters', () => {
  assert.equal(sanitizeLine('a\u001b(Bb\u001b)0c'), 'abc')
  assert.equal(sanitizeLine('kept \u001b]0;title never ends'), 'kept')
  assert.equal(sanitizeLine('x\u001bPq#0;1\u001b\\y'), 'xy')
  assert.equal(sanitizeLine('x\u009d8;;u\u009cy'), 'xy')
  assert.equal(sanitizeLine('a\u202edcba\u202c\u2066b\u2069'), 'adcbab')
  assert.equal(sanitizeLine('z\u200bw\ufeffj\u200f'), 'zwj')
  assert.equal(extractMessage(['\u202e\u001b(0⏺ hidden\u200b text'], { needsPerson: false }), 'hidden text')
})

test('truncateGraphemes reads only max + 1 clusters', () => {
  assert.equal(truncateGraphemes('ab'.repeat(500_000), 4), 'aba…')
  assert.equal(truncateGraphemes('abcd', 4), 'abcd')
})

test('ZWJ emoji sequences and ZWNJ in Persian text survive sanitizing', () => {
  const family = '👩\u200d👩\u200d👧'
  assert.equal(sanitizeLine(`hi ${family}\u200b!`), `hi ${family}!`)
  const persian = 'می\u200cخواهم'
  assert.equal(sanitizeLine(`\u200f${persian}\ufeff`), persian)
  assert.equal(extractMessage([`⏺ ${persian} ${family}`], { needsPerson: false }), `${persian} ${family}`)
})

test('sanitizeLine strips soft hyphen, ALM, MVS, word joiner, invisible operators and tag characters', () => {
  const cp = (...points: number[]) => String.fromCodePoint(...points)
  const hidden = [0x00ad, 0x061c, 0x180e, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0xe0001, 0xe0041, 0xe007f]
  for (const point of hidden) assert.equal(sanitizeLine(`a${cp(point)}b`), 'ab', point.toString(16))
  // a tag sequence hiding "ABC" after a flag
  assert.equal(sanitizeLine(`x${cp(0xe0041, 0xe0042, 0xe0043, 0xe007f)}y`), 'xy')
  // ZWJ and ZWNJ stay
  assert.equal(sanitizeLine(`a${cp(0x200d)}b${cp(0x200c)}c`), `a${cp(0x200d)}b${cp(0x200c)}c`)
})
