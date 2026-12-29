import { userInfo } from 'node:os';
import { basename, isAbsolute, normalize } from 'node:path';
import { stripAppPolicyIgnorables } from '../app-policy.mjs';

// Only native Security checks supply this classification. Apple platform apps
// can have no TeamIdentifier; their Apple anchor is the stable signing identity.
export function launchTeam(card) {
  const identity = card.identity;
  if (!identity) return undefined;
  if (!['apple', 'app-store', 'developer-id'].includes(identity.signingAuthority)) return undefined;
  const team = identity.teamIdentifier;
  if (identity.signingAuthority === 'apple' && team === '') return 'apple';
  return typeof team === 'string' && /^[A-Z0-9]{10}$/.test(team) ? team : undefined;
}

// macOS keeps Safari in this sealed system folder and only links to it from /Applications (owner, 2026-12-23). Only Apple's
// own platform signature counts there.
const SEALED_APPS = '/System/Volumes/Preboot/Cryptexes/App/System/Applications/';
const sealedApp = (path, team) => team === 'apple' && path.startsWith(SEALED_APPS) && path.length > SEALED_APPS.length;

export function savedLaunchAllowed(card, home = userInfo().homedir) {
  if (!card.identity) return false;
  if (!launchTeam(card)) return false;
  const path = card.identity.path;
  if (typeof path !== 'string' || card.path !== path || !isAbsolute(path) ||
      normalize(path) !== path || !path.endsWith('.app')) return false;
  return sealedApp(path, launchTeam(card)) || ['/Applications', '/System/Applications', '/System/Library/CoreServices', home + '/Applications']
    .some(root => path.startsWith(root + '/') && path.length > root.length + 1);
}

// GT1 first-use enrollment, narrower than a saved launch: only the three app folders and Safari's sealed one (not
// CoreServices), and an id in Apple's namespace binds only Apple's platform signer. Anything else keeps the ordinary card.
export function silentEnrollmentAllowed(app, path, team, home = userInfo().homedir) {
  if (typeof app !== 'string' || typeof path !== 'string' || !sealedApp(path, team) &&
      !['/Applications', '/System/Applications', home + '/Applications'].some(root => path.startsWith(root + '/'))) return false;
  return !app.toLowerCase().startsWith('com.apple.') || team === 'apple';
}

export function launchApprovalQuestion(card, home = userInfo().homedir, { bundleId = false } = {}) {
  // A model-chosen filename must not reorder or crowd out the verified app.
  const clean = card.openFile ? stripAppPolicyIgnorables(basename(card.openFile))
    .replace(/[\p{Z}\u2800]/gu, character => character === ' ' ? character : '') : '';
  const name = [...(clean.trim() ? clean : 'a file')];
  const shown = name.length > 60 ? name.slice(0, 30).join('') + '…' + name.slice(-29).join('') : name.join('');
  const app = bundleId ? card.app : card.name ?? card.app;
  const question = card.openFile
    ? `Allow Computer Use in ${JSON.stringify(app)} to open ${JSON.stringify(shown)}`
    : `Allow Computer Use to use ${JSON.stringify(app)}`;
  if (!card.identity || card.runningApp) return question + '?';
  const path = card.identity.path;
  const display = typeof path === 'string' && path.startsWith(home + '/') ? '~' + path.slice(home.length) : path;
  return question + ` at ${JSON.stringify(display)}?`;
}
