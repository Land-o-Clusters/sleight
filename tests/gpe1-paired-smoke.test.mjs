// The paired smoke (owner, 2026-11-19): one timed round, the engine path (E) and Glide (G) on the same build for each
// engine-path release slot, so the scoreboard compares like with like.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENGINE_GROUPS, SUITE, plan } from '../bench/release-ab/v200/plan.mjs';
import { childEnv, childFlags } from '../bench/release-ab/v200/runner.mjs';
import { traceEnv } from '../bench/fowl/real-gate-setup.mjs';
import { parseArgs } from '../bench/release-ab/v200/queue.mjs';

const slots = ENGINE_GROUPS.flatMap(kind => SUITE[kind].map(task => `${kind}/${task}`));

test('a paired smoke runs E on the engine and G on Glide once for every engine-path slot', () => {
  const rows = plan({ smoke: true, paired: true });
  assert.equal(rows.length, slots.length * 2);
  for (const slot of slots) {
    const pair = rows.filter(row => `${row.kind}/${row.task}` === slot);
    assert.deepEqual(pair.map(row => row.side).sort(), ['E', 'G'], slot);
    const e = pair.find(row => row.side === 'E'), g = pair.find(row => row.side === 'G');
    assert.equal(e.runtime, 'engine'); assert.equal(e.runtimeEnv, 'engine');
    assert.equal(g.runtime, 'own'); assert.equal(g.runtimeEnv, 'own');
    assert.equal(e.round, 1); assert.equal(g.round, 1);
    assert.notEqual(e.id, g.id);
  }
});

test('the side that goes first alternates from one slot to the next within a group', () => {
  const rows = plan({ smoke: true, paired: true });
  for (const kind of ENGINE_GROUPS) {
    const firsts = SUITE[kind].map(task => rows.find(row => row.kind === kind && row.task === task).side);
    for (let i = 1; i < firsts.length; i++) assert.notEqual(firsts[i], firsts[i - 1], `${kind} slot ${i}`);
  }
});

test('an unpaired smoke is unchanged: Glide only', () => {
  const rows = plan({ smoke: true });
  assert.equal(rows.length, slots.length);
  assert.ok(rows.every(row => row.side === 'G' && row.runtimeEnv === 'own'));
});

test('--paired is smoke-only and always timed', () => {
  const away = join(tmpdir(), 'gpe1-absent', 'owner-away');
  const base = ['--owner-away-file', away, '--out', join(tmpdir(), 'gpe1-paired-test')];
  assert.equal(parseArgs([...base, '--paired'], true).paired, true);
  assert.throws(() => parseArgs([...base, '--paired', '--untimed'], true), /timing result/);
  assert.throws(() => parseArgs(['--owner-away-file', away, '--bank', 'validation-200x', '--paired'], false),
    /smoke-only/);
  assert.throws(() => plan({ paired: true }), /smoke-only/);
});

test('GVA1 is pinned to the Glide arm and its launched browser relay', () => {
  const rows = plan({ smoke: true, paired: true, verifyAfter: true, smokeTarget: 'firefox-haiku/form-settings' });
  const host = { SLEIGHT_GLIDE_VERIFY_AFTER: '1' };
  for (const row of rows) {
    const env = childEnv(row, 'config', host);
    for (const config of [env, childFlags(env), traceEnv(env)])
      assert.equal(config.SLEIGHT_GLIDE_VERIFY_AFTER, row.side === 'G' ? '1' : undefined);
  }
  const original = plan({ smoke: true, paired: true, smokeTarget: 'firefox-haiku/form-settings' });
  assert.ok(original.every(row => childEnv(row, 'config', host).SLEIGHT_GLIDE_VERIFY_AFTER === undefined));
});
