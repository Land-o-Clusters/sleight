import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverExtensions } from '../browser-discovery.mjs';
import { serverFromChatGPTApp, NODE_REL, NODE_REPL_REL, REPL_REL } from '../setup.mjs';
import { unwrappedLaunch } from './engine-launch.mjs';
import { createSurfaceCache } from './surface-cache.mjs';

const PLUGIN_DIR = ['plugins', 'cache', 'openai-bundled', 'unified-computer-use'];
const SERVER_KEY = 'cua_repl';

// "26.930.31730" > "26.928.20755"; folders that are not dotted numbers sort first.
function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// Setup is the default fix for a missing engine: it needs the ChatGPT app installed, not a Codex sign-in.
export const setupCommand = () => `\`${fileURLToPath(new URL('../../bin/sleight-mcp', import.meta.url)).replace(homedir(), '~')} setup\``;

export function resolveServer(env = process.env) {
  const codexHome = env.CODEX_HOME || join(homedir(), '.codex');
  const root = join(codexHome, ...PLUGIN_DIR);
  const fromBundle = () => {
    const fallback = serverFromChatGPTApp({ env });
    if (fallback.error) {
      return { error: `no Codex computer-use plugin at ${root}, and no engine in the ChatGPT app. Install the ChatGPT desktop app (no sign-in needed), then run ${setupCommand()}.` };
    }
    const serverEnv = { ...fallback.env };
    serverEnv.CUA_REPL_ENABLED_SURFACES = env.SLEIGHT_SURFACES || 'computer';
    return { ...fallback, env: serverEnv, fromChatGPTApp: true };
  };
  if (!existsSync(root)) return fromBundle();
  const versions = readdirSync(root)
    .filter(v => /^\d+(\.\d+)*$/.test(v) && existsSync(join(root, v, '.mcp.json')))
    .sort(compareVersions);
  if (!versions.length) return fromBundle();

  const version = versions.at(-1);
  const configPath = join(root, version, '.mcp.json');
  let server;
  try {
    server = JSON.parse(readFileSync(configPath, 'utf8')).mcpServers?.[SERVER_KEY];
  } catch (err) {
    return { error: `could not read ${configPath}: ${err.message}` };
  }
  // Codex 2026-11 ships a disabled stub here (`"command": "node"`, no args) once the engine lives in the ChatGPT
  // app. A disabled entry, or one that names a bare command, means the app's bundled engine is the one to run.
  // An absolute command that's missing keeps its old handling (engine updates keep the running engine then).
  if (!server?.command || server.enabled === false || !isAbsolute(server.command)) {
    const fallback = fromBundle();
    return fallback.error ? { error: server?.command ? `${configPath} names no runnable "${SERVER_KEY}" server (command ${JSON.stringify(server.command)}), and no engine in the ChatGPT app. Install the ChatGPT desktop app (no sign-in needed), then run ${setupCommand()}.` : `${configPath} has no "${SERVER_KEY}" server` } : fallback;
  }

  const serverEnv = { ...server.env };
  // Automatic selection below uses only a recent connected-extension inventory.
  serverEnv.CUA_REPL_ENABLED_SURFACES = env.SLEIGHT_SURFACES || 'computer';

  // Cache directories can lag an in-place ChatGPT update. Only relabel a launch
  // when both its runtime and REPL resolve to this app's installed files, or when
  // it runs this app's node_repl directly or through the shell.
  const args = server.args || [];
  const app = env.SLEIGHT_CHATGPT_APP || '/Applications/ChatGPT.app';
  const launch = unwrappedLaunch(server.command, args);
  let installed, appLaunch = false;
  try {
    if (launch.nodeRepl ? realpathSync(launch.runtime) === realpathSync(join(app, NODE_REPL_REL))
      : realpathSync(launch.runtime) === realpathSync(join(app, NODE_REL)) &&
        realpathSync(engineLaunchPaths(launch.args).script) === realpathSync(join(app, REPL_REL))) {
      appLaunch = true;
      const plist = readFileSync(join(app, 'Contents/Info.plist'), 'utf8');
      installed = /<key>CFBundleShortVersionString<\/key>\s*<string>(\d+(?:\.\d+)*)<\/string>/.exec(plist)?.[1];
    }
  } catch { /* Missing version evidence keeps the configured version. */ }
  return { version: installed || version, ...(installed && installed !== version ? { configVersion: version } : {}),
    ...(appLaunch && !installed ? { appVersionUnreadable: true } : {}),
    configPath, command: server.command, args, env: serverEnv };
}

