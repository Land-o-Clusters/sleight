import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const tree = status => 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n' +
  '\t1 text ' + status + '\n\t2 button Continue, ID: next';
const output = result => result.content.map(c => c.text).join('\n');

// The probe counted surviving addresses, not which controls survived. Vary
// only the address of Continue, keeping the text, code and other objects fixed.
for (const [mode, keys, sends] of [
  ['survives', [1,2,3], [2]],
  ['replaced', [1,2,4], []],
  ['keyless', undefined, []],
]) test('Continue after a status change, ' + mode, { skip: replWorkerSkip }, async t => {
  let changed = false;
  const f = await fixture(t, { wireClient:true, sentVerified:true, onRequest(method, params, state) {
    if (method !== 'getAXState') return;
    return { window:state.window, readId:state.nextReadId(), truncated:false,
      text:tree(changed ? 'Ready' : 'Loading'), ...keys && { rowKeys:[changed ? keys : [1,2,3]] } };
  } });
  await f.js('const app = await cua.getApp("Calculator"); const saved = 2;');
  changed = true;
  const result = await f.js('await app.getAXState({emit:false}); await app.click(saved)');
  const clicks = () => f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]);
  assert.deepEqual(clicks(), sends, output(result));
  if (sends.length) return;
  assert.match(output(result), /STALE_ELEMENT/);
  const before = f.calls.length;
  const retry = await f.js(String.raw`const fresh = await app.getAXState({emit:false});
    await app.click(Number(fresh.match(/(\d+) button Continue/)[1]))`);
  assert.deepEqual(clicks(), [2], output(retry));
  // One explicit recovery read, then the usual settled read after the click.
  assert.deepEqual(f.calls.slice(before).map(c => c.method).filter(m => m === 'getAXState' || m === 'click'),
    ['getAXState','click','getAXState']);
});

for (const changing of [false, true]) test('keyless consecutive reads, changing=' + changing, { skip: replWorkerSkip }, async t => {
  let status = 0;
  const f = await fixture(t, { wireClient:true, sentVerified:true, onRequest(method, params, state) {
    if (method === 'getAXState') return { window:state.window, readId:state.nextReadId(), truncated:false, text:tree(status) };
  } });
  await f.js('const app = await cua.getApp("Calculator"); let target = 2;');
  for (let i = 1; i <= 2; i++) {
    if (changing) status++;
    const result = await f.js(String.raw`var read = await app.getAXState({emit:false});
      var old = target;
      target = Number(read.match(/(\d+) button Continue/)[1]);
      await app.click(old);`);
    if (changing) assert.match(output(result), /STALE_ELEMENT/);
    else assert.equal(result.isError, false, output(result));
  }
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), changing ? [] : [2,2]);
});
