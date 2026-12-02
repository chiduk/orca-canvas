import { assert, test } from 'orca/testing'
import { DEFAULT_SETTINGS, nextBubbleMode, readSettings } from './settings'

test('defaults for missing and wrong-typed values', () => {
  assert.deepEqual(readSettings(undefined), DEFAULT_SETTINGS)
  assert.deepEqual(readSettings('junk'), DEFAULT_SETTINGS)
  assert.deepEqual(readSettings([]), DEFAULT_SETTINGS)
  assert.deepEqual(
    readSettings({ bubbleMode: 'loud', talkAnimation: 'yes', readTerminalOutput: 0, showHiddenProjects: null }),
    DEFAULT_SETTINGS
  )
  assert.deepEqual(
    readSettings({
      bubbleMode: 'off',
      talkAnimation: false,
      readTerminalOutput: false,
      showHiddenProjects: true,
      orphanRetentionDays: 7,
      unknown: 1
    }),
    { bubbleMode: 'off', talkAnimation: false, readTerminalOutput: false, showHiddenProjects: true, orphanRetentionDays: 7 }
  )
  assert.equal(DEFAULT_SETTINGS.bubbleMode, 'active')
  assert.equal(DEFAULT_SETTINGS.orphanRetentionDays, 30)
})

test('orphanRetentionDays is clamped', () => {
  assert.equal(readSettings({ orphanRetentionDays: 0 }).orphanRetentionDays, 1)
  assert.equal(readSettings({ orphanRetentionDays: -4 }).orphanRetentionDays, 1)
  assert.equal(readSettings({ orphanRetentionDays: 9999 }).orphanRetentionDays, 365)
  assert.equal(readSettings({ orphanRetentionDays: 2.6 }).orphanRetentionDays, 3)
  assert.equal(readSettings({ orphanRetentionDays: Number.NaN }).orphanRetentionDays, 30)
  assert.equal(readSettings({ orphanRetentionDays: '10' }).orphanRetentionDays, 30)
})

test('nextBubbleMode cycles', () => {
  assert.equal(nextBubbleMode('active'), 'all')
  assert.equal(nextBubbleMode('all'), 'off')
  assert.equal(nextBubbleMode('off'), 'active')
})
