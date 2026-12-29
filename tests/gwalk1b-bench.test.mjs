import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { parseArgs, plan, sourceAt, summarize } from '../bench/gwalk1b-walk.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { main as probeMain, walkSample } from '../bench/release-ab/v200/driver-probe.mjs';

test('gwalk1b bench: arguments, plan and the base source', t => {
  assert.deepEqual(parseArgs([]), { base: 'private/codex/gint43d', reads: 30, latencyUs: 53, dryRun: false });
  assert.equal(parseArgs(['--reads', '10', '--latency-us', '0', '--dry-run']).reads, 10);
  assert.throws(() => parseArgs(['--reads', '2']), /4 to 400/);
  assert.throws(() => parseArgs(['--base', 'x;y']), /ref/);
  assert.throws(() => parseArgs(['--live']), /unknown/);
  assert.equal(plan(parseArgs([])).outsideMs, 59);
  // The base arm is the ref's own Driver files, so it lacks this lane's file and keeps build.mjs's order.
  const ref = parseArgs([]).base;
  const probe = spawnSync('/usr/bin/git', ['rev-parse', '--verify', '--quiet', ref], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL',
  });
  if (probe.status === 1 && !probe.stderr) return t.skip(`missing Git ref ${ref}`);
  assert.equal(probe.status, 0, probe.error?.message ?? probe.stderr);
  const head = macDriverSource(), base = sourceAt(ref, head);
  assert.ok(head.includes('// Source: DriverWalkFacts.swift') && !base.includes('// Source: DriverWalkFacts.swift'));
  assert.ok(base.indexOf('// Source: DriverMain.swift') > base.indexOf('// Source: DriverTree.swift'));
  assert.equal(base.slice(0, base.indexOf('// Source: ')), head.slice(0, head.indexOf('// Source: ')));
});

test('gwalk1b probe mode: survey reads only, with the read receipt split', async () => {
  const lines = [];
  await probeMain(['--dry-run', '--survey-reads'], line => lines.push(line));
  assert.match(lines.join('\n'), /12 samples[^]*firefox-read-survey × 12[^]*Pages: http:\/\/127\.0\.0\.1:5413\/survey\n/);
  let options;
  await probeMain(['--live', '--owner-away-file', '/abs/owner-away', '--survey-reads', '--setup-check'], () => {},
    async () => ({ runLive: async (marker, _print, given) => { options = { marker, ...given }; } }));
  assert.deepEqual(options, { marker: '/abs/owner-away', handoffDiagnostics: false, safariPhases: false, surveyReads: true, setupOnly: true });
  assert.deepEqual(walkSample({ elapsedMs: 90, receipt: { windowMs: 40, windowCalls: 560, digestMs: 0.1, digestCalls: 0,
    walkCacheHits: 160, walkCacheMisses: 30, walkCacheNotified: 2, reuseProofSkipped: true, settleFromRead: true, aliasCount: 30, text: 'x' } }),
  { elapsedMs: 90, windowMs: 40, windowCalls: 560, digestMs: 0.1, digestCalls: 0, walkCacheHits: 160, walkCacheMisses: 30,
    walkCacheNotified: 2, reuseProofSkipped: true, settleFromRead: true, aliasCount: 30 });
  assert.equal(walkSample({ receipt: {} }).walkCacheHits, null);
});

test('gwalk1b bench: the summary takes medians from read 3 and keeps the first read apart', () => {
  const row = (index, ms, hits) => ({ index, elapsedMs: ms, textBytes: 9, receipt: { windowMs: ms / 2, digestMs: 1, axCalls: 10,
    windowCalls: 8, digestCalls: 0, walkCacheHits: hits, settleFromRead: true } });
  const summary = summarize([row(0, 500, 0), row(1, 300, 0), row(2, 110, 160), row(3, 100, 155), row(4, 90, 150)]);
  assert.equal(summary.firstMs, 500);
  assert.equal(summary.medianMs, 100);
  assert.equal(summary.hits, 155);
  assert.equal(summary.settleFromRead, true);
  assert.deepEqual(summary.textBytes, [9]);
});
