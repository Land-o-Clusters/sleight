import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2' };
// AX shape from GMB1's retained gmb1b-live TextEdit notes-table r1 T:97.
// All clock, Stop and person transitions are injected controls, not AX fields.
const recording = await readFile(new URL('./fixtures/gmb1-textedit-format.txt', import.meta.url), 'utf8');
const replace = (source, from, to) => {
  assert.equal(source.split(from).length, 2, 'unique GKB2 mutant anchor: ' + from);
  return source.replace(from, to);
};

test('GKB2 rules 7 to 9 key cleanup and retirement through the production helper',
  { skip: process.platform !== 'darwin', timeout: 900000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gkb2a-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const original = macDriverSource(), info = macDriverBuildInfo(original);
    let source = original;
    // D157 (strip1a b111add42, 8262056b6) removed the person-guard throw during a key belief (protection 2 now
    // pauses), the key focus proof, the clear-proof read, the key establish window and the key hold deadline.
    // Their cases and mutants went with them. Stop (protection 1) keeps its release, timing and cleanup asserts.
    for (const [from, to] of [
      ['result = try focus.run(pid: originalPid, background: !needsBelief,',
        'if gkb2Mutation == "R1" { beliefRecovery?("begin") }; result = try focus.run(pid: originalPid, background: !needsBelief,'],
      ['if let deactivate { try activationSend(deactivate, .deactivation) }',
        'if let deactivate, gkb2Mutation != "clear" { try activationSend(deactivate, .deactivation) }'],
      ['} else if managedBelief, let registry = inputRelease {\n                    // Injected fixture providers', '} else if managedBelief && gkb2Mutation != "hold", let registry = inputRelease {\n                    // Injected fixture providers'],
      ['try registry.unwind("belief", clearBelief)', 'if gkb2Mutation == "duplicate" { try clearBelief() } else { try registry.unwind("belief", clearBelief) }'],
      ['try (cleanupIdentity ?? identity)()\n            if clickInterval || providers.personInputSince', 'if gkb2Mutation != "identity" { try (cleanupIdentity ?? identity)() }\n            if clickInterval || providers.personInputSince'],
      ['if real.pid == pid {\n                    // The person owns the target', 'if real.pid == pid && gkb2Mutation != "frontmost" {\n                    // The person owns the target'],
      ['if clickInterval || providers.personInputSince(started) {\n                let real = try providers.frontmost()', 'if clickInterval || providers.personInputSince(started) && gkb2Mutation != "skip-person-frontmost" {\n                let real = try providers.frontmost()'],
      ['guard self.beliefGeneration == generation, self.beliefExpiry == deadline,',
        'guard (gkb2Mutation == "generation" || self.beliefGeneration == generation && self.beliefExpiry == deadline),'],
      ['willActivate: { beliefRecovery?("begin") }', 'willActivate: { if gkb2Mutation != "record" { beliefRecovery?("begin") } }'],
    ]) source = replace(source, from, to);
    const order = '($0 == "belief" ? 1 : 0) < ($1 == "belief" ? 1 : 0)';
    assert.equal(source.split(order).length, 3);
    source = source.replaceAll(order, 'gkb2Mutation == "order" ? ($0 == "belief" && $1 != "belief") : (' + order + ')');
    const reader = 'func stop(ifStillStopped stop: DriverUserStop? = nil) -> Bool {\n        lock.lock(); defer { lock.unlock() }';
    source = replace(source, reader, reader + '; log.add("stop-reader")');
    const entry = await readFile(new URL('./fixtures/gkb2a-key-belief.swift', import.meta.url), 'utf8');
    const path = join(root, 'main.swift'), binary = join(root, 'fixture');
    await writeFile(path, 'let gkb2Mutation = CommandLine.arguments.dropFirst(2).first ?? "none"\n' + source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + entry);
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(built.status, 0, built.stderr);
    const fixture = recordedFixture(recording);
    fixture.displays = [fixture.windows[0].bounds];
    const direct = (mode, mutant = 'none') => {
      const run = spawnSync(binary, ['direct-' + mode, mutant], { input: JSON.stringify(fixture) + '\n',
        timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(run.stdout);
    };
    const events = (out, event) => out.events.filter(row => row.event === event);
    const checks = {
      'person-before'(out) { assert.equal(out.fault, 'PERSON_TOOK_OVER'); assert.equal(events(out, 'activate').length, 0); assert.equal(events(out, 'key').length, 0); },
      'proof-reserve'(out) { assert.equal(out.fault, undefined); assert.equal(out.fakeActiveMs, 350); assert.equal(events(out, 'deactivate').length, 1); },
      'stop-read'(out) { assert.equal(out.fault, 'USER_STOPPED'); },
      generation(out) { assert.equal(events(out, 'first-clear').length, 1); assert.equal(events(out, 'second-clear').length, 0); },
      normal(out) { assert.equal(out.fault, undefined); assert.equal(events(out, 'activate').length, 1); assert.equal(events(out, 'deactivate').length, 1); assert.equal(events(out, 'key').length, 4); },
      person(out) { assert.equal(out.fault, 'PERSON_TOOK_OVER'); assert.equal(events(out, 'key').length, 1); assert.equal(events(out, 'key-release').length, 1); assert.equal(events(out, 'deactivate').length, 0); assert.equal(out.targetFrontmost, true); },
      'frontmost-failure'(out) { assert.equal(events(out, 'deactivate').length, 0); assert.equal(out.unhealthy, true); assert.equal(out.beliefCleared, false); },
      'other-person'(out) { assert.equal(out.fault, undefined); assert.equal(events(out, 'key').length, 4); assert.equal(events(out, 'deactivate').length, 1); assert.ok(out.events.filter(row => row.pid).every(row => row.pid === 42)); },
      identity(out) { assert.equal(events(out, 'deactivate').length, 0); assert.equal(out.unhealthy, true); },
    };
    // preflight errors are checked through the real client below.
    for (const scenario of Object.keys(checks).filter(name => name !== 'secure'))
      await t.test('case ' + ({ person: 6, 'other-person': 7 }[scenario] ?? scenario), () => checks[scenario](direct(scenario)));
    for (const [mutant, scenario] of [['identity', 'identity'], ['frontmost', 'person'], ['skip-person-frontmost', 'frontmost-failure'], ['generation', 'generation'], ['hold', 'person-before']])
      await t.test('kills ' + mutant, () => { assert.throws(() => checks[scenario](direct(scenario, mutant)), { code: 'ERR_ASSERTION' }); t.diagnostic('killed=' + mutant); });

    async function real(scenario, mutant = 'none') {
      let stop, ready;
      const stalled = new Promise(resolve => { ready = resolve; });
      const rows = [], records = [], children = [];
      let nextScenario = scenario;
      const timers = [], nativeErrors = [];
      const driver = createMacDriverClient({ platform: 'darwin', diagnostics() {}, timeoutMs: 15000,
        requiredMethods: ['ping', 'pressKey', 'getAXState', 'verifyWindowIdentity', 'personState', 'recoverMenuBelief'],
        stopControl: { begin(_, callback) { stop = callback; if (scenario === 'first-stop') callback(); return () => {}; } },
        prepare: async () => ({ status: 'ready', build: info.build, spawn({ nonce }) {
          const child = spawn(binary, [nextScenario, mutant], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          children.push(child);
          let buffer = '', stdout = '';
          child.stdout.on('data', bytes => {
            stdout += bytes; const lines = stdout.split('\n'); stdout = lines.pop();
            for (const line of lines) { const row = JSON.parse(line); if (row.error) nativeErrors.push(row.error); }
          });
          child.stderr.on('data', bytes => {
            buffer += bytes; const lines = buffer.split('\n'); buffer = lines.pop();
            for (const line of lines) {
              try {
                const row = JSON.parse(line); rows.push(row);
                if (row.event === 'menu-belief-recovery') records.push(row);
                if (row.event === 'sample-stalled') ready();
              } catch {}
            }
          });
          child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
        } }) });
      try {
        const read = await driver.request('getAXState', binding);
        const action = driver.request('pressKey', { ...binding, readId: read.readId, args: ['cmd+b'] }, { beforeInput: async () => {} }).then(result => ({ result }), error => ({ error }));
        if (['stop', 'retire'].includes(scenario)) await Promise.race([stalled, action.then(out => { throw out.error ?? Error('no stalled sample'); })]);
        let stopAt, elapsed, result;
        if (['stop', 'retire'].includes(scenario)) {
          stopAt = performance.now(); stop(); result = await action; elapsed = performance.now() - stopAt;
          assert.equal(result.error?.code, 'USER_STOPPED');
          // Wire timing is also observed in Swift's monotonic event timestamps.
          assert.ok(elapsed < 500, 'parent Stop under 500 ms, measured=' + elapsed);
          const reader = rows.find(row => row.event === 'stop-reader');
          const clear = rows.find(row => row.event === 'deactivate');
          const released = rows.find(row => row.event === 'keyUp');
          assert.ok(clear && released && clear.at >= released.at, 'key releases precede deactivation');
          assert.ok(clear.at - reader.at < 0.02, 'reader clears within 20 ms of stalled-sample Stop');
          assert.equal(rows.filter(row => row.event === 'deactivate').length, 1, 'exactly one deactivation');
          if (scenario === 'stop') {
            assert.equal(result.error.stopHelperRetired, undefined);
            assert.ok(rows.find(row => row.event === 'deactivate').at < rows.find(row => row.event === 'sample-returned').at);
            assert.deepEqual(records.map(row => row.state), ['begin', 'cleared']);
          } else {
            assert.equal(result.error.stopHelperRetired, true);
            assert.equal(result.error.stopRelease, 'posted');
            assert.deepEqual(records.map(row => row.state), ['begin'], 'retired key leaves begin for recovery');
            nextScenario = 'recovery'; driver.userPrompt();
            await driver.request('getAXState', binding);
            assert.equal(children.length, 2);
            assert.equal(rows.filter(row => row.event === 'recover' && row.inspectOnly !== true).length, 1, 'next helper recovers key record');
            assert.equal(rows.filter(row => row.event === 'deactivate').length, 2, 'replacement deactivates without activation');
          }
          t.diagnostic('case=' + (scenario === 'stop' ? 9 : 10) + ' mutant=' + mutant + ' stopMs=' + elapsed.toFixed(3) + ' readerClearMs=' + ((clear.at - reader.at) * 1000).toFixed(3));
        } else {
          result = await action;
          if (scenario === 'first-stop') {
            assert.ok(result.error); assert.deepEqual(records, []); assert.equal(rows.filter(row => row.event === 'activate').length, 0);
          } else if (scenario === 'frontmost-failure') {
            assert.ok(result.error);
            assert.equal(rows.filter(row => row.event === 'deactivate').length, 0, 'unreadable frontmost state may belong to the person');
            assert.equal(result.error.unhealthy, true);
            assert.ok(nativeErrors.some(error => error.unhealthy === true));
            assert.deepEqual(records.map(row => row.state), ['begin'], 'unconfirmed cleanup never records cleared');
          } else {
            assert.ifError(result.error);
            assert.deepEqual(records.map(row => row.state), ['begin', 'cleared']);
            assert.equal(rows.filter(row => row.event === 'deactivate').length, 1);
            if (scenario === 'twice') {
              const next = await driver.request('getAXState', binding);
              await driver.request('pressKey', { ...binding, readId: next.readId, args: ['cmd+b'] }, { beforeInput: async () => {} });
              assert.deepEqual(records.map(row => row.state), ['begin', 'cleared', 'begin', 'cleared']);
              assert.deepEqual(rows.filter(row => ['activate', 'deactivate'].includes(row.event)).map(row => row.event), ['activate', 'deactivate', 'activate', 'deactivate']);
            }
          }
        }
        return { rows, records, nativeErrors };
      } finally { timers.forEach(clearTimeout); await driver.close(); }
    }
    // strip2 F1: the focus guard no longer samples the session flag; the input ticket refuses keys for the approved app only.
    // clean1b: the deadline case pinned the deleted hold-deadline sampler.
    for (const scenario of ['normal', 'twice', 'first-stop', 'stop', 'retire', 'frontmost-failure'])
      await t.test('real client ' + scenario, () => real(scenario));
    for (const [mutant, scenario] of [['hold', 'stop'], ['duplicate', 'stop'], ['skip-person-frontmost', 'frontmost-failure'], ['order', 'stop'], ['record', 'retire'], ['clear', 'twice']])
      await t.test('kills ' + mutant + ' through real client ' + scenario, async () => {
        await assert.rejects(real(scenario, mutant), { code: 'ERR_ASSERTION' }); t.diagnostic('killed=' + mutant);
      });
  });
