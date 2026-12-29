import test from 'node:test';
import { clockedDriver, clockedPlacement } from './helpers/gate-replay-clock.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// strip1a deleted the pre-click capture recheck and the pixel admissions (P5, page toolbar), so their cases left this
// file (strip2), with the read-lineage case and the raw-read and consume-announcement mutants that those
// checks detected. Renderer lease recovery and new-window announcements remain.
test('GBR3C screenshot walks preserve leased renderer recovery and announce new windows',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    // The Swift restore store rejects symlink components in the state path.
    const bank = trackTemp(await mkdtemp(join(await realpath(tmpdir()), 'sleight-gbr3c-read-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const entry = await readFile(new URL('./fixtures/gbr3c-read.swift', import.meta.url), 'utf8');
    const recorder = await readFile(new URL('./fixtures/gated-pointer-recorder.swift', import.meta.url), 'utf8');
    let source = macDriverSource().replace('let fixture: DriverObject?', 'var fixture: DriverObject?');
    for (const [from, to] of [
      ['let now = ProcessInfo.processInfo.systemUptime\n        guard !request.stopRequested, now - postedAt',
        'let now = observationClock\n        guard !request.stopRequested, now - postedAt'],
      ['let changeTime = ProcessInfo.processInfo.systemUptime', 'let changeTime = observationClock'],
      ['let uniqueNew = candidates.filter { !$0.shownAgain }.count == 1',
        'let uniqueNew = mutation == "gbf-ignore-count" || candidates.filter { !$0.shownAgain }.count == 1'],
      ['let untouched = before.epoch != nil && before.epoch == person.browserWindowEpoch()',
        'let untouched = mutation == "gbf-ignore-touch" || before.epoch != nil && before.epoch == person.browserWindowEpoch()'],
      ['before.windows[id] != nil))', '(mutation != "gbf-onscreen-only" && before.windows[id] != nil)))'],
    ]) {
      assert.ok(source.includes(from), from); source = source.replace(from, to);
    }
    const path = join(bank, 'main.swift'), binary = join(bank, 'fixture');
    await writeFile(path, clockedDriver(source).replace('\ndriverMain()\n', '\n' + recorder + '\n' + clockedPlacement(entry)));
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(bank, 'modules'), path, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(built.status, 0, built.stderr);
    async function run(method, count = 7687, delta = 10, mutant = 'none', leasePID = 321,
      { mode = 'toolbar', announce = false, replaceRoot = false, hostMs = 0 } = {}) {
      const stateDirectory = await mkdtemp(join(bank, 'state-'));
      const diagnostics = [];
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['click'], timeoutMs: 15000,
        prepare: async () => ({ status: 'ready', spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify({ mode, mutant, stateDirectory, count, delta, hostMs }) + '\n'); return child;
        } }) });
      client.onPrivateDiagnostic(row => diagnostics.push(row));
      try {
        const binding = { windowId: '42', processStart: '100.25' };
        const args = [{ renderer: true, lease: { pid: leasePID, processStart: '100.25', bundleId: 'org.test.fixture', token: 'fixture-token' } }];
        const numbered = method === 'getScreenshot' ? await client.request('getAXState', { ...binding, args }) : undefined;
        if (replaceRoot) await client.request('fixtureReplaceRoot');
        if (announce) await client.request('fixtureAddWindow', { ...binding, args: [typeof announce === 'string' ? announce : 'one'] });
        const read = await client.request(method, { ...binding, args, scale: 'pixel' });
        const lineage = numbered && await client.request('fixtureLineage', { args: [read.coordinateReadId] });
        const person = await client.request('personState', binding);
        let result, error;
        try { result = await client.request('click', { ...binding, personToken: person.token,
          coordinateReadId: read.coordinateReadId, readId: read.readId ?? numbered.readId, args: [[200, 100]] }, { beforeInput: async () => {} }); }
        catch (e) { error = { code: e.code, message: e.message, delivery: e.delivery }; }
        const nextRead = announce ? await client.request('getAXState', { ...binding, args }) : undefined;
        const inventory = announce === 'no-input' ? await client.request('getState') : undefined;
        return { read, nextRead, inventory, result, error, lineage, diagnostics, stats: await client.request('fixtureStats') };
      } finally { await client.close(); }
    }
    const oracle = out => {
      const failure = out.diagnostics.findLast(row => row.event === 'click-focus-fault');
      assert.equal(out.error, undefined, JSON.stringify({ error: out.error, failure, events: out.stats.events }));
      assert.equal(out.stats.posts, 2);
      if (out.lineage) assert.equal(out.lineage.sameRoot, true);
      assert.doesNotMatch(JSON.stringify(out.diagnostics), /PRIVATE_SENTINEL|AXValue|AXTitle|https?:|base64/);
    };
    for (const method of ['getAXStateAndScreenshot', 'getScreenshot']) {
      await t.test(method + ' recovers its own screenshot map', async () => {
        oracle(await run(method));
        for (const hostMs of [60, 150]) {
          const stalled = await run(method, 7687, 10, 'none', 321, { hostMs });
          oracle(stalled);
          assert.equal(stalled.stats.stallMs, hostMs);
        }
      });
      await t.test(method + ' rejects a mismatched renderer lease', async () => {
        await assert.rejects(run(method, 7687, 10, 'none', 322), { code: 'IDENTITY_CHANGED' });
      });
    }
    await t.test('GBF1 cases 13 to 15 report timing, multiplicity, person touch and prior offscreen IDs', async () => {
      for (const [mode, expected] of [
        ['one', [[true, false]]], ['two', [[false, false], [false, false]]],
        ['touch', [[false, false]]], ['shown', [[false, true]]], ['no-input', []], ['expired', []],
      ]) {
        const out = await run('getScreenshot', 7687, 10, 'none', 321, { announce: mode });
        const notices = out.read.newWindows ?? [];
        assert.deepEqual(notices.map(row => [row.attributed, row.shownAgain]), expected, mode);
        assert.ok(notices.every(row => row.afterMs === 300), mode);
        if (mode === 'no-input') assert.ok(out.inventory.windows.some(row => row.windowId === '43'));
        assert.equal(out.nextRead.newWindows, undefined);
      }
    });
    await t.test('GBF1 cases 13 to 15 detect weakened window attribution', async () => {
      for (const [mode, mutant] of [['two', 'gbf-ignore-count'], ['touch', 'gbf-ignore-touch'], ['shown', 'gbf-onscreen-only']]) {
        const out = await run('getScreenshot', 7687, 10, mutant, 321, { announce: mode });
        assert.throws(() => assert.ok(out.read.newWindows.every(row => row.attributed === false)), assert.AssertionError, mutant);
      }
    });
    const announcement = out => {
      assert.equal(out.read.newWindows?.length, 1);
      const [notice] = out.read.newWindows;
      assert.deepEqual({ ...notice, afterMs: 0 }, { windowId: '43', title: 'New fixture window', afterMs: 0,
        attributed: true, shownAgain: false });
      assert.ok(Number.isSafeInteger(notice.afterMs) && notice.afterMs >= 0);
      assert.equal(out.read.newWindowsSinceLastAction, true);
      assert.equal(out.nextRead.newWindows, undefined);
    };
    for (const method of ['getAXStateAndScreenshot', 'getScreenshot']) {
      await t.test(method + ' announces a pending new window exactly once', async () => {
        announcement(await run(method, 7687, 10, 'none', 321, { announce: true }));
      });
    }
  });
