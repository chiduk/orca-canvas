import { assert, test } from 'orca/testing'
import { MESSAGE_MAX_CHARS, TALK_CHECK_WINDOW_MS, TALK_PAIR_WINDOW_MS, TALK_PENDING_MAX, TALK_RESOLVE_WAIT_MS } from '../constants'
import type { TalkEvent } from '../protocol'
import type { ProjectKey } from '../shared/canvas-model'
import { createHookTalk, isOrchestrationCheck, isOrchestrationSend, sessionFolders, talkText } from './hook-talk'
import { FakeClock } from './testing/fake'

const A: ProjectKey = { hostId: 'local', projectId: 'a' }
const B: ProjectKey = { hostId: 'local', projectId: 'b' }

function setup(opts: { terminals?: Record<string, ProjectKey>; folders?: Record<string, ProjectKey>; on?: boolean } = {}) {
  const clock = new FakeClock()
  const terminals = new Map(Object.entries(opts.terminals ?? { tA: A, tB: B }))
  const folders = new Map(Object.entries(opts.folders ?? { 'proj-a': A, 'proj-b': B }))
  let on = opts.on ?? true
  const talk = createHookTalk({
    clock,
    resolver: {
      terminalProject: (id) => terminals.get(id) ?? null,
      workspaceProject: (id) => (id === 'wsA' ? A : null),
      sessionProject: (folder) => folders.get(folder) ?? null
    },
    isOn: () => on,
    random: () => 0.5
  })
  const events: TalkEvent[] = []
  talk.start((event) => events.push(event))
  return { clock, talk, events, terminals, setOn: (value: boolean) => (on = value) }
}

const send = (terminalId: string, command = 'orca orchestration send --to term_b "hi"') => ({
  agent: 'claude',
  workspaceId: null,
  terminalId,
  tool: 'Bash',
  input: { command }
})
const receive = (terminalId: string, prompt = 'Please review the diff', inputKind = 'orchestration') => ({
  agent: 'claude',
  terminalId,
  prompt,
  inputKind
})

test('a receive with exactly one send before it names the sender', async () => {
  const t = setup()
  t.talk.onTool(send('tA'))
  await t.clock.advance(1000)
  t.talk.onPrompt(receive('tB'))
  await t.clock.advance(0)
  assert.equal(t.events.length, 1)
  assert.deepEqual(t.events[0].from, A)
  assert.deepEqual(t.events[0].to, B)
  assert.equal(t.events[0].text, 'Please review the diff')
  assert.equal(t.events[0].source, 'hook')
  assert.equal(t.talk.waiting.sends, 0, 'the send is used up')
})

const check = (terminalId: string) => send(terminalId, 'orca orchestration check --terminal term_x')
const C: ProjectKey = { hostId: 'local', projectId: 'c' }

test('a check pairs with the waiting send from another project; the text is never read', async () => {
  const t = setup()
  t.talk.onTool(send('tA', 'orca orchestration send --type question --to term_b --body "secret"'))
  await t.clock.advance(60_000)
  t.talk.onTool(check('tB'))
  assert.equal(t.events.length, 0, 'posting happens later, on a timer')
  await t.clock.advance(0)
  assert.equal(t.events.length, 1)
  assert.deepEqual(t.events[0].from, A)
  assert.deepEqual(t.events[0].to, B)
  assert.equal(t.events[0].text, '')
  assert.equal(t.talk.waiting.sends, 0, 'the send is used up')
})

test('a reply pairs with the asker checking its mail', async () => {
  const t = setup()
  t.talk.onTool(send('tA', 'orca orchestration send --type question --to term_b'))
  t.talk.onTool(check('tB'))
  t.talk.onTool(send('tB', 'orca orchestration reply --id msg_1 --body ok'))
  t.talk.onTool(check('tA'))
  await t.clock.advance(0)
  assert.deepEqual(
    t.events.map((e) => [e.from, e.to]),
    [
      [A, B],
      [B, A]
    ]
  )
})

test('a check with no send, an old send, or only its own sends plays nothing', async () => {
  const empty = setup()
  empty.talk.onTool(check('tB'))
  await empty.clock.advance(0)
  assert.equal(empty.events.length, 0, 'an empty inbox is not a message')

  const old = setup()
  old.talk.onTool(send('tA'))
  await old.clock.advance(TALK_CHECK_WINDOW_MS + 1)
  old.talk.onTool(check('tB'))
  await old.clock.advance(0)
  assert.equal(old.events.length, 0)

  const own = setup({ terminals: { tA: A, tA2: A } })
  own.talk.onTool(send('tA'))
  own.talk.onTool(check('tA'))
  own.talk.onTool(check('tA2'))
  await own.clock.advance(0)
  assert.equal(own.events.length, 0, 'mail inside one project does not travel')
})

