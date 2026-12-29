import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { validateHoverPlan, runHoverSmoke, main } from '../bench/glide-hover-smoke.mjs';
const plan=JSON.parse(readFileSync(new URL('../bench/hover-plans/glide-parity.json',import.meta.url)));
test('smoke plan fixes all three surfaces, window capture and pointer refusal',()=>{
  assert.equal(validateHoverPlan(plan).trials,3);
  for(const patch of [{realPointer:true},{capture:'display'},{trials:1},{stopLimitMs:501},{surfaces:['appkit']}])
    assert.throws(()=>validateHoverPlan({...plan,...patch}));
});
test('dry-run touches no backend or live dependencies',async()=>{
  assert.equal(await main(['--dry-run']),0);
});
test('live runner owns a concrete backend',()=>assert.ok(existsSync(new URL('../bench/glide-hover-smoke-backend.mjs',import.meta.url))));
for(const bad of [null,'pointer','focus','space','cleanup','stop']) test(`smoke ${bad??'successful'} evidence and child collection`,async()=>{
  let closed=0,trials=0;
  const backend={start:async()=>{},check:async()=>{},surface:async surface=>({available:surface!=='electron',reason:'Electron unavailable'}),
    trial:async(_fixture,options)=>{trials++;return {delivery:'sent-unverified',observedAlternateUI:true,pointerChanges:bad==='pointer'?1:0,
      focusChanges:bad==='focus'?1:0,spaceChanges:bad==='space'?1:0,cleanup:bad==='cleanup'?'unconfirmed':'confirmed',
      stop:options.stop,stopMs:bad==='stop'?501:10};},close:async()=>{closed++;return true;}};
  const result=await runHoverSmoke(plan,backend);
  assert.equal(result.passed,bad===null);
  assert.equal(closed,1);
  if(bad===null) assert.equal(trials,8);
});
test('cleanup errors retain the failed run and report unconfirmed collection',async()=>{
  const report=await runHoverSmoke(plan,{start:async()=>{throw Error('START_FAILED');},close:async()=>{throw Error('CLEANUP_FAILED');}});
  assert.equal(report.passed,false);assert.equal(report.cleanupConfirmed,false);assert.equal(report.failure,'START_FAILED');
});
