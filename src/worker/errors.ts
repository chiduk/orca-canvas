// Host error codes → what the worker does about them (SRS §6.4, design §7.3).
import { RETRY_BASE_MS, RETRY_CAP_MS } from '../constants'

export type HostCode =
  | 'consent_required'
  | 'capability_denied'
  | 'rate_limited'
  | 'unavailable'
  | 'not_permitted'
  | 'invalid_params'
  | 'unknown_method'
  | 'timeout'
  | 'action_failed'
  | 'too_large'
  | 'cancelled'

export type ErrorAction = 'stop_all' | 'feature_off' | 'pause' | 'backoff' | 'next_cycle' | 'silent'

const ACTIONS: Readonly<Record<HostCode, ErrorAction>> = {
  consent_required: 'stop_all',
  capability_denied: 'feature_off',
  rate_limited: 'pause',
  unavailable: 'backoff',
  not_permitted: 'feature_off',
  invalid_params: 'feature_off',
  unknown_method: 'feature_off',
  timeout: 'next_cycle',
  action_failed: 'next_cycle',
  // Cannot be observed (panels.post returns void); avoided by measuring first (§7.8).
  too_large: 'next_cycle',
  cancelled: 'silent'
}

function isHostCode(value: unknown): value is HostCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ACTIONS, value)
}

/** Unknown or missing code → 'action_failed'. */
export function errorCode(error: unknown): HostCode {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code
    if (isHostCode(code)) return code
  }
  return 'action_failed'
}

export function retryAfterMs(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null
  const value = (error as { retryAfterMs?: unknown }).retryAfterMs
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function actionFor(code: HostCode): ErrorAction {
  return ACTIONS[code] ?? 'next_cycle'
}

/** min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** attempt), attempt from 0. */
export function backoffDelay(attempt: number): number {
  return Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt))
}

/** An Error carrying `code`, so a handler can reject the panel with a host code (E5). */
export function hostError(code: HostCode, message?: string): Error & { code: HostCode } {
  const error = new Error(message ?? code) as Error & { code: HostCode }
  error.code = code
  return error
}
