// These helpers never create a window, sample a screen or post input.
import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonChild } from '../bench/sitting-process.mjs';
import { offspaceSummary } from '../bench/offspace-sitting-live.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, realpathSync, symlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { checkOffspaceHelpers } from '../bench/offspace-helper-check.mjs';

function helperTools(t) {
  const tools = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gint13-tools-')));
  writeFileSync(join(tools, 'offspace-probe'), 'inert');
  return tools;
}

test('offspace probe contains neither prompting grant API', () => {
  const source = readFileSync(new URL('../bench/offspace-probe.swift', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(?:AXIsProcessTrustedWithOptions|CGRequestScreenCaptureAccess)\b/);
});

test('main passes the grant preflight into the attended session before any host work', t => {
  const result = spawnSync(process.execPath, ['--import', './tests/fixtures/runtime-probe-cli-guard.mjs', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { main } from './bench/offspace-sitting-live.mjs';
    let calls = 0;
    const report = { error: 'TEST_STOP', cleanupConfirmed: true };
    const code = await main(['--setup', '--session', '/tmp/gint13-session', '--tools', '/tmp/gint13-tools', '--out', '/tmp/gint13-report.json'], {
      preflight: async (options, actual) => { assert.equal(options.tools, '/tmp/gint13-tools'); assert.equal(actual, report); calls++; },
      runSession: async (options, dependencies) => { await dependencies.preflight(options, report); return report; },
      print() {},
    });
    assert.equal(calls, 1); assert.equal(code, 1);
  `], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
    // main refuses without an isolated Claude config (ISOLATED_MAC_HOST_REQUIRED); the full check runs without one.
    env: { ...process.env, CLAUDE_CONFIG_DIR: registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gint13-config-'))) } });
  assert.equal(result.status, 0, result.stderr);
});

for (const [name, code, signal] of [['offspace-probe', 64, null], ['capture-probe', 0, 'SIGTERM']]) {
  test(`real stdio ${name} exit retains status and the final 4096 stderr bytes`, async () => {
    const faults = [];
    const script = `process.stderr.write('discard' + 'x'.repeat(4090) + 'FINAL!', () => ${signal ? "process.kill(process.pid, 'SIGTERM')" : `process.exit(${code})`});`;
    const child = jsonChild(process.execPath, ['-e', script], { name, onFault: error => faults.push(error) });
    const done = await child.done;
    assert.equal(done.code, code === 0 ? null : code); assert.equal(done.signal, signal);
    const fault = faults.at(-1).helper;
    assert.deepEqual(fault, { name, code: done.code, signal, stderr: 'x'.repeat(4090) + 'FINAL!', error: 'CHILD_EXIT' });
    assert.equal(Buffer.byteLength(fault.stderr), 4096);
    const report = JSON.parse(JSON.stringify({ error: 'OFFSPACE_HELPER_EXIT', stoppedHelper: name, helperFaults: [fault] }));
    assert.match(offspaceSummary(report), new RegExp(`^Stopped: OFFSPACE_HELPER_EXIT \\(helper: ${name}\\)`));
  });
}
for (const [character, count, retained] of [['雪', 1366, 1364], ['🙂', 1025, 1023]]) {
  test(`real helper stderr tail starts at a complete ${Buffer.byteLength(character)}-byte character`, async () => {
    const faults = [];
    const text = character.repeat(count) + 'FIN';
    const child = jsonChild(process.execPath, ['-e', `process.stderr.write(${JSON.stringify(text)}, () => process.exit(64));`],
      { name: 'offspace-probe', onFault: error => faults.push(error) });
    await child.done;
    assert.equal(faults.at(-1).helper.stderr, character.repeat(retained) + 'FIN');
    assert.ok(Buffer.byteLength(faults.at(-1).helper.stderr) <= 4096);
  });
}
test('cleanup faults are not blamed for an owner stop or an unrelated helper stop', () => {
  const helperFaults = [{ name: 'desktop-monitor', signal: 'SIGKILL', error: 'CHILD_EXIT' }];
  for (const stopped of ['OWNER_STOPPED', 'TRIAL_DEADLINE']) {
    assert.match(offspaceSummary({ error: stopped, helperFaults }), new RegExp(`^Stopped: ${stopped}\\n`));
  }
  assert.match(offspaceSummary({ error: 'OFFSPACE_HELPER_EXIT', stoppedHelper: 'offspace-probe', helperFaults }),
    /^Stopped: OFFSPACE_HELPER_EXIT\n/);
  assert.match(offspaceSummary({ error: 'OFFSPACE_HELPER_EXIT', stoppedHelper: 'desktop-monitor', helperFaults }),
    /^Stopped: OFFSPACE_HELPER_EXIT \(helper: desktop-monitor\)/);
});
test('a spawn failure keeps the helper identity and operating-system error', async () => {
  const faults = [];
  const child = jsonChild('/nonexistent-gcs4-helper', [], { name: 'guard', onFault: e => faults.push(e) });
  await child.done;
  assert.equal(faults[0].helper.name, 'guard');
  assert.equal(faults[0].helper.error, 'ENOENT');
  assert.equal(faults[0].helper.code, -2);
  assert.equal(faults[0].helper.signal, null);
});

test('permission preflight refuses each missing grant through the real JSON client', async t => {
  const { preflightOffspaceHelpers } = await import('../bench/offspace-sitting-live.mjs');
  const tools = helperTools(t);
  for (const [accessibility, screenRecording, code, sentence] of [
    [false, true, 'OFFSPACE_ACCESSIBILITY_REQUIRED', /Accessibility/],
    [true, false, 'OFFSPACE_SCREEN_RECORDING_REQUIRED', /Screen Recording/],
    [true, true, null, null],
  ]) {
    const report = {};
    await (async () => {
      const run = preflightOffspaceHelpers({ tools }, report, { makeChild: (_tool, _args, options) => jsonChild(process.execPath, ['-e', `
        require('node:readline').createInterface({input:process.stdin}).on('line', line => {
          const row = JSON.parse(line); if (row.op !== 'preflight') process.exit(65);
          console.log(JSON.stringify({reply:'preflight', schema:'sleight.offspace-readiness/1', accessibility:${accessibility}, screenRecording:${screenRecording}, drawing:false, capture:0, input:0, permissionRequests:0}));
        });
      `], options) });
      if (code) {
        await assert.rejects(run, new RegExp(code));
        assert.equal(report.setupFailure.code, code); assert.match(report.setupFailure.message, sentence);
      } else await run;
    })();
    assert.equal(report.helperReadiness.accessibility, accessibility);
    assert.equal(report.helperReadiness.permissionRequests, 0);
    assert.equal(report.helperFaults, undefined);
  }
});

test('preflight keeps a grant refusal when collecting the real helper also fails', async t => {
  const { preflightOffspaceHelpers } = await import('../bench/offspace-sitting-live.mjs');
  const tools = helperTools(t);
  for (const accessibility of [false, true]) {
    const report = {};
    await assert.rejects(preflightOffspaceHelpers({ tools }, report, {
      makeChild: (_tool, _args, options) => jsonChild(process.execPath, ['-e', `
        process.stdin.on('end', () => process.exit(64));
        require('node:readline').createInterface({input:process.stdin}).on('line', () => {
          console.log(JSON.stringify({reply:'preflight', schema:'sleight.offspace-readiness/1', accessibility:${accessibility}, screenRecording:true, drawing:false, capture:0, input:0, permissionRequests:0}));
        });
      `], options),
    }), new RegExp(accessibility ? '^Error: CLEANUP_UNCONFIRMED$' : '^Error: OFFSPACE_ACCESSIBILITY_REQUIRED$'));
    if (!accessibility) assert.equal(report.preflightCleanupFailure, 'CLEANUP_UNCONFIRMED');
  }
});

test('preflight checks tool identity and records its source hash before spawning', async t => {
  const { preflightOffspaceHelpers } = await import('../bench/offspace-sitting-live.mjs');
  const tools = helperTools(t), report = {};
  const digest = createHash('sha256').update(readFileSync(join(tools, 'offspace-probe'))).digest('hex');
  await preflightOffspaceHelpers({ tools }, report, { makeChild: (_tool, _args, options) => {
    assert.equal(report.tools?.['offspace-probe'], digest);
    return jsonChild(process.execPath, ['-e', `
      require('node:readline').createInterface({input:process.stdin}).on('line', () => console.log(JSON.stringify({
        reply:'preflight', schema:'sleight.offspace-readiness/1', accessibility:true, screenRecording:true,
        drawing:false, capture:0, input:0, permissionRequests:0
      })));
    `], options);
  } });
  const aliases = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gint13-alias-')));
  symlinkSync(join(tools, 'offspace-probe'), join(aliases, 'offspace-probe'));
  let spawned = 0;
  await assert.rejects(preflightOffspaceHelpers({ tools: aliases }, {}, { makeChild: () => { spawned++; throw Error('SPAWNED_UNSAFE_TOOL'); } }), /TOOL_UNSAFE/);
  assert.equal(spawned, 0);
});

test('helper diagnostic validates both binaries before executing and records their hashes', t => {
  const tools = helperTools(t);
  // These are owned stdin-only process fixtures, not native window evidence.
  const script = `#!${process.execPath}\nprocess.stdin.resume(); process.stdin.on('end', () => console.log('headless helper'));\n`;
  for (const name of ['offspace-probe', 'guard']) writeFileSync(join(tools, name), script, { mode: 0o700 });
  chmodSync(join(tools, 'offspace-probe'), 0o700);
  const report = checkOffspaceHelpers(tools);
  assert.equal(report.records.length, 5);
  assert.ok(report.records.every(row => row.code === 0 && row.stdout === 'headless helper\n'));
  const digest = createHash('sha256').update(script).digest('hex');
  assert.deepEqual(report.tools, { 'offspace-probe': digest, guard: digest });
  const aliases = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gint13-alias-')));
  symlinkSync(join(tools, 'offspace-probe'), join(aliases, 'offspace-probe'));
  writeFileSync(join(aliases, 'guard'), script, { mode: 0o700 });
  assert.throws(() => checkOffspaceHelpers(aliases), /TOOL_UNSAFE/);
});

test('a real setup helper exit reaches the serialized report with its name and native reason', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
  const { createSittingExtension } = await import('../bench/offspace-sitting-live.mjs');
  const root = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gcs4-report-')));
  const tools = join(root, 'tools'), session = join(root, 'session'); mkdirSync(tools); mkdirSync(session, { mode: 0o700 });
  for (const name of ['offspace-probe', 'desktop-monitor']) writeFileSync(join(tools, name), 'inert');
  const report = { tools: {} }, stops = [];
  await assert.rejects(createSittingExtension({ options: { tools, session }, report,
    signal: new AbortController().signal, stop: code => stops.push(code),
    receiver: { state: async () => ({ onActiveSpace: true, pid: process.pid, windowNumber: 1 }) },
  }, { exists: () => false, makeChild: (_command, _args, options) => jsonChild(process.execPath, ['-e', options.name === 'offspace-probe'
    ? "process.stderr.write('BANK_CANONICAL_PATH_REQUIRED\\n', () => process.exit(64))"
    : 'process.stdin.resume()'], options) }), /CHILD_EXIT/);
  const saved = JSON.parse(JSON.stringify(report));
  assert.deepEqual(stops, ['OFFSPACE_HELPER_EXIT']);
  assert.equal(saved.helperFaults.length, 1); assert.equal(saved.stoppedHelper, 'offspace-probe');
  assert.deepEqual(saved.helperFaults[0], { name: 'offspace-probe', code: 64, signal: null,
    stderr: 'BANK_CANONICAL_PATH_REQUIRED\n', error: 'CHILD_EXIT' });
  assert.equal(saved.fixtureSetup, undefined);
});
test('the summary names a failed preflight helper cleanup so a leftover probe is visible', () => {
  const report = { error: 'OFFSPACE_ACCESSIBILITY_REQUIRED', preflightCleanupFailure: 'CHILD_CLOSE_TIMEOUT' };
  assert.match(offspaceSummary(report), /\nPreflight helper cleanup failed: CHILD_CLOSE_TIMEOUT\./);
  assert.doesNotMatch(offspaceSummary({ error: 'OFFSPACE_ACCESSIBILITY_REQUIRED' }), /cleanup failed/);
});
