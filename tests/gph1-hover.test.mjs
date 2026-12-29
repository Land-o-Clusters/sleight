import test from 'node:test';
import assert from 'node:assert/strict';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { normalizeMacAction } from '../plugins/sleight/lib/repl/arguments.mjs';
import { createRuntimeActionEvents } from '../plugins/sleight/lib/mac-driver/action-events.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

for (const mode of ['tool', 'handle']) test(`semantic hover follows parent admission through the real ${mode} client`, { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { hoverStopControl:{begin:async()=>()=>{}}, nativeRequest(method, _params, window) {
    if (method === 'hover') return { window, delivery: 'sent-unverified', retry: 'read-first', settled: false,
      cleanup: 'confirmed', observation: 'bound-window-only', outsideWindow: 'unobserved', requiresRead: true };
  } });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const result = mode === 'tool' ? await f.call('hover', { app: 'TextEdit', element: 1, waitMs: 100 }) :
    await f.call('js', { code: 'await app.hover(1, {waitMs:100});' });
  if (result.result.isError) t.diagnostic(JSON.stringify(f.calls));
  assert.equal(result.result.isError, false, plain(result.result));
  const call = f.calls.find(row => row.method === 'hover');
  assert.ok(call, plain(result.result));
  assert.equal(Object.hasOwn(call.params, 'personToken'), false);
  assert.equal(call.params.hoverStopReady,true);
  assert.equal(f.calls.some(row => row.method === 'personState' && row.params.hoverWitness === true), false);
  assert.equal(call.params.windowId, '101');
  assert.equal(call.params.processStart, '100.25');
  assert.ok(Number.isSafeInteger(call.params.readId));
  assert.deepEqual(call.params.args, [1, { waitMs: 100 }]);
});
// The Glide helper lists no hover: the reply is one plain sentence, and nothing is asked of the driver.
test('hover on a helper without it says so and sends no request', { skip: replWorkerSkip }, async t => {
  // The real helper refuses a key it doesn't know, as it did hoverWitness live.
  const unknownKey = (method, params) => method === 'personState' && Object.hasOwn(params, 'hoverWitness') ? { code: 'INVALID_PARAMS',
    message: 'INVALID_PARAMS', next: DRIVER_CODES.INVALID_PARAMS.next, unhealthy: false } : undefined;
  const f = await parityRuntime(t, { hoverStopControl:{begin:async()=>()=>{}}, nativeError: unknownKey, nativeRequest(method, _params, _window, request) {
    if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64), liveObservation: false, personStart: true,
      methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS.filter(name => name !== 'hover'), 'inputGateState', 'personState', 'rendererRestore', 'localTool'] };
  } });
  await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const before = f.calls.length;
  const result = plain((await f.call('js', { code: 'await app.hover(1);' })).result);
  assert.match(result, /Glide can't hover over an element, so nothing was sent\. Read its Help text and secondary actions, or use right-click or keys\./);
  assert.deepEqual(f.calls.slice(before).filter(row => ['personState', 'hover'].includes(row.method)), []);
});
test('hover dwell is bounded and accepts only a closed option set', () => {
  assert.deepEqual(normalizeMacAction('hover', [1, { waitMs: 100 }]).args, [1, { waitMs: 100 }]);
  for (const options of [{waitMs:99}, {waitMs:4001}, {waitMs:NaN}, {pointer:true}])
    assert.throws(() => normalizeMacAction('hover', [1, options]));
});
test('runtime hover events use the existing move vocabulary', async () => {
  const events = createRuntimeActionEvents(), records = [];
  events.connect(row => records.push(row));
  await events.run('hover', { args: [1] }, {}, async () => ({ delivery: 'not-sent' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(records.length);
  assert.ok(records.every(row => row.kind === 'move'));
  events.close();
});

test('real driver client cancels a pending hover when parent authority is revoked', async t => {
  const { createMacDriverClient } = await import('../plugins/sleight/lib/mac-driver/client.mjs');
  const { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
  const { EventEmitter } = await import('node:events');
  const { PassThrough, Writable } = await import('node:stream');
  let cancels = 0, input;
  const driver = createMacDriverClient({ platform:'darwin', stopControl:{begin:async()=>()=>{}}, prepare:async () => ({status:'ready', build:'a'.repeat(64), spawn({nonce}) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    const reply = (request,result) => child.stdout.write(JSON.stringify({protocol:request.protocol,platform:'darwin',nonce,id:request.id,ok:true,result})+'\n');
    child.stdin = new Writable({write(bytes,_,done) {
      const r = JSON.parse(bytes); done();
      if (r.method === 'ping') reply(r,{protocol:r.protocol,apiVersion:2,build:'a'.repeat(64),methods:[...DRIVER_CORE_METHODS,...DRIVER_ACTION_METHODS]});
      else if (r.method === 'hover') input = r;
      else if (r.control === 'cancel') { cancels++; reply(input,{delivery:'unknown',retry:'read-first',cleanup:'unconfirmed'}); }
    }});
    child.kill = () => {queueMicrotask(()=>child.emit('close',0));return true;}; return child;
  }}) });
  t.after(()=>driver.close());
  const action = driver.request('hover',{windowId:'42',processStart:'1.1',readId:1,args:[1],personToken:'token'},
    {timeoutMs:500,beforeInput:async()=>{throw Object.assign(Error('APP_DECLINED'),{code:'APP_DECLINED'});}});
  await assert.rejects(action,{code:'APP_DECLINED',delivery:'unknown',retry:'read-first'});
  assert.equal(cancels,1);
});
test('hover refuses before helper preparation when the independent Stop control is absent',async t=>{
  const {createMacDriverClient}=await import('../plugins/sleight/lib/mac-driver/client.mjs');
  let prepared=0;
  const driver=createMacDriverClient({platform:'darwin',prepare:async()=>{prepared++;throw Error('MUST_NOT_PREPARE');}});
  t.after(()=>driver.close());
  await assert.rejects(driver.request('hover',{windowId:'42',processStart:'1.1',readId:1,args:[1],personToken:'token'}),
    {code:'ACTION_UNSUPPORTED',delivery:'not-sent',retry:'safe'});
  assert.equal(prepared,0);
});
// D157 (strip1b): a number resolves against the newest map, so the unseen-row refusal after hover is gone.
