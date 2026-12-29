import { execFile as execFileCb, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { glideOnlyInstallation, runtimeSelectionReason, runtimePlan } from './runtime-choice.mjs';
import { writeSetupRuntime } from './runtime-setup-state.mjs';
import { selectReplNode } from './repl/node.mjs';
import { withLauncher } from './launcher-command.mjs';
export { glideOnlyInstallation } from './runtime-choice.mjs';

const execFileAsync = promisify(execFileCb);
const HOST_GRANTS_MISSING = 2;
const INSTALLER_REL = 'Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app/Contents/SharedSupport/Codex Computer Use Installer.app/Contents/MacOS/Codex Computer Use Installer';
export const HELPER_REL = 'Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app';
export const NODE_REL = 'Contents/Resources/cua_node/bin/node';
export const REPL_REL = 'Contents/Resources/cua_node/lib/node_modules/@oai/cua-repl/bin/cua-repl.mjs';
export const MODULES_REL = 'Contents/Resources/cua_node/lib/node_modules';
export const NODE_REPL_REL = 'Contents/Resources/cua_node/bin/node_repl';

async function resolveEngineServer(env) {
  const { loadLegacyEngine } = await import('./launch.mjs');
  return (await loadLegacyEngine()).resolveServer(env);
}

// A leftover plugin directory or disabled Codex stub alone isn't an installed engine.
async function engineInstalled(env) {
  const { loadLegacyEngine } = await import('./launch.mjs');
  const { resolveServer, restartLaunchFiles } = await loadLegacyEngine();
  const server = resolveServer(env);
  return !server.error && Array.isArray(server.args) && server.args.length > 0 &&
    restartLaunchFiles(server.command, server.args).every(([, path]) => path && existsSync(path));
}

// Only the automatic all-Glide plan can change. A failure to inspect the installation leaves
// the original runtime in charge of its own diagnostics.
export async function startupPlan({ env = process.env, exists = existsSync, platform = process.platform, table,
  toolsMissing = () => import('./mac-driver/build.mjs').then(module => module.macDriverToolsMissing({ cacheFirst: true })) } = {}) {
  const plan = runtimePlan(env, exists, table);
  if (platform !== 'darwin' || plan.reason !== 'table' || plan.primary !== 'own') return plan;
  try {
    if (await toolsMissing() && await engineInstalled(env)) return {
      ...runtimePlan({ SLEIGHT_RUNTIME: 'engine' }), reason: 'missing-tools',
      notice: 'Glide needs a helper, so sleight is using the ChatGPT engine. Install Xcode command-line tools for Glide, or set SLEIGHT_RUNTIME=engine to keep this engine without this message.',
    };
  } catch {}
  return plan;
}

const CODEX_CLI_REL = 'Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const PANES = [
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
];

function chatgptApp(env = process.env) {
  return env.SLEIGHT_CHATGPT_APP || '/Applications/ChatGPT.app';
}

// Build without opening the helper. The grants probe uses public preflights only.
// The consent host draws the approval and payment cards and the Stop control. It is built here too, so the first
// card doesn't wait for a compile (60 s cold on 2026-12-15, sit1). Preparing it spawns nothing.
export async function prepareGlideSetup({ log = console.log, selectNode = selectReplNode,
  prepare = options => import('./mac-driver/build.mjs').then(module => module.prepareMacDriver(options)),
  consent = options => import('./direct-browser/host.mjs').then(module => module.prepareHandHost(options)),
  grants = () => import('./runtime-doctor.mjs').then(module => module.runtimeGrantState()),
} = {}) {
  try {
    if (!selectNode()) {
      log(withLauncher('Glide needs Node 25 or later. Install it from nodejs.org or Homebrew, then run sleight-mcp setup again.'));
      return 1;
    }
    log('Preparing the Glide helper. The first build can take a few minutes.');
    const helper = await prepare({ automatic: false });
    if (helper.status !== 'ready') {
      log(`Glide helper unavailable: ${helper.code ?? helper.status}. Install Xcode command-line tools, then run setup again.`);
      return 1;
    }
    log(`Glide helper ready (${helper.origin}; source ${helper.build}).`);
    log('Preparing the Glide cards helper.');
    const cards = await consent({ waitForBuild: true });
    if (cards?.status !== 'ready') {
      log(`Glide cards helper unavailable: ${cards?.code ?? cards?.status ?? 'HELPER_UNAVAILABLE'}. Install Xcode command-line tools, then run setup again.`);
      return 1;
    }
    log('Glide cards helper ready.');
    const state = await grants();
    const checkHost = withLauncher('Run sleight-mcp --doctor from inside your host to check its grants.');
    if (state.unavailable) { log(`Glide grants check unavailable: ${state.unavailable}. ${checkHost}`); return 1; }
    if (typeof state.accessibility !== 'boolean' || typeof state.screenRecording !== 'boolean') {
      log(`Glide grants check returned no usable preflight. ${checkHost}`); return 1;
    }
    log(`Host grants: Accessibility ${state.accessibility ? 'granted' : 'not granted'}; Screen Recording ${state.screenRecording ? 'granted' : 'not granted'}.`);
    const app = state.hostApp ?? 'this terminal';
    log(`This grant check covers only ${app}. ${checkHost}`);
    log('sleight did not request permissions or open System Settings.');
    const grantsReady = state.accessibility && state.screenRecording;
    if (grantsReady) {
      log('Glide setup complete.');
    } else {
      log(`Glide helper is ready. This app needs both grants (exit ${HOST_GRANTS_MISSING}).`);
      log(`Enable the missing grants for ${app} in System Settings > Privacy & Security, then restart the app. That stops its running threads.`);
      log('Then run setup again to finish.');
    }
    return grantsReady ? 0 : HOST_GRANTS_MISSING;
  } catch (error) {
    log(withLauncher(`Glide setup failed (${error.code ?? 'HELPER_UNAVAILABLE'}). Run sleight-mcp --doctor, then retry setup.`));
    return 1;
  }
}

