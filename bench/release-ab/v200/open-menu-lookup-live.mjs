import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { loadavg, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireLiveLock } from '../../live-lock.mjs';
import { checkBrowserOwner, launchRealBrowser, realBrowserPlan } from '../../fowl/real-browser.mjs';
import { prepareNativeHelpers } from '../../../plugins/sleight/lib/direct-browser/host.mjs';
import { macDriverSource, prepareMacDriver } from '../../../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../../../plugins/sleight/lib/mac-driver/client.mjs';
import { openFocusEvidence, openOwnRow, parseTree } from '../../../plugins/sleight/lib/repl/intent-verbs.mjs';
import { MAX_LOAD } from './driver-probe.mjs';

const appIds = { firefox: 'org.mozilla.firefox', safari: 'com.apple.Safari' };
const chords = ['super+l', 'super+a'];
const name = 'open-menu-lookup-probe';
const command = promisify(execFile);
const focusProbeBudgetMs = 400;
const focusProbePollMs = 17;
const focusPollReplyReserveMs = 15;
const focusProbeReplyReserveMs = 45;
// Include an unknown role because the shallow read can lack role metadata.
const possibleAddressRoles = new Set([0, 3, 4, 19, 23]);
const readUnavailable = reason => ({ code: 'ax-read-unavailable', reason });
const numericCode = (value, max) => Number.isInteger(value) && value >= 0 && value <= max ? value : 0;
const unrecognizedFocus = (probe, reason) => ({ code: 'focused-element-unrecognized', reason,
  role: numericCode(probe.role, 23), subrole: numericCode(probe.subrole, 8), identifier: numericCode(probe.identifier, 2) });

function focusReadFault(read, { windowId, processStart, pid }) {
  const window = read?.window;
  if (!read) return readUnavailable('read-fault');
  if (window?.windowId !== windowId || window?.processStart !== processStart || window?.pid !== pid ||
      window?.identityVerified !== true || window?.bundleId !== appIds.firefox)
    return readUnavailable('window-binding');
}

function classifyFocusSample(read, identity) {
  const fault = focusReadFault(read, identity);
  if (fault) return fault;
  const probe = read.addressFocusProbe;
  if (probe?.code === 'no-focused-element') return { code: 'no-focused-element' };
  if (probe?.code !== 'focused-element') return readUnavailable('focus-sample');
  const role = numericCode(probe.role, 23);
  return unrecognizedFocus(probe, role === 1 ? 'window-focus' : possibleAddressRoles.has(role) ? 'needs-complete-read' : 'other-focus');
}

export function classifyAddressFocus(read, identity) {
  const fault = focusReadFault(read, identity);
  if (fault) return fault;
  if (read.truncated !== false || read.incompleteSubtrees?.length || typeof read.text !== 'string')
    return readUnavailable('incomplete-tree');
  const sample = classifyFocusSample(read, identity);
  if (sample.code !== 'focused-element-unrecognized') return sample;
  const tree = parseTree(read.text);
  tree.bundleId = read.window.bundleId;
  const field = openOwnRow(tree, 'focused-address');
  if (field && field.number === read.addressFocusProbe.row) return { code: 'address-focused' };
  const evidence = openFocusEvidence(tree);
  const reason = evidence.modal ? 'modal' : evidence.popup ? 'popup' : evidence.receiver === null ? 'no-address-row' : 'receiver-mismatch';
  return { ...sample, reason };
}

