import { surveyRead } from './fixtures/row-addresses.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

// gfast1 (D112 slice 2, gaudit1 cuts 1 and 3) through the real relay, runtime, REPL worker and parent with a fake
// helper on the recorded survey-p10 trees (grf1's runtime harness). A reply to a deferred-observation input carries no
// tree and a set-value reply carries the helper's readback receipt, as the native helper answers them
// (DriverProtocol.swift deferObservation, DriverSemantic.swift valueWriteResult). D157 deleted the kept read's walks,
// age limit, helper re-read and retry, so the cases and GFAST1_PARENT_MUTANT variants that pinned them are gone.
const { fixture, SURVEY, surveyAct, text } = await import('./fixtures/grf1-runtime.mjs');

const NINE = 'await app.fill(44, "p10");\nawait app.fill(48, "eli.vasquez-park@example.org");\nawait app.click(70);\nawait app.click(85);\n' +
  'await app.click(102);\nawait app.click(113);\nawait app.click(149);\nawait app.click(167);\nawait app.click(182);\nawait app.getAXState();';
const liveAct = (method, params, tree) => {
  const reply = surveyAct(method, params, tree);
  if (method === 'setValue') return { ...reply, valueVerified: true, valueReadback: 'matched', clipboard: 'untouched' };
  return params.deferObservation ? { delivery: reply.delivery } : reply;
};
const INPUTS = new Set(['click', 'setValue', 'typeText', 'pressKey', 'performSecondaryAction']);
// The driver requests of one cell, as [method, first argument] (reads as ['read', 'full' | 'walk']).
const cellCalls = (f, start) => f.calls.slice(start).filter(row => INPUTS.has(row.method) || row.method === 'getAXState')
  .map(row => row.method === 'getAXState' ? ['read', row.params.read === 'full' ? 'full' : 'walk'] : [row.method, row.params.args[0]]);

test('gfast1: the recorded 9-input survey cell makes at most 2 walks and sends every input on its shown number', { skip: replWorkerSkip }, async t => {
  // The helper reads the window only after a cell's last input (four live survey cells, 2026-12-27), so the numbers keep
  // meaning what Claude saw.
  const f = await fixture(t, { ...SURVEY, act: (method, params, tree) => {
    const reply = liveAct(method, params, tree);
    return method === 'click' && params.args[0] !== 182 ? { delivery: reply.delivery } : reply;
  } });
  const start = f.calls.length;
  const out = text(await f.js(NINE));
  const calls = cellCalls(f, start);
  assert.doesNotMatch(out, /refused|not done \(/, out);
  assert.deepEqual(calls.filter(([method]) => method === 'click').map(([, n]) => n), [70, 85, 102, 113, 149, 167, 182], out);
  assert.ok(calls.filter(([method]) => method === 'read').length <= 2, JSON.stringify(calls));
  // No walk sits right before any click or before the plain Email write: each took its admission on the kept read.
  calls.forEach(([method, n], i) => {
    if (method === 'click' || method === 'setValue' && n === 48) assert.notDeepEqual(calls[i - 1], ['read', 'walk'], `${method}(${n}) walked first`);
  });
  // The kept fill reports the write without printing the value (gstrip1 Astra round 1, finding 4).
  assert.match(out, /fill 48 -> sent/);
  assert.doesNotMatch(out, /fill 48 .*eli\.vasquez-park/);
});

// The follow-up question moves No from native 182 to 186. Its public number stays 182.
test('gfast1: the score moves No past the new question and click 182 follows it', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { ...SURVEY, act: liveAct, onRead: surveyRead });
  const start = f.calls.length;
  const out = text(await f.js(NINE));
  assert.deepEqual(cellCalls(f, start).filter(([method]) => method === 'click').map(([, n]) => n), [70, 85, 102, 113, 149, 167, 186], out);
  assert.match(out, /click\(182\) → 182 sent-verified/);
});

// A failed reveal can already have scrolled the page, so unknown delivery keeps the read-first fence.
test('gfast1: an unknown delivery after a kept click reveal does not resend or reach later input', { skip: replWorkerSkip }, async t => {
  let revealed = 0;
  const f = await fixture(t, { ...SURVEY, act: (method, params, tree) => {
    if (method === 'click' && params.args[0] === 149 && revealed++ === 0)
      throw Object.assign(Error('TARGET_CHANGED step=coordinate-object'), { code: 'TARGET_CHANGED', delivery: 'unknown', retry: 'read-first' });
    return liveAct(method, params, tree);
  } });
  const start = f.calls.length;
  const out = text(await f.js('await app.click(70);\nawait app.click(149);\nawait app.click(167);'));
  const calls = cellCalls(f, start);
  assert.match(out, /TARGET_CHANGED/, out);
  assert.deepEqual(calls.filter(([method]) => method === 'click'), [['click', 70], ['click', 149]], JSON.stringify(calls));
  assert.equal(revealed, 1);
});

// Any other unknown delivery stands: no second send.
test('gfast1: an unknown delivery that is not the reveal sample is never sent again', { skip: replWorkerSkip }, async t => {
  let sent = 0;
  const f = await fixture(t, { ...SURVEY, act: (method, params, tree) => {
    if (method === 'click' && params.args[0] === 85 && sent++ === 0)
      throw Object.assign(Error('TARGET_CHANGED step=coordinate-hit-age'), { code: 'TARGET_CHANGED', delivery: 'unknown', retry: 'read-first' });
    return liveAct(method, params, tree);
  } });
  const start = f.calls.length;
  const out = text(await f.js('await app.click(85);'));
  assert.match(out, /refused TARGET_CHANGED|TARGET_CHANGED/, out);
  assert.deepEqual(cellCalls(f, start).filter(([method]) => method === 'click'), [['click', 85]]);
  assert.equal(sent, 1);
});

// D114, kept for slice 2 (gstrip1-REPORT.md:39-40): after a kept click in the same cell, a typed or pressed Space or
// Return aimed at a payment control still asks, and sends nothing.
const PAY = ['Window: "Checkout", App: Firefox.', '0 standard window Checkout',
  '\t1 web area Checkout, URL: http://127.0.0.1:5413/checkout',
  '\t\t2 radio button Standard shipping, Value: 0',
  '\t\t3 text Total $42.00',
  '\t\t4 button (focused) Pay now',
  'The focused UI element is 4 button (focused) Pay now'].join('\n');
for (const [method, key] of [['typeText', ' '], ['typeText', '\n'], ['pressKey', 'Space'], ['pressKey', 'Return']]) {
  test(`gfast1 D114: ${method} ${JSON.stringify(key)} at a payment control after a kept click still asks`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { app: 'Firefox', title: 'Checkout', bundleId: 'org.mozilla.firefox', treeText: PAY, realPolicy: true,
      act: (name, params) => ({ delivery: 'sent-verified', ...params.deferObservation ? {} : { read: true } }) });
    const start = f.calls.length;
    const out = text(await f.js(`await app.click(2);\nawait app.${method}(${JSON.stringify(key)});`));
    const inputs = f.calls.slice(start).filter(row => INPUTS.has(row.method)).map(row => row.method);
    assert.deepEqual(inputs, ['click'], out);
    assert.match(out, /PAYMENT_REQUIRED/, out);
  });
}
