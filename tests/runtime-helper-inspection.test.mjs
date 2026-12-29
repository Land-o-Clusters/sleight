import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, registrar, runFixtureRuntime, productModule } from './fixtures/runtime-helper-inspection.mjs';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';

test('helper inspection and dispatch use the acquired tree and fresh person state', async t => {
  const h = await fixture(t);
  await h.step();
  assert.equal(h.actions().length, 1);
  const methods = h.requests.map(row => row.method);
  assert.deepEqual(methods.slice(-3), ['personState','personState','click']);
});

test('without an ID1 capability helper and direct input refuse before the driver', async t => {
  const h = await fixture(t, { noRegistrar: true });
  const before = h.requests.length;
  await assert.rejects(h.step(), { code: 'METHOD_NOT_FOUND' });
  await assert.rejects(h.safety.request('click', h.params(), h.context()), { code: 'METHOD_NOT_FOUND' });
  assert.equal(h.requests.length, before);
  assert.deepEqual(h.actions(), []);
});

import { helperInspection, validateHelperInspection } from '../plugins/sleight/lib/repl/helpers.mjs';
import { createSessionPause, PAUSED_NOTE } from '../plugins/sleight/lib/session-pause.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createWindowsSafety } from '../plugins/sleight/lib/windows-driver/safety.mjs';
import { fakeWindows } from './fixtures/windows-driver-fake.mjs';
import { FlowRules } from '../plugins/sleight/lib/flow-rules.mjs';
import { createMacReplClient } from '../plugins/sleight/lib/repl/client.mjs';
import { formFixture } from './fixtures/runtime-helpers.mjs';
import { initial, tree, resultText } from './fixtures/runtime-helper-inspection.mjs';

const actions = h => h.actions().map(row => [row.method, ...row.params.args]);
const denied = async (h, operation, code, expected = []) => {
  await assert.rejects(operation, error => { assert.equal(error.code, code); return true; });
  assert.deepEqual(actions(h), expected);
};
const paymentTree = () => tree('\n\t4 HTML content Checkout, URL: https://shop.test/checkout\n\t\t5 text field Card number\n\t\t6 button Pay now\n\t\t7 text Total $25.00').replace('The focused UI element is 1 text field Name','The focused UI element is 5 text field Card number');
const unseenTree = (body = 'text (selectable) Port Omega') => tree('\n' + Array.from({length:409},(_,i)=>`\t${i+4} ${i===408?body:'text Spacer '+i}`).join('\n'));
async function worker(t, inspectHelperCall, dispatch) {
  let readId = 0;
  const sent = [];
  const driver = { async request(method, params) {
    sent.push({ method, params: structuredClone(params) });
    if (dispatch) { const reply = await dispatch(method, params); if (reply) return reply; }
    return { window: initial, text: tree(), readId: ++readId, delivery: 'sent-unverified' };
  }, async restart() {}, async close() {} };
  const repl = createMacReplClient({ platform: 'darwin', driver, admit: () => true, inspectHelperCall,
    environment: () => ({ LANE_FIXTURE: '1' }) });
  t.after(() => repl.close());
  const js = code => repl.execute({ code });
  assert.equal((await js(`var app = await cua.getApp('TextEdit', {emit:false}); var h = (${formFixture.toString()})({Name:{},Email:{},Later:{}}, app); void 0;`)).isError, false);
  return { repl, js, sent, actions: () => sent.filter(row => row.method !== 'getApp') };
}

