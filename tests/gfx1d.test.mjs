import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverReplaySource, recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GFX1D multiline AXValue preserves exact text and identifies unavailable provider stages',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gfx1d-')));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const source = recordSemanticValueWrite(macDriverReplaySource()), build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
    let harness = await readFile(new URL('./fixtures/glr1s-value.swift', import.meta.url), 'utf8');
    harness = harness.replace('if let name = control["errorAttribute"] as? String, names.contains(name)',
      'if let name = control["errorAttribute"] as? String, names.contains(name), control["onlyAfterWrite"] as? Bool != true || writes > 0');
    harness = harness.replace('"path": lastPath]', '"path": lastPath, "value": records["7/0/0"]?[kAXValueAttribute] ?? NSNull()]');
    const swift = join(bank, 'fixture.swift'), binary = join(bank, 'fixture');
    stageSwiftFixture(import.meta.url, swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
    const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);
    t.diagnostic(`inertBinaryBytes=${(await stat(binary)).size}`);
    // gfx1c-live/native-haiku-textedit-insert-line-G-r1/transcript.jsonl:43,
    // the complete recorded tree before the first failing setValue at :52.
    // Roles, labels, IDs, flags and parent edges are recorded. Inventory/frame
    // metadata comes from recordedFixture. No AXWindowNumber is supplied.
    const fixture = recordedFixture(await readFile(new URL('./fixtures/gfx1d-textedit-insert-line.txt', import.meta.url), 'utf8'));
    Object.assign(fixture.windows[0], { bundleId: 'com.apple.TextEdit', secureInput: false });
    const binding = { windowId: '7', processStart: '1.2' }, failures = [];
    async function attempt(text, control = {}) {
      const client = createMacDriverClient({ platform: 'darwin',
        requiredMethods: ['getAXState', 'setValue', 'fixtureControl', 'fixtureStats'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(fixture) + '\n'); return child;
        } }) });
      try {
        const read = await client.request('getAXState', binding);
        assert.match(read.text, /2 text entry area .*ID: First Text View/);
        await client.request('fixtureControl', { args: [{ path: '7/0/0', ...control }] });
        const personToken = (await client.request('personState', binding)).token;
        let result, error;
        try { result = await client.request('setValue', { ...binding, readId: read.readId, personToken, args: [2, text] }); }
        catch (fault) { error = fault; }
        return { result, error, stats: await client.request('fixtureStats') };
      } finally { await client.close(); }
    }
    // First value is the exact request in transcript :52 and :60. Other values
    // and all fault/rewrite controls are explicit adversarial provider variants.
    const requested = 'first line \nsecond 2d6a9643\n';
    for (const text of [requested, 'first\r\nsecond\r\n', 'first\rsecond\r', 'first\n\n', '😀\ne\u0301\n', 'one line']) {
      const { result, error, stats } = await attempt(text);
      assert.equal(error, undefined, error?.message);
      // strip1a: setValue sends without the readback (sent-unverified); the written value is still exact.
      assert.equal(result.delivery, 'sent-unverified');
      assert.equal(stats.writes, 1); assert.equal(stats.focusReads, 0);
      assert.equal(stats.value, text, 'read-back must preserve every UTF-16 code unit');
    }
    t.diagnostic('exact-value cases=6 passed');
    // Cross both recorded requests with explicit old-document variants. The
    // recorded tree prints values on one line, so these raw provider values
    // are adversarial inputs, not claims about unrecorded AX replies.
    for (const oldValue of ['old document', 'old document\n', 'old\r\ndocument\r\n', '😀\ne\u0301\n']) {
      for (const text of ['replacement 83b8b38e\n', requested]) {
        const { result, error, stats } = await attempt(text, { immediate: { AXValue: oldValue } });
        assert.equal(error, undefined, error?.message);
        assert.equal(result.delivery, 'sent-unverified');
        assert.equal(stats.writes, 1); assert.equal(stats.value, text);
      }
    }
    t.diagnostic('old-document/request newline cases=8 passed');
    // D157 strip (strip1a): setValue returns sent-unverified with no readback, so a rewritten value is not re-read.
    // strip1a: setValue no longer reads the field's current value before writing, so a plain field showing bullets is
    // written like any other; a secure role or subrole still refuses before the write (protection 5). strip2 F5: a
    // password name alone is ordinary.
    for (const immediate of [{ AXSubrole: 'AXSecureTextField' }]) {
      const { error, stats } = await attempt(requested, { immediate });
      assert.equal(error?.code, 'SECURE_FIELD'); assert.equal(error.delivery, 'not-sent'); assert.equal(stats.writes, 0);
    }
    for (const [control, step, writes] of [
      // strip1a: the field read before the write is labelled by the outer setValue step; the old-value read and every
      // read after the write (count, target, readback) are gone.
      [{ errorAttribute: 'AXPlaceholderValue' }, 'set-value-field', 0],
    ]) {
      const { error, stats } = await attempt(requested, control);
      try {
        const expected = writes ? 'ACTION_UNCONFIRMED' : step === 'set-value-old-value' ? 'VALUE_UNREADABLE' : 'AX_UNAVAILABLE';
        assert.equal(error?.code, expected); assert.equal(error.step, step);
        if (writes) assert.equal(error.valueReadback, 'unreadable');
        assert.equal(stats.writes, writes); assert.equal(error.delivery, writes ? 'unknown' : 'not-sent');
        assert.equal(error.retry, writes ? 'read-first' : 'safe');
        assert.doesNotMatch(error.message, /first line|2d6a9643|Password/);
      } catch (fault) { failures.push({ step, actual: error?.step, message: fault.message }); }
    }
    assert.deepEqual(failures, []);
  });
