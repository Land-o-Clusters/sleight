import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('C10 releases click belief on the authenticated reader during a stalled capture',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gpc1-stop-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const original = macDriverSource();
    const { build } = macDriverBuildInfo(original);
    const reader = 'func stop(ifStillStopped stop: DriverUserStop? = nil) -> Bool {\n        lock.lock(); defer { lock.unlock() }';
    assert.equal(original.split(reader).length, 2);
    let source = original.replace('let fixture: DriverObject?', 'var fixture: DriverObject?').replace(reader, reader + '; gpc1Event("stop-reader"); gpc1Stopped = true');
    const mutate = (from, to) => {
      assert.equal(source.split(from).length, 2, from);
      source = source.replace(from, to);
    };
    const fixtureHold = 'if managedBelief, let registry = inputRelease {\n                    // Injected fixture providers keep the base registry send.';
    mutate(fixtureHold, fixtureHold.replace('if managedBelief,', 'if managedBelief && mutation != "hold-missing",'));
    mutate('try registry.unwind("belief", clearBelief)',
      'if mutation == "duplicate-clear" { try clearBelief() } else { try registry.unwind("belief", clearBelief) }');
    mutate('willActivate: { recovery("begin") },\n                    intervalState: {\n                        request.focusBeliefActive',
      'willActivate: { if mutation != "record-missing" { recovery("begin") } },\n                    intervalState: {\n                        request.focusBeliefActive');
    // D157 (strip1a) deleted the click's capture witness and its belief samples, so the stall moves to the click's
    // first pointer send: the activation is held, nothing is posted, and Stop lands during the stall.
    const shared = await readFile(new URL('./fixtures/gbr3-pixels.swift', import.meta.url), 'utf8');
    const stall = `        if active && ["click-stop", "click-retire"].contains(mode) {
            gpc1Event("capture-stalled")
            Thread.sleep(forTimeInterval: mode == "click-stop" ? 0.1 : 0.55)
            gpc1Event("capture-returned")
            try request.check()
        }
`;
    const send = '    func send(_ index: Int) throws {\n        posts += 1;';
    assert.equal(shared.split(stall).length, 2, 'one capture stall');
    assert.equal(shared.split(send).length, 2, 'one pointer send');
    const fixture = shared.replace(stall, '').replace(send, `    func send(_ index: Int) throws {
        if index == 0 && ["click-stop", "click-retire"].contains(mode) && !gpc1Stalled {
            gpc1Stalled = true
            gpc1Event("capture-stalled")
            Thread.sleep(forTimeInterval: mode == "click-stop" ? 0.1 : 0.55)
            gpc1Event("capture-returned")
            if gpc1Stopped { var fault = DriverFault("USER_STOPPED"); fault.disposition["delivery"] = "not-sent"; throw fault }
        }
        posts += 1;`).replace('func gpc1Event(', 'var gpc1Stalled = false, gpc1Stopped = false\nfunc gpc1Event(');
    const path = join(root, 'main.swift'), binary = join(root, 'fixture');
    await writeFile(path, source.replace('\ndriverMain()\n', '\n' + fixture));
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(built.status, 0, built.stderr);

    async function run(mode, mutant = 'none') {
      let stop;
      const stalled = Promise.withResolvers();
      const rows = [], records = [], errors = [];
      let nextMode = mode, helpers = 0;
      const client = createMacDriverClient({ platform: 'darwin', timeoutMs: 3000,
        requiredMethods: ['click', 'recoverMenuBelief'],
        stopControl: { begin(_, callback) { stop = callback; return () => {}; } },
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          helpers += 1;
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          let buffer = '', replies = '';
          child.stdout.on('data', bytes => {
            replies += bytes;
            const lines = replies.split('\n'); replies = lines.pop();
            for (const line of lines) {
              const row = JSON.parse(line);
              if (row.error) errors.push(row.error);
            }
          });
          child.stderr.on('data', bytes => {
            buffer += bytes;
            const lines = buffer.split('\n'); buffer = lines.pop();
            for (const line of lines) {
              try {
                const row = JSON.parse(line);
                if (row.gpc1) rows.push(row);
                if (row.gpc1 === 'capture-stalled') stalled.resolve();
                if (row.event === 'menu-belief-recovery') records.push(row.state);
              } catch {}
            }
          });
          child.stdin.write(JSON.stringify({ mode: nextMode, mutant }) + '\n');
          return child;
        } }) });
      const binding = { windowId: '42', processStart: '100.25' };
      try {
        const read = await client.request('getAXStateAndScreenshot', { ...binding, scale: 'pixel' });
        const person = await client.request('personState', binding);
        const action = client.request('click', { ...binding, readId: read.readId, coordinateReadId: read.coordinateReadId,
          personToken: person.token, args: [[200, 100]] }, { beforeInput: async () => {} }).catch(error => error);
        await Promise.race([stalled.promise, action.then(out => { throw Error('capture did not stall: ' + out.code + ' ' + out.message); })]);
        const stopAt = performance.now();
        stop();
        const error = await action;
        const stopMs = performance.now() - stopAt;
        assert.equal(error.code, 'USER_STOPPED');
        assert.ok(stopMs < 500, 'parent Stop measured ' + stopMs + ' ms');
        const of = event => rows.filter(row => row.gpc1 === event);
        assert.equal(of('deactivate').length, 1, 'Stop posts exactly one deactivation');
        const readerMs = (of('deactivate')[0].at - of('stop-reader')[0].at) * 1000;
        assert.ok(readerMs >= 0 && readerMs < 20, 'reader deactivation measured ' + readerMs + ' ms');
        if (mode === 'click-stop') {
          assert.equal(error.stopHelperRetired, undefined, JSON.stringify({ rows, records, errors, error }));
          assert.ok(of('deactivate')[0].at < of('capture-returned')[0].at);
          assert.deepEqual(records, ['begin', 'cleared']);
          // D157 (strip1a) deleted the clear-read samples after deactivation.
          client.userPrompt();
          const stats = await client.request('fixtureStats');
          assert.equal(stats.posts, 0);
        } else {
          assert.equal(error.stopHelperRetired, true);
          assert.equal(error.stopRelease, 'posted');
          assert.deepEqual(records, ['begin']);
          assert.equal(of('capture-returned').length, 0);
          nextMode = 'click-recovery';
          client.userPrompt();
          await client.request('getAXState', binding);
          assert.equal(helpers, 2);
          assert.equal(of('deactivate').length, 2, 'replacement recovers the original record');
          assert.equal(of('activate').length, 1, 'recovery needs no activation');
        }
        t.diagnostic(`mode=${mode} stopMs=${stopMs.toFixed(3)} readerClearMs=${readerMs.toFixed(3)}`);
      } finally { await client.close(); }
    }
    for (const mode of ['click-stop', 'click-retire']) await t.test(mode, () => run(mode));
    for (const [mutant, mode] of [['hold-missing', 'click-stop'], ['duplicate-clear', 'click-stop'], ['record-missing', 'click-retire']]) {
      await t.test('kills ' + mutant, async () => {
        await assert.rejects(run(mode, mutant), assert.AssertionError);
        t.diagnostic('killed=' + mutant);
      });
    }
  });
