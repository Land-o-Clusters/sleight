import test from 'node:test';
import assert from 'node:assert/strict';
import * as diff from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { addresses } from './fixtures/row-addresses.mjs';

test('click resolution and policy targets on a shifted 1500-row tree', t => {
  const state = diff.createMacReadState();
  const window = { windowId: '39424', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
    app: 'Editor', title: 'Draft', identityVerified: true };
  const order = Array.from({ length: 1500 }, (_, i) => i);
  for (const readId of [1,2]) {
    if (readId === 2) order.splice(1, 0, order.pop());
    const text = 'Window: "Draft", App: Editor.\n0 standard window Draft\n' +
      order.slice(1).map((n,i) => '\t' + (i+1) + ' button Item ' + n).join('\n');
    const view = state.read({ window, readId, text, truncated: false, ...addresses(text, order) });
    state.endCell([{ type: 'text', text: view.text }], [view]);
  }
  const read = state.nativeSnapshot(state.snapshot(window));
  const resolve = state.resolveAction ? n => state.resolveAction('click', { ...window, args: [n] }).nativeArgs[0] : n => {
    const params = { ...window, args: [n] };
    state.assertCurrent('click', params);
    return diff.resolveMacPolicyTargets('click', params.args, read.text, read)[0];
  };
  const runs = [];
  for (let r = 0; r < 14; r++) {
    let sum = 0;
    const start = performance.now();
    for (let i=0; i<10000; i++) sum += resolve(1 + i%1000);
    const elapsed = performance.now() - start;
    assert.equal(sum, 5015000);
    if (r >= 3) runs.push(Math.round(elapsed * 100));
  }
  t.diagnostic('timing ns/click ' + runs.join(' ') + ' median ' + runs.sort((a,b)=>a-b)[5]);
});