test('a check plays only when the waiting sends come from one project', async () => {
  const one = setup()
  one.talk.onTool(send('tA'))
  one.talk.onTool(send('tA'))
  one.talk.onTool(check('tB'))
  await one.clock.advance(0)
  assert.deepEqual(one.events[0].from, A)
  assert.equal(one.talk.waiting.sends, 1, 'only the oldest is used up')

  const two = setup({ terminals: { tA: A, tB: B, tC: C } })
  two.talk.onTool(send('tA'))
  two.talk.onTool(send('tC'))
  two.talk.onTool(check('tB'))
  await two.clock.advance(0)
  assert.equal(two.events.length, 0, 'ambiguous: no guess')
  assert.equal(two.talk.waiting.sends, 2)
})

test('an unmapped checker waits for its terminal to map', async () => {
  const t = setup({ terminals: { tA: A } })
  t.talk.onTool(send('tA'))
  t.talk.onTool(check('tLate'))
  await t.clock.advance(1000)
  assert.equal(t.events.length, 0)
  t.terminals.set('tLate', B)
  await t.clock.advance(1000)
  assert.deepEqual(t.events[0].to, B)
})

const direct = (terminalId: string | undefined, to: unknown, message = 'orca orchestration send secret') => ({
  agent: 'claude',
  workspaceId: null,
  terminalId,
  tool: 'SendMessage',
  input: { to, message }
})

test('a SendMessage plays at send time, from the calling terminal to the session named in to', async () => {
  const t = setup()
  t.talk.onTool(direct('tA', 'proj-b-32'))
  assert.equal(t.events.length, 0, 'posting happens later, on a timer')
  await t.clock.advance(0)
  assert.equal(t.events.length, 1)
  assert.deepEqual(t.events[0].from, A)
  assert.deepEqual(t.events[0].to, B)
  assert.equal(t.events[0].text, '', 'the message is never read')
  assert.equal(t.talk.waiting.sends, 0, 'its body is not taken for an orchestration send')
})

test('a SendMessage to a bare session name (current Claude Code) or a name with a ref plays', async () => {
  for (const to of ['proj-b', 'proj-b [0384ec]', 'Proj-B']) {
    const t = setup()
    t.talk.onTool(direct('tA', to))
    await t.clock.advance(0)
    assert.equal(t.events.length, 1, to)
    assert.deepEqual(t.events[0].to, B, to)
  }
  // A folder that itself ends in two hex characters matches itself before the old-suffix guess.
  const db = setup({ folders: { 'shop-db': B, shop: A }, terminals: { tC: { hostId: 'local', projectId: 'c' } } })
  db.talk.onTool(direct('tC', 'shop-db'))
  await db.clock.advance(0)
  assert.deepEqual(db.events[0].to, B)
})

test('a SendMessage to an unknown, ambiguous or same-project session plays nothing', async () => {
  const t = setup()
  t.talk.onTool(direct('tA', 'proj-c-32'))
  t.talk.onTool(direct('tA', 'proj-a-0d'))
  t.talk.onTool(direct('tA', 'badges-review'))
  t.talk.onTool(direct('tA', 42))
  await t.clock.advance(0)
  assert.equal(t.events.length, 0)
  assert.deepEqual(t.talk.waiting, { sends: 0, receives: 0 })
})

test('a SendMessage from a terminal not mapped yet waits for it', async () => {
  const t = setup({ terminals: {} })
  t.talk.onTool(direct('tLate', 'proj-b-32'))
  await t.clock.advance(1000)
  assert.equal(t.events.length, 0)
  t.terminals.set('tLate', A)
  await t.clock.advance(1000)
  assert.deepEqual(t.events[0].from, A)

  const gone = setup({ terminals: {} })
  gone.talk.onTool(direct('tNever', 'proj-b-32'))
  await gone.clock.advance(TALK_RESOLVE_WAIT_MS + 1000)
  assert.equal(gone.events.length, 0)
  assert.equal(gone.clock.pending(), 0, 'no timer left')
})

test('session names give their folder part', () => {
  assert.deepEqual(sessionFolders('market-api'), ['market-api'], 'current Claude Code: the bare folder')
  assert.deepEqual(sessionFolders('Market-API [0384ec]'), ['market-api'])
  assert.deepEqual(sessionFolders('shop-web-32'), ['shop-web-32', 'shop-web'], 'older suffix: exact name first')
  assert.deepEqual(sessionFolders('Shop-Design-0d [6c5c11]'), ['shop-design-0d', 'shop-design'])
  assert.deepEqual(sessionFolders('badges-impl-1'), ['badges-impl-1'])
  assert.deepEqual(sessionFolders('Goods screen mock-up'), [], 'a renamed title is not a folder')
  assert.deepEqual(sessionFolders('x'.repeat(200)), [])
  assert.deepEqual(sessionFolders(null), [])
})

test('no send, two sends, or a send outside the window leave the sender unknown', async () => {
  const none = setup()
  none.talk.onPrompt(receive('tB'))
  await none.clock.advance(0)
  assert.equal(none.events[0].from, null)

  const two = setup({ terminals: { tA: A, tB: B, tC: { hostId: 'local', projectId: 'c' } } })
  two.talk.onTool(send('tA'))
  two.talk.onTool(send('tC'))
  two.talk.onPrompt(receive('tB'))
  await two.clock.advance(0)
  assert.equal(two.events[0].from, null, 'ambiguous: no guess')

  const old = setup()
  old.talk.onTool(send('tA'))
  await old.clock.advance(TALK_PAIR_WINDOW_MS + 1)
  old.talk.onPrompt(receive('tB'))
  await old.clock.advance(0)
  assert.equal(old.events[0].from, null)
})

