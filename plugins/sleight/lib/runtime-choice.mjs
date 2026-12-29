import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Keep selection independent of the own runtime's module graph.
export function glideOnlyInstallation(env = process.env, exists = existsSync) {
  return (env.SLEIGHT_RUNTIME === undefined || env.SLEIGHT_RUNTIME === 'own') &&
    !exists(env.SLEIGHT_CHATGPT_APP || '/Applications/ChatGPT.app') &&
    !exists(join(env.CODEX_HOME || join(homedir(), '.codex'), 'plugins/cache/openai-bundled/unified-computer-use'));
}

// The 2.0 routing table (runtime-groups.json). A group runs on Glide only with scoreboard evidence that meets the
// owner's bar: at least the engine path's passes, at or under its time. Anything else in the file fails closed to
// the ChatGPT engine for every group, which is what every user ran before the table existed.
export const RUNTIME_GROUP_IDS = Object.freeze(['native', 'safari', 'firefox', 'other-browsers', 'turbo-browsers']);
const runtimeName = runtime => runtime === 'own' ? 'Glide engine' : 'ChatGPT engine';
const ENGINE_TABLE = Object.freeze(Object.fromEntries(RUNTIME_GROUP_IDS.map(id => [id, 'engine'])));
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function validateRuntimeGroups(data) {
  if (data?.version !== 1 || !data.groups || typeof data.groups !== 'object') throw Error('RUNTIME_GROUPS_INVALID');
  if (Object.keys(data.groups).sort().join() !== [...RUNTIME_GROUP_IDS].sort().join()) throw Error('RUNTIME_GROUPS_INVALID step=groups');
  const table = {};
  for (const id of RUNTIME_GROUP_IDS) {
    const entry = data.groups[id];
    if (entry?.runtime !== 'engine' && entry?.runtime !== 'own') throw Error(`RUNTIME_GROUPS_INVALID step=${id}`);
    if (entry.runtime === 'own') {
      const e = entry.evidence;
      if (!e || typeof e.source !== 'string' || !e.source || !DATE.test(e.date ?? '') ||
          !Number.isSafeInteger(e.passes?.own) || !Number.isSafeInteger(e.passes?.engine) || e.passes.engine < 1 ||
          e.passes.own < e.passes.engine || !Number.isFinite(e.timeRatio) || e.timeRatio <= 0 || e.timeRatio > 1)
        throw Error(`RUNTIME_GROUPS_EVIDENCE step=${id}`);
    }
    table[id] = entry.runtime;
  }
  return Object.freeze(table);
}

let shipped;
// Tests pass a table; the product reads only the file beside this module.
export function runtimeGroups(table) {
  if (table !== undefined) return { table: validateRuntimeGroups(table) };
  if (shipped) return shipped;
  try { shipped = { table: validateRuntimeGroups(JSON.parse(readFileSync(new URL('./runtime-groups.json', import.meta.url), 'utf8'))) }; }
  catch (error) { shipped = { table: ENGINE_TABLE, problem: error.message.replace(/^(RUNTIME_GROUPS_\w+).*$/s, '$1') }; }
  return shipped;
}

const SAFARI = new Set(['safari', 'safari technology preview', 'com.apple.safari', 'com.apple.safaritechnologypreview']);
const FIREFOX = new Set(['firefox', 'firefox developer edition', 'firefox nightly', 'nightly', 'org.mozilla.firefox',
  'org.mozilla.firefoxdeveloperedition', 'org.mozilla.nightly']);
// Turbo's qualified browsers (direct-browser/browsers.mjs) and the browser ids the engine's createBrowserTab names.
const TURBO = new Set(['google chrome', 'chrome', 'com.google.chrome', 'helium', 'net.imput.helium']);
const OTHER = new Set(['google chrome beta', 'google chrome dev', 'google chrome canary', 'chromium', 'brave browser', 'brave',
  'microsoft edge', 'edge', 'vivaldi', 'arc', 'opera', 'orion', 'zen', 'zen browser', 'duckduckgo', 'chatgpt atlas', 'atlas',
  'com.google.chrome.beta', 'com.google.chrome.dev', 'com.google.chrome.canary', 'org.chromium.chromium', 'com.brave.browser',
  'com.microsoft.edgemac', 'com.vivaldi.vivaldi', 'company.thebrowser.browser', 'com.operasoftware.opera', 'com.kagi.kagimacos',
  'app.zen-browser.zen', 'com.duckduckgo.macos.browser', 'com.openai.atlas']);
