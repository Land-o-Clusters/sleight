import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import * as spool from '../bench/live-jobs/spool.mjs';
const fixture = t => {
  const root = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'glh1-recovery-')))), policy = spool.hostPolicy(root);
  spool.initializeHost(policy);
  const f = { root, policy, folder: policy.spool, durable: value => value, alive: () => false };
  spool.submit(f.folder, { id: 'valid', kind: 'e5' }, f);
  return f;
};
const signed = (f, body) => ({ body, signature: createHmac('sha256', readFileSync(f.policy.key, 'utf8')).update(JSON.stringify(body)).digest('hex') });
const record = { id: 'valid', kind: 'e5', lane: 'live', pid: 2147483647, pgid: 2147483647 };
for (const id of ['../outside', '/absolute', '..', 'a/b']) test('recovery rejects signed forged id ' + id + ' before any path lookup', t => {
  const f = fixture(t), outside = join(f.root, 'outside.done'); writeFileSync(outside, 'sentinel');
  writeFileSync(join(f.folder, 'valid.running'), JSON.stringify(signed(f, { ...record, id })), { mode: 0o600 });
  assert.throws(() => spool.recover(f.folder, f), /INVALID_RUNNING_ID/);
  assert.equal(readFileSync(outside, 'utf8'), 'sentinel');
  assert.equal(existsSync(join(f.folder, 'valid.done')), false);
});
test('recovery requires filename identity and the same host signature', t => {
  const f = fixture(t), file = join(f.folder, 'other.running');
  writeFileSync(file, JSON.stringify(signed(f, record)), { mode: 0o600 });
  assert.throws(() => spool.recover(f.folder, f), /RUNNING_FILENAME_MISMATCH/);
  writeFileSync(file, JSON.stringify({ body: record }));
  assert.throws(() => spool.recover(f.folder, f), /INVALID_SIGNATURE/);
});
for (const suffix of ['running', 'done']) test('recovery never follows a planted ' + suffix + ' symlink', t => {
  const f = fixture(t), outside = join(f.root, 'outside'); writeFileSync(outside, 'sentinel', { mode: 0o600 });
  if (suffix === 'running') symlinkSync(outside, join(f.folder, 'valid.running'));
  else { writeFileSync(join(f.folder, 'valid.running'), JSON.stringify(signed(f, record)), { mode: 0o600 }); symlinkSync(outside, join(f.folder, 'valid.done')); }
  assert.throws(() => spool.recover(f.folder, f), /UNSAFE_FILE|UNSAFE_SPOOL_PATH/);
  assert.equal(readFileSync(outside, 'utf8'), 'sentinel');
});
test('dead signed running jobs are archived and resume only their derived bank', t => {
  const f = fixture(t), bank = join(f.policy.state, 'banks', 'valid'); mkdirSync(bank, { recursive: true }); writeFileSync(join(bank, 'bank.json'), '{}');
  writeFileSync(join(f.folder, 'valid.running'), JSON.stringify(signed(f, record)), { mode: 0o600 });
  assert.deepEqual(spool.recover(f.folder, f), ['valid']);
  assert.ok(readdirSync(f.folder).some(name => name.startsWith('valid.stopped-')));
  assert.equal(existsSync(join(f.folder, 'valid.done')), false);
  assert.deepEqual(JSON.parse(readFileSync(join(f.folder, 'valid.job'))).body, { id: 'valid', kind: 'e5' });
});
test('live signed groups remain reserved without a recovery rewrite', t => {
  const f = fixture(t), file = join(f.folder, 'valid.running'), text = JSON.stringify(signed(f, record)); writeFileSync(file, text, { mode: 0o600 });
  assert.deepEqual(spool.recover(f.folder, { ...f, alive: () => true }), []);
  assert.equal(readFileSync(file, 'utf8'), text);
});

test('fix 2 id-validation mutant fails the forged-id refusal assertion', async t => {
  const f = fixture(t), file = join(f.folder, 'valid.running');
  writeFileSync(file, JSON.stringify(signed(f, { ...record, id: '../outside' })), { mode: 0o600 });
  let source = readFileSync(new URL('../bench/live-jobs/spool.mjs', import.meta.url), 'utf8');
  const before = "if (typeof record.id !== 'string' || !ID.test(record.id)) throw Error('INVALID_RUNNING_ID');";
  assert.ok(source.includes(before));
  source = source.replace(before, '')
    .replace("'../release-ab/v200/plan.mjs'", JSON.stringify(new URL('../bench/release-ab/v200/plan.mjs', import.meta.url).href))
    .replace("realpathSync(fileURLToPath(new URL('../..', import.meta.url)))", JSON.stringify(f.policy.root));
  const broken = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const assertion = module => assert.throws(() => module.recover(f.folder, f), /INVALID_RUNNING_ID/);
  assertion(spool);
  assert.throws(() => assertion(broken), /did not match/);
});

test('a completed bank is recorded finished and never rearmed after runner loss', t => {
  const f = fixture(t), bank = join(f.policy.state, 'banks', 'valid'); mkdirSync(bank, { recursive: true });
  writeFileSync(join(bank, 'bank.json'), '{}'); writeFileSync(join(bank, 'summary.json'), JSON.stringify({ notRun: 0, stopped: null }));
  writeFileSync(join(f.folder, 'valid.running'), JSON.stringify(signed(f, record)), { mode: 0o600 });
  spool.recover(f.folder, f);
  assert.equal(JSON.parse(readFileSync(join(f.folder, 'valid.done'))).status, 'finished');
  assert.equal(readdirSync(f.folder).some(name => name.startsWith('valid.stopped-')), false);
});