export async function settleAddressFocus(driver, binding, pid, { now = () => performance.now(), pause = sleep } = {}) {
  const identity = { ...binding, pid }, began = now(), deadline = began + focusProbeBudgetMs;
  const samples = [];
  let after = readUnavailable('deadline'), matchedSample = null, personStopped = false, stopped = false;
  async function observe(depth, sample, classify) {
    const remaining = Math.floor(deadline - now());
    const budget = depth === 0 ? Math.min(remaining, 90) : Math.min(remaining - focusPollReplyReserveMs - 5, 150);
    // The walk budget excludes the native focus sample and the reply.
    const walkBudget = budget - (depth === 0 ? focusPollReplyReserveMs : focusProbeReplyReserveMs);
    if (walkBudget < 5) return false;
    try {
      const read = await driver.request('getAXState', { ...binding, depth, budgetMs: walkBudget, addressFocusProbe: true },
        { timeoutMs: budget });
      after = classify(read, identity);
    } catch (error) {
      personStopped = error?.personTookOver === true || ['USER_STOPPED', 'PERSON_PAUSED', 'PERSON_TOOK_OVER'].includes(error?.code);
      stopped = personStopped || error?.code === 'IDENTITY_CHANGED' || error?.unhealthy === true;
      after = readUnavailable(personStopped ? 'person-stopped' : error?.code === 'IDENTITY_CHANGED' ? 'window-binding' :
        error?.code === 'DEADLINE_EXCEEDED' ? 'read-timeout' : 'read-fault');
    }
    const observedAt = now(), late = observedAt > deadline;
    if (late) after = readUnavailable('late-reply');
    if (after.reason === 'window-binding') stopped = true;
    samples.push({ sample, ms: observedAt - began, ...after });
    return !late && !stopped;
  }
  for (let sample = 1; ; sample += 1) {
    const sampleStarted = now();
    // The shallow read only identifies where focus sits. A complete bound
    // read through the unchanged recognizer is required to confirm a field.
    if (!await observe(0, sample, classifyFocusSample)) break;
    if (after.reason === 'needs-complete-read') {
      if (!await observe(64, sample, classifyAddressFocus)) {
        if (after.reason === 'needs-complete-read') after = { ...after, reason: 'complete-read-missed' };
        if (stopped) break;
      } else if (after.code === 'address-focused') {
        matchedSample = sample;
        break;
      }
    }
    const observedAt = now(), delay = Math.max(0, focusProbePollMs - (observedAt - sampleStarted));
    if (deadline - observedAt < focusPollReplyReserveMs + 5 + delay) break;
    if (delay) await pause(delay);
  }
  return { after, samples, matchedSample, ms: now() - began, personStopped };
}

async function source() {
  const driver = macDriverSource();
  const support = driver.replace(/\ndriverMain\(\)\s*$/, '\n#sourceLocation()\n');
  if (support === driver) throw Error('DRIVER_DIAGNOSTIC_ENTRY_MISSING');
  return support + await readFile(new URL('./open-menu-lookup-probe.swift', import.meta.url), 'utf8');
}

async function requireOwnerAway(marker) {
  const stat = path => lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (process.platform !== 'darwin' || !isAbsolute(marker) || basename(marker) !== 'owner-away' || !(await stat(marker))?.isFile())
    throw Error('CANARY_OWNER_AWAY_REQUIRED');
  if (await stat('/private/tmp/sleight-hold') || await stat(join(dirname(marker), 'live-queue.running')))
    throw Error('LIVE_QUEUE_OR_HOLD_ACTIVE');
}

async function prepare(root) {
  const file = name + '.swift', swift = await source();
  await writeFile(join(root, file), swift, { flag: 'wx', mode: 0o600 });
  const inventory = { accepted: true, protocol: 1, node: process.version, helperMode: 'source',
    files: [{ path: 'native/' + file, sha256: createHash('sha256').update(swift).digest('hex') }] };
  const built = await prepareNativeHelpers({ inventory, sourceRoot: root, cacheRoot: join(root, 'helpers'), waitForBuild: true },
    { [name]: file });
  if (built.status !== 'ready') throw Error('OPEN_MENU_PROBE_BUILD_FAILED', { cause: built });
  return join(built.directory, name);
}

