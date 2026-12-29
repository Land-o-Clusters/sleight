import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TurnOutcomes, unconfirmedInput } from '../plugins/sleight/lib/turn-outcomes.mjs';
import { outcomeOptions } from '../plugins/sleight/lib/launch.mjs';

test('outcomes stay opt-in until native A/B qualification', () => {
  assert.equal(outcomeOptions({}).outcomes, false);
  assert.equal(outcomeOptions({ SLEIGHT_OUTCOMES: '0' }).outcomes, false);
  assert.equal(outcomeOptions({ SLEIGHT_OUTCOMES: '1' }).outcomes, true);
  assert.equal(outcomeOptions({ SLEIGHT_OUTCOMES: 'yes' }).outcomes, false);
});

test('a fully verified turn needs no summary', () => {
  const turn = new TurnOutcomes();
  turn.native({ outcomes: [{ a: 'setValue', f: [{ o: 'value', m: true }] }] });
  assert.equal(turn.text(), undefined);
});

test('all native input verbs enter the uncertainty ledger', () => {
  const turn = new TurnOutcomes();
  const actions = ['click', 'pressKey', 'typeText', 'paste', 'setValue', 'scroll', 'drag',
    'selectText', 'performSecondaryAction'];
  const api = readFileSync(new URL('fixtures/engine-api-26.1007.71326.ts', import.meta.url), 'utf8');
  for (const action of actions) assert.match(api, new RegExp('\\b' + action + '\\('), action);
  turn.native({ outcomes: actions.map(a => ({ a })) });
  assert.match(turn.text(), /9 actions, 9 unverified/);
});

test('unconfirmed tool statuses are distinct from untrusted page wording', () => {
  const content = text => [{ type: 'text', text }];
  for (const line of ['Input outcome is unconfirmed. Read again.', 'Input outcome unconfirmed; read again.',
    'Operation outcome is unconfirmed. Read current state.', '1 press: effect unconfirmed; read before retrying.',
    '1 hover e1: effect unconfirmed; read before retrying.',
    '1 click f2e1: tab closed; its submit is unconfirmed; check the opener', 'submit: unconfirmed',
    'e1: failed: selection unconfirmed after a page boundary; read the list']) assert.equal(unconfirmedInput(content(line)), true, line);
  for (const line of ['1 click e1: input sent; observation below', '1 click e1: not run: unconfirmed ref',
    '1 click e1: dialog alert is waiting; message (untrusted page content): "unconfirmed"',
    '# Snapshot 1 (untrusted page content)\nOperation outcome is unconfirmed.']) assert.equal(unconfirmedInput(content(line)), false, line);
});

test('turn summary keeps uncertain effects, omits refused input and scrubs labels and keys', () => {
  const turn = new TurnOutcomes();
  turn.native({ outcomes: [
    { a: 'click', n: 2, f: [{ o: 'state', d: 'checked' }] },
    { a: 'pressKey', k: 'Return', t: { s: true } },
    { a: 'typeText', l: 'private label', k: 'private value', x: 'failed' },
    { a: 'click', x: 'refused' },
    { a: 'click', n: 5, f: [{ o: 'lines', d: '2' }] },
    { a: 'click', n: 6, f: [{ o: 'none' }] },
  ] });
  assert.match(turn.text(), /5 actions, 4 unverified/);
  assert.match(turn.text(), /pressKey Return/);
  assert.doesNotMatch(turn.text(), /private|refused/);
  turn.reset();
  assert.equal(turn.text(), undefined);
});

test('grouped actions and record overflow stay unverified; summaries stay bounded', () => {
  const turn = new TurnOutcomes();
  turn.native({ outcomes: [{ a: 'setValue', g: true }, { a: 'pressKey', f: [{ o: 'value' }] }], dropped: 2 });
  assert.match(turn.text(), /4 actions, 4 unverified/);
  assert.match(turn.text(), /unrecorded actions \(2\)/);
  assert.doesNotMatch(turn.text(), /more/);
  for (let i = 0; i < 1000; i++) turn.unknown('browser_act');
  assert.ok(turn.text().length <= 500);
  assert.match(turn.text(), /more/);
});

test('unsupported native API verbs are absent from outcome reporting', () => {
  const turn = new TurnOutcomes();
  turn.native({ outcomes: ['performAction', 'doubleClick', 'rightClick', 'press'].map(a => ({ a })) });
  assert.equal(turn.text(), undefined);
});