// Node options that take their value as the next argument. Engine 26.1023.50603 starts its server
// with `--import file:///…/require-browser-access.mjs` before the script, so the script isn't args[0].
export const NODE_VALUE_FLAGS = new Set(['--import', '--require', '-r', '--loader', '--experimental-loader', '--env-file',
  '--conditions', '-C', '--input-type', '--title', '--redirect-warnings', '--diagnostic-dir', '--report-dir']);
// A malformed file URL stays as typed, so the existence check that follows fails closed.
const asPath = arg => { if (!arg.startsWith('file:')) return arg; try { return fileURLToPath(arg); } catch { return arg; } };
// An option value names a file when it is a file URL, an absolute path or a ./ or ../ path. A bare package
// name (`--import tsx`) is node's to resolve.
const namesFile = value => value.startsWith('file:') || isAbsolute(value) || /^\.\.?\//.test(value);

// The files an engine launch names: its script (the first argument that is neither an option nor an option's
// value), the files its options name (separate or `--opt=value`), and every later absolute path or file URL.
// `others` holds both kinds; `optionFiles` only the files options name, which must exist before a launch.
export function engineLaunchPaths(args) {
  let script, takesValue = false;
  const others = [], optionFiles = [];
  const optionValue = value => { if (namesFile(value)) { const path = asPath(value); others.push(path); optionFiles.push(path); } };
  for (const arg of args) {
    if (typeof arg !== 'string') continue;
    if (takesValue) { takesValue = false; optionValue(arg); continue; }
    if (arg.startsWith('-')) {
      const eq = arg.indexOf('=');
      if (eq > 0) { if (NODE_VALUE_FLAGS.has(arg.slice(0, eq))) optionValue(arg.slice(eq + 1)); }
      else takesValue = NODE_VALUE_FLAGS.has(arg);
      continue;
    }
    if (script === undefined) { script = asPath(arg); continue; }
    if (arg.startsWith('file:') || isAbsolute(arg)) others.push(asPath(arg));
  }
  return { script, others, optionFiles };
}

// A restart needs no script for node_repl. Unrecognized shell launches keep the script check.
export function restartLaunchFiles(command, args) {
  const launch = unwrappedLaunch(command, args);
  const { script, others } = launch.nodeRepl ? { others: launch.args.filter(arg => isAbsolute(arg)) } : engineLaunchPaths(launch.args);
  return [['runtime', command], ...launch.wrapper ? [['program', launch.runtime]] : [],
    ...launch.nodeRepl ? [] : [['script', script]], ...others.map(path => ['argument', path])];
}

export function selectSurfaces(server, env = process.env, options) {
  if (env.SLEIGHT_SURFACES) {
    server.env.CUA_REPL_ENABLED_SURFACES = env.SLEIGHT_SURFACES;
    return;
  }
  // Started from ChatGPT.app, the browser surface needs a Codex sign-in ("Codex auth token is
  // unavailable", 2026-10-10), so it stays computer-only unless the user sets SLEIGHT_SURFACES.
  if (server.fromChatGPTApp) { server.env.CUA_REPL_ENABLED_SURFACES = 'computer'; return; }
  const cache = createSurfaceCache(server, options);
  server.env.CUA_REPL_ENABLED_SURFACES = cache.connected ? 'browser,computer' : 'computer';
  server.env.BROWSER_USE_AVAILABLE_BACKENDS = 'chrome';
  return cache;
}

// Doctor checks live availability; launch uses the cache without a synchronous discovery engine.
export async function probeSurfaces(server, env = process.env, options) {
  if (env.SLEIGHT_SURFACES) {
    server.env.CUA_REPL_ENABLED_SURFACES = env.SLEIGHT_SURFACES;
    return;
  }
  // Started from ChatGPT.app, the browser surface needs a Codex sign-in ("Codex auth token is
  // unavailable", 2026-10-10), so it stays computer-only unless the user sets SLEIGHT_SURFACES.
  if (server.fromChatGPTApp) { server.env.CUA_REPL_ENABLED_SURFACES = 'computer'; return; }
  const browsers = await discoverExtensions(server, options);
  server.env.CUA_REPL_ENABLED_SURFACES = browsers.length ? 'browser,computer' : 'computer';
  // The in-app browser needs ChatGPT host context. Auto mode uses extensions only.
  server.env.BROWSER_USE_AVAILABLE_BACKENDS = 'chrome';
}
