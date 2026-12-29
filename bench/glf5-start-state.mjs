// Opt-in GLF5 fixture state. Importing and planning never invoke the native helper.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { runOwned } from './preapproved-process.mjs';

export const FINDER = 'com.apple.finder';
const appNames = { 'com.apple.calculator': 'Calculator', 'com.apple.TextEdit': 'TextEdit', 'com.apple.Preview': 'Preview',
  'com.microsoft.Word': 'Microsoft Word', 'com.microsoft.Excel': 'Microsoft Excel' };
const processKey = item => `${item.bundle}:${item.pid}`;
const validIdentity = item => Number.isSafeInteger(item?.pid) && item.pid > 0 && Number.isFinite(item.processStartedAtMs) && item.processStartedAtMs > 0;
const targets = Object.freeze({
  'calculator-click': ['com.apple.calculator'], 'calculator-menu': ['com.apple.calculator'],
  'textedit-save': ['com.apple.TextEdit'], 'textedit-drag': ['com.apple.TextEdit'],
  'textedit-replace-save': ['com.apple.TextEdit'],
  'textedit-calculator': ['com.apple.TextEdit', 'com.apple.calculator'],
  'finder-move': [FINDER], 'preview-read': ['com.apple.Preview'],
  'word-edit': ['com.microsoft.Word'], 'excel-edit': ['com.microsoft.Excel'],
});
export function startStatePlan(task, mode = 'background') {
  if (!['background', 'front'].includes(mode)) throw Error('START_STATE_INVALID: use background or front');
  const bundles = targets[task];
  if (!bundles) throw Error('START_STATE_TASK_UNKNOWN');
  // Finder is also the fixed background shell. It stays running, with no fixture windows.
  return { mode, bundles, targetBundleId: bundles[0], frontmostBundleId: mode === 'front' ? bundles[0] : FINDER,
    actions: [...bundles.filter(bundle => bundle !== FINDER).map(bundle => ({ action: 'quit', bundle, requires: 'recorded launch identity and saved documents' })),
      ...(mode === 'front' && bundles[0] !== FINDER ? [{ action: 'launch', bundle: bundles[0] }] : []),
      { action: 'activate', bundle: mode === 'front' ? bundles[0] : FINDER }] };
}
export async function buildStartStateHelper({ run = runOwned, bank, signal } = {}) {
  if (!bank) throw Error('START_STATE_BUILD_BANK_REQUIRED');
  const binary = join(bank, 'state'), source = fileURLToPath(new URL('./glf5-start-state.swift', import.meta.url));
  const controller = new AbortController(), interrupt = () => controller.abort();
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  let result;
  try {
    result = await run('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(bank, 'modules'), source, '-o', binary],
      { timeoutMs: 180000, signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal });
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); }
  if (!result.groupClean || result.exit?.code !== 0 || result.timedOut || result.cancelled)
    throw Object.assign(Error(`START_STATE_BUILD_FAILED: ${result.stderr ?? ''}`), { uncollected: !result.groupClean });
  return binary;
}
export const nativeStateCall = async (binary, request, { run = runOwned, signal } = {}) => {
  const result = await run(binary, [JSON.stringify(request)], { timeoutMs: 15000, signal });
  if (!result.groupClean || result.exit?.code !== 0 || result.cancelled || result.timedOut) throw Error(`START_STATE_FAILED: ${result.stderr ?? ''}`);
  return JSON.parse(result.stdout);
};
export function validateState(state, plan, { reset = false } = {}) {
  if (!state || state.frontmostBundleId !== plan.frontmostBundleId || !Array.isArray(state.targets) ||
      state.targets.length !== plan.bundles.length || state.targets.some((item, i) => item.bundle !== plan.bundles[i] ||
        typeof item.running !== 'boolean' || !Number.isSafeInteger(item.windowCount) || item.windowCount < 0) ||
      state.finderFixtureWindowCount !== 0) throw Error('START_STATE_UNVERIFIED');
  if (reset && state.targets.some(item => item.bundle !== FINDER &&
      (plan.mode === 'background' ? item.running || item.windowCount !== 0 : item.bundle === plan.targetBundleId ? !item.running : item.running)))
    throw Error('START_STATE_TARGET_UNVERIFIED');
  const target = state.targets[0];
  return { at: state.at, frontmostBundleId: state.frontmostBundleId, targetRunning: target.running,
    targetWindowCount: target.windowCount, finderFixtureWindowCount: state.finderFixtureWindowCount, targets: state.targets };
}
const writeReceipt = (path, text) => {
  writeFileSync(path + '.next', text, { mode: 0o600 }); renameSync(path + '.next', path);
};
export function startStateSession(config, { signal, call = request => nativeStateCall(config.binary, request, { signal }), write = writeReceipt, read = readFileSync } = {}) {
  const plan = startStatePlan(config.task, config.mode);
  const launched = new Map();
  let receipt = { mode: plan.mode, targetBundleId: plan.targetBundleId };
  const snapshot = () => call({ action: 'snapshot', bundles: plan.bundles });
  const save = () => write(config.receipt, JSON.stringify({ ...receipt, launched: [...launched.values()] }, null, 2) + '\n', { mode: 0o600 });
  return {
    async beforeTask() {
      // Refuse stale fixture windows and dialogs before any Quit or focus change.
      const initial = await snapshot();
      if (initial.finderFixtureWindowCount !== 0) throw Error('START_STATE_FIXTURE_OR_DIALOG');
      const running = (initial.targets ?? []).filter(item => item.bundle !== FINDER && item.running);
      for (const target of running) {
        if (!target.processes?.length || target.processes.some(proc => !validIdentity(proc) || !launched.has(processKey(proc)) || Math.abs(launched.get(processKey(proc)).processStartedAtMs - proc.processStartedAtMs) >= 1))
          throw Error(`PRECONDITION_APP_RUNNING: ${appNames[target.bundle] ?? target.bundle} must be closed before ${config.task} setup`);
        if (initial.targetDialog) throw Error(`START_STATE_SAVE_SHEET: ${appNames[target.bundle]}`);
        if (target.processes.some(proc => proc.documentsSaved !== true)) throw Error(`START_STATE_UNSAVED_DOCUMENTS: ${appNames[target.bundle]}`);
      }
      if (initial.targetDialog) throw Error('START_STATE_FIXTURE_OR_DIALOG');
      // All fixtures retain their cold-app guards. Front mode launches at the drive boundary.
      const reset = startStatePlan(config.task, 'background');
      for (const target of running) for (const proc of target.processes)
        await call({ action: 'quit', bundle: proc.bundle, pid: proc.pid, processStartedAtMs: proc.processStartedAtMs });
      for (const action of reset.actions.filter(action => action.action !== 'quit')) await call(action);
      receipt = { mode: plan.mode, targetBundleId: plan.targetBundleId };
      receipt.beforeSetup = validateState(await snapshot(), reset, { reset: true });
      if (plan.mode === 'background') receipt.beforeTask = receipt.beforeSetup;
      // runTaskWithHold retries only after collecting the previous driver and fixture helpers.
      try { rmdirSync(join(config.dir, 'first-tool.lock')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      save();
    },
    async beforeDrive(ctx = {}) {
      // Fixture leases attest cold launches, including PID birth time. Never adopt a warm app.
      for (const lease of ctx.windowLeases ?? []) if (lease.launched === true && lease.running === false &&
          lease.setupCase === 'cold-launch' && plan.bundles.includes(lease.bundle) && validIdentity(lease))
        launched.set(processKey(lease), { bundle: lease.bundle, pid: lease.pid, processStartedAtMs: lease.processStartedAtMs });
      if (plan.mode === 'front' && plan.targetBundleId !== FINDER && !(await snapshot()).targets?.[0]?.running) {
        const identity = await call({ action: 'launch', bundle: plan.targetBundleId });
        if (!validIdentity(identity) || identity.bundle !== plan.targetBundleId) throw Error('START_STATE_LAUNCH_IDENTITY_UNVERIFIED');
        launched.set(processKey(identity), identity);
      }
      await call({ action: 'activate', bundle: plan.frontmostBundleId });
      // Fixture setup has launched the target. Preserve that observation, distinct from the reset.
      const state = await snapshot();
      if (state.frontmostBundleId !== plan.frontmostBundleId) throw Error('START_STATE_FOCUS_UNVERIFIED');
      if (plan.mode === 'front') {
        const target = state.targets?.[0];
        if (!target?.running || !Number.isSafeInteger(target.windowCount)) throw Error('START_STATE_TARGET_UNVERIFIED');
        receipt.beforeTask = { at: state.at, frontmostBundleId: state.frontmostBundleId, targetRunning: target.running,
          targetWindowCount: target.windowCount, targets: state.targets, finderFixtureWindowCount: state.finderFixtureWindowCount };
      }
      save();
    },
    async firstToolCall() {
      receipt = JSON.parse(read(config.receipt, 'utf8'));
      for (const identity of receipt.launched ?? []) if (validIdentity(identity)) launched.set(processKey(identity), identity);
      if (receipt.firstToolCall) return;
      const state = await snapshot(), target = state.targets?.[0];
      if (!target || typeof target.running !== 'boolean' || !Number.isSafeInteger(target.windowCount)) throw Error('START_STATE_OBSERVATION_UNAVAILABLE');
      // Record actual focus, even if an unexpected change occurred after beforeDrive.
      receipt.firstToolCall = { at: state.at, frontmostBundleId: state.frontmostBundleId,
        targetRunning: target.running, targetWindowCount: target.windowCount, targets: state.targets,
        finderFixtureWindowCount: state.finderFixtureWindowCount };
      save();
    },
  };
}
const quote = text => `'${String(text).replaceAll("'", "'\\''")}'`;
// A blocking PreToolUse hook samples before dispatch, rather than racing tool_use stdout.
export function startStateHookArgs(args, config, { read = readFileSync, write = writeFileSync } = {}) {
  const index = args.indexOf('--settings');
  if (index < 0) throw Error('START_STATE_SETTINGS_REQUIRED');
  const settings = JSON.parse(read(args[index + 1], 'utf8'));
  const command = [process.execPath, fileURLToPath(import.meta.url), '--first-tool', JSON.stringify(config)].map(quote).join(' ');
  const path = join(config.dir, 'start-state-settings.json');
  write(path, JSON.stringify({ ...settings, hooks: { ...settings.hooks,
    PreToolUse: [...settings.hooks?.PreToolUse ?? [], { matcher: '.*', hooks: [{ type: 'command', command, timeout: 20 }] }] } }), { mode: 0o600 });
  const next = [...args]; next[index + 1] = path; return next;
}
export const startStateConfig = (env = process.env) => env.SLEIGHT_BENCH_START_STATE ? JSON.parse(env.SLEIGHT_BENCH_START_STATE) : undefined;

export async function captureFirstTool(config, { timeoutMs = 16000 } = {}) {
  const sampled = () => !!JSON.parse(readFileSync(config.receipt, 'utf8')).firstToolCall;
  if (sampled()) return;
  let own = false;
  try { mkdirSync(join(config.dir, 'first-tool.lock'), { mode: 0o700 }); own = true; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (own) {
    await startStateSession(config, { call: request => JSON.parse(execFileSync(config.binary, [JSON.stringify(request)],
      { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' })) }).firstToolCall();
  } else {
    // Parallel first calls wait for the same sample before dispatch. A failed sampler refuses them all.
    const deadline = Date.now() + timeoutMs;
    while (!sampled() && Date.now() < deadline) await delay(25);
    if (!sampled()) throw Error('START_STATE_FIRST_TOOL_UNVERIFIED');
  }
}
// The hook is a separate process. A synchronous bounded snapshot completes before a tool can act.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] !== '--first-tool') throw Error('START_STATE_HOOK_ARGUMENTS');
    await captureFirstTool(JSON.parse(process.argv[3]));
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
