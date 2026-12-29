import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
if (process.env.GPMI1_MUTANT) {
  const variants = {
    'refusal-tree': ['runtime-select.mjs', 'facts.errors.some(error => error.readId === row.readId', 'true || facts.errors.some(error => error.readId === row.readId'],
  };
  const [file,before,after] = variants[process.env.GPMI1_MUTANT];
  registerHooks({load(url,context,next) {
    const loaded=next(url,context); if (!url.endsWith('/'+file)) return loaded;
    assert.ok(String(loaded.source).includes(before),'variant anchor');
    return {...loaded,source:String(loaded.source).replace(before,after)};
  }});
}
const { fixture } = await import('./fixtures/gls2-runtime.mjs');

const tree = label => `Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 button First, ID: first\n\t2 button Second, ID: second\n\t3 button ${label}, ID: third`;
const body = result => result.content.map(item => item.text ?? '').join('\n');
const paymentTree = (label,total) => `Window: \"Calculator\", App: Calculator.\n0 standard window Calculator\n\t1 dialog Checkout\n\t\t2 text Total, Value: $${total}\n\t\t3 button ${label}\n\t\t4 text field Card number, Value: `;
const fault = code => Object.assign(Error(code), {code, delivery: 'not-sent', retry: 'safe'});

for (const wireClient of [false, true]) {
  // D157: input resolves against the newest map with no stale-read refusal. A changed row 3 is clicked, and a payment
  // row still reaches the payment card (protection 3) before any input.
  for (const consequential of [false, true]) test(`row 3 binds the newest map, wire=${wireClient}, money=${consequential}`, { skip: replWorkerSkip }, async t => {
    let cards = 0;
    const f = await fixture(t, {initial: consequential ? paymentTree('Review','0.00') : tree('Before'), wireClient, realPolicy: true, plainAction: true,
      freshAdmission: !consequential,
      paymentCard: {ask() {cards++; return Promise.resolve('cancel');},close() {}}});
    await f.js('let app=await cua.getApp("Calculator");');
    const label = consequential ? 'Confirm payment' : 'Recovery';
    f.change(consequential ? paymentTree(label,'500.00') : tree(label));
    const next = await f.js('await app.click(3);');
    if (consequential) {
      assert.equal(next.isError,true,body(next)); assert.match(body(next),/PAYMENT_REQUIRED/);
      assert.equal(cards,1,'the new row bound and reached payment policy');
      assert.equal(f.calls.filter(row=>row.method === 'click').length,0);
    } else {
      assert.equal(next.isError, false, body(next));
      assert.deepEqual(f.calls.filter(row => row.method === 'click').map(row => row.params.args), [[3]]);
    }
  });

  // D157 deleted the AX closure proof: a close whose post read finds no window is sent, not an error. A post read the
  // helper refuses (AX_UNAVAILABLE) still is.
  for (const state of ['refused'])
    test(`close shortcut with no AX closure proof stays an error (${state}), wire=${wireClient}`, async t => {
      let sent = false;
      const f = await fixture(t, {initial:tree('Before'), wireClient, onRequest(method, params, context) {
        if (method === 'pressKey') {sent=true; return {window:context.window, delivery:'sent-verified'};}
        if (method === 'verifyWindowIdentity' && params.args) return {...context.window, closedLastWindow:false, match:'native-ax+leased-pid', windowCount:1};
        if (method === 'getAXState' && sent) throw fault(state === 'refused' ? 'AX_UNAVAILABLE' : 'NO_WINDOWS_AVAILABLE');
      }});
      await f.js('let app=await cua.getApp("Calculator");');
      const result = await f.js('await app.pressKey("super+w");');
      assert.equal(result.isError, true, body(result)); assert.doesNotMatch(body(result), /window closed/);
    });
}