const cases = [
  ['payment after page change and once bound to one read', async (t, variant) => {
    const h = await fixture(t, { completeReads: true, request(method, params, { text }) {
      if (method === 'setValue') {
        const [number, value] = params.args;
        h.setText(text.replace(new RegExp(`(\\t${number} text field \\(settable\\) Description: [^,\\n]+)(?:, Value: [^\\n]*)?`),
          (_line, label) => `${label}, Value: ${value}`));
      }
    } });
    // E2 requires the fresh field to show the helper's exact write. The old
    // fake left Name unchanged, so the second setValue correctly went stale.
    h.setText(tree().replaceAll('text field Name', 'text field (settable) Description: Name')
      .replace('text field Email', 'text field (settable) Description: Email'));
    await h.acquire();
    await h.step('setValue', [1, 'Ada']); await h.step('setValue', [2, 'a@example.test']);
    const deliverPaymentRead = async target => {
      target.setText(paymentTree());
      const reply = await target.acquire();
      await target.deliverAcquisition(reply);
      return reply.readId;
    };
    h.nextCell();
    await deliverPaymentRead(h);
    h.nextCell();
    mutate(h, variant);
    await denied(h, h.inspect(helperInspection('fillForm','pressKey',h.params(['Return']))), 'PAYMENT_REQUIRED', [['setValue',1,'Ada'],['setValue',2,'a@example.test']]);
    assert.equal(h.cards.length, 1);
    const once = await fixture(t, { completeReads: true, paymentChoice: 'once' });
    once.nextCell();
    const firstRead = await deliverPaymentRead(once);
    once.nextCell();
    mutate(once, variant);
    const proposal = helperInspection('fillForm','pressKey',once.params(['Return']));
    assert.equal(proposal.params.readId, firstRead);
    assert.equal(await once.inspect(proposal), true);
    assert.equal(await once.inspect(proposal), true);
    assert.equal(once.cards.length, 1, 'rechecking the same worker read reuses its once card');
    // Retain helper state here to prove read binding independently of cell
    // cleanup. A cached read id must not reuse the first read's allowance.
    const nextRead = await deliverPaymentRead(once);
    assert.notEqual(nextRead, firstRead);
    assert.equal(await once.inspect(helperInspection('fillForm','pressKey',once.params(['Return']))), true);
    assert.equal(once.cards.length, 2, 'a new delivered read requires its own card');
    assert.deepEqual(actions(once), []);
  }],
  ['thrown inspector is terminal and suppresses fill fallback', async t => {
    const h = await worker(t, () => { throw Error('unseen private value'); });
    const result = await h.js('await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"},{label:"Email",value:"later"}]);');
    assert.equal(result.isError,true); assert.match(resultText(result),/MAC_SAFETY_UNAVAILABLE/);
    assert.doesNotMatch(resultText(result),/unseen private value/); assert.deepEqual(h.actions(),[]);
  }],
  ['every truthy non-true inspector result refuses', async t => {
    for (const answer of [1,'true',{}, {then:undefined},undefined]) {
      const h = await worker(t,()=>answer);
      const result = await h.js('await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"}]);');
      assert.equal(result.isError,true); assert.match(resultText(result),/active safety policy/); assert.deepEqual(h.actions(),[]);
    }
  }],
  ['revoke and once decline between steps prevent dispatch', async t => {
    const h = await fixture(t); await h.step(); await h.safety.revoke([initial.bundleId]);
    await denied(h,h.step(),'APP_NOT_ACQUIRED',[['click',3]]);
    let approvals = 0;
    const once = await fixture(t,{approvalScope:'once',approve:()=>++approvals<2});
    await once.step();
    await denied(once,once.acquire(),'APP_DECLINED',[['click',3]]);
    assert.equal(approvals,2);
  }],
  ['clipboard steps refuse with no write request', async (t,variant) => {
    for (const [method,args] of [['paste',['private']],['pressKey',['cmd+c']],['pressKey',['cmd+x']],
      ['pressKey',['cmd+v']],['pressKey',['shift+Insert']],['performSecondaryAction',[3,'Copy']],['performSecondaryAction',[3,'Cut']]]) {
      const h = await fixture(t); mutate(h,variant);
      // CB1H rejects Copy/Cut secondary actions at retained-number admission,
      // before the relay policy. The other forms reach HL1's clipboard rule.
      const code = method === 'performSecondaryAction' ? 'ACTION_UNSUPPORTED' : 'CLIPBOARD_CHANGED';
      const before = h.requests.length;
      const refuse = async operation => {
        await assert.rejects(operation, { code, delivery: 'not-sent', retry: 'safe',
          ...method === 'performSecondaryAction' ? { clipboard: 'untouched' } : {} });
        assert.deepEqual(actions(h), []);
        if (method === 'performSecondaryAction') assert.equal(h.requests.length, before);
      };
      await refuse(h.inspect(helperInspection('fillForm',method,h.params(args))));
      await refuse(h.step(method,args));
      // Dispatch must refuse too, even without a helper inspection or tag.
      await refuse(h.safety.request(method,h.params(args),h.context()));
    }
  }],
  ['helper passes the latest person token and stops on a native interruption', async (t,variant) => {
    let human = false, firstToken;
    const h = await fixture(t,{ request(method,params) {
      if (method === 'personState') { const token = human ? 'new-person' : 'start-person'; firstToken ??= token;
        return {window:initial,token,personTookOver:false}; }
      if (method === 'pressKey' && human && params.personToken === 'new-person')
        throw Object.assign(Error('PERSON_TOOK_OVER'),{code:'PERSON_TOOK_OVER',delivery:'not-sent'});
    }});
    await h.step('pressKey',['Home']); human = true; mutate(h,variant);
    await denied(h,h.step('pressKey',['End']),'PERSON_TOOK_OVER',[['pressKey','Home'],['pressKey','End']]);
    // The request log records the refused native boundary too. It has no delivered input.
    assert.equal(h.actions().at(-1).params.personToken,'new-person');
  }],
  ['second cell refuses while first cell is pending', async t => {
    let enter,release;
    const entered = new Promise(resolve=>{enter=resolve;});
    const h = await worker(t,()=>{enter();return new Promise(resolve=>{release=resolve;});});
    const first = h.js('await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"}]);');
    await entered;
    const result = await h.js('await app.click(3);');
    assert.equal(result.isError,true); assert.match(resultText(result),/REPL_BUSY/);
    assert.deepEqual(h.actions(),[]); release(true); assert.equal((await first).isError,false);
    assert.deepEqual(h.actions().map(row=>row.method),['setValue']);
    const parent = await fixture(t), forwarded = [];
    parent.streams[2].on('data', bytes => forwarded.push(JSON.parse(bytes)));
    const request = id => parent.streams[0].write(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',
      params:{name:'js',arguments:{code:'await app.pressKey("Home");'}}})+'\n');
    request(100);
    const refused = new Promise(resolve=>parent.streams[1].once('data',bytes=>resolve(JSON.parse(bytes))));
    request(101);
    // Give either the relay refusal or the broken forwarding path one event turn.
    const reply = await Promise.race([refused,new Promise(resolve=>setImmediate(()=>resolve(undefined)))]);
    assert.equal(forwarded.length,1,'second cell must not reach the runtime server');
    assert.equal(reply?.id,101); assert.equal(reply.result.isError,true);
    assert.match(resultText(reply.result),/another call in this session is pending\./);
    assert.deepEqual(actions(parent),[]);
  }],
  ['untagged actions get payment and clipboard checks', async (t,variant) => {
    for (const [method,args,code,setup] of [
      ['pressKey',['Return'],'PAYMENT_REQUIRED',h=>h.setText(paymentTree())],
      ['pressKey',['cmd+c'],'CLIPBOARD_CHANGED',()=>{}],
    ]) {
      const h = await fixture(t); setup(h); await h.acquire(); mutate(h,variant);
      await denied(h,h.safety.request(method,h.params(args),h.context()),code);
    }
  }],
  ['forged valid tag only adds the helper restrictions', async t => {
    const h = await fixture(t); await h.step();
    h.setText(paymentTree()); await h.acquire();
    await denied(h,h.step('pressKey',['Return'],{},'fillForm'),'PAYMENT_REQUIRED',[['click',3]]);
    assert.equal(h.cards.length,1);
  }],
  ['unknown helper and non-array args refuse before inspection', async t => {
    const h = await fixture(t);
    for (const proposal of [helperInspection('reorder','click',h.params()),
      {helper:'fillForm',method:'click',params:Object.freeze({...h.params(),args:{target:3}}),code:'await app.click(3);'}])
      await denied(h,h.inspect(proposal),'INVALID_PARAMS');
  }],
  ['canonical check refuses selectors string numbers prototypes and getters', async t => {
    const h = await fixture(t);
    for (const target of [{id:'x'},{label:'Pay'},'3']) {
      // The code agrees with the literal proposal. Only its target is invalid.
      const proposal = helperInspection('fillForm','click',h.params([target]));
      assert.throws(() => validateHelperInspection(proposal), {code:'INVALID_PARAMS'});
      await denied(h,h.inspect(proposal),'INVALID_PARAMS');
    }
    for (const target of [Object.create({id:'x'}),{get id(){throw Error('getter ran');}}]) {
      const params = Object.freeze({...h.params(),args:Object.freeze([target])});
      const proposal = Object.freeze({helper:'fillForm',method:'click',params,code:'await app.click(3);'});
      await denied(h,h.inspect(proposal),'INVALID_PARAMS');
    }
  }],
  ['worker supplied clean tree cannot hide parent payment', async (t,variant) => {
    const h = await fixture(t); h.setText(paymentTree()); await h.acquire(); mutate(h,variant);
    const proposal = {...helperInspection('fillForm','pressKey',h.params(['Return'])),text:tree(),latestText:tree()};
    await denied(h,h.inspect(Object.freeze(proposal)),'PAYMENT_REQUIRED'); assert.equal(h.cards.length,1);
  }],
  ['reset or turn end while inspector awaits prevents old dispatch', async (t,variant) => {
    for (const end of ['reset','endTurn']) {
      let release,enter; const entered=new Promise(resolve=>{enter=resolve;});
      const h = await fixture(t,{paymentChoice:'once'}); h.setText(paymentTree());
      h.runtimePolicy.inspectHelperStep = new Proxy(h.runtimePolicy.inspectHelperStep,{async apply(fn,self,args){
        enter(); await new Promise(resolve=>{release=resolve;}); return Reflect.apply(fn,self,args);
      }});
      mutate(h,variant);
      const operation=h.step('pressKey',['Return']); const caught=operation.catch(error=>error);
      await entered; await h.safety[end](); release();
      assert.equal((await caught).code,'REPL_CELL_ENDED'); assert.deepEqual(actions(h),[]);
    }
  }],
  ['caught helper refusal permits a separately checked direct action', async t => {
    const h = await worker(t,()=>false);
    const result = await h.js('try { await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"}]); } catch {} await app.click(3);');
    const text = resultText(result);
    assert.match(text,/1 fillForm\(1\) stopped MAC_SAFETY_UNAVAILABLE/);
    assert.doesNotMatch(text,/\bAda\b/);
    assert.match(text,/2 click\(3\) sent-unverified/);
    assert.deepEqual(h.actions().map(row=>[row.method,...row.params.args]),[['click',3]]);
  }],
  ['pause between helper steps refuses the next input on Mac and Windows', async t => {
    for (const platform of ['Mac','Windows']) for (const resume of [false,true]) {
      await t.test(`${platform}, resume=${resume}`, async t => {
        const pause=createSessionPause();
        const h=platform==='Mac' ? await fixture(t,{relayOptions:{pause}}) : await windowsPauseFixture(t,pause);
        await h.step('pressKey',['Home']);
        pause.set(true); if (resume) pause.set(false);
        await assert.rejects(h.step('pressKey',['End']),{code:'PAUSED',message:PAUSED_NOTE,delivery:'not-sent'});
        assert.deepEqual(actions(h),[['pressKey','Home']]);
      });
    }
  }],
];

