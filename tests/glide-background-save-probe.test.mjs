import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { saveProbeDriverSource } from '../bench/glide-background-save-live.mjs';
import { saveProbeOptions, saveProbePlan, scoreSaveTrial, runSaveProbe } from '../bench/glide-background-save-probe.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const options = saveProbeOptions(['--owner-away-file', join(tmpdir(), 'owner-away-test'), '--out', join(tmpdir(), 'gks2-test.json')]);
const passing = () => ({ saved: true, saveMs: 100, delivery: 'sent-unverified', focusChanged: false, menuFallbackCount: 0,
  witness: { samples: 10, changes: 0, maxGapMs: 21 } });
test('probe requires explicit absolute owner marker and output,', () => {
  for (const args of [[], ['--owner-away-file', 'relative'], ['--belief', 'maybe'], ['--capture']]) assert.throws(() => saveProbeOptions(args));
  assert.equal(saveProbePlan(options).trials, 10); assert.equal(saveProbePlan(options).screenCapture, false);
});
test('dry-run does not load a backend or touch markers and locks', async () => {
  const plan = await runSaveProbe({ ...options, dryRun: true }, new Proxy({}, { get() { throw Error('LIVE_BACKEND_TOUCHED'); } }));
  assert.equal(plan.frontmostSampleMs, 20); assert.equal(plan.saveDeadlineMs, 2000);
  const child = spawnSync(process.execPath, ['bench/glide-background-save-probe.mjs', '--dry-run', '--owner-away-file', '/nonexistent/marker', '--out', '/nonexistent/output'],
    { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(child.status, 0, child.stderr); assert.equal(JSON.parse(child.stdout).dryRun, true);
});
test('ten observed saves and cleanup are required; an ignored save is recorded and the comparison continues', async () => {
  for (const misses of [0, 1, 10]) {
    let n = 0, closed = 0, published;
    const report = await runSaveProbe(options, { start: async () => {}, check: async () => {},
      trial: async () => ({ ...passing(), saved: ++n > misses }), close: async () => { closed++; return true; }, publish: async value => { published = value; } });
    assert.equal(report.trials.length, 10); assert.equal(report.passes, 10 - misses); assert.equal(report.passed, misses === 0);
    assert.equal(closed, 1); assert.equal(published, report);
  }
});
test('focus changes and safety refusals stop later trials and always attempt cleanup', async () => {
  for (const patch of [{ focusChanged: true }, { witness: { samples: 2, changes: 1, maxGapMs: 20 } }, { stop: 'PERSON_TOOK_OVER' }]) {
    let calls = 0, closed = 0;
    const report = await runSaveProbe(options, { start: async () => {}, check: async () => {}, trial: async () => { calls++; return { ...passing(), ...patch }; },
      close: async () => { closed++; return false; }, publish: async () => {} });
    assert.equal(calls, 1); assert.equal(closed, 1); assert.equal(report.passed, false); assert.ok(report.stop);
  }
});
test('disk deadline, frontmost observations, delivery and menu fallback all bind the oracle', () => {
  assert.equal(scoreSaveTrial(passing()), true);
  for (const patch of [{ saved: false }, { saveMs: 2001 }, { saveMs: NaN }, { delivery: 'unknown' }, { menuFallbackCount: 1 },
    { witness: { samples: 1, changes: 0, maxGapMs: 20 } }, { witness: { samples: 10, changes: 0, maxGapMs: 101 } }]) assert.equal(scoreSaveTrial({ ...passing(), ...patch }), false);
});
test('native witness compiles and dumps without opening a window or sampling the desktop', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'sleight-gks2-witness-test-')); t.after(() => rm(root, { recursive: true, force: true }));
  const binary = join(root, 'witness');
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-module-cache-path', join(root, 'modules'), 'bench/glide-background-save-witness.swift', '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(binary, ['--dump'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(run.status, 0, run.stderr); assert.deepEqual(JSON.parse(run.stdout), { screenCapture: false, sampleMs: 20, fixtureOnly: true });
  t.diagnostic('witnessBytes=' + (await stat(binary)).size);
  const source = await readFile('bench/glide-background-save-live.mjs', 'utf8');
  assert.doesNotMatch(source, /getAXStateAndScreenshot|getScreenshot|bench\/run\.mjs/);
});


test('tree-only probe driver compiles and rejects invalid stdin setup without host input', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gks2-entry-test-'))); t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'main.swift'), binary = join(root, 'driver');
  const source = saveProbeDriverSource();
  await writeFile(file, source);
  const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), file, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 128000 });
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = spawnSync(binary, ['--invalid'], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assert.equal(run.status, 64, run.stderr); t.diagnostic('probeDriverBytes=' + (await stat(binary)).size);
});