// Browser families not listed by name above: channels, forks and other browsers. A browser never falls to native, so a
// native flip can't move a browser that no browser group's evidence covers.
const OTHER_FAMILY = /^(?:(?:google )?chrome\b|chromium|brave\b|microsoft edge|vivaldi\b|opera\b|arc\b|orion\b|zen\b|duckduckgo|librewolf|waterfox|floorp|tor browser|mullvad browser|sigmaos|com\.google\.chrome\.|org\.chromium\.|com\.brave\.|com\.microsoft\.edge|com\.vivaldi\.|com\.operasoftware\.|org\.torproject\.|net\.waterfox\.|io\.gitlab\.librewolf|one\.ablaze\.floorp|net\.mullvad\.)/;
// Engine surfaces with no app of their own (the in-app browser, Dot, MCP Apps) and pids name no group.
const UNGROUPED = new Set(['iab', 'dot', 'mcpapps']);

// A target as a js call names it: an app name, bundle id, an .app path (or a path inside the bundle), or a
// createBrowserTab browser id.
export function targetGroup(target) {
  if (typeof target !== 'string') return undefined;
  let name = target.trim();
  if (!name || /^\d+$/.test(name)) return undefined;
  const app = /([^/]+)\.app(?:\/|$)/i.exec(name);
  if (app) name = app[1];
  name = name.toLowerCase();
  if (UNGROUPED.has(name)) return undefined;
  if (SAFARI.has(name) || name.startsWith('com.apple.safari')) return 'safari';
  if (FIREFOX.has(name) || name.startsWith('org.mozilla.') || /^firefox\b/.test(name)) return 'firefox';
  if (TURBO.has(name)) return 'turbo-browsers';
  if (OTHER.has(name) || OTHER_FAMILY.test(name)) return 'other-browsers';
  return 'native';
}

function overridden(env) {
  if (env.SLEIGHT_RUNTIME === undefined) return undefined;
  if (env.SLEIGHT_RUNTIME !== 'engine' && env.SLEIGHT_RUNTIME !== 'own') throw Error('SLEIGHT_RUNTIME must be engine or own.');
  return env.SLEIGHT_RUNTIME;
}

// Per target: SLEIGHT_RUNTIME, then a Glide-only installation, then the target group's entry. Without a target this
// is the startup runtime: the one every group shares, or the ChatGPT engine when the table splits them (the router in
// runtime-router.mjs then sends each target to its own group's runtime).
export function selectRuntime(env = process.env, exists = existsSync, target, table) {
  const value = overridden(env);
  if (value) return value;
  if (glideOnlyInstallation(env, exists)) return 'own';
  const groups = runtimeGroups(table).table;
  if (target !== undefined) {
    const group = targetGroup(target);
    return group ? groups[group] : selectRuntime(env, exists, undefined, table);
  }
  return RUNTIME_GROUP_IDS.every(id => groups[id] === 'own') ? 'own' : 'engine';
}

// The startup plan: one runtime for the whole session, or a routed session with each group's runtime.
export function runtimePlan(env = process.env, exists = existsSync, table) {
  const value = overridden(env);
  const glideOnly = !value && glideOnlyInstallation(env, exists);
  const loaded = value || glideOnly ? undefined : runtimeGroups(table);
  const groups = Object.fromEntries(RUNTIME_GROUP_IDS.map(id => [id, value ?? (glideOnly ? 'own' : loaded.table[id])]));
  const runtimes = new Set(Object.values(groups));
  const reason = value ? 'override' : glideOnly ? 'glide-only' : 'table';
  return { routed: runtimes.size > 1, primary: runtimes.size > 1 ? 'engine' : [...runtimes][0], groups, reason,
    ...loaded?.problem ? { problem: loaded.problem } : {} };
}

export function runtimeSelectionReason(env = process.env, exists = existsSync, table, plan = runtimePlan(env, exists, table)) {
  if (plan.notice) return plan.notice;
  const selected = plan.primary;
  const name = runtimeName(selected);
  if (plan.reason === 'override') return `${name}: selected by SLEIGHT_RUNTIME=${selected}`;
  if (selected === 'own') return plan.reason === 'glide-only' ? 'Glide engine: selected because no ChatGPT engine is installed'
    : 'Glide engine: selected for every target group by runtime-groups.json';
  return plan.routed ? 'ChatGPT engine: selected at startup; runtime-groups.json routes each target group to its runtime'
    : 'ChatGPT engine: selected for every target group by runtime-groups.json or its fallback';
}

// One doctor line per group: the group, the runtime it gets and why.
export function runtimeGroupLines(env = process.env, exists = existsSync, table, plan) {
  try { plan ??= runtimePlan(env, exists, table); } catch { return []; }
  const why = { override: 'SLEIGHT_RUNTIME', 'glide-only': 'no ChatGPT engine installed', table: 'runtime-groups.json',
    'missing-tools': 'Glide helper unavailable' }[plan.reason];
  return [...plan.problem ? [`PROBLEM   runtime-groups.json is invalid (${plan.problem}); every group stays on the ChatGPT engine`] : [],
    ...RUNTIME_GROUP_IDS.map(id => `group     ${id}: ${runtimeName(plan.groups[id])} (${why})`)];
}