async function windowsPauseFixture(t,pause,createSafety=createWindowsSafety) {
  const window=structuredClone(fakeWindows[0]), requests=[];
  let readId=0, runtimePolicy, cell=1;
  const text=`Window: "${window.title}", App: ${window.app}.\n0 standard window ${window.title}\n\t1 text field Name`;
  const driver={async request(method,params){
    requests.push({method,params:structuredClone(params)});
    if(method==='getState') return {windows:[window]};
    if(method==='verifyWindowIdentity') return {window};
    return {window,text,readId:++readId,delivery:'sent-unverified'};
  }};
  const streams=Array.from({length:4},()=>new PassThrough()); streams.forEach(s=>s.resume());
  const relay=createRelay({clientIn:streams[0],clientOut:streams[1],serverIn:streams[2],serverOut:streams[3],
    nativeWindows:true,nativeSession:{setPolicy(value){runtimePolicy=value;}},pause,idleTurnEndMs:0,changeReview:false});
  const safety=createSafety({driver,approve:()=>true,lease:{acquire:()=> 'lease',renew(){},release(){},close(){}}});
  safety.setPolicy(runtimePolicy);
  t.after(async()=>{safety.close();await relay.close();streams.forEach(s=>s.destroy());});
  await safety.request('getApp',{selector:window.app},{cell});
  return {safety,runtimePolicy,requests,actions:()=>requests.filter(r=>r.method==='pressKey'),
    nextCell(){safety.finishCell(cell);cell++;},
    step(method,args){return safety.request(method,{windowId:window.windowId,processStart:window.processStart,readId,args},{cell});}};
}

