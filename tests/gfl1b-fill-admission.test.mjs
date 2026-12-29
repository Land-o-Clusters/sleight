import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/runtime-helper-inspection.mjs';

const verifiedWrite = async (method, _params, { window }) => {
  if (method === 'setValue') return { window, delivery: 'sent-verified' };
};

test('native fill readback comes from the fresh parent admission proof', async t => {
  for (const proof of [true, false, undefined]) {
    const f = await fixture(t, { request: verifiedWrite });
    const proofReads = [];
    await f.safety.request('setValue', f.params([1, 'value']), {
      ...f.context(), fillWrite: true,
      beforeRequest(method, params) {
        const complete = f.context().beforeRequest(method, params);
        complete.fillReadback = () => { proofReads.push(params.readId); return proof; };
        return complete;
      },
    });
    const writes = f.actions();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].params.fillReadback, proof === true ? true : undefined);
    assert.deepEqual(proofReads, [writes[0].params.readId]);
  }
});

// D157 (strip1b) deleted the second scrub behind the request validator, so the validator alone refuses the marker.
test('native fill readback refuses an incoming marker', async t => {
  const normal = await fixture(t, { request: verifiedWrite });
  const raw = f => f.params([1, 'value'], { fillReadback: true });
  await assert.rejects(normal.safety.request('setValue', raw(normal), normal.context()), { code: 'INVALID_PARAMS' });
  assert.equal(normal.actions().length, 0);
});
