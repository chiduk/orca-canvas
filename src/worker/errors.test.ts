import { assert, test } from 'orca/testing'
import { RETRY_BASE_MS, RETRY_CAP_MS } from '../constants'
import { actionFor, backoffDelay, errorCode, hostError, retryAfterMs, type HostCode } from './errors'

test('actionFor every code; unknown is next_cycle', () => {
  const expected: Record<HostCode, string> = {
    consent_required: 'stop_all',
    capability_denied: 'feature_off',
    rate_limited: 'pause',
    unavailable: 'backoff',
    not_permitted: 'feature_off',
    invalid_params: 'feature_off',
    unknown_method: 'feature_off',
    timeout: 'next_cycle',
    action_failed: 'next_cycle',
    too_large: 'next_cycle',
    cancelled: 'silent'
  }
  for (const [code, action] of Object.entries(expected)) {
    assert.equal(actionFor(code as HostCode), action, code)
  }
  assert.equal(errorCode({ code: 'conflict' }), 'action_failed')
  assert.equal(errorCode(new Error('x')), 'action_failed')
  assert.equal(errorCode(null), 'action_failed')
  assert.equal(actionFor(errorCode({ code: 'something_new' })), 'next_cycle')
})

test('backoffDelay doubles and caps', () => {
  assert.equal(backoffDelay(0), RETRY_BASE_MS)
  assert.equal(backoffDelay(1), RETRY_BASE_MS * 2)
  assert.equal(backoffDelay(2), RETRY_BASE_MS * 4)
  assert.equal(backoffDelay(30), RETRY_CAP_MS)
})

test('errorCode and retryAfterMs read host errors defensively', () => {
  assert.equal(errorCode({ code: 'rate_limited' }), 'rate_limited')
  assert.equal(retryAfterMs({ code: 'rate_limited', retryAfterMs: 2500 }), 2500)
  assert.equal(retryAfterMs({ retryAfterMs: -1 }), null)
  assert.equal(retryAfterMs({ retryAfterMs: '5' }), null)
  assert.equal(retryAfterMs(undefined), null)
  const error = hostError('unavailable')
  assert.ok(error instanceof Error)
  assert.equal(errorCode(error), 'unavailable')
})