for (const platform of ['Mac', 'Windows']) test(`${platform} dispatcher refuses a policy without a callable pause check`, async t => {
  const h = platform === 'Mac' ? await fixture(t) : await windowsPauseFixture(t, createSessionPause());
  for (const checkPause of [undefined, null, true]) await t.test(String(checkPause), async () => {
    h.safety.setPolicy({ ...h.runtimePolicy, checkPause });
    const before = h.requests.length;
    await assert.rejects(h.step('pressKey', ['Home']), {
      code: platform === 'Mac' ? 'MAC_SAFETY_UNAVAILABLE' : 'WINDOWS_SAFETY_UNAVAILABLE',
    });
    assert.equal(h.requests.length, before, 'a missing pause check must refuse before driver access');
    assert.deepEqual(actions(h), []);
  });
});

async function bindingCase(t,kind,options={}) {
  const h=await fixture(t,{...options,request(method,params){
    if(params.windowId===initial.windowId){
      if(method==='verifyWindowIdentity') return {window:initial};
      if(method==='getAXState') return {window:initial,text:tree(),readId:500};
      if(method==='pressKey') return {window:initial,text:tree(),readId:501,delivery:'sent-unverified'};
    }
  }});
  if(kind==='never-acquired') {
    // Use a key step, so retained element checks cannot hide a wrong binding.
    await denied(h,h.step('pressKey',['Home'],{windowId:'999',readId:500},'fillForm',
      {beforeRequest:undefined}),'APP_NOT_ACQUIRED');
    return;
  }
  h.patch({windowId:'102',title:'Other'});h.setText(tree('',{...initial,title:'Other'}));
  await h.deliverAcquisition(await h.acquire());
  const p={windowId:initial.windowId,processStart:initial.processStart,readId:500};
  await h.step('pressKey',['Home'],p,'fillForm',{beforeRequest:undefined});
  assert.deepEqual(h.actions().map(r=>r.params.windowId),['101']);
}
for(const kind of ['never-acquired','acquired-with-other-leaseWindow'])
  test(`product binding: ${kind}`,t=>bindingCase(t,kind));