async function sample(binary, browser, pid, placementProbe) {
  const reply = await command(binary, [String(pid), appIds[browser], ...placementProbe ? ['placement'] : []],
    { timeout: 10000, maxBuffer: 4096 });
  const rows = JSON.parse(reply.stdout);
  if (!Array.isArray(rows) || rows.length !== (placementProbe ? 1 : chords.length) || rows.some((row, i) =>
    row?.chord !== chords[i] || typeof row.completed !== 'boolean' ||
    !['menu-bar', 'tagged-lookup', 'gate-lookup', 'gate-placement'].includes(row.phase) ||
    !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(row.reason) || !Number.isFinite(row.ms) || row.ms < 0 ||
    ['lookupMs', 'gateMs'].some(key => key in row && (!Number.isFinite(row[key]) || row[key] < 0))))
    throw Error('OPEN_MENU_PROBE_RECEIPT_INVALID');
  return rows.map(({ chord, completed, phase, reason, ms, lookupMs, gateMs }) =>
    ({ browser, chord, completed, phase, reason, ms, lookupMs, gateMs }));
}

// gopen5: read-only timing of the tagged-chord menu resolution and the gate's per-down item recheck.
async function sampleTagged(binary, browser, pid) {
  const reply = await command(binary, [String(pid), appIds[browser], 'tagged'], { timeout: 20000, maxBuffer: 65536 });
  const rows = JSON.parse(reply.stdout);
  if (!Array.isArray(rows) || !rows.length || rows.some(row => typeof row?.chord !== 'string' || typeof row.reason !== 'string' ||
    ['lookupMs', 'gateMs'].some(key => key in row && (!Number.isFinite(row[key]) || row[key] < 0))))
    throw Error('OPEN_MENU_PROBE_RECEIPT_INVALID');
  return rows.map(({ chord, sample, reason, menu, lookupMs, gateMs }) => ({ browser, chord, sample, reason, menu, lookupMs, gateMs }));
}

async function locationAttempt(driver, pid, marker) {
  const inventory = await driver.request('listWindows', {});
  const windows = inventory.windows.filter(window => window.pid === pid && window.bundleId === appIds.firefox &&
    window.onScreen === true && window.minimized !== true);
  if (windows.length !== 1) throw Error('OPEN_LOCATION_WINDOW_UNPROVED');
  const { windowId, processStart } = windows[0], binding = { windowId, processStart };
  const read = await driver.request('getAXState', { ...binding, addressFocusProbe: true });
  if (read.window?.pid !== pid || read.window?.identityVerified !== true || read.truncated !== false)
    throw Error('OPEN_LOCATION_READ_UNPROVED');
  const before = classifyAddressFocus(read, { ...binding, pid });
  if (before.code === 'address-focused') throw Error('OPEN_LOCATION_ALREADY_FOCUSED');
  const person = await driver.request('personState', binding);
  await requireOwnerAway(marker);
  const began = performance.now();
  let receipt, error;
  try {
    receipt = await driver.request('pressKey', { ...binding, args: ['super+l'], readId: read.readId,
      keyboardReadId: read.readId, personToken: person.token, openLocation: randomUUID(), read: 'none', noSheet: true },
    { beforeInput: () => requireOwnerAway(marker) });
  } catch (fault) {
    error = fault;
    receipt = fault;
  }
  const ms = performance.now() - began;
  const focus = await settleAddressFocus(driver, binding, pid);
  const phaseNames = ['', 'modifier-down', 'key-down', 'key-up', 'modifier-up', 'activate', 'deactivate', 'check'];
  const statuses = ['', 'posted', 'refused', 'failed'];
  const phases = receipt.keySendPhases?.map(([phase, status, site]) => [phaseNames[phase], statuses[status], site]);
  return { before, after: focus.after, focusSamples: focus.samples, matchedSample: focus.matchedSample, focusMs: focus.ms,
    phases, ms, code: error?.code ?? null, delivery: receipt.delivery,
    protocolStep: error?.protocolStep,
    nativeSendMs: receipt.timing?.sendMs,
    personStopped: focus.personStopped || error?.personTookOver === true || receipt.personPaused === true };
}

