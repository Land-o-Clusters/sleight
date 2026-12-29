// The parent's one clipboard policy (GCK1 C2, LAWS CB1): the runtime never writes the general pasteboard and never
// reads it. Copy and Cut write it (action-labels.mjs keeps that table for the stale-number rules); Paste makes the app
// read it, so a Paste menu item, button or secondary action refuses too. The chord rule is the relay's, moved here.
import { clipboardCommandStart, clipboardLabelWrites, normalizeActionLabel, regexWord, MAC_CLIPBOARD_WRITE_REFUSAL } from './action-labels.mjs';
import { macDriverRole } from './mac-driver/roles.mjs';

export const clipboardReadLabels = Object.freeze({
  en: 'paste',
  es: 'pegar',
  fr: 'coller',
  de: 'einsetzen',
  pt: 'colar',
  it: 'incolla|incollare',
  ja: '貼り付け|貼付|ペースト',
  zh: '粘贴|粘貼|貼上',
  ko: '붙여넣기',
});
const clipboardReadWords = new RegExp(Object.entries(clipboardReadLabels).flatMap(([language, labels]) =>
  labels.split('|').map(label => {
    const word = regexWord(normalizeActionLabel(label));
    if (/^(?:ja|zh|ko)$/.test(language)) return word;
    const start = language === 'en' ? clipboardCommandStart : String.raw`(?<![\p{L}\p{N}])`;
    return `${start}${word}(?![\\p{L}\\p{N}])`;
  })).join('|'), 'u');

export const MAC_CLIPBOARD_READ_REFUSAL = 'This action would paste from the clipboard, which sleight never reads. Nothing was sent. Use typeText instead.';

export function clipboardLabelReads(shown) {
  const label = normalizeActionLabel(shown);
  return label === null || clipboardReadWords.test(label);
}

// 'write', 'read' or undefined for a shown label.
export function clipboardLabelClass(shown) {
  if (clipboardLabelWrites(shown, { commands: true })) return 'write';
  if (clipboardLabelReads(shown)) return 'read';
  return undefined;
}

export function refuseClipboardCommand(shown) {
  const kind = clipboardLabelClass(shown);
  if (!kind) return;
  throw Object.assign(Error(kind === 'write' ? MAC_CLIPBOARD_WRITE_REFUSAL : MAC_CLIPBOARD_READ_REFUSAL),
    { code: 'ACTION_UNSUPPORTED', parentSafety: true, delivery: 'not-sent', retry: 'safe', clipboard: 'untouched' });
}

// Copy, Cut and Paste chords by physical key name: Command (and its aliases) with C, X or V, and Shift+Insert.
// Control+C and Control+X are allowed, with the change count as the backstop (LAWS, CB1G).
export function clipboardChord(key) {
  if (typeof key !== 'string') return false;
  const chord = key.normalize('NFKC').toLowerCase().split('+').map(part => part.trim());
  return chord.includes('shift') && chord.at(-1) === 'insert' ||
    chord.some(part => ['super', 'cmd', 'command', 'meta', 'controlormeta'].includes(part)) && /^(?:key)?[cxv]$/.test(chord.at(-1));
}

export const clipboardSecondaryAction = name => typeof name === 'string' && /^(?:copy|cut|paste)$/i.test(name.trim());

// The names a DriverTree row shows: its title, its Description, and for a menu item its ID (Cocoa menus print the
// action selector there, "paste:", in every language).
const clipboardRoles = new Set(['button', 'menu item', 'menu bar item', 'menu button', 'pop up button']);
export const clipboardMenuLink = parents => parents.some(body => /^(?:menu|menu bar)(?=[ ,]|$)/.test(body));
export function clipboardControl(body, parents = []) {
  const role = macDriverRole(body);
  return clipboardRoles.has(role) || role === 'link' && clipboardMenuLink(parents);
}

export function rowNames(body) {
  if (typeof body !== 'string') return [];
  const role = macDriverRole(body);
  const rest = body.slice(role.length).replace(/^ \([^)]*\)/, '').replace(/^,? /, '');
  const parts = rest.split(/, (?=[A-Za-z][A-Za-z ]*:)/);
  const first = parts[0];
  const prefix = /^([A-Za-z][A-Za-z ]*):/.exec(first)?.[1];
  const fieldNames = /^(?:Description|Help|Field Label|Value|Details|Placeholder|ID|URL|Selected text|Secondary Actions)$/;
  const title = prefix ? (fieldNames.test(prefix) ? undefined : prefix)
    : first.replace(/ \(submenu, \d+ items\)$/, '');
  const field = key => parts.find(part => part.startsWith(key + ': '))?.slice(key.length + 2);
  return [title, field('Description'), /^menu (?:bar )?item$/.test(role) ? field('ID') : undefined].filter(name => name);
}

// A row whose shown names include a clipboard command: activating it would write or read the pasteboard.
export function refuseClipboardRow(body) {
  for (const name of rowNames(body)) refuseClipboardCommand(name);
}
