import { assert, test } from 'orca/testing'
import { PALETTE_IDS } from './shared/canvas-model'
import { S } from './strings'

const BANNED = /\b(please|simply|just)\b/i
/** "just now" is a time (the mockup's talk bubble, FR-TALK), not filler. */
const ALLOWED = /\bjust now\b/gi

/** Every string leaf of S, and the source of every function (its template text). */
function walk(value: unknown, path: string, out: { path: string; text: string }[]): void {
  if (typeof value === 'string') out.push({ path, text: value })
  else if (typeof value === 'function') out.push({ path, text: String(value) })
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) walk(child, `${path}.${key}`, out)
  }
}

test('copy lint: no please, simply or just anywhere in S', () => {
  const leaves: { path: string; text: string }[] = []
  walk(S, 'S', leaves)
  assert.ok(leaves.length > 50, 'the walk reached the leaves')
  for (const leaf of leaves) {
    assert.ok(!BANNED.test(leaf.text.replace(ALLOWED, '')), `${leaf.path}: ${leaf.text}`)
  }
  assert.ok(BANNED.test('just do it'), 'the lint still bans filler just')
})

test('relative time: now, 3m, 4m, 2h, 1d', () => {
  assert.equal(S.relative(0), 'now')
  assert.equal(S.relative(59_999), 'now')
  assert.equal(S.relative(-5), 'now')
  assert.equal(S.relative(3 * 60_000), '3m')
  assert.equal(S.relative(4 * 60_000 + 59_000), '4m')
  assert.equal(S.relative(2 * 3_600_000 + 1), '2h')
  assert.equal(S.relative(86_400_000), '1d')
  assert.equal(S.bubbleMeta('Claude', '3m'), 'Claude · 3m')
  assert.equal(S.bubbleMeta(null, '3m'), '3m')
})

test('tile name carries status, agent message and group', () => {
  assert.equal(
    S.tile.name({ name: 'checkout', status: 'attention', agent: 'Claude', message: 'Proceed?', group: 'Product' }),
    'checkout, Needs you, Claude: Proceed?, in Product'
  )
  assert.equal(S.tile.name({ name: 'api', status: 'working' }), 'api, Agent working')
  assert.equal(S.tile.name({ name: 'api', agent: null, message: 'Done' }), 'api, Done')
  assert.equal(S.tile.name({ name: 'api', host: 'ssh:box' }), 'api (ssh:box)')
  assert.equal(S.bubbleModeLabel('all'), 'Message bubbles: All')
  assert.equal(S.zoomPercent(1.2), '120%')
})

test('folder name carries status like a tile name', () => {
  assert.equal(S.group.folderWithStatus('Product', 5, 'attention'), 'Product · 5, Needs you, Click to expand')
  assert.equal(S.group.folderWithStatus('Product', 5, 'working'), 'Product · 5, Agent working, Click to expand')
  assert.equal(S.group.folderWithStatus('Product', 5, 'none'), 'Product · 5, Click to expand')
  assert.equal(S.group.folderWithStatus('Product', 5, 'unknown'), 'Product · 5, Click to expand')
})

test('every palette has a name; a custom colour reads as Custom #rrggbb', () => {
  for (const id of PALETTE_IDS) assert.ok(S.palette[id].length > 0, id)
  assert.equal(S.paletteName('lilac'), 'Lilac')
  assert.equal(S.paletteName('#3a7bd5'), 'Custom #3a7bd5')
})

test('talk copy: sender, receiver and unknown sender', () => {
  assert.equal(S.talk.to('api'), '→ api')
  assert.equal(S.talk.from('web'), 'web · just now')
  assert.equal(S.talk.received, 'Message received · just now')
  assert.equal(S.talk.announce(null, 'api'), 'api received a message')
  assert.equal(S.talk.announce('web', 'api'), 'web sent a message to api')
})
