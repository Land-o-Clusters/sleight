import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { parseSpaceOptions, createSpaceRuntime, isSpaceRefusal } from '../bench/space-delivery-live.mjs';
import { spaceDeliveryPlan } from '../bench/space-delivery.mjs';

for (const phase of ['--setup', '--run']) test(`${phase} dry run is inert under forbidden-host preload`, () => {
  const r = spawnSync(process.execPath, ['--import', './tests/fixtures/runtime-probe-cli-guard.mjs',
    'bench/space-delivery-live.mjs', phase, '--session', '/tmp/gcs3-session', '--tools', '/tmp/gcs3-tools',
    '--out', '/tmp/gcs3-result.json', '--dry-run'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 0, r.stderr);
  const value = JSON.parse(r.stdout);
  assert.equal(value.trials.length, 6); assert.equal(value.phase, phase === '--setup' ? 1 : 2);
  for (const field of ['apps', 'capture', 'locks', 'input']) assert.equal(value[field], 0);
});
test('invalid plans refuse before any host work', () => {
  for (const args of [[], ['--setup', '--run'], ['--setup', '--runtime', 'bad'], ['--setup', '--setup']])
    assert.throws(() => parseSpaceOptions(args));
});
test('real MCP client carries acquisition and exactly three clicks plus three tokens to an inert peer', async () => {
  const kinds = [];
  const runtime = await createSpaceRuntime({ runtime: 'engine',
    guard: { engineWindow: async (operation, label, kind) => { kinds.push(kind); return operation(); } },
    server: { command: process.execPath, args: ['tests/fixtures/space-engine.mjs'], env: process.env } });
  try {
    await runtime.acquire();
    for (const t of spaceDeliveryPlan().trials) await runtime.action(t.kind === 'click' ? 'click' : 'typeText', t.kind === 'click' ? { id: t.callbackId } : t.token);
    assert.deepEqual(kinds, ['getApp', 'click', 'type', 'click', 'type', 'click', 'type']);
    assert.deepEqual(runtime.receipts.at(-1), { fixture: true, clicks: 3, types: 3, reads: 3 });
  } finally { await runtime.close(); }
});
test('only an explicit Space refusal is classified as refused', () => {
  assert.equal(isSpaceRefusal({ code: 'NO_WINDOWS_AVAILABLE', message: 'The window is minimized or on another Space.' }), true);
  assert.equal(isSpaceRefusal({ code: 'DRIVER_EXIT', message: 'another Space' }), false);
  assert.equal(isSpaceRefusal({ code: 'NO_WINDOWS_AVAILABLE', message: 'missing app' }), false);
});

test('completion requires six delivered trials, known stable desktop and confirmed cleanup', async () => {
  const { spaceReportExit } = await import('../bench/space-delivery-live.mjs');
  const good = { cleanupConfirmed: true, measurement: { deliveryMeasured: true,
    trials: Array.from({ length: 6 }, () => ({ outcome: 'delivered', desktopStable: true })) } };
  assert.equal(spaceReportExit(good), 0);
  for (const patch of [{ cleanupConfirmed: false }, { error: 'STOPPED' },
    { measurement: { ...good.measurement, trials: [] } },
    { measurement: { ...good.measurement, deliveryMeasured: false } },
    { measurement: { ...good.measurement, trials: good.measurement.trials.map(t => ({ ...t, outcome: 'inconclusive' })) } },
    { measurement: { ...good.measurement, trials: good.measurement.trials.map(t => ({ ...t, desktopStable: null })) } }])
    assert.equal(spaceReportExit({ ...good, ...patch }), 1);
});

// This exercises the real Unix control channel and owning runner with synthetic
// receiver metadata. The real MCP transport is checked separately above.
for (const [name, offSpace, failCleanup, ownerStop = false, engineDrift = false] of [['delivered', true, false], ['active Space', false, false], ['on-Space extension', false, false], ['cleanup failure', true, true], ['owner stop', true, false, true], ['engine drift', true, false, false, true]]) {
  test(`two-phase control session reports ${name} only after collecting its children`, async t => {
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } = await import('node:fs');
    const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
    const { connect } = await import('node:net');
    const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
    const { runAttendedSession } = await import('../bench/space-delivery-live.mjs');
    const root = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gcs3-control-')));
    const tools = join(root, 'tools'), session = join(root, 'session'), out = join(root, 'report.json');
    mkdirSync(session, { mode: 0o700 }); mkdirSync(join(tools, 'RT25 Probe Witness.app/Contents/MacOS'), { recursive: true });
    writeFileSync(join(tools, 'guard'), 'inert'); writeFileSync(join(tools, 'RT25 Probe Witness.app/Contents/MacOS/witness'), 'inert');
    const controller = new AbortController();
    const events = [], records = [{ record: 'callback', name: 'fixtureReady' }]; let trialId = 'setup', tick = 0;
    const sample = () => ({ record: 'deliverySnapshot', timestamp: (tick += 0.05), trialId, pid: 7, birth: 8, windowNumber: 9,
      onActiveSpace: !offSpace, visible: true, miniaturized: false, witnessSpaces: [2], activeSpaces: [1], activeSpaceMap: ['display1=1'],
      frontPID: 99, frontWindow: 20, focusedElement: 'one', keyWindow: null, pointer: [1, 2], secureInput: false });
    let selected, witnessOptions, engineReads = 0;
    const witness = { records,
      send(row) {
        if (row.op === 'delivery-snapshot') records.push(sample());
        if (row.op === 'delivery-arm') { selected = row; trialId = row.id; records.push(sample(), sample(), sample(), { record: 'deliveryArmed', trialId }); }
        if (row.op === 'delivery-end') { records.push(sample(), { record: 'deliveryReceipt', trialId, timestamp: tick,
          exact: true, callbackId: selected.callbackId, callbacks: selected.kind === 'click' ? 1 : 0 }); trialId = 'setup'; }
      },
      async wait(predicate, timeout, from = 0) { const r = records.slice(from).find(predicate); if (!r) throw Error('MISSING_FIXTURE_ROW'); return r; },
      async close() { witnessOptions?.onFault?.(Error('CHILD_EXIT')); events.push('witness-close'); if (failCleanup) throw Error('CLEANUP_UNCONFIRMED'); },
    };
    let acceptReady; const ready = new Promise(r => { acceptReady = r; });
    const running = runAttendedSession({ session, tools, out, runtime: 'engine' }, {
      ...(name === 'on-Space extension' ? {
        usableState: s => s.onActiveSpace === true && s.pid === 7 && s.windowNumber === 9,
        measure: async ({ report }) => { events.push('on-space-measure'); report.measurement = { trials: [] }; },
        reportExit: r => r.cleanupConfirmed === true && !r.error && events.includes('on-space-measure') ? 0 : 1,
      } : {}),
      ...(name === 'delivered' ? { witnessSeconds: 2400, maximumSeconds: 1200 } : {}),
      controller, verifyTerminal: async () => {}, noHold: () => {}, identity: () => ({ sleightCommit: 'a'.repeat(40), sleightDirty: false }),
      readEngine: () => ({ version: engineDrift && ++engineReads > 1 ? '1.2.4' : '1.2.3', source: 'fixture', at: new Date().toISOString() }),
      confirm: async () => { events.push('person-confirmed'); return true; }, makeWitness: (_command, args, options) => {
        if (name === 'delivered') assert.deepEqual(args, ['--witness-events', '--max-seconds', '2400']);
        witnessOptions = options; return witness; },
      takeLock: async () => { events.push('lock'); return async () => events.push('unlock'); },
      makeGuard: () => ({ records: [], start: async () => {}, check: async () => {}, close: async () => events.push('guard-close') }),
      makeRuntime: async () => ({ receipts: [], acquire: async () => events.push('acquire'), action: async () => { events.push('action'); if (ownerStop) controller.abort(Error('OWNER_STOPPED')); }, close: async () => events.push('runtime-close') }),
      print: acceptReady,
    });
    await ready;
    const manifest = JSON.parse(readFileSync(join(session, 'session.json'), 'utf8'));
    if (name === 'delivered') {
      for (const value of [null, [], {}, { op: 'run', token: 'wrong' }]) await new Promise((accept, reject) => {
        const bad = connect(manifest.socketPath); bad.on('error', reject); bad.resume();
        bad.on('connect', () => bad.write(JSON.stringify(value) + '\n')); bad.on('close', accept);
      });
      assert.equal(events.includes('person-confirmed'), false);
      assert.equal(events.includes('action'), false);
    }
    const response = new Promise((accept, reject) => {
      const socket = connect(manifest.socketPath); let bytes = '';
      socket.on('connect', () => socket.write(JSON.stringify({ op: 'run', token: manifest.token }) + '\n'));
      socket.on('data', data => { bytes += data; }); socket.on('error', reject);
      socket.on('end', () => { try { accept(JSON.parse(bytes)); } catch (e) { reject(e); } });
    });
    const report = await running, reply = await response;
    assert.equal(report.liveTrials, offSpace ? ownerStop ? 1 : 6 : 0);
    assert.equal(events.filter(e => e === 'action').length, offSpace ? ownerStop ? 1 : 6 : 0);
    assert.equal(report.cleanupConfirmed, !failCleanup);
    assert.equal(reply.exitCode, (offSpace || name === 'on-Space extension') && !failCleanup && !ownerStop && !engineDrift ? 0 : 1);
    if (ownerStop) assert.equal(report.error, 'OWNER_STOPPED');
    if (offSpace) assert.equal(report.engine.version, engineDrift ? null : '1.2.3');
    if (engineDrift) assert.equal(report.error, 'ENGINE_CHANGED');
    assert.ok(events.includes('witness-close')); assert.equal(events.includes('unlock'), (offSpace || name === 'on-Space extension') && !failCleanup);
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).cleanupConfirmed, !failCleanup);
    if (offSpace) assert.ok(events.indexOf('person-confirmed') < events.indexOf('lock'));
    else assert.ok(report.measurement.trials.every(t => t.outcome === 'inconclusive'));
  });
}

