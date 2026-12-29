import assert from 'node:assert/strict';
import test from 'node:test';
import { addInputAwait, dropFailedWrite, dropWorkerCopyGuard, grantHiddenNumbers, plantRecoveryRead } from './helpers/mutation-sites.mjs';

const turn = 'if ( geometryTurn ) { bind(geometryTurn, extra) }';
const send = `function send (g, extra = {}) {
  const geometryTurn = observeGeometry ? g.geometryWire.begin(id, extra) : undefined
  ${turn}
  return dispatch(extra)
}`;
const response = 'function response (g, { extra } = {}) /* new */ { return extra }';
const read = source => plantRecoveryRead(source, 'response', 'error.message');
const failure = 'if ( error ) { mark(key, more, options); return }';
const delivery = 'endCell ( deliveryContent , snapshots.filter(eligible), { redactions }, extra )';
const guard = 'if ( record.undelivered ) stale("", "worker-copy");';
const state = `function createMacReadState() {
  function assertCurrent(extra) {
    if (base.shown && record.undelivered) stale("", "worker-copy");
    ${guard}
  }
  function prepareDisplay (more) {
    return { commit (error, options = {}) {
      ${failure}
      ${delivery};
    } }
  }
}`;

test('structural plants preserve parameters, comments, filters and unrelated calls', () => {
  assert.equal(addInputAwait(send), 'async ' + send.replace(turn, turn + '\n    if (observeGeometry) await Promise.resolve();'));
  assert.equal(read(response), response.replace('{ return', '{ error.message; return'));
  assert.equal(dropFailedWrite(state), state.replace(failure, ''));
  assert.equal(dropWorkerCopyGuard(state), state.replace(guard, ''));
  assert.equal(grantHiddenNumbers(state), state.replace('deliveryContent',
    "snapshots.filter(canDeliver).map(row => ({ type: 'text', text: row.text }))"));
});

for (const [mutate, source, site, label] of [
  [addInputAwait, send, turn, 'geometry turn binding'],
  [read, response, response, 'function response'],
  [dropFailedWrite, state, failure, 'failed write branch'],
  [dropWorkerCopyGuard, state, guard, 'numbered worker copy guard'],
  [grantHiddenNumbers, state, delivery, 'endCell call'],
]) test(label + ' rejects absent and duplicate sites before the behavioral check', () => {
  // A second declaration in a different scope is legal JavaScript.
  const duplicate = site === response ? 'function other() { ' + site + ' }' : site;
  for (const replacement of ['', site + '; ' + duplicate]) {
    assert.throws(() => mutate(source.replace(site, replacement)), new RegExp('expected one ' + label));
  }
});
