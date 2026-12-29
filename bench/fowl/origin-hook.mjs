#!/usr/bin/env node
// Elicitation hook for the sleight arm of FowlBrowser's rounds (bench/fowl/rounds.sh). The engine asks before its
// browser extension first reaches a site. FowlBrowser has no such step, and the Codex arm in FowlBrowser's own runs
// passed the Wikipedia and MDN tasks, so those sites were allowed there. This accepts the same prompt for the rounds'
// sites, for the session only (sleight never sends "always"), and declines everything else, as FowlBrowser's own
// elicitation hook declines every prompt.
// Browsers the h2h rounds use, plus the hand-off tasks' native apps, all on the benchmark allowlist (LAWS).
import { execFileSync } from 'node:child_process';
import { literalValue, parseCell, walk, withCellCache } from '../../plugins/sleight/lib/code-ast.mjs';
export const APPS = ['Google Chrome', 'Helium', 'Firefox', 'Safari', 'Preview', 'TextEdit'];
const ORIGINS = ['https://en.wikipedia.org', 'https://developer.mozilla.org'];

// The benchmark's own pages on 127.0.0.1 (LAWS: extension access to them is approved) also get downloads: the hand-off
// invoice download was declined on 2026-10-12. Raw CDP stays declined everywhere, as in every earlier round.

// FowlBrowser's demo serves each site on its port and the next (the DemoID pop-up on 5421, the card frame on 5414).
const LOCAL_PORTS = ['5411', '5412', '5413', '5414', '5420', '5421', '5431', '5432'];

// The real-window gate supplies browser aliases, the round's marker and the launched PID.
export function gateWindow(env = process.env) {
  try {
    const gate = JSON.parse(env.FOWL_GATE_WINDOW ?? 'null');
    return gate && Array.isArray(gate.apps) && gate.apps.length && gate.apps.every(a => typeof a === 'string' && a) &&
      typeof gate.title === 'string' && /^Sleight Gate [\w-]{8,}$/.test(gate.title) ? gate : null;
  } catch { return null; }
}
function gateTitle(gate, title) {
  // Chrome and Helium put " - <app name>" and maybe a profile name after the page title. The marker has the round's UUID.
  if (gate.browserOnly && typeof title === 'string' && title.startsWith(gate.title + ' - ')) return true;
  // Safari prefixes its window title with the profile name.
  return typeof title === 'string' && (title === gate.title ||
    title.endsWith(' — ' + gate.title) && /^[^—]*\S — /.test(title) && title.indexOf(' — ') === title.length - gate.title.length - 3);
}

export const GLIDE_POPUP_GUIDE = 'In the Glide engine, select the dedicated marker window first. For a task pop-up in the same browser and profile, use its reported title. Keep the opener handle to return.';
export const GLIDE_POPUP_READ = 'Benchmark popup read: var popup = await cua.getApp({windowId: <id>});';
export const GLIDE_POPUP_REFUSAL = 'Benchmark: select the dedicated marker first. Another window ID needs a fresh benchmark popup read notice.';
const originalRead = 'If the original marker window is still bound, use its existing handle for one read with getAXState({ budgetMs: 250 }). Stop if the read fails. Never repeat input that may have arrived.';
const lostWindow = 'BENCHMARK_WINDOW_LOST: The original benchmark handle is unavailable. Stop this slot. Keep the prior input outcome.';

// A plain Chrome or Helium round reaches its own browser and no other app. The ChatGPT engine keeps an Always allow list of
// its own, and an app on it raises no prompt that could be declined, so every sleight call is checked before it runs. The
// check reads the parsed code and refuses what it can't place: a tool it doesn't know, a computed name, or `cua` used as
// anything but the object of a plain call. Glide may also name a window id, which its private approval store limits.
const APP_TOOLS = ['open_file', 'drag', 'select_window'], NO_TARGET = ['js_reset', 'turn_ended'];
const CUA_CALLS = ['getApp', 'getState', 'listApps'];
const ESCAPES = new Set(['globalThis', 'global', 'eval', 'Function', 'require', 'process', 'Reflect', 'constructor']);
function reachesOnly(ast, apps, windowIds) {
  const nodes = [...walk(ast)], placed = new Set();
  const own = node => { const name = literalValue(node); return typeof name === 'string' && apps.includes(name); };
  const byWindow = node => windowIds && node?.type === 'ObjectExpression' && node.properties.some(p => p.key?.name === 'windowId') &&
    node.properties.every(p => p.type === 'Property' && !p.computed && (p.key.name === 'windowId' || p.key.name === 'app' && own(p.value)));
  for (const node of nodes) {
    const callee = node.type === 'CallExpression' ? node.callee : undefined;
    if (callee?.type !== 'MemberExpression' || callee.computed || callee.object.type !== 'Identifier' || callee.object.name !== 'cua') continue;
    const method = callee.property.name, target = node.arguments[0];
    if (!CUA_CALLS.includes(method) || method === 'getApp' && !own(target) && !byWindow(target)) return false;
    placed.add(callee.object);
  }
  return nodes.every(node => !['ImportExpression', 'ThisExpression'].includes(node.type) &&
    (node.type !== 'Identifier' || !ESCAPES.has(node.name) && (node.name !== 'cua' || placed.has(node))) &&
    (node.type !== 'MemberExpression' || !node.computed || literalValue(node.property) !== 'constructor'));
}
export function browserOnlyCheck(e, env = process.env) {
  const gate = gateWindow(env), tool = /^mcp__plugin_sleight_computer__(\w+)$/.exec(e.tool_name ?? '')?.[1];
  if (!gate?.browserOnly || !tool || NO_TARGET.includes(tool)) return null;
  const input = e.tool_input ?? {}, refusal = `Benchmark: this round may use ${gate.apps[0]} only. Call cua.getApp(${JSON.stringify(gate.apps[0])}) directly, with the name as a string literal.`;
  if (tool !== 'js') return APP_TOOLS.includes(tool) && gate.apps.includes(input.app) ? null : refusal;
  // The engine parses a cell as a module and Glide as a script. Every reading that parses has to pass.
  const code = String(input.code ?? ''), readings = [false, true].map(script => withCellCache(() => parseCell(code), { script }));
  const parsed = readings.filter(reading => reading.ast);
  if (!parsed.length) return `Benchmark: this cell doesn't parse (${readings[0].error.reason}). Nothing ran.`;
  return parsed.every(({ ast }) => reachesOnly(ast, gate.apps, env.SLEIGHT_RUNTIME === 'own')) ? null : refusal;
}