test('dispatch checks the approved process even with helper inspection stubbed', async t => {
  const h = await fixture(t);
  h.safety.inspectHelperCall = async () => true;
  await h.step('pressKey',['Home']);
  h.patch({ pid: initial.pid + 1 });
  await denied(h, h.step('pressKey',['End']), 'IDENTITY_CHANGED', [['pressKey','Home']]);
});

test('a native takeover before helper dispatch posts nothing', async t => {
  let takeover = false;
  const h = await fixture(t, { request(method) {
    if (method === 'personState' && takeover)
      throw Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent' });
  } });
  h.safety.inspectHelperCall = async () => true;
  await h.step('pressKey',['Home']);
  takeover = true;
  await denied(h, h.step('pressKey',['End']), 'PERSON_TOOK_OVER', [['pressKey','Home']]);
});

for(const kind of ['selector','string-number']) test(`case 19 catches deleted ${kind} validation in product`,async t=>{
  const {validateHelperInspection:broken}=await productModule('repl/helpers.mjs',s=>kind==='selector'
    ? s.replace("if (!['typeText', 'paste', 'pressKey'].includes(method) && !target(args[0]) || method === 'drag' && !target(args[1])) invalid();",'')
    : s.replace('const { method, args } = normalizeMacAction(proposal.method, proposal.params.args);',
      'const { method } = normalizeMacAction(proposal.method, proposal.params.args); const args = proposal.params.args;')
      .replace('Number.isSafeInteger(value) && value >= 0 ||',"typeof value === 'string' && /^\\d+$/.test(value) || Number.isSafeInteger(value) && value >= 0 ||"));
  const target=kind==='selector'?{id:'x'}:'3';
  const proposal=helperInspection('fillForm','click',{windowId:'101',processStart:initial.processStart,readId:1,args:[target]});
  assert.throws(()=>validateHelperInspection(proposal),{code:'INVALID_PARAMS'});
  assert.equal(broken(proposal),true,'otherwise-correct code reaches the deleted target check');
  assert.throws(()=>assert.throws(()=>broken(proposal),{code:'INVALID_PARAMS'}),{code:'ERR_ASSERTION'});
  t.diagnostic(`${kind} product validation deleted: case 19 assertion fails with Missing expected exception`);
});

test('a paused helper keeps the existing user notice through the worker and stops fallback',{ skip: replWorkerSkip }, async t=>{
  const pause=createSessionPause(), h=await fixture(t,{relayOptions:{pause}});
  const w=await worker(t,proposal=>h.inspect(proposal)); pause.set(true);
  const result=await w.js('await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"},{label:"Email",value:"later"}]);');
  assert.equal(result.isError,true); assert.ok(resultText(result).includes(PAUSED_NOTE),resultText(result));
  assert.match(resultText(result),/fillForm stopped \(PAUSED\)/);
  assert.deepEqual(w.actions(),[]); assert.deepEqual(actions(h),[]);
});

