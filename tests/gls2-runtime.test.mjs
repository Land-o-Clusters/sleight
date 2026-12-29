import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { assertMenuTree } from './fixtures/menu-tree.mjs';
const variants = {
  receipt: source => source.replace("typeof value?.text === 'string'", "false"),
  coalesce: source => source.replace('if (coalesceTrees(source) &&', 'if (false &&').replace('superseded.has(item.text) && coalesceTrees(item.text)', 'false'),
  identity: source => source.replace('JSON.stringify([row.window.windowId, row.window.pid, row.window.processStart, row.window.bundleId])', "'shared'"),
};
if (process.env.GLS2_MUTANT) {const mutate=variants[process.env.GLS2_MUTANT];assert.ok(mutate);registerHooks({load(url,ctx,next){const loaded=next(url,ctx);if(!url.endsWith('/runtime-select.mjs'))return loaded;const source=String(loaded.source), changed=mutate(source);assert.notEqual(changed,source);return {...loaded,source:changed};}});}
const { fixture } = await import('./fixtures/gls2-runtime.mjs');
const text=r=>r.content.map(i=>i.text??'').join('\n');
const captured=readFileSync(new URL('./fixtures/glc1-calculator-closed.txt',import.meta.url),'utf8');
const seven=readFileSync(new URL('./fixtures/glc2-calculator-after-seven.txt',import.meta.url),'utf8');
// The keypad keeps its objects as the current calculation changes.
const rowKeys = text => [...text.matchAll(/^\t*\d+ /gm)].map((_, i) => i + 1);
const zero=seven.replace('StandardInputView;value:7','StandardInputView;value:0').replace('Edit field, Value: 7','Edit field, Value: 0').replace('Clear, ID: Clear','All Clear, ID: AllClear');
test('recorded Calculator Three then Six binds E2b, parent ledger first and default diff below 2 KB',{ skip: replWorkerSkip }, async t=>{
  const f=await fixture(t,{initial:zero,rowKeys,afterClick:()=>seven,sentVerified:true});
  const first=await f.js('let app=await cua.getApp("Calculator");');assert.equal(first.isError,false,text(first));
  const r=await f.js('await app.click({id:"Three"}); await app.click({id:"Six"}); void 0;');
  assert.equal(r.isError,false,text(r));assert.equal(f.calls.filter(r=>r.method==='click').length,2);
  assert.match(r.content[0].text,/^sleight: action ledger/);assert.match(text(r),/click\(\{"id":"Six"\}\) → 18 sent-verified/);
  assert.match(text(r),/lines changed since/);assert.ok(Buffer.byteLength(JSON.stringify(r.content))<2000);
  t.diagnostic('resultContentBytes='+Buffer.byteLength(JSON.stringify(r.content))+'; ledgerBytes='+Buffer.byteLength(r.content[0].text));
});
test('a refusal after sent input remains an error and scopes disposition to its row',{ skip: replWorkerSkip }, async t=>{
  const f=await fixture(t,{initial:zero,rowKeys,afterClick:()=>seven});await f.js('let app=await cua.getApp("Calculator");');
  const r=await f.js('await app.click({id:"Three"}); await app.click({id:"AllClear"}); void 0;');
  assert.equal(r.isError,true);assert.match(r.content[0].text,/sent-unverified\n2 click.*refused ELEMENT_NOT_FOUND/);
  assert.match(r.content[0].text,/Effects may have occurred/);assert.equal(f.calls.filter(r=>r.method==='click').length,1);
});
test('GLS1-10 bare string AllClear becomes the unique ID binding', { skip: replWorkerSkip }, async t=>{const f=await fixture(t,{initial:zero,rowKeys,afterClick:()=>seven});await f.js('let app=await cua.getApp("Calculator");');const r=await f.js('await app.click("AllClear"); void 0;');assert.equal(r.isError,false,text(r));assert.deepEqual(f.calls.find(r=>r.method==='click').params.args[0],9);});
test('emit:false rows support input through the relay', { skip: replWorkerSkip }, async t=>{const f=await fixture(t,{initial:zero});await f.js('let app=await cua.getApp("Calculator",{emit:false}); void 0;');const r=await f.js('await app.getAXState({emit:false}); await app.click(18); void 0;');assert.equal(r.isError,false,text(r));assert.equal(f.calls.filter(r=>r.method==='click').length,1);});
test('a timed-out read cannot leak trees into the replacement result', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { initial: captured });
  await f.js('let app=await cua.getApp("Calculator");');
  const timeout = await f.js('await app.getAXState(); await new Promise(()=>{});', 100);
  assert.equal(timeout.isError, true, text(timeout));
  assert.match(text(timeout), /REPL_TIMEOUT/);
  assert.doesNotMatch(text(timeout), /Window:/);
  const next = await f.js('let app=await cua.getApp("Calculator"); await app.getAXState(); void 0;');
  assert.equal(next.isError, false, text(next));
  assertMenuTree(next, captured);
});
test('same text from distinct windows coalesces only within its identity', { skip: replWorkerSkip }, async t=>{const f=await fixture(t,{twoWindows:true});const r=await f.js('let a=await cua.getApp("Calculator");let b=await cua.getApp("Other");void 0;');assert.equal(r.isError,false,text(r));assert.equal(r.content.filter(i=>i.text?.startsWith('Window:')).length,2);});