function appVersion(app) {
  const plist = join(app, 'Contents/Info.plist');
  const readers = [
    ['/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist]],
    ['/usr/bin/defaults', ['read', plist, 'CFBundleShortVersionString']],
  ];
  // Try both readers in order. Report a timeout only when no reader returned a version.
  const timedOut = [];
  for (const [command, args] of readers) {
    try { return { version: execFileSync(command, args, { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' }).trim() }; }
    catch (error) { if (error.code === 'ETIMEDOUT') timedOut.push(command.split('/').at(-1)); }
  }
  return timedOut.length ? { timeout: timedOut.join(' and ') } : {};
}

export function serverFromChatGPTApp({ app, env = process.env, home = homedir() } = {}) {
  const chatgpt = app || chatgptApp(env);
  const node = join(chatgpt, NODE_REL);
  const repl = join(chatgpt, REPL_REL);
  const modules = join(chatgpt, MODULES_REL);
  const helper = join(chatgpt, HELPER_REL);
  if (!existsSync(chatgpt) || !existsSync(node) || !existsSync(repl) || !existsSync(helper)) {
    return { error: `no ChatGPT computer-use engine in ${chatgpt}` };
  }
  const codexHome = env.CODEX_HOME || join(home, '.codex');
  return {
    version: appVersion(chatgpt).version || 'bundle',
    configPath: repl,
    command: node,
    args: [repl],
    env: {
      NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS: '1000',
      NODE_REPL_NODE_MODULE_DIRS: modules,
      NODE_REPL_NODE_PATH: node,
      NODE_REPL_TRUSTED_CODE_PATHS: `${codexHome}:${modules}`,
      NODE_REPL_TRUSTED_SERVICES: '{"browser":"@oai/browser-desktop/service","sky":"@oai/sky/service"}',
      NODE_REPL_INSTRUCTIONS_USE_CASE_COMPUTER_USE: 'Control desktop apps on macOS through Computer Use.',
      CODEX_HOME: codexHome,
      CODEX_CLI_PATH: join(chatgpt, CODEX_CLI_REL),
      CUA_REPL_NODE_REPL_PATH: join(chatgpt, NODE_REPL_REL),
      CUA_REPL_ENABLED_SURFACES: 'computer',
      SKY_CUA_SERVICE_PATH: helper,
    },
  };
}

function defaultOpen(url) {
  return execFileAsync('/usr/bin/open', [url]);
}

async function runInstaller(execFile, installer, args) {
  try {
    return await execFile(installer, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    err.stdout ??= '';
    err.stderr ??= '';
    throw err;
  }
}

function statusOk(result, failed) {
  const text = `${result?.stdout ?? ''}${result?.stderr ?? ''}`.trim();
  return !failed && /^OK\b/m.test(text);
}

export function glideReviewNotice(env, log) {
  if (env.SLEIGHT_CHANGE_REVIEW === '1')
    log('Glide does not make a backup of saved files or offer Undo. For both, set SLEIGHT_RUNTIME=engine next to SLEIGHT_CHANGE_REVIEW and reconnect before editing.');
}

export async function setup({
  env = process.env,
  log = console.log,
  dryRun = false,
  resolveServer: resolve,
  doctor: runDoctor,
  open = defaultOpen,
  execFile = execFileAsync,
  exists = existsSync,
  readVersion = appVersion,
  glide = prepareGlideSetup,
  mkdir = mkdirSync,
  recordRuntime = writeSetupRuntime,
  runtimeGroups: table,
  platform, toolsMissing,
} = {}) {
  const app = chatgptApp(env);
  let plan;
  try {
    plan = await startupPlan({ env, exists, platform, table, toolsMissing });
    log(runtimeSelectionReason(env, exists, table, plan));
  }
  catch (error) { log(error.message); return 1; }
  const selected = plan.primary;
  const checkEngine = async () => {
    const doctorFn = runDoctor ?? (await import('./launch.mjs')).doctor;
    return doctorFn({ env, log, setupPlan: plan });
  };
  const record = async () => {
    try { await recordRuntime(selected); return true; }
    catch { log('Could not save the setup runtime record. Check the sleight settings folder, then run setup again.'); return false; }
  };
  if (selected === 'own') {
    glideReviewNotice(env, log);
    if (glideOnlyInstallation(env, exists)) log('ChatGPT engine absent. This is fine for Glide; ChatGPT.app is optional.');
    if (dryRun) {
      log('would build the Glide helper locally and check the host grants without requesting permissions');
      return 0;
    }
    const result = await glide({ log });
    const helperReady = result === 0 || result === HOST_GRANTS_MISSING;
    return helperReady && !await record() ? 1 : result;
  }
  // A routed table gives some groups to Glide, so its helper is built before the engine setup below.
  if (plan.routed) {
    if (dryRun) log('would build the Glide helper for the groups runtime-groups.json gives it');
    else { const result = await glide({ log }); if (result !== 0) return result; }
  }
  if (!exists(app)) {
    const codexEngine = join(env.CODEX_HOME || join(homedir(), '.codex'), 'plugins/cache/openai-bundled/unified-computer-use');
    if (!exists(codexEngine)) {
      log('SLEIGHT_RUNTIME=engine but no ChatGPT engine is installed. Install ChatGPT or enable Computer Use in Codex, then run setup again.');
      return 1;
    }
    log('Codex computer-use engine is installed.');
    if (dryRun) { log('would check the installed Codex engine with the doctor'); return 0; }
    const server = resolve ? resolve(env) : await resolveEngineServer(env);
    if (server.error) { log(`sleight: ${server.error}`); return 1; }
    log(`engine config ${server.configPath}`);
    if (!await record()) return 1;
    return checkEngine();
  }
  const { version, timeout } = readVersion(app);
  if (timeout) {
    log(`ChatGPT.app version check timed out (${timeout}, 30 seconds). Wait a moment, then run setup again.`);
    return 1;
  }
  if (!version) {
    log(`Could not read ChatGPT.app version at ${app}. Check the app installation and run setup again.`);
    return 1;
  }
  log(`ChatGPT.app ${version} at ${app}`);
  const installer = join(app, INSTALLER_REL);
  if (dryRun) {
    log(`would run: ${installer} status`);
    log(`would run: ${installer} install`);
    for (const url of PANES) log(`would open: ${url}`);
    log("would run doctor's live read");
    return 0;
  }
  if (!exists(installer)) {
    log(`helper installer missing: ${installer}`);
    return 1;
  }
  let status;
  let failed = false;
  try { status = await runInstaller(execFile, installer, ['status']); }
  catch (err) { status = err; failed = true; }
  if (!statusOk(status, failed)) {
    log("macOS will ask for an administrator's Touch ID or password");
    try { await runInstaller(execFile, installer, ['install']); }
    catch (err) {
      log(`helper installer failed: ${(err.stderr || err.stdout || err.message).toString().trim()}`);
      return 1;
    }
    log('helper installer: ran install');
  } else log(`helper installer: ${(status.stdout || 'OK').toString().trim()}`);

  const server = resolve ? resolve(env) : await resolveEngineServer(env);
  if (server.error) { log(`sleight: ${server.error}`); return 1; }
  log(`engine config ${server.configPath}`);
  mkdir(env.CODEX_HOME || join(homedir(), '.codex'), { recursive: true });
  for (const url of PANES) await open(url);
  log('allow Codex Computer Use in Accessibility and Screen Recording');
  if (!await record()) return 1;
  return checkEngine();
}
