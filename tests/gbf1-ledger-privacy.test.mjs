// gbf1 review should-fixes 1 and 2 (reviews/gbf1-review.md): a helper row in the action
// ledger never echoes the text the model asked it to enter, and an unreadable value
// tells the model to change approach (`none`), not to retry the same write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionLedger } from '../plugins/sleight/lib/repl/action-ledger.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const SENTINEL = 'PRIVATE_SENTINEL_7f3a';

function helperLedger(args, inner) {
  const ledger = createActionLedger([]);
  const first = ledger.arrive({ method: inner, helper: 'fillForm', helperId: 1, params: { args } });
  ledger.settle(first, inner, { result: { delivery: 'sent-unverified' } });
  const second = ledger.arrive({ method: 'click', params: { args: [9] } });
  ledger.settle(second, 'click', { error: { code: 'STALE_READ', delivery: 'not-sent' } });
  return ledger.format(true);
}

test('a fillForm row prints its element number and never the entered text', () => {
  // 739218 stands for a numeric entered value (a PIN, an amount, a card fragment): it must not print either.
  for (const [args, inner] of [[[SENTINEL], 'typeText'], [[5, SENTINEL], 'setValue'], [[5, { value: SENTINEL }], 'setValue'],
    [[5, 739218], 'setValue']]) {
    const out = helperLedger(args, inner);
    assert.doesNotMatch(out, new RegExp(SENTINEL), JSON.stringify(args));
    assert.doesNotMatch(out, /739218/, JSON.stringify(args));
    assert.match(out, /1 fillForm\(/);
    if (args[0] === 5) assert.match(out, /1 fillForm\(5\)/);
  }
});

test('a pickFromList row still prints its arguments', () => {
  const ledger = createActionLedger([]);
  const row = ledger.arrive({ method: 'click', helper: 'pickFromList', helperId: 1, params: { args: [12] } });
  ledger.settle(row, 'click', { result: { delivery: 'sent-unverified' } });
  ledger.settle(ledger.arrive({ method: 'click', params: { args: [9] } }), 'click',
    { error: { code: 'STALE_READ', delivery: 'not-sent' } });
  assert.match(ledger.format(true), /1 pickFromList\(12\)/);
});

test('VALUE_UNREADABLE tells the model to change approach, not to retry the same write', () => {
  assert.equal(DRIVER_CODES.VALUE_UNREADABLE.next, 'none');
  assert.equal(DRIVER_CODES.VALUE_UNREADABLE.next, DRIVER_CODES.VALUE_NOT_SETTABLE.next);
});
