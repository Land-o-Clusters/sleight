// RT8 must verify bundleId and executableName against the running app's code
// signature (including team identity), and supply its complete trusted ancestry.
// Never pass REPL arguments as policy facts or as the user-setting argument.
// This module reads bundled policy only; it grants no approval or settings writes.
import { readFileSync } from 'node:fs';

const read = name => JSON.parse(readFileSync(new URL(`./app-policy/${name}.json`, import.meta.url), 'utf8'));
const categories = read('categories'), rules = read('rules');
const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const inventory = read('bundles');
const bundles = new Map(inventory.apps.map(app => [normalize(app.bundleId), app.category]));
// Third-party password managers show revealed passwords as plain text, which the secure-field check can't see (D165).
for (const id of Object.keys(inventory.additionalPasswordManagers)) bundles.set(normalize(id), 'password-managers');
const terminals = new Map(inventory.apps.filter(app => app.category === 'terminals')
  .map(app => [normalize(app.bundleId), app.name]));
for (const [id, name] of Object.entries(inventory.additionalTerminals)) terminals.set(normalize(id), name);
const terminalExecutables = new Set([...terminals.values()].map(normalize));
for (const helper of ['hyper', 'kitty']) {
  terminalExecutables.add(helper + ' helper');
  for (const role of ['renderer', 'gpu', 'plugin']) terminalExecutables.add(`${helper} helper (${role})`);
}

export function protectedAppRefusal(bundleId) {
  const category = bundles.get(normalize(bundleId));
  return category && category !== 'terminals' ? categories[category].sentence : undefined;
}

export const terminalWarning = name =>
  `This app could be dangerous: ${name} is a terminal, and Claude could type and run commands in it.`;

export function terminalName(bundleId) {
  const id = normalize(bundleId);
  const helper = rules.terminalHelperPrefixes.find(prefix => id === prefix || id.startsWith(prefix + '.'));
  return terminals.get(helper ? helper.slice(0, -'.helper'.length) : id);
}

// A known selector can refuse before a window probe. It never grants access.
// The resolved process still passes the full policy even after an opt-in.
export function terminalSelector(selector) {
  const name = normalize(selector).split('/').at(-1).replace(/\.app$/, '');
  if (name === 'iterm') return 'iTerm2';
  return terminalName(selector) ?? (terminalExecutables.has(name) ? name : undefined);
}

const safeMethods = new Set([...rules.readMethods, ...rules.pointerMethods]);
const keyInput = new Set(rules.keyInputMethods);
const confusables = new Map(Object.entries(rules.titleConfusables)
  .flatMap(([latin, variants]) => [...variants].map(character => [character, latin])));
export const stripAppPolicyIgnorables = value => value
  .replace(/[\p{M}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '');
const skeleton = value => [...stripAppPolicyIgnorables(value.normalize('NFKD').toLowerCase())]
  .map(character => confusables.get(character) ?? character).join('');
export { skeleton as appPolicySkeleton };
const identityKey = value => skeleton(value).replace(/[^\p{L}\p{N}]/gu, '');
const invalid = cause => ({ allow: false, category: null, code: 'APP_POLICY_INVALID_METADATA', cause,
  sentence: null, cardRisk: null, overridden: false });

function decision(category, allow = false, overrideEligible = false) {
  if (!category) return { allow: true, category: null, code: null, sentence: null, cardRisk: null, overridden: false };
  const row = categories[category];
  return { allow, category, code: allow ? null : row.code, sentence: allow ? null : row.sentence,
    cardRisk: row.cardRisk, overridden: allow && overrideEligible };
}

// A terminal executable can replace an approved process during a card wait.
function classify(id, executableName) {
  const category = bundles.get(id);
  if (category) return category;
  const executable = normalize(executableName.split(/[\\/]/u).at(-1));
  if (terminalName(id) || terminalExecutables.has(executable)) return 'terminals';
  return null;
}

/**
 * RT8 repeats this at acquisition and before input. Metadata is trusted runtime
 * evidence, never model text. Malformed metadata returns a refusal with a cause.
 * Only { kind: 'non-app' } describes a known non-app ancestor; unavailable
 * ancestry is null/undefined and refuses.
 * secureInput is true only when the approved app's own process holds secure event
 * input (DriverSession.secureInputHeld, strip2 F1); another app's secure input is
 * false. Pointer and semantic writes never refuse on it; keys, text and unknown
 * operations do. Missing/malformed flags refuse input.
 * focusedSecureField comes from the current leased window's tree.
 * allowForbiddenTargets is read freshly from the user-only setting, never cached.
 * The helper repeats the secure-input check before each key post (the input
 * ticket); a JS decision cannot close the sampling race.
 * An allow still requires RT8's identity, approval and lease checks.
 */
export function evaluateAppPolicy(metadata = {}, settings = {}) {
  // Runtime lookup failures, including throwing accessors, never escape as an allow.
  try { return evaluate(metadata, settings); }
  catch { return invalid('metadata-read'); }
}

function evaluate(metadata, settings) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return invalid('metadata');
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return invalid('settings');
  const { bundleId, executableName, executablePath, processAncestry, windowTitle, operation,
    secureInput, focusedSecureField } = metadata;
  const { allowForbiddenTargets = false } = settings;
  const id = normalize(bundleId);
  if (!id) return invalid('bundleId');
  if (!Array.isArray(processAncestry) || !processAncestry.length) return invalid('processAncestry');
  if (typeof windowTitle !== 'string') return invalid('windowTitle');
  if (typeof executableName !== 'string' || !identityKey(executableName.split(/[\\/]/u).at(-1)))
    return invalid('executableName');
  if (executablePath !== undefined && (typeof executablePath !== 'string' || !executablePath.trim()))
    return invalid('executablePath');
  if (operation !== undefined && typeof operation !== 'string') return invalid('operation');
  for (const [index, process] of processAncestry.entries()) {
    if (process && typeof process === 'object' && !Array.isArray(process) &&
        process.kind === 'non-app' && Object.keys(process).length === 1) continue;
    if (!process || typeof process !== 'object' || Array.isArray(process) ||
        process.kind !== undefined || typeof process.bundleId !== 'string' || !normalize(process.bundleId)) {
      return invalid(`processAncestry[${index}]`);
    }
  }
  const category = classify(id, executableName);
  const terminal = category === 'terminals';

  // Unknown and missing operations are input, never an exemption from a guard.
  // Pointer input stays allowed beside a focused secure field (clicking Sign in while the password field has focus);
  // it never reads or types into that field.
  if (!safeMethods.has(operation)) {
    if (typeof secureInput !== 'boolean' || (secureInput && (keyInput.has(operation) ||
        !rules.semanticWriteMethods.includes(operation)))) return decision('secure-input');
    if (focusedSecureField === true) return decision('secure-field');
    if (focusedSecureField === 'unknown') return decision('secure-field');
    // An absent responder or ancestry that never reached the bound root stays
    // allowed for background input. Reached single-line fields with unreadable
    // names or values report unknown and refuse above. AX targets also repeat
    // their secure checks in DriverSemantic and before keyboard posts.
    if (![true, false, undefined, 'unavailable'].includes(focusedSecureField)) return { ...decision(null), allow: false,
      code: 'KEY_FOCUS_UNAVAILABLE', sentence: 'KEY_FOCUS_UNAVAILABLE step=target-responder.', step: 'focus' };
  }
  return decision(category, terminal && allowForbiddenTargets === true, terminal);
}