test('an outer cell paused and resumed before its first helper input stays cancelled',async t=>{
  const pause=createSessionPause(),h=await fixture(t,{relayOptions:{pause}});
  const forwarded=new Promise(resolve=>h.streams[2].once('data',resolve));
  h.streams[0].write(JSON.stringify({jsonrpc:'2.0',id:'pending-native-cell',method:'tools/call',
    params:{name:'js',arguments:{code:'await app.pressKey("Home");'}}})+'\n');
  await forwarded;pause.set(true);pause.set(false);
  await denied(h,h.step('pressKey',['End']),'PAUSED');
});

async function dispatchPauseCase(t,platform,createSafety) {
  const pause=createSessionPause();
  const h=platform==='Mac'?await fixture(t,{relayOptions:{pause},createSafety}):await windowsPauseFixture(t,pause,createSafety);
  await h.step('pressKey',['Home']);
  // Return a valid policy verdict and then pause at the await boundary. Only
  // the dispatcher's final check can stop the native request in this case.
  const before=h.runtimePolicy.beforeAction;
  h.runtimePolicy.beforeAction=async function(...args){
    const answer=await before.apply(this,args); pause.set(true); pause.set(false); return answer;
  };
  if(platform==='Mac') h.safety.inspectHelperCall=async()=>true;
  await assert.rejects(h.step('pressKey',['End']),{code:'PAUSED',message:PAUSED_NOTE,delivery:'not-sent'});
  assert.deepEqual(actions(h),[['pressKey','Home']]);
}
for(const platform of ['Mac','Windows']) {
  test(`pause during ${platform} dispatch policy wait refuses native input`,t=>dispatchPauseCase(t,platform));
  test(`pause assertion fails when ${platform} product final checkpoint is deleted`,async t=>{
    const module=await productModule(platform==='Mac'?'mac-safety.mjs':'windows-driver/safety.mjs',s=>
      platform==='Mac' ? s.replace('        runtimePolicy.checkPause(context.cell);','') : s.replace('policy.checkPause(context.cell);',''));
    await assert.rejects(()=>dispatchPauseCase(t,platform,module[platform==='Mac'?'createMacSafety':'createWindowsSafety']),error=>{
      assert.equal(error.code,'ERR_ASSERTION');
      t.diagnostic(`${platform} final product pause check deleted: ${error.message.split('\n')[0]}`);return true;
    });
  });
}

for(const platform of ['Mac','Windows']) test(`cell end discards the ${platform} pause checkpoint after resume`,async t=>{
  const pause=createSessionPause();
  const h=platform==='Mac'?await fixture(t,{relayOptions:{pause}}):await windowsPauseFixture(t,pause);
  await h.step('pressKey',['Home']);pause.set(true);pause.set(false);
  await assert.rejects(h.step('pressKey',['End']),{code:'PAUSED'});
  await h.nextCell();
  await h.step('pressKey',['End']);
  assert.deepEqual(actions(h),[['pressKey','Home'],['pressKey','End']]);
});