test('auto-printed native receipts coalesce their embedded tree and retain current numbers',{ skip: replWorkerSkip }, async t=>{const f=await fixture(t,{initial:zero,rowKeys,afterClick:()=>seven});await f.js('let app=await cua.getApp("Calculator");');const first=await f.js('await app.click({id:"Three"});');assert.equal(first.isError,false,text(first));assert.doesNotMatch(text(first),/\\n0 standard window/);assert.ok(Buffer.byteLength(JSON.stringify(first.content))<2000);const next=await f.js('await app.click(18);void 0;');assert.equal(next.isError,false,text(next));});

test('invalid preparation parameters return their fixed refusal before a worker cell starts', async t=>{const f=await fixture(t);const r=await f.js('void 0;',0);assert.equal(r.isError,true);assert.match(text(r),/INVALID_PARAMS/);assert.doesNotMatch(text(r),/ReferenceError|facts is not defined/);});

test('identical intermediate trees coalesce with a later distinct tree in the same window', { skip: replWorkerSkip }, async t => {
  const eight = seven.replace('StandardInputView;value:7', 'StandardInputView;value:8').replace('Edit field, Value: 7', 'Edit field, Value: 8');
  const f = await fixture(t, { compactReads: false, rowKeys, readSequence: [zero, seven, seven, eight] });
  const r = await f.js('let app=await cua.getApp("Calculator");await app.getAXState();await app.getAXState();await app.getAXState();void 0;');
  assert.equal(r.isError, false, text(r));
  assertMenuTree(r, eight);
  assert.doesNotMatch(text(r), /Edit field, Value: [07]/);
});

for (const wireClient of [false, true]) test('parent strips a worker-serialized read receipt, real client=' + wireClient, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { initial: zero, wireClient });
  await f.js('let app=await cua.getApp("Calculator");');
  const result = await f.js(`const p=nodeRepl.write.constructor('return process')();
    const native=await new Promise(resolve=>{
      const receive=m=>{if(m.type==='driver-result'&&m.id===700){p.off('message',receive);resolve(m.result);}};
      p.on('message',receive);
      p.send({type:'driver',id:700,cell:2,method:'getAXState',params:{windowId:'101',processStart:'100.25'}});
    }); nodeRepl.write(JSON.stringify(native));`);
  assert.equal(result.isError,false,text(result));
  assert.doesNotMatch(text(result), /\\n0 standard window/);
});
