import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { spawn } from './helpers/native-launch.mjs';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { actionErrorStep } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const [post, read, click] = (await readFile(new URL('./fixtures/gid2-firefox-handoff-trace.jsonl', import.meta.url), 'utf8'))
  .trim().split('\n').map(JSON.parse);
const recordedWindow = click.msg.result._meta['codex/toolSurface'].window;
const recordedFailure = row => row.msg.result.content.map(item => item.text ?? '').join('\n');
const binding = { windowId: recordedWindow.windowId, processStart: recordedWindow.processStart };
const bounds = ['x', 'y', 'width', 'height'].map(key => recordedWindow.bounds[key]);

test('GID2 reports the candidate step in numbered-click timing using structured native evidence', () => {
  assert.match(recordedFailure(read), /step=candidates/);
  assert.match(recordedFailure(click), /IDENTITY_UNVERIFIED/);
  assert.doesNotMatch(recordedFailure(click), /step=candidates/);
  const error = { code: 'IDENTITY_UNVERIFIED', windowBinding: {
    windowId: Number(binding.windowId), bounds, onScreen: true, axMatch: 'none', step: 'candidates',
  } };
  assert.equal(actionErrorStep('click', error), 'candidates');
  assert.equal(actionErrorStep('click', { ...error, windowBinding: undefined, step: 'candidates' }), undefined);
  assert.equal(actionErrorStep('click', { ...error, windowBinding: { ...error.windowBinding, step: 'PRIVATE' } }), undefined);
});

test('GID2 emits numeric candidate rows through the compiled inert helper and real client', { skip: process.platform !== 'darwin', timeout: 340000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gid2-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const recordDir = join(root, 'ax');
  await mkdir(recordDir, { mode: 0o700 });
  let source = macDriverSource().replace("let fixture: DriverObject?", "var fixture: DriverObject?");
  const entry = await readFile(new URL('./fixtures/gid2-window-census.swift', import.meta.url), 'utf8');
  source = source.replace('\ndriverMain()\n', '\n' + entry);
  if (process.env.GID2_MUTANT === 'drop-sample') {
    const anchor = 'defer { DriverRecord.shared.recordWindowCensus(census) }';
    assert.equal(source.split(anchor).length, 2);
    source = source.replace(anchor, 'defer {}');
  }
  if (process.env.GID2_MUTANT === 'drop-click-binding') {
    const anchor = 'inheritedWindowBinding = origin.disposition["windowBinding"] as? DriverObject ?? origin.inheritedWindowBinding';
    assert.equal(source.split(anchor).length, 2);
    source = source.replace(anchor, 'inheritedWindowBinding = nil');
  }
  const path = join(root, 'main.swift'), binary = join(root, 'fixture');
  await writeFile(path, source);
  await promisify(execFile)('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path',
    join(root, 'modules'), path, '-o', binary], { timeout: 300000, maxBuffer: 65536 });

  async function run(recording, desktop = false) {
    const diagnostics = [];
    const driver = createMacDriverClient({ platform: 'darwin', requiredMethods: ['click'], timeoutMs: 15000,
      prepare: async () => ({ status: 'ready', build: macDriverBuildInfo(source).build, spawn({ nonce }) {
        const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce,
          SLEIGHT_GLIDE_RECORD_AX: recording ? recordDir : '' }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify({ window: desktop ? { ...recordedWindow, onScreen: false } : recordedWindow, desktop }) + '\n');
        return child;
      } }) });
    driver.onPrivateDiagnostic(row => diagnostics.push(row));
    try {
      const initial = await driver.request('getAXState', binding);
      if (desktop) return { diagnostics, match: initial.window.identityCorroboration };
      let failure;
      try {
        await driver.request('click', { ...binding, readId: initial.readId, args: [52] });
      } catch (error) {
        const { code, message, delivery, retry, unhealthy, personTookOver, windowBinding } = error;
        failure = { code, message, delivery, retry, unhealthy, personTookOver, windowBinding };
      }
      const after = await driver.request('getAXState', binding);
      return { failure, diagnostics, reads: [initial.readId, after.readId],
        corroboration: [initial.window.identityCorroboration, after.window.identityCorroboration] };
    } finally { await driver.close(); }
  }

  const on = await run(true), off = await run(false);
  const event = 'ax-window-census';
  const { diagnostics, ...outcome } = on;
  const { diagnostics: offDiagnostics, ...offOutcome } = off;
  await t.test('recording on and off preserve read and refusal outcomes', () => {
    assert.deepEqual(outcome, offOutcome);
    assert.deepEqual(outcome.corroboration, ['pid-bounds-ax-title', 'pid-bounds-ax-title']);
  });
  // D157 strip (strip1a): the click on the retained read no longer re-identifies the window, so it is sent.
  assert.equal(outcome.failure, undefined, JSON.stringify(outcome.failure));
  const samples = diagnostics.filter(row => row.event === event);
  assert.equal(offDiagnostics.some(row => row.event === event), false);
  assert.ok(samples.some(row => row.exact === 0 && row.fallback === 1), 'positive census');
  assert.equal(post.msg.event, 'browser-input-window');
  assert.doesNotMatch(JSON.stringify(samples), /PRIVATE|Tidewell|file:|https?:/);
  const records = (await readdir(recordDir)).filter(file => file.startsWith('window-census-ax-'));
  assert.equal(records.length, 1);
  assert.deepEqual((await readFile(join(recordDir, records[0]), 'utf8')).trim().split('\n').map(JSON.parse), samples);
  await t.test('D194: trace identifies an unlisted focused root, with no app text', async () => {
    const away = await run(true, true);
    assert.equal(away.match, 'pid-bounds-ax-title');
    const row = away.diagnostics.find(r => r.event === event && r.onScreen === 0);
    assert.deepEqual(row?.desktop, [0, 2, 4, 1], JSON.stringify(away));
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE|Tidewell|file:|https?:/);
  });
});
