import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test from 'node:test';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { macDriverSourceContract, validateMacDriverFixtureInvocation } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { DRIVER_API_VERSION } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { REFUSAL_SITE } from '../plugins/sleight/lib/mac-driver/refusal-site-ids.mjs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';

const binding = { windowId: '7', processStart: '1.2', readId: 1, args: ['about:blank'] };
const write = { ...binding, openStep: { verb: 2, stage: 'write', token: 'c0000000-0000-4000-8000-000000000042' } };

function extract(source, pattern) {
  const matches = [...source.matchAll(pattern)];
  assert.equal(matches.length, 1, String(pattern));
  return matches[0][1] ?? matches[0][0];
}

// Like ggate-review4, compile just the production declarations needed for an
// envelope. Include the registrar's actual keyboard adapter and the pinned gate.
async function nativeReplies(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'sleight-bg-firefox-'));
  t.after(() => removeTemp(dir));
  const native = name => readFile(new URL(`../plugins/sleight/lib/mac-driver/native/Driver${name}.swift`, import.meta.url), 'utf8');
  const [gate, values, sites, keyboard, registrar, protocol, fixture] = await Promise.all([
    native('Gate'), native('Values'), native('RefusalSites'), native('Keyboard'), native('InputRegistrar'), native('Protocol'),
    readFile(new URL('./fixtures/bg-firefox-protocol.swift', import.meta.url), 'utf8'),
  ]);
  const source = [
    '#sourceLocation(file: "DriverGate.swift", line: 1)', gate, '#sourceLocation()',
    macDriverSourceContract(), values, sites,
    extract(keyboard, /^struct DriverKeyboardFault: Error \{[\s\S]*?^\}/gm),
    extract(registrar, /^private func driverInputFault\([\s\S]*?^\}/gm),
    'let adaptKeyboardFault: (DriverKeyboardFault) -> DriverFault = ' +
      extract(registrar, /keys\.register\(in: self, fault: (\{.*\})\)/g),
    extract(protocol, /^let driverProtocol = .*$/gm),
    'struct DriverRuntime { let nonce = "fixture"',
    extract(protocol, /^    func replyEnvelope\([\s\S]*?^    \}/gm),
    '}', fixture,
  ].join('\n');
  const input = join(dir, 'main.swift'), binary = join(dir, 'protocol');
  await writeFile(input, source, { flag: 'wx', mode: 0o600 });
  const built = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc',
    '-D', 'SLEIGHT_DRIVER_FIXTURES', '-D', 'SLEIGHT_DRIVER_GATE_MINIMAL',
    '-module-cache-path', join(dir, 'modules'), input, '-o', binary],
    { encoding: 'utf8', timeout: 150000 }, { validateInvocation: validateMacDriverFixtureInvocation });
  assert.ifError(built.error);
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(binary, [], { input: JSON.stringify(write), encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
  return JSON.parse(run.stdout);
}

// Replay the same tagged wire error twice so client filtering is independent
// of the Swift-side check for an ordinary typeText request.
function replayClient(t, envelope) {
  const build = 'b'.repeat(64);
  const client = createMacDriverClient({ requiredMethods: ['typeText'], prepare: async () => ({
    status: 'ready', build, spawn() {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
      child.stdin = new Writable({ write(bytes, _, done) {
        const { method, nonce, id, protocol } = JSON.parse(bytes);
        const reply = method === 'ping' ? { protocol, platform: 'darwin', ok: true,
          result: { protocol, apiVersion: DRIVER_API_VERSION, build, methods: ['typeText'] } } : envelope;
        done();
        queueMicrotask(() => child.stdout.write(JSON.stringify({ ...reply, nonce, id }) + '\n'));
      } });
      return child;
    },
  }) });
  t.after(() => client.close());
  return client;
}

test('Firefox open write carries the inherited gate line through the Swift refusal and private client',
  { skip: process.platform !== 'darwin', timeout: 180000 }, async t => {
    const replies = await nativeReplies(t);
    for (const [name, { ok, error }] of Object.entries(replies)) {
      assert.equal(ok, false, name);
      assert.equal(error.code, name === 'otherCode' ? 'AX_UNAVAILABLE' : 'TARGET_CHANGED', name);
      assert.equal(error.charactersDelivered, 1, name);
      assert.equal(error.delivery, 'sent-unverified', name);
      assert.equal(error.retry, 'read-first', name);
      assert.ok(!Object.hasOwn(error, 'fixtureOnly') && !Object.hasOwn(error, 'inheritedGateLine'), name);
    }
    for (const [name, line] of Object.entries({ write: 3925, lower: 1, upper: 100000, existing: 4210 })) {
      assert.equal(replies[name].error.refusalSite, REFUSAL_SITE.gateTargetChanged, name);
      assert.equal(replies[name].error.gateLine, line, name);
    }
    for (const name of ['absent', 'string', 'boolean', 'fraction', 'zero', 'negative', 'high', 'otherCode', 'otherSite']) {
      const { error } = replies[name];
      assert.equal(error.refusalSite, name === 'otherSite' ? REFUSAL_SITE.keyboardTargetChanged : REFUSAL_SITE.gateTargetChanged, name);
      assert.ok(!Object.hasOwn(error, 'gateLine'), name);
    }
    for (const name of ['ordinary', 'otherMethod']) {
      const { error } = replies[name];
      assert.ok(!('gateLine' in error) && !('refusalSite' in error), name);
    }
    const client = replayClient(t, replies.write);
    const options = { checkActive() {} };
    await assert.rejects(client.request('typeText', write, options), { code: 'TARGET_CHANGED',
      refusalSite: REFUSAL_SITE.gateTargetChanged, gateLine: 3925, charactersDelivered: 1, retry: 'read-first' });
    await assert.rejects(client.request('typeText', binding, options), error =>
      error.code === 'TARGET_CHANGED' && !('gateLine' in error) && !('refusalSite' in error));
  });