function browserPids(bundle) {
  const script = `ObjC.import('AppKit'); function run(argv) {
    const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(argv[0]);
    return JSON.stringify(Array.from({length: Number(apps.count)}, (_, i) => Number(apps.objectAtIndex(i).processIdentifier)));
  }`;
  return JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, bundle], { encoding: 'utf8', timeout: 1500 }));
}
export function gateWindowCheck(e, env = process.env, census = browserPids) {
  if (!/(^|__)select_window$/.test(e.tool_name ?? '')) return null;
  const gate = gateWindow(env), input = e.tool_input ?? {};
  const keys = Object.keys(input).filter(k => input[k] !== undefined);
  if (gate && gate.apps.includes(input.app) && gateTitle(gate, input.title) && keys.every(k => ['app', 'title'].includes(k))) return null;
  if (!gate) return "Benchmark: select_window is allowed only for the gate's own window, and this round has no gate window.";
  // Away rounds trust the sole browser process after launch cleanup. This cannot distinguish profiles within that process.
  if (gate.checkBrowserPid === true && gate.apps.includes(input.app) && gate.apps[1] && Number.isSafeInteger(gate.pid) && gate.pid > 0 &&
      typeof input.title === 'string' && input.title.trim() && keys.every(k => ['app', 'title', 'windowNumber'].includes(k)) &&
      (input.windowNumber === undefined || Number.isSafeInteger(input.windowNumber) && input.windowNumber > 0)) {
    try {
      const pids = census(gate.apps[1]);
      if (pids.length === 1 && pids[0] === gate.pid) return null;
    } catch {} // Missing process evidence keeps the marker-only rule.
  }
  return `Benchmark: select_window is allowed only for the gate's own window, app ${gate.apps[0]} with the exact title ` +
    `"${gate.title}" (or "<profile> — ${gate.title}"). ` +
    (env.SLEIGHT_RUNTIME === 'own' ? originalRead + ' ' + GLIDE_POPUP_GUIDE :
      'Its title changes once a page loads; cua.getApp on the browser then addresses the same window. ' +
      'A pop-up that a task page opened in this browser and profile, as a result of a step the task asked for, may be used; once it closes, cua.getApp on the browser shows the dedicated window again.');
}

const sameProcess = (a, b) => a?.bundleId === b?.bundleId && a?.pid === b?.pid && a?.processStart === b?.processStart;
const touch = person => person?.inputSource === 'session tap' && person.reason !== 'input-source-unknown' &&
  person.personTookOver === false && Number.isSafeInteger(person.touchEpoch) && person.touchEpoch >= 0 ? person.touchEpoch : undefined;

