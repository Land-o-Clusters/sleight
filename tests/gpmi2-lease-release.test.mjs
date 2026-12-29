import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { removeTemp } from '../scripts/temp-leftovers.mjs';

if (process.env.GPMI2_LEASE_MUTANT) {
  const pair = {
    all: ['this.release(selected);', 'this.release();'],
    unchecked: ['if (tokens.has(this.read(join(this.directory, name))?.token))', 'if (false)'],
  }[process.env.GPMI2_LEASE_MUTANT];
  assert.ok(pair);
  registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith('/input-lease.mjs')) return result;
    assert.ok(String(result.source).includes(pair[0]));
    return { ...result, source: String(result.source).replace(...pair) };
  } });
}
const { InputLease } = await import('../plugins/sleight/lib/input-lease.mjs');
const target = appId => ({ appId, app: appId, title: 'Fixture', url: null });
function lease(t) {
  const directory = mkdtempSync(join(tmpdir(), 'sleight-gpmi2-release-'));
  const value = new InputLease({ directory, holder: 'shared fixture' });
  t.after(() => { try { value.close(); } finally { removeTemp(directory); } });
  return value;
}
test('checked relay release preserves a retained runtime key and its file token', t => {
  const value = lease(t), kept = value.acquire(target('runtime')), relay = value.acquire(target('relay'));
  const token = value.owned.get(kept), path = value.grant(kept).path;
  value.releaseChecked([relay]);
  assert.equal(value.owned.get(kept), token);
  assert.equal(JSON.parse(readFileSync(path)).token, token);
  assert.equal(value.owned.has(relay), false);
});
test('checked relay release reads back selected records even if the ownership map was cleared', t => {
  const value = lease(t), key = value.acquire(target('relay')), original = value.release.bind(value);
  value.release = keys => { for (const selected of keys) value.owned.delete(selected); };
  try { assert.throws(() => value.releaseChecked([key]), /owned record remains/); }
  finally { value.release = original; }
});
test('checked release without a selection retains its original all-keys contract', t => {
  const value = lease(t);
  value.acquire(target('one')); value.acquire(target('two'));
  value.releaseChecked(); assert.equal(value.owned.size, 0);
});