test('Glide refusal passes through the real native client and retains not-sent disposition', async () => {
  const { createMacDriverClient } = await import('../plugins/sleight/lib/mac-driver/client.mjs');
  const { spawn } = await import('node:child_process');
  const driver = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready',
    spawn: () => spawn(process.execPath, ['tests/fixtures/space-driver.mjs'], { stdio: ['pipe', 'pipe', 'pipe'] }) }) });
  const runtime = await createSpaceRuntime({ runtime: 'glide', witness: { pid: 7, windowNumber: 9 },
    guard: { engineWindow: operation => operation() }, clientFactory: async () => driver });
  try {
    await runtime.acquire();
    const result = await runtime.action('click', { id: 'gcs3-click-1' });
    assert.match(result.refused, /NO_WINDOWS_AVAILABLE.*another Space/);
    assert.equal(result.delivery, 'not-sent'); assert.equal(result.retry, 'safe');
  } finally { await runtime.close(); }
});


test('engine click resolution requires one exact owned button label', async () => {
  const { resolveSpaceClickIndex } = await import('../bench/space-delivery-live.mjs');
  assert.equal(resolveSpaceClickIndex('0 window\n\t7 button gcs3-click-1, enabled', 'gcs3-click-1'), 7);
  for (const tree of ['', '7 text gcs3-click-1', '7 button gcs3-click-10', '7 button gcs3-click-1\n8 button gcs3-click-1'])
    assert.throws(() => resolveSpaceClickIndex(tree, 'gcs3-click-1'), /TARGET_UNAVAILABLE/);
});
test('the real MCP peer rejects the old identifier-object click signature', async () => {
  const { probeClient } = await import('../bench/double-keys-client.mjs');
  const client = await probeClient({ command: process.execPath, args: ['tests/fixtures/space-engine.mjs'], env: process.env },
    { relay: false, record: () => {} });
  try {
    await client.call('js', { code: 'var gcsApp = await cua.getApp("org.sleight.bench.rt25-witness");' });
    const result = await client.call('js', { code: 'await gcsApp.click({id:"gcs3-click-1"});' });
    assert.equal(result.isError, true); assert.match(result.content[0].text, /INVALID_ENGINE_CLICK_TARGET/);
  } finally { await client.close(); }
});