// Installed only by the private benchmark server. The authenticated native
// reply's attributed flag is the GBF1 proof of a bound, uniquely new window
// after a post. Neither hook input nor rendered page/tool text is evidence.
export function gatePopupReads(env, clock = () => performance.now(), census) {
  const gate = gateWindow(env);
  if (!gate) throw Error('Invalid benchmark gate window');
  return Object.freeze({
    resetGuide: lostWindow,
    selectionMiss(error) {
      if (typeof error !== 'string' ||
          !/^(?:Expected exactly one matching window, found (?:0|[2-9]|\d{2,})\b|Title ending found \d+ windows:)/.test(error)) return undefined;
      return 'BENCHMARK_WINDOW_MISSING: Selection did not find exactly one benchmark marker. Stop this slot.';
    },
    recovery: retired => retired ? lostWindow : originalRead,
    browser: app => gate.apps.includes(app),
    opener: window => Number.isSafeInteger(gate.pid) && gate.pid > 0 && window?.pid === gate.pid &&
      window.identityVerified === true && gate.apps.includes(window.bundleId) && gateTitle(gate, window.title),
    claim(opener, result, person, observedAt) {
      const epoch = touch(person);
      if (epoch === undefined || !sameProcess(opener, result?.window) || result.window.windowId !== opener.windowId ||
          result.personTookOver === true || result.personPaused === true || result.delivery === 'not-sent') return;
      const candidates = Array.isArray(result.newWindows) ? result.newWindows.filter(row => row?.shownAgain !== true) : [];
      if (candidates.length !== 1) return;
      const row = candidates[0];
      if (row?.attributed !== true || row.shownAgain !== false || typeof row.windowId !== 'string' ||
          !/^[1-9][0-9]{0,9}$/.test(row.windowId) || Number(row.windowId) > 0xffffffff || row.windowId === opener.windowId ||
          !Number.isSafeInteger(row.afterMs) || row.afterMs < 0 || row.afterMs > 5000) return;
      return { id: row.windowId, until: observedAt + 5000 - row.afterMs, epoch };
    },
    fresh: proof => clock() <= proof.until,
    matches: (opener, proof, popup) => sameProcess(opener, popup) &&
      popup?.windowId === proof.id && popup.identityVerified === true && popup.onScreen === true && popup.minimized !== true,
    witnessed: (proof, person) => proof.epoch === touch(person),
    clock,
    notice: id => GLIDE_POPUP_READ.replace('<id>', id),
    refusal: GLIDE_POPUP_REFUSAL,
    // getApp's window option selects inside a js call, which the PreToolUse hook never sees. The runtime asks this
    // before the native selection raises anything: null admits, a string refuses (gwin1).
    selectRefusal: args => gateWindowCheck({ tool_name: 'select_window', tool_input: {
      app: args?.app, title: args?.title, url: args?.url, windowNumber: args?.windowNumber } }, env, census),
  });
}

export function answer(e, env = process.env) {
  const message = e.message ?? '';
  const origin = /^Allow Browser use to access (\S+)\?$/.exec(message)?.[1];
  const site = origin && origin.replace(/:\d+$/, '');
  // The whole message must be one of these forms, on one of the rounds' own servers, with no credentials. The engine's
  // download prompt reads "Allow download from <url>?" (the hand-off invoice, 2026-10-12 18:40 UTC).
  const url = /^Allow (?:Browser use to (?:access|download files from)|download from) (https?:\/\/[^\s?]+)\?$/.exec(message)?.[1];
  let local = false;
  try {
    const u = url && new URL(url);
    local = !!u && u.hostname === '127.0.0.1' && LOCAL_PORTS.includes(u.port) && !u.username && !u.password;
  } catch {}
  if (/\bCDP\b|devtools/i.test(message)) return 'decline';
  if (e.mcp_server_name === 'plugin:sleight:computer' && local) return 'accept';
  const selecting = /^Allow Claude to select a window in (.+)\? It changes the app's main window without activating the app\.$/.exec(message)?.[1];
  if (selecting) return e.mcp_server_name === 'plugin:sleight:computer' && gateWindow(env)?.apps.includes(selecting) ? 'accept' : 'decline';
  // The owner allowed sleight's drag in the gate's own browser during away rounds, as the native claim runs allow it (2026-10-17).
  const dragging = /^Allow Claude to drag in (.+?)\?/.exec(message)?.[1];
  if (dragging) return e.mcp_server_name === 'plugin:sleight:computer' && gateWindow(env)?.apps.includes(dragging) ? 'accept' : 'decline';
  const app = /^Allow Computer Use to use "(.+)"\?$/.exec(e.message ?? '')?.[1];
  const gate = gateWindow(env);
  if (gate?.browserOnly && app !== undefined) return e.mcp_server_name === 'plugin:sleight:computer' && gate.apps.includes(app) ? 'accept' : 'decline';
  return e.mcp_server_name === 'plugin:sleight:computer' && (ORIGINS.includes(site) || APPS.includes(app)) ? 'accept' : 'decline';
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const e = JSON.parse(input);
  if (e.hook_event_name === 'PreToolUse') {
    const reason = browserOnlyCheck(e) ?? gateWindowCheck(e);
    if (reason) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  } else {
    // Every declined prompt is logged next to the run, so a new prompt shows up in the report.
    if (answer(e) === 'decline') (await import('node:fs')).appendFileSync('/tmp/fb-rounds/declined-prompts.jsonl', JSON.stringify({ t: new Date().toISOString(), message: e.message, server: e.mcp_server_name }) + '\n');
    if (process.env.FOWL_HOOK_LOG) (await import('node:fs')).appendFileSync(process.env.FOWL_HOOK_LOG, JSON.stringify({ message: e.message, server: e.mcp_server_name, action: answer(e) }) + '\n');
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'Elicitation', action: answer(e), content: {} } }));
  }
}

if (import.meta.main) main();
