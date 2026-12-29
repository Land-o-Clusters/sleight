import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { main, parseStopSittingOptions, runStopSitting, stopSittingPlan, validateStopOutput } from '../../glide-stop-sitting.mjs';
import { createStopSittingBackend, fixtureEvidence, instrumentStopHost, ownedCaptureImage } from '../../glide-stop-sitting-backend.mjs';
import { createMacDriverClient } from '../../../plugins/sleight/lib/driver-client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../../../plugins/sleight/lib/mac-driver/protocol.mjs';
import { cachedSwiftc, swiftModuleCache } from '../../swift-cache.mjs';
import { helperSettingsFlags } from '../../../plugins/sleight/lib/direct-browser/host-cache.mjs';
import { readConsentHostSource } from '../../consent-host-source.mjs';

function adapter(overrides = {}) {
  let closed = 0, started = 0, prompts = 0;
  return { get closed() { return closed; }, get started() { return started; }, get prompts() { return prompts; },
    start: async () => {}, check: async () => {}, resetPrompt: async () => { prompts++; },
    begin: async plan => {
      assert.equal(plan.action, 'typeText'); started++;
      const result = Promise.reject(Object.assign(Error('stopped'), { code: 'USER_STOPPED', next: 'stop-tell-user' }));
      result.catch(() => {}); return { result };
    }, personStop: async () => ({ person: true, at: 1000 }), now: () => 1020,
    held: async () => ({ buttons: 0, keys: 0, modifiers: 0, elapsedMs: 20, lastInputAt: 1020, lateInput: 0, systemKeys: 0, systemButtons: 0, latched: true }),
    close: async () => { closed++; return true; }, ...overrides };
}

test('dry run validates without loading the live backend, flags required before live loading', async () => {
  const printed = [];
  let loaded = 0;
  const dependencies = { print: line => printed.push(JSON.parse(line)), loadBackend: async () => { loaded++; throw Error('LIVE_LOADED'); } };
  assert.equal(await main(['--dry-run'], dependencies), 0);
  assert.equal(loaded, 0); assert.equal(printed.length, 1);
  for (const key of ['apps', 'captures', 'inputCalls', 'locks']) assert.equal(printed[0][key], 0);
  assert.equal(printed[0].plan.trials, 10); assert.equal(printed[0].plan.escape.status, 'unavailable');
  for (const args of [[], ['--out', '/tmp/unused'], ['--owner-present'], ['--owner-away'],
    ['--dry-run', '--dry-run'], ['--dry-run', '--out'], ['--owner-present', '--out', '/tmp/a', '--out', '/tmp/b']])
    assert.throws(() => parseStopSittingOptions(args));
  await assert.rejects(main([], dependencies), /OWNER_PRESENT_AND_OUTPUT_REQUIRED/);
  assert.equal(loaded, 0);
});

test('ten attended results pass at the exact limit and require confirmed cleanup', async () => {
  const backend = adapter({ now: () => 1900, held: async () => ({ ...await adapter().held(), elapsedMs: 500 }) });
  const report = await runStopSitting(backend);
  assert.equal(report.passed, true); assert.equal(report.measurement.passed, 10);
  assert.equal(backend.started, 10); assert.equal(backend.prompts, 10); assert.equal(backend.closed, 1);
  assert.equal(report.escape.trials, 0); assert.equal(stopSittingPlan.limitMs, 500);
  const noCleanup = await runStopSitting(adapter({ close: async () => false }));
  assert.equal(noCleanup.passed, false); assert.equal(noCleanup.cleanupConfirmed, false);
});

test('dry run validates the same private output path as live without creating it', async t => {
  const bank = mkdtempSync(join(tmpdir(), 'gvs1-output-test-'));
  t.after(() => rmSync(bank, { force: true, recursive: true }));
  const output = join(bank, 'sitting');
  assert.ok((await validateStopOutput(output)).endsWith('/sitting'));
  const lines = [];
  assert.equal(await main(['--owner-present', '--out', output, '--dry-run'], { print: line => lines.push(line) }), 0);
  assert.equal(lines.length, 1);
  assert.ok((await validateStopOutput(output)).endsWith('/sitting'), 'dry run left output absent');
  await assert.rejects(validateStopOutput(bank), /OUTPUT_EXISTS/);
  await assert.rejects(validateStopOutput('/gvs1-unsafe-output'), /PRIVATE_TEMP_OUTPUT_REQUIRED/);
});

