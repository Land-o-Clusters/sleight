import { cardText } from './card-text.mjs';
// Only authenticated prompt.submit text enters parseTypedApps. Catalog data is app metadata, never page or model text.
// Some app names hold invisible characters (German Systemeinstellungen has a soft hyphen), which no one types.
const fold = value => value.replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim().replace(/\.app$/i, '').toLocaleLowerCase('en-US');
const names = app => [...new Set([app.name, ...(app.names ?? [])].filter(n => typeof n === 'string' && n.trim()))];
const safeName = name => typeof name === 'string' && name.length > 0 && name.length <= 255 && !/[\x00-\x1f\x7f",]/.test(name);
const installed = apps => (Array.isArray(apps) ? apps : []).filter(a => typeof a?.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/.test(a.id) && safeName(a.name));
const appsCalled = (name, apps) => typeof name === 'string' && fold(name) ? installed(apps).filter(a => names(a).some(n => fold(n) === fold(name))) : [];
// Whether a list's row means this app: by its ID or any of its names. The one rule for what a removal is about.
const called = (app, row) => [app.id, ...names(app)].some(word => fold(word) === fold(row));
export const idsCalled = (row, apps) => apps.filter(app => called(app, row)).map(app => app.id);
// A row that can only be a name. Where no app is found for it, it may have meant any. A colon is in the notifications' row.
export const onlyAName = row => !/[.:]/.test(row.replace(/\.app$/i, ''));
// Whether a removal takes this as one app without a row: an installed app's exact ID, or an ID that no installed app goes by. For
// any other spelling the command prints the IDs and changes nothing.
export const takenAsId = (what, apps) => apps.some(app => app.id === what) || what.includes('.') && !onlyAName(what) && !idsCalled(what, apps).length;
export function resolveApp(name, apps) {
  const matches = appsCalled(name, apps);
  return matches.length === 1 ? matches[0] : undefined;
}
/** What `allow remove` and `permissions revoke` tell the person: { code, text }. They take a bundle ID, or a row word for word.
 *  took: the lists it came off. known: apps with their names. rows: what is still stored. A name gets the command for each ID
 *  with it, and so does a row that is left under another spelling of the app, because then the app isn't revoked yet. */
export function revokeReport(what, { took, known, rows, command, done }) {
  const others = took.length ? rows.filter(row => row !== what && known.some(app => called(app, what) && called(app, row)))
    : [...new Set(known.filter(app => app.id !== what && called(app, what)).map(app => app.id))];
  const commands = others.map(row => `  sleight-mcp ${command} ${/^[\w.-]+$/.test(row) ? row : `'${row.replaceAll("'", "'\\''")}'`}\n`).join('');
  if (others.length) return { code: 1, text: (took.length ? `Took ${what} off ${took.join(' and ')}, but the same app is still allowed as another entry. Run:\n`
    : `This takes a bundle ID, so nothing changed. For ${what}, run:\n`) + commands };
  return took.length ? { code: 0, text: `${done} ${what} (${took.join(', ')}). It asks again from its next action.\n` } : { code: 1 };
}
// Whether a card that quotes this name and carries this bundle ID is about one installed app. Another app may share the
// name: the ID tells them apart. Two installed copies with one ID stay ambiguous.
export function appNamed(name, id, apps) {
  const same = installed(apps).filter(a => a.id === id);
  return typeof name === 'string' && !!fold(name) && same.length === 1 && names(same[0]).some(n => fold(n) === fold(name));
}
// End punctuation and quotes around a typed name don't change what the person meant. A comma or a question mark can.
const END_PUNCTUATION = /[.!\u3002\uff01]+$/u;
const QUOTED = /^(?:"(.*)"|'(.*)'|`(.*)`|\u201c(.*)\u201d|\u201e(.*)[\u201c\u201d]|\u2018(.*)\u2019|\u201a(.*)[\u2018\u2019]|\u00ab(.*)\u00bb|\u00bb(.*)\u00ab)$/u;
function typedApp(phrase, apps) {
  // The name as typed wins, so an app whose name ends in "!" is still that app. The first name that fits any app ends the
  // search: two that fit are a question, never a reason to try a shorter name.
  for (let name = phrase.trim(), next; ; name = next) {
    const found = appsCalled(name, apps);
    if (found.length) return found;
    next = name.replace(END_PUNCTUATION, '').replace(QUOTED, (all, ...parts) => parts.slice(0, -2).find(p => p !== undefined)).trim();
    if (next === name) return [];
  }
}
export function parseTypedApps(text, apps) {
  if (typeof text !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) return [];
  const granted = new Set();
  for (const line of [text.split(/\r?\n/, 1)[0]]) {
    const match = /^allow[ \t]+(.+)$/i.exec(line.trim());
    if (!match) continue;
    // Resolve the whole phrase first, for an app whose name itself includes "and".
    const whole = typedApp(match[1], apps);
    const parts = whole.length ? [whole] : match[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map(n => typedApp(n, apps));
    if (parts.every(found => found.length === 1)) for (const [app] of parts) granted.add(app.id);
  }
  return [...granted];
}
// A first line that starts with "allow" and grants nothing, which the person wouldn't otherwise learn. The line may be
// ordinary prose ("allow users to export"), so the notice leaves that judgment to Claude.
export const unmatchedAllowNotice = 'sleight: That "allow" line names no single app, so it approved nothing. If the user meant an approval, tell them, and ask for only: allow <app name>';
export const unmatchedAllow = (text, apps) => /^[ \t]*allow(?![\p{L}\p{N}_-])/iu.test(text) && !parseTypedApps(text, apps).length;
export function isPresent(state, origin) {
  if (origin === 'bridge') return false;
  // Missing metadata preserves the host's existing physical-card behavior.
  if (typeof state?.locked !== 'boolean' || !Number.isFinite(state.idleSeconds) || state.idleSeconds < 0) return true;
  return !state.locked && state.idleSeconds < 120;
}
const implied = [
  // Explicit phrases only: "email validation" or "the deck of cards logic" names no app.
  ['mailto:', /\b(?:e-?mail (?:it|this|that|them|me|him|her|us)\b|send (?:an |the |a )?e-?mail\b|e-?mail to\s+\S|mail (?:it |this |that )?to\s+\S)/i],
  ['.docx', /\.docx\b|\bWord doc(?:ument)?\b/i],
  ['.xlsx', /\.xlsx\b|\b(?:create|make|build|start|open|fill|edit|update)\s+(?:a|an|the|my|this|new|some)\s+(?:new\s+)?(?:spreadsheet|workbook)\b|\bin (?:a|the|my) (?:spreadsheet|workbook)\b/i],
  ['.pptx', /\.pptx\b|\b(?:create|make|build|start|open|edit|update)\s+(?:(?:a|an|the|my|this|new|some)\s+(?:new\s+)?(?:slides|slide deck|deck|presentation)|slides)\b/i],
  ['.ics', /\.ics\b|\b(?:calendar invite|meeting invite|schedule a meeting)\b/i],
];
export function predictApps(text, catalog = {}) {
  const apps = installed(catalog.apps), found = new Map();
  const escaped = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const inContext = name => {
    const n = escaped(name.replace(/\.app$/i, ''));
    // The name must match its own case ("in notes" is prose) and not be a file name (Messages.tsx).
    const after = '(?:\\.app)?(?![\\p{L}\\p{N}_])(?!\\.[\\p{L}\\p{N}])';
    return new RegExp(`(?:(?<![\\p{L}\\p{N}_])(?:[Ii]n|[Ww]ith|[Uu]sing|[Oo]pen|[Aa]pp)\\s+${n}${after}|(?<![\\p{L}\\p{N}_])${n}${after}\\s+[Aa]pp\\b)`, 'u').test(text);
  };
  for (const app of apps) if (names(app).some(n => inContext(n) && resolveApp(n, apps)?.id === app.id)) found.set(app.id, app);
  for (const [key, pattern] of implied) if (pattern.test(text)) {
    const app = apps.find(a => a.id === catalog.defaults?.[key]); if (app) found.set(app.id, app);
  }
  return [...found.values()];
}
// These conditional lines are inventoried separately so they add nothing to the ordinary prompt.
export const upfrontAsk = apps => apps.length ? `sleight: Ask the user to reply: allow ${apps.map(a => a.name).join(', ')}` : undefined;
export const physicalApprovalNotice = 'This step needs the user at the Mac. Approval requires physical input. The card or form stays open.';
// The host takes no forms and sleight's own panel is turned off, so nothing is open anywhere.
export const noPromptNotice = 'This step needs the user, but no approval could be shown here and nothing is waiting. Ask the user to unset SLEIGHT_APPROVAL_PROMPT, then start a new session.';
// Only a person may answer, and the question wants more than the yes or no sleight's own panel takes.
export const panelCantAnswerNotice = "This step asks the user for details that sleight can't collect in this app. Nothing was shown and nothing is waiting. Ask the user to do this step themselves.";
// Only a press at the Mac counts, and nobody was there to see a card.
export const notOfferedNotice = 'This step needs the user at the Mac, and no card is open there. Ask them to go to the Mac, then try again.';
// An action or Turbo was allowed in this app, and the person has declined, removed or blocked it since.
export const appEndedNotice = app => `sleight may not use ${app} now. The user declined it, removed its approval or blocked it. Nothing was sent. Tell them. Their next message lets you ask again.`;
// Glide's approval ended without a decision (it expired, was dismissed or was withdrawn), so this claims no open card.
export const unansweredNotice = 'This step needs the user at the Mac, or in the approval form if this app showed one. No answer came, so nothing was allowed. The next call asks again.';
export const unansweredFor = name => `${cardText(name, { maxBytes: 200 })}: ${unansweredNotice}`;
export const declinedNotice = app => `The user declined ${app}. Stop and tell them. Don't work around it. Their next message lets you ask again.`;
export const remoteApprovalNotice = app => `"${app}" needs approval on the Mac. Ask the user to reply: allow ${app}`;

export function createRemoteApprovals({ run }) {
  return {
    presence: () => run('remote-approvals.js', { operation: 'presence' }),
    catalog: () => run('remote-approvals.js', { operation: 'catalog' }),
  };
}
