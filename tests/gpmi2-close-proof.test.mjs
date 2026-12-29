import test from 'node:test';
import { tmpdir } from 'node:os';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
if (process.env.GPMI2_CLOSE_MUTANT) {
  const pair = {
    hold: ["if (exists('/tmp/sleight-hold'))", 'if (false)'],
    away: ['if (!options.ownerAwayFile || !exists(options.ownerAwayFile))', 'if (false)'],
    release: ['finally { await release(); }', 'finally { /* broken: lock retained */ }'],
    kept: ['result.isError && !didKeep', 'result.isError'],
  }[process.env.GPMI2_CLOSE_MUTANT];
  assert.ok(pair);
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context); if (!url.endsWith('/gpmi2-close-proof.mjs')) return loaded;
    assert.ok(String(loaded.source).includes(pair[0]));
    return { ...loaded, source: String(loaded.source).replace(...pair) };
  } });
}
const { closeProofPlan, runCloseProof } = await import('../bench/gpmi2-close-proof.mjs');

test('D6 plan is bounded and describes the lock and sample checks', () => {
  assert.equal(closeProofPlan().live, false);
  for (const options of [{ rounds: 0 }, { rounds: 11 }, { sampleReads: 31 }]) assert.throws(() => closeProofPlan(options));
});
function fixture({ hold = false, outcomes = ['kept-read', 'skipped-read', 'kept-read'], closeFails = false } = {}) {
  const events = [], reports = []; let round = 0;
  return { events, reports, deps: {
    exists: path => { events.push('check:' + path); return path === 'away' || path === '/tmp/sleight-hold' && hold; },
    prepare: async () => { events.push('prepare'); return { status: 'ready' }; },
    mktemp: () => join(realpathSync(tmpdir()), 'sleight-gpmi2-fixture'), write: () => events.push('fixture'),
    acquire: async () => { events.push('lock'); return async () => events.push('release'); },
    emit: value => reports.push(value),
    client: async () => ({ async call(name, args) {
      events.push(name);
      if (args.code?.includes('pressKey')) return { isError: outcomes[round] === 'kept-read',
        timing: { actions: [{ closeRead: { decision: outcomes[round++] } }] } };
      return { timing: { reads: [{ keyboardTargetSamplesMs: [0.2, 0.3] }] } };
    }, async close() { events.push('close'); if (closeFails) throw Error('close failed'); } }),
  } };
}
test('D6 hold refuses before preparation, fixture creation or locking', async () => {
  const f = fixture({ hold: true });
  await assert.rejects(runCloseProof({ ownerAwayFile: 'away' }, f.deps), /SLEIGHT_HOLD/);
  assert.equal(f.events.includes('lock'), false); assert.equal(f.events.includes('prepare'), false);
});
test('D6 missing owner-away authority refuses before preparation or locking', async () => {
  const f = fixture();
  await assert.rejects(runCloseProof({ ownerAwayFile: 'absent' }, f.deps), /OWNER_AWAY_REQUIRED/);
  assert.equal(f.events.includes('lock'), false); assert.equal(f.events.includes('prepare'), false);
});
test('D6 continues past kept reads and reports its skip fraction', async () => {
  const f = fixture();
  await runCloseProof({ ownerAwayFile: 'away', sampleReads: 2 }, f.deps);
  assert.deepEqual(f.events.slice(-2), ['close', 'release']);
  assert.deepEqual(f.reports.slice(0, 3).map(row => row.round), [1, 2, 3]);
  const report = f.reports.at(-1);
  assert.equal(report.attempts, 3); assert.equal(report.kept, 2); assert.equal(report.skipped, 1);
  assert.equal(report.skipRate, 1 / 3); assert.equal(report.targetSampleCount, 4);
  assert.equal(report.targetSampleMeanMs, 0.25);
});
for (const closeFails of [false, true]) test('D6 releases its lock after an error, close failure=' + closeFails, async () => {
  const f = fixture({ outcomes: ['not-proved'], closeFails });
  f.deps.client = async () => ({ call: async (name, args) => args.code?.includes('pressKey') ? { isError: true } : {},
    close: async () => { f.events.push('close'); if (closeFails) throw Error('close failed'); } });
  await assert.rejects(runCloseProof({ ownerAwayFile: 'away', sampleReads: 0 }, f.deps));
  assert.deepEqual(f.events.slice(-2), ['close', 'release']);
});
test('D6 releases its lock when writing the final report fails', async () => {
  const f = fixture();
  f.deps.emit = value => { if (Object.hasOwn(value, 'attempts')) throw Error('report failed'); };
  await assert.rejects(runCloseProof({ ownerAwayFile: 'away', sampleReads: 0 }, f.deps), /report failed/);
  assert.deepEqual(f.events.slice(-2), ['close', 'release']);
});
