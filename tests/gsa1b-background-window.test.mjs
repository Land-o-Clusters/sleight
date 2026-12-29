import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// Safari windows are recorded. Focus replies and event delivery are simulated.
test('GSA1B posts to the recorded Safari process with no other-window responder proof', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gsa1b-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = macDriverSource();
  const path = join(root, 'main.swift'), binary = join(root, 'driver');
  await writeFile(path, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' +
    await readFile(new URL('./fixtures/gsa1b-background-window.swift', import.meta.url), 'utf8'));
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.equal(built.status, 0, built.stderr);
  const recordings = JSON.parse(await readFile(new URL('./fixtures/gsa1b-safari-windows.json', import.meta.url), 'utf8'));
  const cases = recordings.flatMap(record => ['absent-focus', 'absent-focus-type'].map(mode => ({ record, control: { mode } })));
  for (const { record, control } of cases) await t.test(record.recording + ' ' + (control.mode ?? 'AXMain'), async () => {
    const data = recordedFixture(record.text);
    const w = record.window;
    const adapt = node => {
      node.pid = w.pid;
      // Start after address entry so this replay exercises window selection.
      if (node.AXIdentifier === 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD') node.AXValue = 'https://example.test/travel';
      node.frame = w.bounds;
      for (const child of node.children ?? []) adapt(child);
    };
    adapt(data.trees['7']);
    data.trees['7'].frame = w.bounds;
    data.apps = [{ id: 'com.apple.Safari', name: 'Safari', pid: w.pid, processStart: w.processStart }];
    data.windows = [w];
    data.trees = { [w.windowId]: data.trees['7'] };
    data.control = control;
    const file = join(root, 'fixture.json');
    await writeFile(file, JSON.stringify(data));
    const client = createDriverClient({ driverPlatform: 'darwin', platform: 'darwin', requiredMethods: ['ping', 'getAXState', 'personState', 'pressKey'],
      prepare: async () => ({ status: 'ready', build: /^let driverBuild = "([a-f0-9]{64})"/m.exec(source)[1], spawn({ nonce }) {
        return spawn(binary, [file], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
      } }) });
    try {
      const binding = { windowId: w.windowId, processStart: w.processStart };
      const personToken = (await client.request('personState', binding)).token;
      const read = await client.request('getAXState', binding);
      assert.match(read.text, /Value: https:\/\/example\.test\/travel[^\n]*WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD/);
      const typing = control.mode === 'absent-focus-type';
      const action = client.request(typing ? 'typeText' : 'pressKey', { ...binding, personToken, readId: read.readId,
        args: typing ? ['x'] : ['Return'] });
      assert.equal((await action).delivery, 'sent-unverified');
      const observed = await client.request('fixtureState', {});
      assert.equal(observed.activations, 0);
      assert.equal(observed.front, 1);
      assert.deepEqual(observed.events.map(e => [e.type, e.keyCode, e.pid]), [['keyDown', typing ? 0 : 36, w.pid], ['keyUp', typing ? 0 : 36, w.pid]]);
      if (typing) assert.ok(observed.events.every(e => e.unicode === 'x'));
    } finally { await client.close(); }
  });
});


// Fixed internal diagnostics must reach traces without entering model prose.
test('GSA1B ledger retains only keyboard window diagnostics', async () => {
  const { createActionLedger } = await import('../plugins/sleight/lib/repl/action-ledger.mjs');
  for (const [method, code, step, want] of [
    ['pressKey', 'KEY_FOCUS_UNAVAILABLE', 'window-read-number', 'window-read-number'],
    ['typeText', 'KEY_FOCUS_UNAVAILABLE', 'window-select-prepare', 'window-select-prepare'],
    ['pressKey', 'KEY_FOCUS_UNAVAILABLE', 'window-read-number\nprivate text', undefined],
    ['setValue', 'KEY_FOCUS_UNAVAILABLE', 'window-read-number', undefined],
    ['pressKey', 'AX_UNAVAILABLE', 'window-read-number', undefined],
  ]) {
    const ledger = createActionLedger(), row = ledger.arrive({ method, params: { args: ['Return'] } });
    const fault = { code, step, delivery: 'not-sent' };
    ledger.settle(row, method, { error: { code, delivery: 'not-sent' } }, undefined, fault);
    assert.equal(row.step, want);
    assert.doesNotMatch(ledger.format(true), /window-read-|window-select-|private text/);
    const message = formatMacDriverError(fault);
    if (code === 'KEY_FOCUS_UNAVAILABLE') assert.match(message, /The target app did not enter or leave the required keyboard focus state/);
    assert.doesNotMatch(message, /window-read-|window-select-|private text/);
  }
});