test('missing person, late result, held inputs, post-Stop events and unlatching fail without another trial', async () => {
  const good = await adapter().held();
  const variants = [
    { personStop: async () => ({ person: false, at: 1000 }) },
    { personStop: async () => ({ person: true, at: NaN }) },
    { held: async () => ({ ...good, elapsedMs: 501 }) }, { now: () => 999 },
    ...['buttons', 'keys', 'modifiers', 'lateInput', 'systemKeys', 'systemButtons'].map(key => ({ held: async () => ({ ...good, [key]: 1 }) })),
    { held: async () => ({ ...good, latched: false }) },
  ];
  for (const variant of variants) {
    const backend = adapter(variant), report = await runStopSitting(backend);
    assert.equal(report.passed, false); assert.equal(backend.started, 1); assert.equal(backend.closed, 1);
    assert.match(report.failure, /PERSON_STOP_REQUIRED|STOP_QUALIFICATION_FAILED/);
  }
});

test('startup, action, witness and cleanup failures are collected and reported', async () => {
  for (const method of ['start', 'check', 'resetPrompt', 'begin', 'personStop', 'held']) {
    const backend = adapter({ [method]: async () => { throw Error('BROKEN_' + method); } });
    const result = await runStopSitting(backend);
    assert.equal(result.passed, false); assert.equal(result.failure, 'BROKEN_' + method);
    assert.equal(backend.closed, 1);
  }
  const report = await runStopSitting(adapter({ close: async () => { throw Error('UNCOLLECTED'); } }));
  assert.equal(report.passed, false); assert.equal(report.failure, 'UNCOLLECTED');
});