// Broken variants act only on the fake's policy, driver or delivery boundary.
// The same case assertions run unchanged; no product file is patched.
function mutate(h, variant, rules) {
  if (!variant) return;
  if (variant === 1) h.inspect=async()=>true;
  if (variant === 2) {
    const cache=new Map([['fillForm',true]]),inspect=h.inspect;
    h.inspect=async proposal=>cache.has(proposal.helper)?cache.get(proposal.helper):
      (cache.set(proposal.helper,await inspect(proposal)),cache.get(proposal.helper));
  }
  if (variant === 3) {
    const original=h.snapshots.findLast(row=>row.window.windowId==='101');
    h.inspect=proposal=>h.runtimePolicy.inspectHelperStep(helperInspection(proposal.helper,proposal.method,
      {...proposal.params,windowId:'101',readId:original.readId}),
      {window:original.window,text:original.text,before:original.text,readId:original.readId,personToken:'fake',cell:1,isActive:()=>true});
  }
  if (variant === 4) {
    const inspect=h.runtimePolicy.inspectHelperStep;
    h.runtimePolicy.inspectHelperStep=(proposal,context)=>inspect.call(h.runtimePolicy,proposal,{...context,isActive:()=>true});
    // A broken fake dispatcher also ignores its liveness callback after await.
    h.safety.reset=()=>{}; h.safety.endTurn=()=>{};
  }
  if (variant === 5) {
    const request=h.safety.request;
    h.safety.request=(method,params,context)=>context.helper===undefined
      ? h.driver.request(method,params):request.call(h.safety,method,params,context);
  }
  if (variant === 6) {
    const last=h.snapshots.at(-1); h.reads.endCell([{type:'text',text:last.text}],[last]);
  }
  if (variant === 7) {
    const before=h.runtimePolicy.beforeAction;
    h.runtimePolicy.beforeAction=(action,context)=>['paste','pressKey','performSecondaryAction'].includes(action.method)
      ? {args:action.args,personToken:action.personToken}:before.call(h.runtimePolicy,action,context);
  }
  if (variant === 8) {
    const request=h.driver.request; h.driver.request=(method,params)=>request(method,{...params,personToken:'start-person'});
  }
  if (variant === 9) { const analyze=rules.analyze; rules.analyze=function(...args){this.tails.clear();return analyze.apply(this,args);}; }
  if (variant === 10) {
    let read; const inspect=h.runtimePolicy.inspectHelperStep;
    h.runtimePolicy.inspectHelperStep=(proposal,context)=>{
      read??=proposal.params.readId;
      return inspect.call(h.runtimePolicy,helperInspection(proposal.helper,proposal.method,{...proposal.params,readId:read}),{...context,readId:read});
    };
  }
  if (variant === 11) {
    const before=h.runtimePolicy.beforeAction;
    h.runtimePolicy.beforeAction=(action,context)=>before.call(h.runtimePolicy,{...action,helper:'fillForm'},context);
  }
  if (variant === 12) {
    const inspect=h.inspect; h.inspect=async(...args)=>{try{return await inspect(...args);}catch(error){throw Object.assign(Error(error.message+' PRIVATE-MARKER'),{code:error.code});}};
  }
}

const byNumber = new Map([1,7,8,10,12,13,15,16,17,18,19,21,22,23,25].map((number, index) => [number, cases[index]]));
assert.equal(byNumber.size, cases.length);
for (const [number,[name,run]] of byNumber) test(`case ${String(number).padStart(2,'0')}: ${name}`,
  { skip: [7,8,15,23].includes(number) && replWorkerSkip }, t=>run(t));

const variants = [[1,[1,12,21]],[2,[1]],[4,[22]],[5,[16]],[7,[12]],[8,[13]],[10,[1]]];
for (const [variant,numbers] of variants) test(`broken variant ${variant} is caught on cases ${numbers.join(',')}`,async t=>{
  for (const number of numbers) {
    const run=byNumber.get(number)[1];
    await assert.rejects(()=>run(t,variant),error=>{
      assert.equal(error.code,'ERR_ASSERTION', 'the case must fail its behavioral assertion');
      t.diagnostic(`variant ${variant}, case ${number||'private-refusal'}: caught (${error.message.split('\n')[0]})`);
      return true;
    });
  }
});


