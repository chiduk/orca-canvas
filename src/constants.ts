// Every number the plugin uses (SRS §7), in one place. Values marked "design-added" are not in the
// SRS; each is used by exactly the rule that names it (design §6.1).

// --- SRS §7.1 layout and size -------------------------------------------------------------
export const TILE_W = 72
export const TILE_H = 84
export const FOLDER_W = 80
export const FOLDER_H = 96
export const FOLDER_MAX_AVATARS = 4
export const GRID_COL = 128
export const GRID_ROW = 156
export const GROUP_PAD = 12
export const GROUP_SIDE_INSET = 16
export const GROUP_HEAD_H = 30
export const BUBBLE_RESERVE_H = 64
export const BUBBLE_W = 120
export const BUBBLE_LINES = 2
export const BUBBLE_OFFSET_BOTTOM = 88
export const CANVAS_MIN_XY = 4
/** design-added; 60000 per fix pass 1 (lead): 300 × GRID_ROW in one column fits */
export const CANVAS_MAX_XY = 60000
export const CANVAS_GRID_PX = 16
/** (CANVAS_MIN_XY, CANVAS_MIN_XY) per fix pass 2 (lead): the panel's layer inset now gives the
 *  header and bubble room this origin used to reserve. Stored layouts are not moved. */
export const AUTO_ORIGIN = { x: CANVAS_MIN_XY, y: CANVAS_MIN_XY } as const
export const AUTO_MAX_COLS = 6
export const TIDY_MAX_COLS = 4
export const LIST_ROW_H = 32
export const LIST_AVATAR_PX = 22
export const GROUP_NAME_MAX = 40
export const AVATAR_GRID = 8
export const AVATAR_SPRITES = 10
export const AVATAR_PALETTES = 6

// --- SRS §7.2 interaction -----------------------------------------------------------------
export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 1.4
export const ZOOM_STEP = 0.1
export const DRAG_THRESHOLD_PX = 4
export const DRAG_SCALE = 1.06
export const DOUBLE_CLICK_MS = 400
export const NUDGE_PX = 16
export const NUDGE_LARGE_PX = 64
export const LOADING_INDICATOR_DELAY_MS = 200
export const ANNOUNCE_MIN_GAP_MS = 5000

// --- SRS §7.3 talk ------------------------------------------------------------------------
export const TALK_TRAVEL_MS = 1400
export const TALK_LINGER_MS = 2800
export const TALK_DEMO_STEP_MS = 4800
export const TALK_MIN_GAP_MS = 600
export const TALK_HOP_MS = 450
export const TALK_HOP_PX = 6
export const TALK_HOP_COUNT = 2
export const TALK_TRAIL_DELAYS_MS = [70, 140, 210] as const
export const TALK_TRAIL_OPACITY = [0.7, 0.45, 0.25] as const
export const TALK_LINK_DASH = '2 5'
export const TALK_LINK_WIDTH = 1.5
export const TALK_LINK_MARCH_MS = 500
export const TALK_LINK_FADE_MS = 600
export const TALK_PING_MS = 900
export const TALK_PING_COUNT = 2
export const TALK_PING_SCALE = 1.45
export const TALK_POP_MS = 320
export const TALK_BOW_MAX = 110
export const TALK_BOW_RATIO = 0.35
export const TALK_BOW_BASE = 24
export const TALK_QUEUE_MAX = 5
export const TALK_PENDING_MAX = 20
export const TALK_STALE_MS = 15000
/** Hook source: a send seen in a sender's tool call pairs with a receive up to this much later. */
export const TALK_PAIR_WINDOW_MS = 10000
/** Hook source: a send pairs with the receiver's later `orca orchestration check` up to this much
 *  later. Orca nudges an agent only once it is idle, so a reading can lag the send by minutes. */
export const TALK_CHECK_WINDOW_MS = 120000
/** Hook source: sends kept for pairing. */
export const TALK_SENDS_MAX = 20
/** Hook source: how long a received message waits for its terminal to map to a project. */
export const TALK_RESOLVE_WAIT_MS = 4000
/** Hook source: how often an unmapped message is tried again. */
export const TALK_RESOLVE_RETRY_MS = 500
/** Hook source: at most this much of a tool input is scanned for an orchestration send. */
export const TALK_TOOL_SCAN_CHARS = 4000

// --- SRS §7.4 refresh, budgets, storage ---------------------------------------------------
export const SNAPSHOT_POLL_MS = 10000
export const EVENT_DEBOUNCE_MS = 500
export const STATUS_MAX_LAG_MS = 3000
export const WATCH_RENEW_MS = 20000
export const WATCH_LEASE_MS = 45000
export const WATCH_KEYS_MAX = 300
export const SETTINGS_REFRESH_MS = 20000
export const OPEN_INDICATOR_MAX_MS = 1000
export const TERMINAL_READ_LINES = 80
export const MESSAGE_SCAN_LINES = 12
export const MESSAGE_MAX_CHARS = 200
export const TERMINAL_READ_MIN_INTERVAL_MS = 15000
export const TERMINAL_READ_BUDGET = 10
export const TERMINAL_READ_CONCURRENCY = 2
export const AGENTS_LIST_BUDGET = 20
export const RETRY_BASE_MS = 1000
export const RETRY_CAP_MS = 30000
export const RETRY_MAX = 3
export const RATE_LIMIT_NOTICE_AFTER = 3
export const LAYOUT_SAVE_DEBOUNCE_MS = 400
/** A storage write that has not settled by then counts as failed (fix pass 2, lead decision). */
export const LAYOUT_WRITE_TIMEOUT_MS = 10000
export const LAYOUT_SYNC_MAX_MS = 2000
export const STALE_NOTICE_MS = 60000
export const ORPHAN_RETENTION_DAYS = 30
export const PROJECTS_SOFT_MAX = 300

// --- design-added (design §6.1) -----------------------------------------------------------
/** Window of the three budgets below and of SRS "/10 s". */
export const BUDGET_WINDOW_MS = 10000
export const AGENTS_LIST_CONCURRENCY = 4
/** N7: half of 200 per 10 s. */
export const POST_BUDGET = 100
/** 200 KiB → `full: true` (SRS §5.6). */
export const POST_MAX_BYTES = 204800
/** 240 KiB layout size guard (SRS §5.6). */
export const LAYOUT_MAX_BYTES = 245760
/** N11 */
export const HOST_CALL_TIMEOUT_MS = 5000
/** Batches `canvas.message.changed`. */
export const MESSAGE_POST_DEBOUNCE_MS = 100
/** `canvas.watch` when messageKeys/hover change. */
export const WATCH_CHANGE_DEBOUNCE_MS = 300
/** How long `canvas.snapshot` waits for agents.list results. */
export const SNAPSHOT_AGENTS_WAIT_MS = 2000
/** Layout polling when storage.onDidChange is unusable (OI-14). */
export const STORAGE_POLL_MS = 1000
/** 6 h (design G7). */
export const LAST_SEEN_REFRESH_MS = 21600000
/** Bubble "3m" refresh. */
export const RELATIVE_TIME_TICK_MS = 30000
/** Extra canvas extent; bubble culling margin. */
export const VIEWPORT_MARGIN_PX = 240
export const REQUEST_SNAPSHOT_TIMEOUT_MS = 15000
export const REQUEST_WATCH_TIMEOUT_MS = 5000
export const REQUEST_OPEN_TIMEOUT_MS = 10000
export const REQUEST_TOGGLE_TIMEOUT_MS = 5000
