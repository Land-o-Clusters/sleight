export function glideWindowPrompt(app, title, { alreadyOpen = false } = {}) {
  const acquire = `let app = await cua.getApp(${JSON.stringify(app)}, {window: ${JSON.stringify(title)}});`;
  return 'Start your first js cell with `' + acquire + '` ' +
    (alreadyOpen ? 'The fixture page is already open; use the returned handle and tree. Do not call browser_open. ' :
      'If the task begins by opening a known URL, put await app.open(url) after that statement in the same cell, with the task URL as a string literal. ') +
    'If you supplied the wrong argument shape, use the two-argument statement above in a fresh cell. ' +
    'If Glide says "No window selected", stop if you cannot identify the dedicated window.\n\n';
}
// A plain round's browser is the only process of its app (checkBrowserOwner) with one window, so the app's name is enough.
// Glide can't select a Chromium window by title: its AXDocument is the page's address, not a file.
export function glideAppPrompt(app) {
  return 'Start your first js cell with `let app = await cua.getApp(' + JSON.stringify(app) + ');` ' +
    'If the task begins by opening a known URL, put await app.open(url) after that statement in the same cell, with the task URL as a string literal.\n\n';
}
