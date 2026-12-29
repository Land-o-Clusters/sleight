// The host's own account of its glove and Stop, asked for only with SLEIGHT_TRACE: the rows it writes, the rows the hand
// client puts in the trace, and nothing at all without the trace.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHandClient } from '../plugins/sleight/lib/hand/client.mjs';
import { prepareHandHost } from '../plugins/sleight/lib/direct-browser/host.mjs';
import { cachedSwiftc, swiftModuleCache } from '../bench/swift-cache.mjs';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { glideStopSource } from './fixtures/glide-stop-source.mjs';
import { macCommandSkip } from './requirements.mjs';

const row = (item, onScreen, action, stop) => ({ item, onScreen, action, stop });

async function session(t, env) {
  const child = new EventEmitter(), traced = [], options = [];
  let nonce;
  child.stdout = new PassThrough(); child.pid = 999999; child.kill = () => {};
  child.stdin = new Writable({ write(line, encoding, done) {
    for (const frame of String(line).trim().split('\n').map(text => JSON.parse(text))) {
      nonce = frame.nonce;
      if (frame.hand === 'glide-stop' && frame.phase === 'begin') setImmediate(() => child.stdout.write(
        JSON.stringify({ hand: 'glide-stop', nonce: frame.nonce, token: frame.token, phase: 'ready' }) + '\n'));
    }
    done();
  } });
  const client = createHandClient({ env, setting: () => ({ enabled: false }), permissions: null, usage: null,
    watch: () => undefined, built: () => true,
    prepare: async () => ({ status: 'ready', spawn: value => { options.push(value); return child; } }),
    trace: (direction, msg) => { if (direction === 'stop-report') traced.push(msg); } });
  t.after(() => client.close());
  await client.beginGlideStop({ pid: 42, windowId: '7' }, () => {});
  const say = value => child.stdout.write(JSON.stringify({ hand: 'stop-report', nonce, ...value }) + '\n');
  return { traced, options, say, nonce, wire: line => child.stdout.write(line + '\n') };
}

const rows = [row('hidden', false, false, 'none'), row('shown', true, false, 'none'),
  row('shown', true, true, 'square'), row('shown', false, true, 'corner')];

test('with tracing on the host is asked for its report, and each row reaches the trace with the host pid', async t => {
  const { traced, options, say } = await session(t, { SLEIGHT_TRACE: '/unused' });
  assert.equal(options[0].report, true);
  for (const value of rows) say(value);
  assert.deepEqual(traced, rows.map(value => ({ pid: 999999, ...value })));
});

test('a report from another session, or with anything more than the four answers, never reaches the trace', async t => {
  const { traced, say } = await session(t, { SLEIGHT_TRACE: '/unused' });
  say({ ...rows[2], nonce: 'b'.repeat(64) });
  say({ ...rows[2], title: 'Private window' });
  say({ ...rows[2], item: 'Private window' });
  say({ ...rows[2], stop: 'button' });
  say({ ...rows[2], onScreen: 'yes' });
  say({ item: 'shown', onScreen: true, stop: 'square' });
  assert.deepEqual(traced, []);
});

test('with tracing off the host is asked for nothing and nothing it says is traced', async t => {
  const { traced, options, say } = await session(t, {});
  assert.equal(Object.hasOwn(options[0], 'report'), false);
  say(rows[2]);
  assert.deepEqual(traced, []);
});

test('the launched hand host is told to report only when the caller asks', { skip: process.platform !== 'darwin' && 'macOS only' }, async t => {
  const root = registerTemp(t, trackTemp(realpathSync(mkdtempSync(join(tmpdir(), 'sleight-stop-flag-')))));
  const sourceRoot = join(root, 'sources');
  mkdirSync(sourceRoot, { mode: 0o700 });
  for (const name of ['peer-host.c', 'consent-host.swift', 'character-stage.swift']) writeFileSync(join(sourceRoot, name), 'source ' + name, { mode: 0o600 });
  // The fake host says what it was launched with.
  const compile = async ({ binary }) => writeFileSync(binary, '#!/bin/sh\nprintf "flag=%s" "$SLEIGHT_STOP_REPORT"\n', { mode: 0o700 });
  const ready = await prepareHandHost({ cacheRoot: join(root, 'cache'), sourceRoot, compile, tools: async () => true, scheduleUpgrade: () => {} });
  const launched = options => new Promise((resolve, reject) => {
    const child = ready.spawn(options);
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', () => resolve(out));
    child.stdin.end();
  });
  assert.equal(await launched(), 'flag=');
  assert.equal(await launched({ report: true }), 'flag=1');
});

