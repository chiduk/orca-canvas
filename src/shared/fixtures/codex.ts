// Parser fixture (design §7.14, normative). Written from the CLI's known screen shape, not captured
// from a live terminal (OI-02, §15 U4).
export const CODEX_WORKING: readonly string[] = [
  '\u001b[2m› add cursor pagination to GET /v2/projects\u001b[0m',
  '',
  '• \u001b[1mExplored\u001b[0m',
  '  └ Read routes/projects.ts, pagination.ts',
  '',
  '• \u001b[1mEdited\u001b[0m routes/projects.ts (+18 -4)',
  '',
  '• Cursor pagination is in place for GET /v2/projects. The',
  '  schema did not change, so existing clients keep working.',
  '',
  '• Working (8s • esc to interrupt)',
  '',
  '› Ask Codex to do anything',
  '',
  '  gpt-5.5 · 82% context left'
]

export const CODEX_APPROVAL: readonly string[] = [
  '• I need to run the retry tests to confirm the fix.',
  '',
  '  Would you like to run the following command?',
  '',
  '  $ pnpm test push/retry',
  '',
  '› 1. Yes, proceed (y)',
  "  2. Yes, and don't ask again for this command (a)",
  '  3. No, and tell Codex what to do differently (esc)',
  '',
  '  Press enter to confirm or esc to cancel'
]
