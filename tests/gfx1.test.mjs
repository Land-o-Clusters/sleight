import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverReplaySource, recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const rules = JSON.parse(await readFile(new URL('../plugins/sleight/lib/app-policy/rules.json', import.meta.url)));
const facts = { bundleId: 'com.apple.TextEdit', executableName: 'TextEdit', windowTitle: 'Document',
  processAncestry: [{ kind: 'non-app' }], secureInput: false, focusedTextInput: true };
test('GFX1 every rules method distinguishes secure, absent, failed and malformed focus', () => {
  const failures = [];
  for (const operation of [...rules.readMethods, ...rules.keyInputMethods, ...rules.semanticWriteMethods, ...rules.pointerMethods]) {
    for (const focusedSecureField of [true, false, undefined, 'unavailable', null, 1, 'false', {}, []]) {
      const read = rules.readMethods.includes(operation);
      const pointer = rules.pointerMethods.includes(operation);
      const expected = read || pointer || [false, undefined, 'unavailable'].includes(focusedSecureField);
      const result = evaluateAppPolicy({ ...facts, operation, focusedSecureField });
      if (result.allow !== expected) failures.push({ operation, focus: String(focusedSecureField), expected, actual: result.code });
      if (!expected) assert.equal(result.code, focusedSecureField === true ? 'SECURE_FIELD' : 'KEY_FOCUS_UNAVAILABLE');
    }
  }
  assert.deepEqual(failures, []);
});

test('GFX1 absent and failed text responder samples permit text entry', () => {
  for (const operation of ['typeText', 'paste']) {
    for (const focusedSecureField of [undefined, 'unavailable']) {
      const result = evaluateAppPolicy({ ...facts, operation, focusedSecureField });
      assert.equal(result.allow, true);
      assert.equal(result.code, null);
      assert.equal(result.sentence, null);
    }
  }
});

test('GFX1 recorded background TextEdit text area accepts an absent AX subrole through the real client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gfx1-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const source = recordSemanticValueWrite(macDriverReplaySource()), build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    const harness = await readFile(new URL('./fixtures/glr1s-value.swift', import.meta.url), 'utf8');
    const swift = join(bank, 'value.swift'), binary = join(bank, 'value');
    stageSwiftFixture(import.meta.url, swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);
    // rel200-e5-gint13b/native-haiku-textedit-replace-save-G-r1/transcript.jsonl:8.
    // All tree roles, labels, IDs, flags and edges come from that read. It has
    // no subrole on the text area or scroll area, and no AXWindowNumber.
    // Null is an AX batch absence-encoding variant, not a recorded raw reply.
    const tree = await readFile(new URL('./fixtures/gfx1-textedit-replace-save.txt', import.meta.url), 'utf8');
    const fixture = recordedFixture(tree);
    Object.assign(fixture.windows[0], { bundleId: 'com.apple.TextEdit', secureInput: false });
    const binding = { windowId: '7', processStart: '1.2' }, fieldPath = '7/0/0';
    async function attempt(control = {}) {
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'setValue', 'fixtureControl', 'fixtureStats'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
        } }) });
      try {
        const read = await client.request('getAXState', binding);
        assert.match(read.text, /2 text entry area .*ID: First Text View/);
        await client.request('fixtureControl', { args: [{ path: fieldPath, immediate: { AXSubrole: null }, ...control }] });
        const personToken = (await client.request('personState', binding)).token;
        let result, error;
        try { result = await client.request('setValue', { ...binding, readId: read.readId, personToken, args: [2, 'alpha delta gamma '] }); }
        catch (fault) { error = fault; }
        return { result, error, stats: await client.request('fixtureStats') };
      } finally { await client.close(); }
    }
    for (const path of [fieldPath, '7/0']) {
      const { result, error, stats } = await attempt({ path });
      assert.equal(error, undefined, error?.message);
      // strip1a: setValue sends without the readback, so the receipt is sent-unverified.
      assert.equal(result.delivery, 'sent-unverified');
      assert.equal(stats.writes, 1); assert.equal(stats.focusReads, 0);
      assert.equal(stats.path, fieldPath);
    }
    // Hostile variants are injected replies, not live recordings.
    for (const [control, expected] of [
      [{ immediate: { AXSubrole: { malformed: true } } }, 'AX_UNAVAILABLE'],
      [{ immediate: { AXSubrole: 'AXSecureTextField' }, noValueRead: true }, 'SECURE_FIELD'],
      [{ path: '7/0', immediate: { AXSubrole: 'AXSecureTextField' }, noValueRead: true }, 'SECURE_FIELD'],
      // D157 strip (strip1a): setValue walks the field's ancestry for secure markers but no longer compares its role or
      // parent with the read, so a changed role or parent is not refused as STALE_ELEMENT.
      [{ errorAttribute: 'AXPlaceholderValue' }, 'AX_UNAVAILABLE'],
      [{ unsettable: true }, 'VALUE_NOT_SETTABLE'],
    ]) {
      const { error, stats } = await attempt(control);
      assert.equal(error?.code, expected, JSON.stringify(control)); assert.equal(stats.writes, 0);
      if (control.noValueRead) assert.equal(stats.valueReads, 0);
    }
    // strip2 F5: a plain field titled Password is ordinary input, so setValue writes once.
    { const { error, stats } = await attempt({ immediate: { AXTitle: 'Password' } });
      assert.equal(error, undefined, error?.message); assert.equal(stats.writes, 1); }
  });