async function run(marker, { sendProbe = false, placementProbe = false, taggedProbe = false } = {}) {
  await requireOwnerAway(marker);
  if (!(loadavg()[0] < MAX_LOAD)) throw Error('LOAD_NOT_QUIET');
  const root = await mkdtemp(join(await realpath(tmpdir()), 'sleight-open-menu-'));
  let release;
  try {
    const binary = sendProbe ? undefined : await prepare(root);
    await requireOwnerAway(marker);
    release = await acquireLiveLock();
    const rows = [];
    const sequence = sendProbe ? Array(5).fill('firefox') : placementProbe ? ['firefox'] : Object.keys(appIds);
    for (const browser of sequence) {
      const plan = realBrowserPlan({ browser, round: 'gopen4-menu-' + randomUUID() });
      await requireOwnerAway(marker);
      let owned;
      try {
        owned = await launchRealBrowser(plan);
        const pid = owned.pid;
        if (!Number.isSafeInteger(pid) || pid <= 1) throw Error('OPEN_MENU_PROBE_PID_INVALID');
        await checkBrowserOwner(plan, { ownedPid: pid });
        await requireOwnerAway(marker);
        let results;
        if (sendProbe) {
          const driver = createMacDriverClient({ prepare: prepareMacDriver });
          try {
            results = [{ attempt: rows.length + 1, ...await locationAttempt(driver, pid, marker) }];
          } finally { await driver.close(); }
        } else if (taggedProbe) {
          results = await sampleTagged(binary, browser, pid);
        } else {
          results = await sample(binary, browser, pid, placementProbe);
        }
        for (const row of results) process.stdout.write(JSON.stringify(row) + '\n');
        rows.push(...results);
        if (results.some(row => row.personStopped)) throw Error('OPEN_LOCATION_PERSON_STOPPED');
      } catch (error) {
        if (!owned && error.browserReceipt && error.cleanupConfirmed !== true) {
          await release.keep('browser setup did not confirm cleanup');
          release = undefined;
        }
        throw error;
      } finally {
        if (owned) {
          try { await owned.stop(); }
          catch (error) {
            await release.keep('browser probe did not confirm cleanup');
            release = undefined;
            throw error;
          }
        }
      }
    }
    if (taggedProbe) return rows.every(row => row.reason === 'matched') ? 0 : 3;
    return rows.every(row => sendProbe ? row.after.code === 'address-focused' && row.code === null &&
      ['key-down', 'key-up'].every(edge => row.phases?.some(([phase, state]) => phase === edge && state === 'posted')) : row.completed) ? 0 : 3;
  } finally {
    await release?.();
    await rm(root, { recursive: true, force: true });
  }
}

async function main(args) {
  if (args.length === 1 && args[0] === '--check-source') {
    const swift = await source();
    process.stdout.write(JSON.stringify({ sourceBytes: Buffer.byteLength(swift) }) + '\n');
  } else if (args.length === 2 && args[0] === '--location-send-probe') {
    process.exitCode = await run(args[1], { sendProbe: true });
  } else if (args.length === 2 && args[0] === '--tagged-probe') {
    process.exitCode = await run(args[1], { taggedProbe: true });
  } else if (args.length === 2 && args[0] === '--location-placement-probe') {
    process.exitCode = await run(args[1], { placementProbe: true });
  } else if (args.length === 1) {
    process.exitCode = await run(args[0]);
  } else {
    process.stderr.write('Usage: node open-menu-lookup-live.mjs [--location-send-probe | --location-placement-probe] OWNER_AWAY_FILE | --check-source\n');
    process.exitCode = 64;
  }
}
if (import.meta.main) await main(process.argv.slice(2)).catch(error => {
  process.stderr.write(String(error.code ?? error.message) + '\n');
  process.exitCode = 1;
});