test('host reports launch, monitor loss and end to the trace before another poll',
  { skip: macCommandSkip('xcrun'), timeout: 720000 }, async t => {
    const source = glideStopSource();
    const stage = readFileSync(new URL('../plugins/sleight/lib/direct-browser/native/character-stage.swift', import.meta.url), 'utf8');
    const launch = stage.match(/if let consent = consent, !channelValidationOnly \{[\s\S]*?\n        \}/)[0];
    const receive = stage.match(/self\.glideStop\.surface = self\.consent[\s\S]*?\n                        \}/)[0].slice(0, -1);
    const root = registerTemp(t, trackTemp(mkdtempSync(join(tmpdir(), 'sleight-stop-wire-'))));
    const path = join(root, 'main.swift'), binary = join(root, 'fixture');
    const fixture = readFileSync(new URL('./fixtures/stop-wire.swift', import.meta.url), 'utf8');
    writeFileSync(path, 'import AppKit\nimport Carbon.HIToolbox\nimport ObjectiveC\nimport Darwin\nimport os.log\n' +
      source.match(/\/\/ BEGIN PERSON INPUT\n([\s\S]*?)\/\/ END PERSON INPUT/)[1] +
      source.match(/\/\/ BEGIN GLIDE STOP\n([\s\S]*?)\/\/ END GLIDE STOP/)[1] +
      source.match(/func writeStopReport\([\s\S]*?\n\}/)[0] + '\n' +
      fixture.replace('// visibility', source.match(/var stopVisible: Bool \{ (?!get\b)[^\n]+/)[0])
        .replace('// launch', launch).replace('// receive', receive));
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', swiftModuleCache(), path, '-o', binary],
      { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
    assert.equal(built.status, 0, built.stderr);
    const { nonce, wire, traced } = await session(t, { SLEIGHT_TRACE: '/unused' });
    const run = spawnSync(binary, [nonce], { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL', env: { ...process.env, SLEIGHT_STOP_REPORT: '1' } });
    assert.equal(run.status, 0, run.stderr);
    const expected = [
      ['launch', row('shown', true, false, 'none')],
      ['begin', row('shown', true, true, 'square')],
      ['monitor lost', row('shown', true, true, 'corner')],
      ['end', row('shown', true, false, 'none')],
    ];
    const lines = run.stdout.trim().split('\n');
    for (const [step, value] of expected) {
      assert.notEqual(lines[0], step, step + ' must publish immediately');
      wire(lines.shift());
      assert.deepEqual(traced.at(-1), { pid: 999999, ...value }, step + ' must reach trace');
      assert.equal(lines.shift(), step);
    }
    assert.equal(lines.length, 0);
  });

test('the Stop control reports the glove and which Stop the person has, only when asked and only on a change',
  { skip: macCommandSkip('xcrun'), timeout: 720000 }, t => {
    const source = glideStopSource();
    const person = source.match(/\/\/ BEGIN PERSON INPUT\n([\s\S]*?)\/\/ END PERSON INPUT/)[1];
    const stop = source.match(/\/\/ BEGIN GLIDE STOP\n([\s\S]*?)\/\/ END GLIDE STOP/)[1];
    const root = registerTemp(t, trackTemp(mkdtempSync(join(tmpdir(), 'sleight-stop-report-'))));
    const path = join(root, 'main.swift'), binary = join(root, 'fixture');
    writeFileSync(path, 'import AppKit\nimport Carbon.HIToolbox\nimport ObjectiveC\nimport Darwin\nimport os.log\n' + person + stop +
      readFileSync(new URL('./fixtures/stop-report.swift', import.meta.url), 'utf8'));
    const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', swiftModuleCache(), path, '-o', binary],
      { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
    assert.equal(built.status, 0, built.stderr);
    const run = spawnSync(binary, [], { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL' });
    assert.equal(run.status, 0, run.stderr + run.stdout);
    assert.deepEqual(run.stdout.trim().split('\n').map(line => JSON.parse(line)), [
      row('hidden', false, false, 'none'), // idle, no glove
      row('shown', false, false, 'none'), // shown, not confirmed on screen
      row('shown', true, false, 'none'), // confirmed
      row('shown', true, true, 'square'),
      row('shown', true, true, 'corner'), // the square left the screen, at the control's next check
      row('shown', false, true, 'corner'), // the report's own timer saw the glove go
      row('shown', false, false, 'none'),
      row('hidden', false, false, 'none'),
    ]);
  });
