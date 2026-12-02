// Parser fixture (design §7.14, normative). Written from the CLI's known screen shape, not captured
// from a live terminal (OI-02, §15 U4).
export const HOSTILE: readonly string[] = [
  '\u001b]0;evil title\u0007⏺ Done. <img src=x onerror=alert(1)><script>alert(2)</script>',
  '\u0000\u0008bell\u0007 and \u001b[31mred\u001b[0m\ttab \u007f \u009b31m c1'
]
export const LONG_LINE: readonly string[] = ['⏺ ' + 'wide 👩‍👩‍👧 '.repeat(400)]
export const CHOICE_BELOW: readonly string[] = [
  'Allow this command?', '1. Yes', '2. No', '', 'Tip: use /help for commands'
]
