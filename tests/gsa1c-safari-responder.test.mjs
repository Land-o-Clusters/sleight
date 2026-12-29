import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { actionErrorStep } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { formatMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// Real decoder, driver client, delivered reads, keyboard admission and post
// guards. Only OS reads and event sinks are inert. Each recorded edge stays in
// the tree; focus, latency and adversarial replies are explicitly injected.
test('GSA1C samples recorded Safari responders without ancestor capability reads', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gsa1c-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = macDriverSource(), swift = join(root, 'main.swift'), binary = join(root, 'driver');
  await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' +
    await readFile(new URL('./fixtures/gsa1c-safari-responder.swift', import.meta.url), 'utf8'));
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
    { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.equal(built.status, 0, built.stderr);
  const old = JSON.parse(await readFile(new URL('./fixtures/gsa1-safari-windows.json', import.meta.url), 'utf8'));
  const live = JSON.parse(await readFile(new URL('./fixtures/gsa1c-safari-windows.json', import.meta.url), 'utf8'));
  const cases = [...old, ...live].map(record => ({ record, control: { mode: 'slow-read' } }));
  for (const record of live) cases.push({ record, control: { web: true }, label: 'web ancestry' });
  cases.push({ record: live[0], control: { web: true, mode: 'secure-marker' } });
  for (const { record, control, label } of cases) await t.test(`${record.recording} ${label ?? JSON.stringify(control)}`, async () => {
    const fixture = recordedFixture(record.text), w = record.window;
    // Field geometry is not in the printed recording. Use the same explicit
    // window-bounds stand-in as GSA1B for the fake DriverCore read only.
    const adapt = node => { node.pid = w.pid; node.frame = w.bounds; for (const child of node.children ?? []) adapt(child); };
    adapt(fixture.trees['7']);
    if (fixture.menu) adapt(fixture.menu);
    fixture.apps = [{ id: 'com.apple.Safari', name: 'Safari', pid: w.pid, processStart: w.processStart }];
    fixture.windows = [w]; fixture.trees = { [w.windowId]: fixture.trees['7'] }; fixture.control = control;
    const file = join(root, 'fixture.json'); await writeFile(file, JSON.stringify(fixture));
    const client = createDriverClient({ driverPlatform: 'darwin', platform: 'darwin', requiredMethods: ['getAXState', 'pressKey'],
      prepare: async () => ({ status: 'ready', build: /^let driverBuild = "([a-f0-9]{64})"/m.exec(source)[1], spawn({ nonce }) {
        return spawn(binary, [file], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
      } }) });
    try {
      const binding = { windowId: w.windowId, processStart: w.processStart };
      const personToken = (await client.request('personState', binding)).token;
      const read = await client.request('getAXState', binding);
      if (label) assert.equal(read.truncated, false, JSON.stringify(read.receipt));
      if (control.mode === 'slow-read') assert.ok(read.keyboardTargetSamplesMs.every(ms => ms > 100 && ms < 500), JSON.stringify(read.keyboardTargetSamplesMs));
      if (control.mode === 'secure-marker') {
        await assert.rejects(client.request('fixtureSecureSnapshot', {}), { code: 'SECURE_FIELD' });
        assert.deepEqual((await client.request('fixtureState', {})).events, []);
        return;
      }
      const action = client.request('pressKey', { ...binding, personToken, readId: read.readId, args: ['Return'] });
      assert.equal((await action).delivery, 'sent-unverified');
      const observed = await client.request('fixtureState', {});
      assert.equal(observed.ancestorCapabilities, 0);
      assert.ok(observed.postBudgets.every(value => value > 0 && value <= 0.1), JSON.stringify(observed.postBudgets));
      assert.deepEqual(observed.events.map(e => [e.type, e.keyCode, e.pid]), [['keyDown', 36, w.pid], ['keyUp', 36, w.pid]]);
    } finally { await client.close(); }
  });
});

test('GSA1C trace stages reject arbitrary strings and stay out of model prose', () => {
  for (const code of ['KEY_FOCUS_UNAVAILABLE', 'AX_UNAVAILABLE', 'IDENTITY_CHANGED', 'SECURE_FIELD']) {
    const error = { code, step: 'responder-ancestry-pid' };
    assert.equal(actionErrorStep('pressKey', error), error.step);
    assert.equal(actionErrorStep('typeText', error), error.step);
    assert.equal(actionErrorStep('setValue', error), undefined);
    assert.equal(actionErrorStep('pressKey', { ...error, step: error.step + '\nprivate text' }), undefined);
    assert.doesNotMatch(formatMacDriverError(error), /responder-|private text/);
  }
});
