import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/runtime-helper-inspection.mjs';

// gint29s review (Low 1): only the proved open path may set openAddress, so admission refuses a caller-supplied one.
// strip1b deleted the second, independent scrub behind the validator and its GINT29T_MUTANT; the validator stays.
const verifiedWrite = async (method, _params, { window }) => {
  if (method === 'setValue') return { window, delivery: 'sent-verified' };
};

test('admission refuses an incoming openAddress marker', async t => {
  const normal = await fixture(t, { request: verifiedWrite });
  const raw = f => f.params([1, 'value'], { openAddress: true });
  await assert.rejects(normal.safety.request('setValue', raw(normal), normal.context()), { code: 'INVALID_PARAMS' });
  assert.equal(normal.actions().length, 0);
});
