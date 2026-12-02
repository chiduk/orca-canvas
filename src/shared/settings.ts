// contributes.settings, read defensively (design §6.4, FR-PLUGIN-04). Shared by panel and worker.
import { ORPHAN_RETENTION_DAYS } from '../constants'
import type { BubbleMode, PluginSettings } from '../protocol'

const BUBBLE_MODES: readonly BubbleMode[] = ['active', 'all', 'off']
const RETENTION_MIN_DAYS = 1
const RETENTION_MAX_DAYS = 365

export const DEFAULT_SETTINGS: PluginSettings = {
  bubbleMode: 'active',
  talkAnimation: true,
  readTerminalOutput: true,
  showHiddenProjects: false,
  orphanRetentionDays: ORPHAN_RETENTION_DAYS
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** Any wrong-typed or missing value falls back to its default; orphanRetentionDays is rounded and
 *  clamped to [1, 365]. Never throws (FR-PLUGIN-04 A1). */
export function readSettings(raw: unknown): PluginSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...DEFAULT_SETTINGS }
  const value = raw as Record<string, unknown>
  const mode = BUBBLE_MODES.find((m) => m === value.bubbleMode) ?? DEFAULT_SETTINGS.bubbleMode
  const days = value.orphanRetentionDays
  return {
    bubbleMode: mode,
    talkAnimation: bool(value.talkAnimation, DEFAULT_SETTINGS.talkAnimation),
    readTerminalOutput: bool(value.readTerminalOutput, DEFAULT_SETTINGS.readTerminalOutput),
    showHiddenProjects: bool(value.showHiddenProjects, DEFAULT_SETTINGS.showHiddenProjects),
    orphanRetentionDays:
      typeof days === 'number' && Number.isFinite(days)
        ? Math.min(RETENTION_MAX_DAYS, Math.max(RETENTION_MIN_DAYS, Math.round(days)))
        : DEFAULT_SETTINGS.orphanRetentionDays
  }
}

/** active → all → off → active (FR-BUBBLE-02). */
export function nextBubbleMode(mode: BubbleMode): BubbleMode {
  return BUBBLE_MODES[(BUBBLE_MODES.indexOf(mode) + 1) % BUBBLE_MODES.length]
}