test('a sender seen only by workspace still resolves', async () => {
  const t = setup()
  t.talk.onTool({ ...send('tX'), terminalId: undefined, workspaceId: 'wsA' })
  t.talk.onPrompt(receive('tB'))
  await t.clock.advance(0)
  assert.deepEqual(t.events[0].from, A)
})

test('an unmapped receiver waits, then plays once it maps; past the wait it is dropped', async () => {
  const t = setup({ terminals: { tA: A } })
  t.talk.onPrompt(receive('tLate'))
  await t.clock.advance(1000)
  assert.equal(t.events.length, 0)
  t.terminals.set('tLate', B)
  await t.clock.advance(1000)
  assert.equal(t.events.length, 1)
  assert.deepEqual(t.events[0].to, B)

  const gone = setup({ terminals: {} })
  gone.talk.onPrompt(receive('tNever'))
  await gone.clock.advance(TALK_RESOLVE_WAIT_MS + 1000)
  assert.equal(gone.events.length, 0)
  assert.equal(gone.talk.waiting.receives, 0)
  assert.equal(gone.clock.pending(), 0, 'no timer left')
})

test('only orchestration prompts count; driving and launch prompts are ignored', async () => {
  const t = setup()
  t.talk.onPrompt(receive('tB', 'x', 'driving'))
  t.talk.onPrompt(receive('tB', 'x', 'launch'))
  await t.clock.advance(0)
  assert.equal(t.events.length, 0)
})

test('nothing is copied while talk is off (no lease, setting off, no consent)', async () => {
  const t = setup({ on: false })
  t.talk.onTool(send('tA'))
  t.talk.onPrompt(receive('tB'))
  await t.clock.advance(0)
  assert.deepEqual(t.talk.waiting, { sends: 0, receives: 0 })
  assert.equal(t.events.length, 0)
})

test('hook handlers are synchronous, never throw, and emit nothing themselves (I9)', () => {
  const t = setup()
  for (const bad of [null, undefined, 42, 'x', [], {}, { input: {} }, { terminalId: 7, prompt: 1 }]) {
    t.talk.onTool(bad)
    t.talk.onPrompt(bad)
  }
  t.talk.onPrompt(receive('tB'))
  assert.equal(t.events.length, 0, 'posting happens later, on a timer')
})

test('the receive queue is capped', async () => {
  const t = setup({ terminals: {} })
  for (let i = 0; i < TALK_PENDING_MAX + 5; i += 1) t.talk.onPrompt(receive(`t${i}`))
  assert.equal(t.talk.waiting.receives, TALK_PENDING_MAX)
})

test('stop clears what is waiting and its timer', async () => {
  const t = setup({ terminals: {} })
  t.talk.onTool(send('tA'))
  t.talk.onPrompt(receive('tB'))
  t.talk.stop()
  assert.deepEqual(t.talk.waiting, { sends: 0, receives: 0 })
  assert.equal(t.clock.pending(), 0)
})

test('orchestration sends are recognised in the usual tool input shapes', () => {
  assert.equal(isOrchestrationSend({ command: 'orca orchestration send --to term_x "hi"' }), true)
  assert.equal(isOrchestrationSend({ command: 'cd x && orca  orchestration ask --to y' }), true)
  assert.equal(isOrchestrationSend({ command: ['bash', '-lc', 'orca orchestration send --to y'] }), true)
  assert.equal(isOrchestrationSend('orca orchestration send'), true)
  assert.equal(isOrchestrationSend({ command: 'orca orchestration reply --id m1 --body ok' }), true)
  assert.equal(isOrchestrationSend({ command: 'orca orchestration dispatch --task t1 --to term_x' }), true)
  assert.equal(isOrchestrationSend({ command: 'orca orchestration check --peek' }), false)
  assert.equal(isOrchestrationCheck({ command: 'orca orchestration check --terminal term_x' }), true)
  assert.equal(isOrchestrationCheck({ command: 'orca orchestration send --to y' }), false)
  assert.equal(isOrchestrationCheck({ command: 'orca orchestration checkout' }), false)
  assert.equal(isOrchestrationSend({ command: 'orca orchestration inbox' }), false)
  assert.equal(isOrchestrationSend({ file_path: '/tmp/x', content: 'hello' }), false)
  assert.equal(isOrchestrationSend(null), false)
})

test('message text is one clean line within MESSAGE_MAX_CHARS (I7)', () => {
  const text = talkText(`line one\r\n\u001b[31mred\u001b[0m\tline two ${'x'.repeat(MESSAGE_MAX_CHARS * 2)}`)
  assert.ok(text.startsWith('line one red line two'), text)
  assert.ok([...text].length <= MESSAGE_MAX_CHARS)
  assert.equal(/[\u0000-\u001f\u007f]/.test(text), false)
})
