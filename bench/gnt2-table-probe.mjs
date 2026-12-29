#!/usr/bin/env node
import { lstat, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from './swift-cache.mjs';
import { acquireLiveLock } from './live-lock.mjs';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';

export function probeOptions(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dry-run') options.dryRun = true;
    else if (['--owner-away-file', '--window-id', '--process-start'].includes(args[i]) && args[i + 1] && !args[i + 1].startsWith('--')) {
      const key = args[i].slice(2); if (key in options) throw Error('REPEATED_ARGUMENT'); options[key] = args[++i];
    } else throw Error('INVALID_ARGUMENT');
  }
  if (!isAbsolute(options['owner-away-file'] ?? '')) throw Error('OWNER_AWAY_FILE_REQUIRED');
  if (!/^[1-9]\d*$/.test(options['window-id'] ?? '') || !/^\d+\.\d+$/.test(options['process-start'] ?? '')) throw Error('FIXTURE_BINDING_REQUIRED');
  return options;
}
export async function probeSource() {
  const source = macDriverSource(), end = source.lastIndexOf('\ndriverMain()');
  if (end < 0) throw Error('ENTRY_ANCHOR_CHANGED');
  return source.slice(0, end) + '\n' + await readFile(new URL('./gnt2-table-probe.swift', import.meta.url), 'utf8');
}
export const probePlan = options => ({ screenCapture: false, app: 'com.apple.TextEdit', fixtureWindow: options['window-id'],
  open: ['Format', 'Table…'], output: ['window count, roles and labels', 'new window AX roles and labels'],
  documentText: false, writes: 'one Table command on the existing owned notes-table fixture; no save',
  cleanup: 'owned driver exits; fixture and Table panel remain for sleight-arch to inspect and close' });

export async function runProbe(options) {
  let stopped = false;
  const check = async () => {
    if (stopped) throw Error('PROBE_STOPPED');
    const marker = await lstat(options['owner-away-file']);
    if (!marker.isFile() || marker.isSymbolicLink()) throw Error('OWNER_AWAY_REQUIRED');
    try { await lstat('/tmp/sleight-hold'); throw Error('SLEIGHT_HOLD'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  await check();
  if (!process.env.CLAUDE_CONFIG_DIR) throw Error('PRIVATE_CLAUDE_CONFIG_REQUIRED');
  const unlock = await acquireLiveLock();
  let bank, driver, safety, watcher;
  const interrupt = () => { stopped = true; void driver?.stopHeld?.().catch(() => {}); };
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  try {
    bank = await mkdtemp(join(tmpdir(), 'sleight-gnt2-probe-'));
    const source = await probeSource(), path = join(bank, 'main.swift'), binary = join(bank, 'probe');
    await writeFile(path, source, { mode: 0o600 });
    const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    if (compile.status !== 0) throw Error('PROBE_BUILD_FAILED: ' + compile.stderr);
    await check();
    driver = createMacDriverClient({ requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'personState', 'click', 'tableProbeWindows'],
      prepare: async () => ({ status: 'ready', build: macDriverBuildInfo().build, spawn: ({ nonce }) =>
        spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
    const inputRegistrar = await prepareMacInputRegistrar(driver, macDriverBuildInfo().build);
    safety = createMacSafety({ driver, inputRegistrar, lease: new InputLease({ directory: join(bank, 'leases') }),
      approve: card => card.app === 'com.apple.TextEdit', permissions: { app() {}, page() {}, sitesLimited: () => false } });
    safety.setPolicy({ checkPause() { if (stopped) throw Error('OWNER_RETURNED'); }, menuReadRequests: () => ['Format'],
      beforeAction: action => ({ args: action.args, personToken: action.personToken }) });
    watcher = setInterval(() => { void check().catch(interrupt); }, 50);
    const binding = { windowId: options['window-id'], processStart: options['process-start'] };
    const resolved = await driver.request('resolveApp', { selector: { windowId: binding.windowId } });
    if (resolved.app?.id !== 'com.apple.TextEdit' || resolved.app?.processStart !== binding.processStart) throw Error('FIXTURE_IDENTITY_CHANGED');
    let current = await safety.request('getApp', { selector: { windowId: binding.windowId }, launch: false });
    const before = await driver.request('tableProbeWindows', { ...binding, baseline: true });
    const click = async label => {
      await check(); if (stopped) throw Error('OWNER_RETURNED');
      current = await safety.request('click', { ...binding, readId: current.readId, args: [{ label }] });
    };
    await click('Format'); await click('Table…'); await check();
    const after = await driver.request('tableProbeWindows', { ...binding, baseline: false });
    return { ...probePlan(options), build: macDriverBuildInfo().build, before, after, delivery: current.delivery };
  } finally {
    clearInterval(watcher);
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
    let failure;
    try { await safety?.close(); } catch (error) { failure = error; }
    try { await driver?.close(); } catch (error) { failure ??= error; }
    if (failure) throw Error('PROBE_CLEANUP_UNCONFIRMED: retained ' + bank + '; ' + failure.message);
    if (bank) await rm(bank, { recursive: true, force: true });
    await unlock();
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = probeOptions(process.argv.slice(2));
    console.log(JSON.stringify(options.dryRun ? probePlan(options) : await runProbe(options), null, 2));
  } catch (error) { console.error(error.code ?? error.message); process.exitCode = 1; }
}
