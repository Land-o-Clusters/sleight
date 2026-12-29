import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GSA1 delivers Return only to the recorded Safari process', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gsa1-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = macDriverSource();
  const path = join(root, 'main.swift'), binary = join(root, 'driver');
  stageSwiftFixture(import.meta.url, path, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' +
    await readFile(new URL('./fixtures/gsa1-background-window.swift', import.meta.url), 'utf8'));
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.equal(built.status, 0, built.stderr);
  const recordings = JSON.parse(await readFile(new URL('./fixtures/gsa1-safari-windows.json', import.meta.url), 'utf8'));
  const cases = recordings.map(record => ({ record, control: {} }));
  cases.push({record: recordings[0], control: {mode: 'identity'}, code: 'IDENTITY_CHANGED'});
  cases.push({ record: recordings[0], control: { mode: 'secure' } });
  for (const { record, control, code } of cases) await t.test(record.recording + ' ' + (control.mode ?? 'Return'), async () => {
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
      const read = await client.request('getAXState', binding);
      assert.match(read.text, /Value: https:\/\/example\.test\/travel[^\n]*WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD/);
      const personToken = (await client.request('personState', binding)).token;
      if (control.mode === 'secure') {
        await assert.rejects(client.request('fixtureSecureSnapshot', {}), { code: 'SECURE_FIELD' });
        assert.deepEqual((await client.request('fixtureState', {})).events, []);
        return;
      }
      if (code) await client.request('fixtureRelaunch', {});
      const action = client.request('pressKey', { ...binding, personToken, readId: read.readId, args: ['Return'] });
      if (code) await assert.rejects(action, { code });
      else assert.equal((await action).delivery, 'sent-unverified');
      const observed = await client.request('fixtureState', {});
      assert.equal(observed.activations, 0);
      if (code) {
        assert.deepEqual(observed.events, []);
        return;
      }
      assert.equal(observed.front, 1);
      assert.deepEqual(observed.events.map(e => [e.type, e.keyCode, e.pid]), [['keyDown', 36, w.pid], ['keyUp', 36, w.pid]]);
    } finally { await client.close(); }
  });
});

test('GSA1 window refusal explains why no key was delivered', () => {
  const message = formatMacDriverError({ code: 'KEY_FOCUS_UNAVAILABLE', message: 'KEY_FOCUS_UNAVAILABLE step=target-window', delivery: 'not-sent' });
  assert.match(message, /bound window.*(?:made|confirmed).*focused/i);
  assert.match(message, /delivery=not-sent/);
});