test('witness instrumentation adds one timestamp only after the real person guard', () => {
  const source = readFileSync(new URL('../../../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url), 'utf8');
  const instrumented = instrumentStopHost(source);
  assert.equal(instrumented.split('gvs1PersonStop(event.timestamp)').length, 2);
  assert.match(instrumented, /personActivation\(event, in: window, keyboard: false, consent: true\) else \{ return \}\n        gvs1PersonStop\(event.timestamp\)\n        stop\(\)/);
  const originalEnd = instrumented.indexOf('\nfunc gvs1PersonStop(');
  assert.equal(instrumented.slice(0, originalEnd).replace('        gvs1PersonStop(event.timestamp)\n', ''), source);
  assert.throws(() => instrumentStopHost('unrelated source'), /ANCHOR_CHANGED/);
  assert.throws(() => instrumentStopHost(source + source), /ANCHOR_CHANGED/);
});

function snapshot(lastInputAt = 1500, mutate = value => value) {
  return mutate({ overflow: false, inputs: 3, buttons: 0, keys: 0, modifiers: 0, observedAt: 1800, lastInputAt,
    records: [{ at: 950, release: false }, { at: 1001, release: false }, { at: lastInputAt, release: false },
      { at: 1750, release: true }], usedKeys: [0], usedButtons: [0, 2],
    system: ['hid', 'combined'].map(source => ({ source, keys: [{ code: 0, down: false }],
      buttons: [{ code: 0, down: false }, { code: 2, down: false }] })) });
}

test('fixture delivery evidence accepts 499 and 500 ms, rejects 501, and permits in-flight typing', async () => {
  for (const ms of [499, 500, 501]) {
    const evidence = fixtureEvidence(snapshot(1000 + ms), 1000);
    assert.equal(evidence.elapsedMs, ms); assert.equal(evidence.lateInput, ms > 500 ? 1 : 0);
    const report = await runStopSitting(adapter({ now: () => 1900, held: async () => ({ ...evidence, latched: true }) }));
    assert.equal(report.passed, ms <= 500);
    assert.equal(report.measurement.trials[0].replyMs, 900, 'reply latency is reported independently');
  }
});

test('unknown, overflowed, incomplete system samples and empty fixture evidence fail closed', () => {
  const good = snapshot();
  for (const bad of [undefined, {}, { ...good, inputs: 0 }, { ...good, overflow: true },
    { ...good, keys: undefined }, { ...good, keys: -1 }, { ...good, records: [] },
    { ...good, observedAt: 1599 }, { ...good, system: [good.system[0]] },
    { ...good, usedKeys: [] }, { ...good, usedButtons: [0, 1, 2] }])
    assert.throws(() => fixtureEvidence(bad, 1000), /EVIDENCE_MISSING/);
  assert.throws(() => fixtureEvidence(good, NaN), /EVIDENCE_MISSING/);
});

test('a key or button down in either system source fails even with zero fixture-held events', async () => {
  for (const source of [0, 1]) for (const kind of ['keys', 'buttons']) {
    const value = snapshot(); value.system[source][kind][0].down = true;
    const evidence = fixtureEvidence(value, 1000);
    const report = await runStopSitting(adapter({ held: async () => ({ ...evidence, latched: true }) }));
    assert.equal(report.passed, false);
  }
});

test('capture evidence requires the exact owned window, incarnation and window-only receipt', () => {
  const expected = { pid: 42, windowId: '7', processStart: '1.2' };
  const captured = { window: { ...expected }, capture: { status: 'ok', note: 'Screenshot frame: a window picture of the owned window.', bytes: 3 },
    screenshot: { mimeType: 'image/jpeg', data: Buffer.from('abc').toString('base64') } };
  assert.deepEqual(ownedCaptureImage(captured, expected), captured.screenshot);
  for (const mutate of [value => { value.window.pid++; }, value => { value.window.windowId = '8'; },
    value => { value.window.processStart = '2.3'; }, value => { value.capture.note = 'whole display'; },
    value => { value.capture.bytes++; }, value => { value.screenshot.data = ''; },
    value => { value.screenshot.mimeType = 'image/svg+xml'; }, value => { delete value.capture; }]) {
    const broken = structuredClone(captured); mutate(broken);
    assert.throws(() => ownedCaptureImage(broken, expected), /OWNED_WINDOW_CAPTURE_MISSING/);
  }
  assert.throws(() => ownedCaptureImage(undefined, expected), /OWNED_WINDOW_CAPTURE_MISSING/);
});

test('attended loop uses the real Mac client stop channel and refuses later input for all ten rows', async () => {
  const frames = [], child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  let active, onStop, beginResolve, time = 1000, latches = 0, controls = 0;
  const reply = (frame, error, result = {}) => child.stdout.write(JSON.stringify({ protocol: 'sleight.driver/1', platform: 'darwin',
    nonce: frame.nonce, id: frame.id, ok: !error, ...error ? { error } : { result } }) + '\n');
  child.stdin = new Writable({ write(bytes, encoding, done) {
    const frame = JSON.parse(bytes); frames.push(frame); done();
    if (frame.control === 'stop') {
      controls++; reply(active, { code: 'USER_STOPPED', message: 'stopped', next: 'stop-tell-user', unhealthy: false,
        delivery: 'sent-unverified', retry: 'read-first' });
    } else if (frame.control) return;
    else if (frame.method === 'ping') reply(frame, undefined, { protocol: 'sleight.driver/1', apiVersion: 2,
      build: 'b'.repeat(64), methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS] });
    else if (frame.method === 'typeText') { active = frame; beginResolve(); }
    else reply(frame);
  } });
  child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', spawn: () => child }),
    stopControl: { begin: async (_params, stop) => { onStop = stop; return () => {}; } } });
  const backend = adapter({
    resetPrompt: async () => { assert.equal(client.userPrompt(), true); },
    begin: async () => {
      const began = new Promise(done => { beginResolve = done; });
      const result = client.request('typeText', { windowId: '7', processStart: '1.2', readId: 1, args: ['s'.repeat(1000)] });
      result.catch(() => {}); await began; return { result };
    },
    personStop: async () => { time += 100; onStop(); return { person: true, at: time }; }, now: () => time + 10,
    held: async () => {
      await assert.rejects(client.request('typeText', { windowId: '7', processStart: '1.2', readId: 1, args: ['x'] }),
        { code: 'USER_STOPPED', next: 'stop-tell-user', delivery: 'not-sent' });
      latches++; return adapter().held();
    }, close: () => client.close().then(() => true),
  });
  const report = await runStopSitting(backend);
  assert.equal(report.passed, true); assert.equal(controls, 10); assert.equal(latches, 10);
  assert.equal(frames.filter(frame => frame.method === 'typeText').length, 10);
});