test('legacy probe 9 uses the same numeric click code through the real MCP client', async () => {
  const { probeClient } = await import('../bench/double-keys-client.mjs');
  const { engineSpaceClickCode } = await import('../bench/space-delivery.mjs');
  const client = await probeClient({ command: process.execPath, args: ['tests/fixtures/space-engine.mjs'], env: process.env },
    { relay: false, record: () => {} });
  try {
    await client.call('js', { code: 'var sitApp = await cua.getApp("org.sleight.bench.rt25-witness");' });
    const result = await client.call('js', { code: engineSpaceClickCode('sitApp', 'gcs3-click-2', 'SIT1JSON') });
    assert.notEqual(result.isError, true);
    assert.equal(result.content[0].text, 'SIT1JSON:{}');
    assert.equal(result.engineReceipt.clicks, 1); assert.equal(result.engineReceipt.reads, 1);
  } finally { await client.close(); }
});

test('a failed setup preflight publishes its report before any witness or lock starts', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
  const { runAttendedSession } = await import('../bench/space-delivery-live.mjs');
  const root = registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'gcs4-preflight-')));
  const tools = join(root, 'tools'), session = join(root, 'session'), out = join(root, 'report.json');
  mkdirSync(session, { mode: 0o700 }); mkdirSync(join(tools, 'RT25 Probe Witness.app/Contents/MacOS'), { recursive: true });
  for (const path of ['guard', 'RT25 Probe Witness.app/Contents/MacOS/witness']) writeFileSync(join(tools, path), 'inert');
  const result = await runAttendedSession({ session, tools, out, runtime: 'engine' }, {
    verifyTerminal: async () => {}, noHold: () => {}, identity: () => ({ sleightDirty: false }),
    preflight: async () => { throw Error('OFFSPACE_SCREEN_RECORDING_REQUIRED'); }, lockDuringSetup: true,
    takeLock: () => assert.fail('lock before preflight'), makeWitness: () => assert.fail('window before preflight'),
  });
  assert.equal(result.error, 'OFFSPACE_SCREEN_RECORDING_REQUIRED');
  assert.equal(result.liveTrials, 0); assert.equal(result.witnessRecords, undefined);
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).error, 'OFFSPACE_SCREEN_RECORDING_REQUIRED');
});
