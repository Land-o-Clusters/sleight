import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const initial = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 text field Notes\n2 menu bar\n\t3 File';
const highlight = initial.replace('3 File', '3 (selected) File');
// Paired round 7. The title is collapsed, but AX exposes the menu subtree during the flash.
const flash = initial.replace('3 File', '3 menu bar item (selected, collapsed) File, ID: _NS:861' +
  '\n\t\t4 menu (expanded) ID: _NS:865, Secondary Actions: cancel\n\t\t\t5 menu item (selectable, collapsed) New');
const plain = result => result.content.map(item => item.text).join('\n');
for (const [key, after, warning] of [
  ['super+s', highlight, false],
  ['super+s', flash, false],
  ['super+w', flash, false],
  ['super+s', flash.replace('selected, collapsed', 'selected, expanded'), /a menu (?:is open|may be stuck)/],
  ['super+shift+p', highlight, false],
  ['super+s', highlight + '\n\t\t4 menu Secondary Actions: Cancel\n\t\t\t5 menu item Save', /a menu is open/],
  ['super+s', highlight + ', Secondary Actions: Cancel', /a menu may be stuck/],
  ['super+s', highlight + ', Secondary Actions: cancel', /a menu may be stuck/],
  ['Return', highlight, /a menu may be stuck/],
  ['Return', flash, /a menu may be stuck/],
]) test('rf7 menu after ' + key + ' with ' + after.split('\n').slice(3, 5).join(' '), { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { initial, realPolicy: true, onRequest(method, params, ctx) {
    if (method !== 'pressKey') return;
    f.change(after);
    return { window: ctx.window, readId: ctx.readId, delivery: 'sent-unverified', keysDelivered: 1 };
  } });
  const first = await f.js('let app = await cua.getApp("Calculator");');
  assert.equal(first.isError, false, plain(first));
  const batch = key === 'super+w';
  const result = await f.js(batch
    ? 'await app.pressKey("super+s"); await app.waitFor({gone:"Edited"}); await app.pressKey("super+w");'
    : 'await app.pressKey(' + JSON.stringify(key) + '); await app.getAXState();');
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.calls.filter(c => c.method === 'pressKey').length, batch ? 2 : 1);
  if (warning) assert.match(plain(result), warning);
  else {
    assert.doesNotMatch(plain(result), /a menu (?:may .*stuck|is open)/);
    const next = await f.js('await app.getAXState({disableDiffing:true});');
    assert.match(plain(next), /a menu may be stuck/, 'persistent selection gets the first warning');
  }
});
