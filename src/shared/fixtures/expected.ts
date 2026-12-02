// Expected extractMessage output for every fixture (design §7.14, normative).
export const EXPECTED = {
  claudeWorking: 'Tax is now rounded per line item instead of on the order total. Rerunning the cart tests next.',
  claudePermission: 'Do you want to proceed?',
  codexWorking: 'Cursor pagination is in place for GET /v2/projects. The schema did not change, so existing clients keep working.',
  codexApproval: 'Would you like to run the following command?',
  hostile: 'Done. <img src=x onerror=alert(1)><script>alert(2)</script> bell and red tab c1',
  choiceBelowNeedsPerson: 'Allow this command?',
  choiceBelowIdle: 'Tip: use /help for commands'
} as const
