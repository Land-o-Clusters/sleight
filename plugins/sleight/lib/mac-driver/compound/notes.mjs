import { createReadCompactor, GUARD_MARK, GUARD_END } from '../../compact-reads.mjs';

export const COMPOUND_MENU_NOTICES = Object.freeze([
  "sleight: inspected the requested menu without opening it.",
  "sleight: inspected the requested submenu without opening it.",
  "sleight: opened the menu and chose the item."
]);

export const KEY_SURFACE_NOTICE = 'sleight: surface changed after key N; read before more input.';

export const SETTINGS_ACTION_NOTICES = Object.freeze({
  'not-chosen': 'sleight: typed, option not chosen. Pick an option from the list.',
  'value-changed': 'sleight: combo choice unconfirmed. Read before more input.',
  'ax-selected': 'sleight: verified selection through AXSelected.',
  'command-flag': 'sleight: verified selection through a Command-click.',
});

export function settingsResultNotes(replies) {
  return [...new Set(replies.map(row => {
    const route = row.delivery === 'sent-verified' && Number.isSafeInteger(row.settingsSelectionRoute)
      ? [undefined, 'ax-selected', 'command-flag'][row.settingsSelectionRoute] : undefined;
    const key = route ?? row.comboChoice;
    return Object.hasOwn(SETTINGS_ACTION_NOTICES, key) ? SETTINGS_ACTION_NOTICES[key] : undefined;
  }).filter(Boolean))];
}

// Reuse the engine's small-alert rule on the exact printed modal subtree. No
// extra AX read, hidden-menu walk, document read or new alert classifier.
export function compoundResultNotes(observations) {
  const notes = [];
  for (const row of observations) {
    // GLS5 F5: a key whose own post read recorded its sheet is not told to stop here.
    const ownOpened = Array.isArray(row.ownSheet?.created) && row.ownSheet.created.includes(row.readId);
    if (row.requiresRead === true && Number.isSafeInteger(row.surfaceChangedAfterKey) && row.surfaceChangedAfterKey > 0 && !ownOpened)
      notes.push(KEY_SURFACE_NOTICE.replace('key N', 'key ' + row.surfaceChangedAfterKey));
    if (row.semantics === 'menu-inspection' && ['inspected the requested submenu without opening it', 'inspected the requested menu without opening it'].includes(row.note)) notes.push(COMPOUND_MENU_NOTICES[row.note.includes('submenu') ? 1 : 0]);
    if (row.semantics === 'menu-accessibility' && row.note === 'opened the menu and chose the item through Accessibility') notes.push(COMPOUND_MENU_NOTICES[2]);
    if (typeof row.text !== 'string' || row.truncated !== false) continue;
    const lines = row.text.split('\n');
    // The helper proved this default button inside the call's own last sheet (S7).
    const lastSheet = Array.isArray(row.ownSheet?.rows) ? row.ownSheet.rows.at(-1) : undefined;
    const defaultLine = Number.isSafeInteger(row.ownSheet?.defaultButton)
      ? lines.find(line => new RegExp(`^\\t*${row.ownSheet.defaultButton} button `).test(line)) : undefined;
    const defaultName = defaultLine && /^\t*\d+ button (?!\()([^,]+)/.exec(defaultLine)?.[1];
    for (let index = 1; index < lines.length; index++) {
      const match = /^(\t*)(\d+) ((?:sheet|dialog|alert|system dialog)(?: |$).*)$/.exec(lines[index]);
      if (!match) continue;
      const own = Number(match[2]) === lastSheet && defaultName;
      const depth = match[1].length;
      const children = [];
      for (let next = index + 1; next < lines.length; next++) {
        const child = /^(\t*)\d+ /.exec(lines[next]);
        if (!child || child[1].length <= depth) break;
        children.push(lines[next].slice(depth));
      }
      const modal = [lines[0], lines[index].slice(depth), ...children].join('\n');
      const compactor = createReadCompactor({ scrollNote: false });
      const action = compactor.beginAction('await app.pressKey("Return")');
      const output = compactor.process([{ type: 'text', text: GUARD_MARK + modal + GUARD_END }], { action });
      notes.push(...output.filter(item => item.type === 'text' && item.text.startsWith('sleight: the alert says "'))
        .map(item => own ? `${item.text} Default: ${JSON.stringify(defaultName.slice(0, 80))}.` : item.text));
    }
  }
  return [...new Set(notes)];
}
