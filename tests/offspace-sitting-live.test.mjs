import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createTrialBackend, offspaceExit } from '../bench/offspace-sitting-live.mjs';
import { offspacePlan } from '../bench/offspace-sitting.mjs';
import { offspaceBuildPlan } from '../bench/offspace-build.mjs';
import { createSpaceRuntime } from '../bench/space-delivery-live.mjs';

for (const phase of ['--setup', '--run']) test(`complete ${phase} dry run under forbidden-host preload`, { skip: process.platform !== 'darwin' && 'dry run checks the macOS toolchain' }, () => {
  const r = spawnSync(process.execPath, ['--import', './tests/fixtures/runtime-probe-cli-guard.mjs', 'bench/offspace-sitting-live.mjs',
    phase, '--session', '/tmp/gcs3b-session', '--tools', '/tmp/gcs3b-tools', '--out', '/tmp/gcs3b-result.json', '--dry-run'],
  { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 0, r.stderr); const p = JSON.parse(r.stdout);
  assert.equal(p.rows.length, offspacePlan().rows.length); assert.equal(p.maximumSeconds, 1200); assert.equal(p.expectedSeconds, 690);
  for (const key of ['apps', 'capture', 'locks', 'input']) assert.equal(p[key], 0);
});
test('build dry run validates the standalone Swift source plan without subprocesses', { skip: process.platform !== 'darwin' && 'dry run checks the macOS toolchain' }, () => {
  const r = spawnSync(process.execPath, ['--import', './tests/fixtures/runtime-probe-cli-guard.mjs', 'bench/offspace-build.mjs',
    '--tools', '/tmp/gcs3b-tools', '--dry-run'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).drawing, false);
  assert.throws(() => offspaceBuildPlan('relative'));
});
function fixtures(patch = {}) {
  const calls = [], records = [], monitorRows = []; let tick = 0, trialId, stateReads = 0;
  const monitor = { records: monitorRows, send() { for (let n = 0; n < 4; n++) monitorRows.push({ record: 'desktopSnapshot', reason: 'sample',
    timestamp: (tick += .02), activeSpaces: ['d=1'], spaceNotifications: 0, frontPID: 50, menuPID: 50, frontWindow: 60,
    focusedElement: 'x', pointer: [0, 0], hidCounters: Array(14).fill(0), windowOrder: [60], clipboard: 1 }); },
  async wait(predicate, timeout, from = 0) { return monitorRows.slice(from).find(predicate); } };
  const receiver = { async state() { stateReads++; return { onActiveSpace: false, secureInput: false, siblingCallbacks: 0, paintedClicks: 1, keyWindow: 10, siblingFocused: true, siblingTextUTF16: [65], ...patch.state, ...(stateReads >= 3 ? patch.afterState : {}) }; },
    async arm(t) { trialId = t.id; }, async finish() { return { trialId, exact: true }; } };
  const probe = { async call(row) { calls.push(row); if (row.op === 'membership') return { known: true, offSpace: true, ...patch.membership };
    if (row.op === 'cold') return { retainedAlive: true, retained: [{ returned: true }], membership: { offSpace: true } };
    if (row.op === 'text') { if (patch.key) records.push({ record: 'event', type: 10, windowNumber: 10 });
      if (!patch.accept) throw Object.assign(Error('FOCUS_OUTSIDE_ROOT'), { reply: { error: 'FOCUS_OUTSIDE_ROOT', delivery: patch.refusalDelivery ?? 'not-sent' } }); }
    return { exact: true }; } };
  const witness = { records, send(row) { records.push({ record: 'callback', name: row.op === 'delivery-state' ? 'deliveryState' : 'siblingFocus', details: { fullScreen: false } }); },
    async wait(predicate, timeout, from = 0) { return records.slice(from).find(predicate); } };
  const guard = { engineWindow: f => f(), check: async () => {} };
  return { calls, witness, receiver, extension: { probe, monitor, guard, openSibling: async () => {} }, report: { fixtureSetup: {}, siblingWindow: 10 }, check: guard.check };
}
test('M1 uses the actual MCP client through the sitting adapter and gets receiver evidence', async () => {
  const f = fixtures();
  const runtime = await createSpaceRuntime({ runtime: 'engine', guard: f.extension.guard,
    server: { command: process.execPath, args: ['tests/fixtures/space-engine.mjs'], env: process.env } });
  try {
    await runtime.acquire(); const backend = createTrialBackend({ ...f, runtime }, { wait: async () => {} });
    const click = await backend.trial(offspacePlan().rows.find(r => r.id === 'M1-alone-click'), 1);
    const type = await backend.trial(offspacePlan().rows.find(r => r.id === 'M1-alone-type'), 1);
    assert.equal(click.exact, true); assert.equal(type.exact, true);
    assert.equal(click.membershipKnown, true); assert.ok(click.desktop.length >= 3);
    assert.equal(runtime.receipts.at(-1).clicks, 1); assert.equal(runtime.receipts.at(-1).types, 1);
    const actualAction = runtime.action;
    runtime.action = async (...args) => { const reply = await actualAction(...args); f.witness.records.push({ record: 'event', windowNumber: 10 }); return reply; };
    const wrongWindow = await backend.trial(offspacePlan().rows.find(r => r.id === 'M1-W2-click'), 2);
    assert.equal(wrongWindow.exact, false); assert.equal(wrongWindow.siblingEvents, 1);
  } finally { await runtime.close(); }
});
test('unknown membership dispatches zero input and stays inconclusive', async () => {
  const f = fixtures({ membership: { known: false } });
  const trial = await createTrialBackend({ ...f, runtime: { action: () => assert.fail('input forbidden') } }).trial(offspacePlan().rows[1], 1);
  assert.equal(trial.skipped, true); assert.equal(trial.membershipKnown, false);
});
test('full-screen placement is never synthesized', async () => {
  const f = fixtures(); const row = offspacePlan().rows.find(r => r.fullScreen);
  const trial = await createTrialBackend(f).trial(row, 1);
  assert.equal(trial.reason, 'ATTENDED_FULLSCREEN_PLACEMENT_REQUIRED');
  assert.deepEqual(f.calls.map(c => c.op), ['membership']);
});
test('M3 negative requires an explicit refusal and zero keys', async () => {
  const f = fixtures(); const row = offspacePlan().rows.find(r => r.operation === 'negative-text');
  const trial = await createTrialBackend(f, { wait: async () => {} }).trial(row, 1);
  assert.equal(trial.exact, true); assert.equal(f.calls.at(-1).op, 'text'); assert.equal(trial.keys, 0);
});
test('a missing owned M5 fixture is a skip, never an app lookup', async () => {
  const f = fixtures(); f.report.fixtureSetup.Calculator = { skipped: true, reason: 'App already running' };
  const trial = await createTrialBackend(f).trial(offspacePlan().rows.find(r => r.app === 'Calculator'), 1);
  assert.equal(trial.skipped, true); assert.equal(f.calls.length, 1);
});
test('exit status requires the whole matrix and collected children', () => {
  const report = { cleanupConfirmed: true, sitting: { stopped: null, rows: offspacePlan().rows.map(r => ({ ...r, status: r.trials === 3 ? 'pass' : 'observed' })) } };
  assert.equal(offspaceExit(report), 0);
  for (const r of [{ ...report, cleanupConfirmed: false }, { ...report, error: 'ENGINE_CHANGED' },
    { ...report, sitting: { ...report.sitting, stopped: 'NO_PARITY_GAP' } },
    { ...report, sitting: { ...report.sitting, rows: report.sitting.rows.map(r => ({ ...r, status: 'inconclusive' })) } }]) assert.equal(offspaceExit(r), 1);
});

test('the final sitting summary starts with the stop and prints decisions and the inconclusive exit policy', async t => {
  const { mkdtempSync, realpathSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
  const { join } = await import('node:path'); const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
  // main refuses without an isolated Claude config (ISOLATED_MAC_HOST_REQUIRED); the full check runs without one.
  const config = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gcs3e-config-')));
  const decisions = { parity: 'inconclusive', R1: 'not qualified', R2: 'not qualified', R3: 'not qualified' };
  // The preload also blocks host work if the injected session is ever ignored.
  const child = spawnSync(process.execPath, ['--import', './tests/fixtures/runtime-probe-cli-guard.mjs', '--input-type=module', '-e', `
    import { main } from './bench/offspace-sitting-live.mjs';
    const printed = [];
    const code = await main(['--setup', '--session', '/tmp/gcs3e-session', '--tools', '/tmp/gcs3e-tools', '--out', '/tmp/gcs3e-report.json'], {
      runSession: async () => ({ cleanupConfirmed: true, sitting: { stopped: 'PERSON_OR_HID_CHANGED', rows: [{ status: 'inconclusive' }], decisions: ${JSON.stringify(decisions)} } }),
      print: value => printed.push(value),
    });
    console.log(JSON.stringify({ code, printed }));
  `], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL', env: { ...process.env, CLAUDE_CONFIG_DIR: config } });
  assert.equal(child.status, 0, child.stderr);
  const { code, printed } = JSON.parse(child.stdout);
  assert.equal(code, 1);
  assert.match(printed.at(-1), /^Stopped: PERSON_OR_HID_CHANGED\n/);
  assert.match(printed.at(-1), /exit code 1 by design when a row is inconclusive/i);
  for (const [key, value] of Object.entries(decisions)) assert.ok(printed.at(-1).includes(`${key}: ${value}`));
});

for (const cleanupFailure of [false, true]) test(`extension collects all four helper processes with fixture cleanup ${cleanupFailure ? 'failure' : 'success'}`, async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
  const { createSittingExtension } = await import('../bench/offspace-sitting-live.mjs');
  const root = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gcs3b-collection-')));
  const tools = join(root, 'tools'), session = join(root, 'session'); mkdirSync(tools); mkdirSync(session, { mode: 0o700 });
  for (const file of ['offspace-probe', 'desktop-monitor']) writeFileSync(join(tools, file), 'inert');
  const collected = [], created = []; let tick = 0;
  const report = { tools: {} }, controller = new AbortController(); let phaseOne = true;
  const extension = await createSittingExtension({ options: { tools, session }, report,
    signal: controller.signal, stop: reason => assert.fail(reason),
    receiver: { state: async () => { const onActiveSpace = phaseOne; phaseOne = false; return { pid: 7, windowNumber: 9, onActiveSpace, secureInput: false, frontPID: 50, visible: true, miniaturized: false }; } }, witness: {} }, {
    exists: () => false, readLock: () => ({ ino: 10, dev: 11, isDirectory: () => true, isSymbolicLink: () => false }),
    makeChild(command, args, options) {
      const name = command.split('/').at(-1) + ':' + args.join(' '); created.push(name); const records = [];
      const child = { records, async close() { collected.push(name); },
        async call() { return { schema: 'sleight.input-readiness/1', qualification: false, drawing: false,
          permissionRequests: 0, tapOpens: 0, deviceOpens: 0, actionCalls: 0,
          grants: { quartzListen: 'granted', hidListen: 'granted' }, idleMs: { quartzHID: 1000, quartzSession: 1000, ioHIDSystem: 1000 }, ready: true, error: null }; },
        send(row) {
          if (row.op === 'sample') {
            for (let n = 0; n < 4; n++) { const sample = { record: 'desktopSnapshot', reason: 'sample', timestamp: (tick += .02),
              activeSpaces: ['d=1'], spaceNotifications: 0, frontPID: 50, menuPID: 50, frontWindow: 60, focusedElement: 'x',
              pointer: [0, 0], hidCounters: Array(14).fill(0), windowOrder: [60], clipboard: 1, hidFlags: 0, secureInput: false };
            records.push(sample); options.onRecord(sample); }
          } else records.push({ reply: row.op, pid: 7, known: true, offSpace: true, skipped: row.op === 'fixture-launch', clean: !cleanupFailure });
        },
        async wait(predicate, timeout, from = 0) { return records.slice(from).find(predicate); },
      }; return child;
    },
  });
  await extension.guard.start(); await extension.guard.check();
  if (cleanupFailure) await assert.rejects(extension.close(), /FIXTURE_CLEANUP_UNCONFIRMED/);
  else await extension.close();
  assert.equal(created.length, 4); assert.deepEqual(collected, [...created].reverse());
});
test('a Glide M1 arm is rejected before any host work', () => {
  const r = spawnSync(process.execPath, ['--import', './tests/fixtures/runtime-probe-cli-guard.mjs', 'bench/offspace-sitting-live.mjs',
    '--setup', '--runtime', 'glide', '--session', '/tmp/gcs3b-session', '--tools', '/tmp/gcs3b-tools', '--out', '/tmp/gcs3b-result.json', '--dry-run'],
  { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 1); assert.match(r.stderr, /ENGINE_ARM_REQUIRED/);
});
test('an old consequence callback and old painted pixels never prove a fresh effect', async t => {
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
  const f = fixtures(); f.witness.records.push({ record: 'callback', name: 'consequence', target: 'gcs-sheet' });
  f.extension.bank = registerTemp(t, mkdtempSync(join(tmpdir(), 'gcs3b-stale-pixels-')));
  f.extension.captureProbe = { call: async () => ({ png: '', sha256: 'stale', paintedCounterText: ['W1 clicks: 1'], windowNumber: 9 }) };
  const row = offspacePlan().rows.find(r => r.id === 'M4-press-sheet');
  const trial = await createTrialBackend(f, { wait: async () => {} }).trial(row, 1);
  assert.equal(trial.exact, false); assert.equal(trial.controlArrived, false); assert.equal(trial.counterAdvanced, false);
});

for (const patch of [{ key: true }, { accept: true }, { state: { siblingFocused: false } },
  { afterState: { siblingTextUTF16: [66] } }, { afterState: { keyWindow: 11 } }, { refusalDelivery: 'sent-unverified' }]) test(`M3 negative rejects ${JSON.stringify(patch)}`, async () => {
  const f = fixtures(patch);
  const row = offspacePlan().rows.find(r => r.operation === 'negative-text');
  const trial = await createTrialBackend(f, { wait: async () => {} }).trial(row, 1);
  assert.notEqual(trial.exact, true);
});
test('dry run refuses a broken row plan and missing build inputs', async () => {
  const { validateOffspaceDryRun } = await import('../bench/offspace-sitting-live.mjs');
  const p = offspacePlan(); p.rows.pop();
  assert.throws(() => validateOffspaceDryRun(p), /OFFSPACE_PLAN_INVALID/);
  assert.throws(() => offspaceBuildPlan('/tmp/unused-tools', { root: '/nonexistent-build-inputs' }), /BUILD_INPUT/);
});
test('private Code copy keeps relative framework links inside the copy', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readlinkSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
  const { copyCode } = await import('../bench/offspace-sitting-live.mjs');
  // copyCode returns real paths; macOS's default TMPDIR (/var/folders) is behind a symlink.
  const bank = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gcs3d-copy-')));
  const source = join(bank, 'installed.app'), destination = join(bank, 'copy.app');
  const framework = 'Contents/Frameworks/Electron Framework.framework';
  mkdirSync(join(source, framework, 'Versions/A'), { recursive: true });
  writeFileSync(join(source, framework, 'Versions/A/Electron Framework'), 'inert');
  symlinkSync('A', join(source, framework, 'Versions/Current'));
  symlinkSync('Versions/Current/Electron Framework', join(source, framework, 'Electron Framework'));
  const proof = copyCode(source, destination);
  assert.equal(readlinkSync(join(destination, framework, 'Versions/Current')), 'A');
  assert.ok(proof.framework.startsWith(destination + '/'));
});

test('a pre-effect focus-read timeout leaves a row inconclusive without stopping', async () => {
  const f = fixtures();
  f.extension.probe.call = async row => {
    if (row.op === 'membership') return { known: true, offSpace: true };
    throw Object.assign(Error('DESKTOP_UNVERIFIED'), { reply: { error: 'DESKTOP_UNVERIFIED', delivery: 'not-sent' } });
  };
  const row = offspacePlan().rows.find(r => r.id === 'M2-press');
  const trial = await createTrialBackend(f, { wait: async () => {} }).trial(row, 1);
  assert.equal(trial.error, undefined); assert.equal(trial.skipped, true);
  assert.equal(trial.reason, 'DESKTOP_UNVERIFIED');
});
test('an unverified mapped Code framework skips M5 before dispatch', async () => {
  const f = fixtures(); f.report.fixtureSetup['benchmark-vscode'] = { frameworkVerified: false };
  const row = offspacePlan().rows.find(r => r.app === 'benchmark-vscode');
  const trial = await createTrialBackend(f).trial(row, 1);
  assert.equal(trial.reason, 'PRIVATE_CODE_FRAMEWORK_UNVERIFIED');
  assert.deepEqual(f.calls.map(r => r.op), ['membership']);
});
test('desktop timeline is compact external evidence with every sample preserved', async t => {
  const { mkdtempSync, readFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os');
  const { join } = await import('node:path'); const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
  const { saveDesktopTimeline, placementInstruction, guardDisclosure } = await import('../bench/offspace-sitting-live.mjs');
  const bank = registerTemp(t, mkdtempSync(join(tmpdir(), 'gcs3d-timeline-')));
  const rows = Array.from({ length: 100 }, (_, n) => ({ record: 'desktopSnapshot', timestamp: n * .02 }));
  const receipt = saveDesktopTimeline(bank, rows);
  assert.equal(receipt.records, 100); assert.ok(receipt.bytes < 8000);
  assert.deepEqual(readFileSync(receipt.path, 'utf8').trim().split('\n').map(s => JSON.parse(s)), rows);
  assert.match(placementInstruction, /Desktop 1 clear/); assert.match(guardDisclosure, /overlay checks and event-tap checks are OFF/);
});
