import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PERSON, SELF, session, settle } from './fixtures/self-answering-hosts.mjs';

// The payment sleight itself stops: the guard's stop line and receipt, as the engine returns them (tests/payment-gate.test.mjs).
const checkout = readFileSync(new URL('fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8')
  .split('\n').filter(line => !/^\t*(?:89|9[0-7]) /.test(line)).join('\n');
test("sleight's payment confirmation is never a form, in any host, with or without its card", async t => {
  const PAY = { site: '127.0.0.1:5413', shown: '$268.00', control: 'button Pay now' };
  for (const host of [...SELF, ...PERSON]) for (const away of [false, true]) for (const withCard of [true, false]) for (const prompt of [undefined, 'client']) {
    const label = `${host[0]}, away=${away}, card=${withCard}, prompt=${prompt}`, asked = [];
    const h = session(t, host, { away, prompt, lease: true, confirmPayments: 'always',
      ...withCard ? { paymentCard: { ask: async terms => { asked.push(terms); return 'once'; }, close() {} } } : {} });
    const surface = { _meta: { 'codex/toolSurface': { app: { appId: 'org.mozilla.firefox' } } } };
    h.js('read', 'let app = await cua.getApp("Firefox")'); await settle();
    h.engine({ id: 'read', result: { content: [{ type: 'text', text: checkout }], ...surface } }); await settle();
    h.js('pay', 'await app.click(88)'); await settle();
    const sent = h.server.find(row => row.id === 'pay').params.arguments.code;
    const { guardStopMark } = JSON.parse(/__sleightDocumentGuardSetup\((\{[^\n]*\})\);/.exec(sent)[1]);
    const error = 'sleight stopped this payment: the page shows $268.00.';
    h.engine({ id: 'pay', result: { isError: true, ...surface, content: [{ type: 'text', text: `Error: ${error}\n${checkout}\n${guardStopMark}` +
      JSON.stringify({ index: 0, attempts: 1, completed: 0, name: 'click', shown: 'click(88)', ran: [], error, payment: { why: 'nocopy', ...PAY } }) }] } });
    await settle();
    assert.equal(h.forms().length, 0, label);
    assert.equal(h.panels.length, 0, `${label}: not on the ordinary panel either`);
    assert.equal(asked.length, withCard ? 1 : 0, label);
    assert.ok(h.said('pay'), label);
  }
});