test('relay runtime wiring admits picker input after paging', { skip: replWorkerSkip }, async t => {
  let readId=0, position=0, selected;
  const requests=[];
  const names=['Port Alpha','Port Beta','Port Delta','Port Epsilon','Port Gamma','Port Zeta'];
  const state=()=> 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n\t1 list Places\n'+
    names.slice(position,position+3).map((name,i)=>`\t\t${i+2} text (${selected===name?'selected':'selectable'}) ${name}`).join('\n')+
    '\nThe focused UI element is 1 list Places';
  const driver={async request(method,params){
    requests.push({method,params:structuredClone(params)});
    if(method==='resolveApp') return {app:{id:initial.bundleId,name:initial.app,pid:initial.pid,processStart:initial.processStart},windows:[initial]};
    if(method==='verifyWindowIdentity') return {window:initial};
    if(method==='personState') return {window:initial,token:'start-person',personTookOver:false};
    if(method==='rendererRestore') return {restored:true,token:params.args[0].lease.token};
    if(method==='pressKey') position=params.args[0]==='Page_Down'?3:0;
    if(method==='click') selected=names[position+params.args[0]-2];
    return {window:initial,text:state(),readId:++readId,delivery:'sent-unverified'};
  },async close(){},async restart(){}};
  const input=new PassThrough(),output=new PassThrough(),pending=new Map(); let next=0,buffer='';
  output.setEncoding('utf8').on('data',bytes=>{buffer+=bytes;for(let end;(end=buffer.indexOf('\n'))>=0;){
    const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);pending.get(message.id)?.(message.result);pending.delete(message.id);
  }});
  const runtime=await runFixtureRuntime({input,output,signals:new EventEmitter(),driver,inputRegistrar:registrar(driver),
    lease:{acquire:()=> 'fixture',renew(){},grant:()=>({token:'fixture'}),renewGrant(){},release(){},close(){}},
    policy:()=>({allow:true}),permissions:{app(){},page(){},sitesLimited:()=>false},
    targetParents: () => [1], ancestry:()=>[{pid:500,path:'/fixture/host'}],allowForbidden:()=>false,ownHostPid:()=>false,
    ask:async()=> 'accept',approvalStorage:{load:()=>({}),live:()=>({list:()=>[],allows:()=>false})},grantAudit(){},
    replOptions:{environment:()=>({LANE_FIXTURE:'1'})},relayOptions:{idleTurnEndMs:0},
  });
  t.after(()=>runtime.close());
  const js=code=>new Promise(resolve=>{const id=++next;pending.set(id,resolve);input.write(JSON.stringify({jsonrpc:'2.0',id,
    method:'tools/call',params:{name:'js',arguments:{code}}})+'\n');});
  assert.equal((await js('var app = await cua.getApp("TextEdit");')).isError,false);
  const seen=await js('nodeRepl.write(await app.pickFromList("Port Beta"));');
  assert.equal(seen.isError,false,resultText(seen));
  assert.deepEqual(requests.filter(row=>row.method==='click').map(row=>row.params.args),[[3]]);
  const unseen=await js('await app.pickFromList("Port Gamma");');
  assert.equal(unseen.isError,false,resultText(unseen));
  assert.deepEqual(requests.filter(row=>['click','pressKey'].includes(row.method)).map(row=>[row.method,...row.params.args]),
    [['click',3],['pressKey','Page_Down'],['click',3]]);
});

test('a once card decision admits its inspected payment step and spends the allowance', async t => {
  const h = await fixture(t, { paymentChoice: 'once' }); h.setText(paymentTree()); await h.acquire();
  await h.step('pressKey', ['Return']);
  assert.equal(h.cards.length, 1);
  assert.deepEqual(actions(h), [['pressKey','Return']]);
  await h.step('pressKey', ['Return']);
  assert.equal(h.cards.length, 2);
  assert.deepEqual(actions(h), [['pressKey','Return'],['pressKey','Return']]);
});

test('cell end clears the helper binding and permits another helper in a later cell', async t => {
  const h = await fixture(t);
  await h.step('pressKey', ['Home'], {}, 'fillForm');
  h.nextCell();
  await h.step('pressKey', ['End'], {}, 'pickFromList');
  assert.deepEqual(actions(h), [['pressKey','Home'],['pressKey','End']]);
});

test('the same card answer cannot grant a second payment step', async t => {
  const answer = Promise.resolve('once');
  const h = await fixture(t, { relayOptions: { paymentCard: { ask: () => answer } } });
  h.setText(paymentTree()); await h.acquire();
  await h.step('pressKey', ['Return']);
  await denied(h, h.step('pressKey', ['Return']), 'PAYMENT_REQUIRED', [['pressKey','Return']]);
});

test('a target interruption in helper inspection tells the model to read again and continue', { skip: replWorkerSkip }, async t => {
  const w = await worker(t, async () => { throw Object.assign(Error('provider text'), {
    code: 'PERSON_TOOK_OVER', parentSafety: true, delivery: 'not-sent', retry: 'safe',
  }); });
  const result = await w.js('await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"}]);');
  assert.equal(result.isError, true);
  assert.match(resultText(result), /Read the window again, then continue from their change/);
  assert.match(resultText(result), /next=read-again/);
  assert.doesNotMatch(resultText(result), /stop-tell-user|provider text/);
  assert.deepEqual(w.actions(), []);
});

test('an unpriced purchase refusal preserves the manual-click instruction through helper inspection', { skip: replWorkerSkip }, async t => {
  const message = 'PAYMENT_REQUIRED: Ask the user to click this purchase control themselves. No click was sent.';
  const w = await worker(t, async () => {
    throw Object.assign(Error(message), { code: 'PAYMENT_REQUIRED', parentSafety: true, delivery: 'not-sent', retry: 'safe' });
  });
  const result = await w.js('await sleight.fillForm(h.tab,[{label:"Name",value:"Ada"}]);');
  assert.equal(result.isError, true);
  assert.ok(resultText(result).includes(message), resultText(result));
  assert.deepEqual(w.actions(), []);
});
