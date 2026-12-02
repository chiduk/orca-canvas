// Parser fixture (design §7.14, normative). Written from the CLI's known screen shape, not captured
// from a live terminal (OI-02, §15 U4).
export const CLAUDE_WORKING: readonly string[] = [
  '\u001b[2m> fix the tax rounding in checkout v2\u001b[0m',
  '',
  "\u001b[38;5;231m⏺\u001b[0m I'll look at how the cart totals are rounded.",
  '',
  '\u001b[38;5;114m⏺\u001b[0m \u001b[1mRead\u001b[0m(src/checkout/tax.ts)',
  '  ⎿  Read 84 lines',
  '',
  '\u001b[38;5;114m⏺\u001b[0m \u001b[1mUpdate\u001b[0m(src/checkout/tax.ts)',
  '  ⎿  Updated src/checkout/tax.ts with 3 additions and 1 removal',
  '',
  '\u001b[38;5;231m⏺\u001b[0m Tax is now rounded per line item instead of on the',
  '  order total. Rerunning the cart tests next.',
  '',
  '\u001b[38;5;174m✻\u001b[0m Running cart tests… (12s · ↓ 1.2k tokens · esc to interrupt)',
  '',
  '╭──────────────────────────────────────────────────────────╮',
  '│ >                                                        │',
  '╰──────────────────────────────────────────────────────────╯',
  '  ? for shortcuts'
]

export const CLAUDE_PERMISSION: readonly string[] = [
  '\u001b[38;5;231m⏺\u001b[0m I need to run the retry tests before pushing.',
  '',
  '\u001b[38;5;114m⏺\u001b[0m \u001b[1mBash\u001b[0m(pnpm test push/retry)',
  '  ⎿  Running…',
  '',
  '╭──────────────────────────────────────────────────────────╮',
  '│ \u001b[1mBash command\u001b[0m                                             │',
  '│                                                          │',
  '│   pnpm test push/retry                                   │',
  '│   Run the retry tests                                    │',
  '│                                                          │',
  '│ Do you want to proceed?                                  │',
  '│ \u001b[38;5;153m❯ 1. Yes\u001b[0m                                                 │',
  "│   2. Yes, and don't ask again for pnpm test commands     │",
  '│   3. No, and tell Claude what to do differently (esc)    │',
  '╰──────────────────────────────────────────────────────────╯'
]