test('owned fixture --dump is headless', { skip: process.platform !== 'darwin', timeout: 180000 }, t => {
  const bank = mkdtempSync(join(tmpdir(), 'gvs1-fixture-test-'));
  t.after(() => rmSync(bank, { force: true, recursive: true }));
  const source = new URL('../../fixtures/glide-stop-app.swift', import.meta.url).pathname;
  const binary = join(bank, 'fixture');
  const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', swiftModuleCache(), source, '-o', binary],
    { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL' });
  assert.equal(compiled.status, 0, compiled.stderr);
  const result = spawnSync(binary, ['--dump'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr);
  const dump = JSON.parse(result.stdout);
  assert.equal(dump.selfCheck.queries, 8);
  assert.deepEqual(dump.selfCheck.records.map(row => row.at), [1499, 1500, 1501, 1700]);
  assert.deepEqual(dump.selfCheck.system.map(row => row.source), ['hid', 'combined']);
  assert.equal(dump.apps, 0); assert.equal(dump.windows, 0); assert.equal(dump.inputCalls, 0);
});

test('the exact instrumented consent host typechecks without launching it',
  { skip: process.platform !== 'darwin', timeout: 720000 }, t => {
    const bank = mkdtempSync(join(tmpdir(), 'gvs1-host-test-'));
    t.after(() => rmSync(bank, { force: true, recursive: true }));
    const source = readConsentHostSource();
    const sealed = readFileSync(new URL('../../../plugins/sleight/lib/mac-driver/native/SealedSettings.swift', import.meta.url), 'utf8');
    const path = join(bank, 'host.swift');
    writeFileSync(path, sealed + '\n' + instrumentStopHost(source));
    const result = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-typecheck', '-module-cache-path', swiftModuleCache(),
      ...helperSettingsFlags(true), path], { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
    assert.equal(result.status, 0, result.stderr);
  });

// Simulate native process pipes only. The backend, runtime, REPL worker, hand
// client, driver client, Stop authentication and evidence validation stay real.
const macBackendSkip = process.platform !== 'darwin' && 'attended Stop backend requires macOS';

async function nativeBackend(t, { lastMs = 500, down, witnessFirst = false, missingWitness = false, autoClick = false } = {}) {
  const bank = mkdtempSync(join(tmpdir(), 'gvs1b-backend-test-'));
  t.after(() => rmSync(bank, { recursive: true, force: true }));
  const terminal = new PassThrough(); terminal.isTTY = true;
  const frames = [], hosts = [], calls = [], commands = [];
  let readId = 0;
  let fixture, active, stopFrame, nextPid = 424240, stopped = false, released = 0;
  const window = { pid: 424242, windowId: '7', processStart: '1.2', bundleId: 'org.sleight.gvs1.fixture',
    app: 'GVS1 Stop fixture', title: 'Sleight attended Stop fixture', identityVerified: true,
    onScreen: true, minimized: false, secureInput: false, focusedSecureField: false, focusedTextInput: true, bounds: { x: 150, y: 200, width: 620, height: 380 } };
  const line = (stream, value) => stream.write(JSON.stringify(value) + '\n');
  const capture = { window, capture: { status: 'ok', note: 'Screenshot frame: a window picture of the owned window.', bytes: 3 },
    screenshot: { mimeType: 'image/jpeg', data: Buffer.from('abc').toString('base64') } };
  const evidence = () => {
    const value = snapshot(1000 + lastMs);
    if (down) value.system[down.source][down.kind][0].down = true;
    return value;
  };
  const spawnNative = (command, args) => {
    commands.push(command);
    const child = new EventEmitter(); child.pid = ++nextPid;
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    let closed = false;
    const collect = () => { if (!closed) { closed = true; child.emit('close', 0); child.stdout.end(); child.stderr.end(); } };
    child.kill = () => { queueMicrotask(collect); return true; };
    child.stdin = new Writable({ write(bytes, _encoding, done) {
      for (const text of bytes.toString().trim().split('\n')) {
        const frame = JSON.parse(text); frames.push(frame);
        if (command.endsWith('/fixture')) {
          calls.push(frame.op);
          if (frame.op === 'reset') line(child.stdout, { id: frame.id, keys: 0, buttons: 0, modifiers: 0, inputs: 0 });
          if (frame.op === 'snapshot') line(child.stdout, { id: frame.id, ...evidence() });
        } else if (command.endsWith('/stop-host')) {
          if (frame.hand === 'glide-stop' && frame.phase === 'begin') {
            stopFrame = frame; hosts.push(child);
            line(child.stdout, { hand: 'glide-stop', nonce: frame.nonce, token: frame.token, phase: 'ready' });
          }
        } else if (command.endsWith('/engine')) {
          const reply = (request, result, error) => line(child.stdout, { protocol: 'sleight.driver/1', platform: 'darwin',
            nonce: request.nonce, id: request.id, ok: !error, ...error ? { error } : { result } });
          if (frame.control === 'stop') {
            stopped = true;
            reply(active, undefined, { code: 'USER_STOPPED', message: 'stopped', next: 'stop-tell-user', unhealthy: false,
              delivery: 'sent-unverified', retry: 'read-first' });
          } else if (!frame.control) {
            calls.push(frame.method);
            if (frame.method === 'ping') reply(frame, { protocol: 'sleight.driver/1', apiVersion: 2,
              build: nativeBuild, methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore'] });
            else if (frame.method === 'inputGateState') reply(frame, { enabled: true });
            else if (frame.method === 'resolveApp') reply(frame, { app: { id: window.bundleId, name: window.app,
              pid: window.pid, processStart: window.processStart }, windows: [window] });
            else if (frame.method === 'verifyWindowIdentity') reply(frame, { window });
            else if (frame.method === 'personState') reply(frame, { token: 'fixture', personTookOver: false });
            else if (frame.method === 'getAXState') reply(frame, { window, readId: ++readId, truncated: false,
              text: 'Window: "Sleight attended Stop fixture", App: GVS1 Stop fixture.\n0 standard window\n\t1 text area' });
            else if (frame.method === 'getScreenshot') reply(frame, capture);
            else if (frame.method === 'typeText') { active = frame; line(fixture.stdout, { event: 'input', at: 950, release: false }); }
            else if (frame.method === 'rendererRestore') reply(frame, { restored: true, token: frame.params?.args?.[0]?.lease?.token });
            else reply(frame, {});
          }
        }
      }
      done();
    }, final(done) { done(); queueMicrotask(collect); } });
    child.stdio = [child.stdin, child.stdout, child.stderr, new PassThrough(), new PassThrough()];
    if (command === '/usr/bin/nice') {
      writeFileSync(args.at(-1), 'fake native binary'); queueMicrotask(collect);
    } else if (command === '/usr/bin/codesign') queueMicrotask(collect);
    else if (command.endsWith('/fixture')) {
      fixture = child; child.pid = window.pid;
      queueMicrotask(() => line(child.stdout, { event: 'ready', pid: window.pid, windowId: 7 }));
    }
    return child;
  };
  const { macDriverBuildInfo } = await import('../../../plugins/sleight/lib/mac-driver/build.mjs');
  const nativeBuild = macDriverBuildInfo().build;
  const backend = await createStopSittingBackend({ '--owner-present': true, '--out': join(bank, 'out') }, {
    spawnNative, terminal, temporaryRoot: bank, clock: () => 1900, wait: async ms => { assert.equal(ms, 600); },
    lock: async () => async () => { released++; }, print: text => {
      if (text.includes('Press Return')) queueMicrotask(() => terminal.write('\n'));
      if (autoClick && text.includes('NOW.')) queueMicrotask(() => click());
    },
  });
  const reset = backend.resetPrompt;
  backend.resetPrompt = async () => { try { return await reset(); } catch (error) {
    throw Error(error.message + ' ' + JSON.stringify(error.cause?.result?.content?.filter(row => /sleight: DRIVER/.test(row.text))) + ' CALLS ' + JSON.stringify(calls), { cause: error });
  } };
  const begin = backend.begin;
  backend.begin = async plan => { try { return await begin(plan); } catch (error) {
    throw Error(error.message + ' ' + JSON.stringify(error.cause?.result?.content?.filter(row => /sleight:|unavailable|Error/.test(row.text))) + ' CALLS ' + JSON.stringify(calls));
  } };
  t.after(() => backend.close());
  let delayedWitness;
  const click = () => {
    const host = hosts.at(-1);
    const witness = () => { if (!missingWitness) line(host.stderr, { event: 'gvs1-person-stop', at: 1000 }); };
    delayedWitness = () => line(host.stderr, { event: 'gvs1-person-stop', at: 1000 });
    const callback = () => line(host.stdout, { hand: 'glide-stop', nonce: stopFrame.nonce, token: stopFrame.token, phase: 'stop' });
    // Wrong nonce and token must never produce an authenticated Stop.
    line(host.stdout, { hand: 'glide-stop', nonce: '0'.repeat(64), token: stopFrame.token, phase: 'stop' });
    if (witnessFirst) { witness(); callback(); } else { callback(); witness(); }
  };
  return { backend, click, witness: () => delayedWitness(), calls, commands, frames, get stopped() { return stopped; }, get released() { return released; } };
}

for (const lastMs of [499, 500, 501]) test(`real backend measures delivery at ${lastMs} ms with in-flight typing`, { skip: macBackendSkip, timeout: 20000 }, async t => {
  const f = await nativeBackend(t, { lastMs, witnessFirst: lastMs === 499 });
  await f.backend.start(); await f.backend.resetPrompt();
  const action = await f.backend.begin(stopSittingPlan);
  f.click(); assert.deepEqual(await f.backend.personStop(), { person: true, at: 1000 });
  await assert.rejects(action.result, { code: 'USER_STOPPED', next: 'stop-tell-user' });
  const held = await f.backend.held();
  assert.equal(held.elapsedMs, lastMs); assert.equal(held.lateInput, lastMs > 500 ? 1 : 0);
  assert.equal(held.latched, true); assert.equal(f.stopped, true);
  assert.equal(f.backend.trials[0].replyMs, 900);
  assert.equal(Object.hasOwn(held, 'screenshotHasStop'), false);
  assert.match(held.captureEvidence, /Stop presence is not checked/);
  assert.equal(f.calls.filter(method => method === 'typeText').length, 1);
  assert.equal(f.calls.filter(method => method === 'snapshot').length, 2);
  assert.equal(await f.backend.close(), true); assert.equal(f.released, 1);
});

for (const source of [0, 1]) for (const kind of ['keys', 'buttons'])
  test(`real backend detects held ${kind} in system source ${source}`, { skip: macBackendSkip, timeout: 20000 }, async t => {
    const f = await nativeBackend(t, { down: { source, kind } });
    await f.backend.start(); await f.backend.resetPrompt();
    const action = await f.backend.begin(stopSittingPlan); f.click(); await f.backend.personStop();
    await assert.rejects(action.result, { code: 'USER_STOPPED' });
    const held = await f.backend.held();
    assert.equal(held[kind === 'keys' ? 'systemKeys' : 'systemButtons'], 1);
    assert.equal(held.keys, 0); assert.equal(held.buttons, 0);
  });


test('real backend requires the stderr witness even after a valid Stop callback and reply', { skip: macBackendSkip, timeout: 20000 }, async t => {
  const f = await nativeBackend(t, { missingWitness: true });
  await f.backend.start(); await f.backend.resetPrompt();
  const action = await f.backend.begin(stopSittingPlan); f.click();
  await assert.rejects(action.result, { code: 'USER_STOPPED' });
  let resolved = false;
  const person = f.backend.personStop().then(value => { resolved = true; return value; });
  await new Promise(done => setImmediate(done));
  assert.equal(resolved, false, 'tool reply and callback cannot replace the click timestamp');
  f.witness(); assert.deepEqual(await person, { person: true, at: 1000 });
});

test('capture remains evidence only, with no asserted screenshot Stop exclusion', async () => {
  const printed = [];
  await main(['--dry-run'], { print: line => printed.push(JSON.parse(line)) });
  assert.equal(printed[0].plan.checks.some(check => /screenshots/.test(check)), false);
  assert.equal(Object.hasOwn(await adapter().held(), 'screenshotHasStop'), false);
});


test('real backend completes ten fresh sessions through the attended loop', { skip: macBackendSkip, timeout: 60000 }, async t => {
  const f = await nativeBackend(t, { autoClick: true });
  const report = await runStopSitting(f.backend);
  assert.equal(report.failure, undefined);
  assert.equal(report.passed, true);
  assert.equal(report.measurement.passed, 10);
  assert.equal(f.backend.trials.length, 10);
  assert.equal(f.calls.filter(method => method === 'typeText').length, 10);
  assert.equal(f.released, 1);
});
