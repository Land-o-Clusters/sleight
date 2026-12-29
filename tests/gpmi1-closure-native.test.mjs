import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync, spawn} from 'node:child_process';
import {macDriverSource, macDriverBuildInfo} from '../plugins/sleight/lib/mac-driver/build.mjs';
import {createMacDriverClient} from '../plugins/sleight/lib/mac-driver/client.mjs';
import {trackTemp} from '../scripts/temp-leftovers.mjs';

test('DP1 closure proof uses strict AX windows and leased process identity through the real client', {skip:process.platform !== 'darwin', timeout:300000}, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gpmi1-close-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let source=macDriverSource();
  if(process.env.GPMI1_CLOSURE_MUTANT) {
    const variants = {
      cg: ['windowCount += ownedCG.count','windowCount += 0'],
      'process-once': ['guard try !processRunning() else { throw DriverFault("IDENTITY_UNVERIFIED", site: .treeIdentityUnverified8) }',
        '/* broken: one exit sample is accepted */'],
    };
    const pair=variants[process.env.GPMI1_CLOSURE_MUTANT]; assert.ok(pair);
    assert.ok(source.includes(pair[0]),'native variant anchor'); source=source.replace(pair[0],pair[1]);
  }
  const info=macDriverBuildInfo(source), path=join(root,'driver.swift'), binary=join(root,'driver');
  await writeFile(path, source);
  const compile=cachedSwiftc('/usr/bin/xcrun',['swiftc','-D','SLEIGHT_DRIVER_FIXTURES','-module-cache-path',join(root,'modules'),path,'-o',binary],
    {timeout:240000,killSignal:'SIGKILL',encoding:'utf8',maxBuffer:65536});
  assert.equal(compile.status,0,compile.stderr);
  const expected={windowId:'7',processStart:'1.2',pid:42,bundleId:'test.fixture'};
  const recorded=JSON.parse(await readFile(new URL('./fixtures/gpmi1b-close-frequency.json',import.meta.url),'utf8'));
  assert.deepEqual(recorded.sessions,{'calculator-click':28,'textedit-save':13,'textedit-drag':13,'calculator-menu':14,'textedit-calculator':3});
  assert.equal(recorded.dp1Decisions,73); assert.equal(recorded.notCloseShortcut,60);
  assert.equal(recorded.closeCandidates.length,13);
  assert.equal(recorded.closeCandidates.filter(row=>row.observation.decision === 'skipped-read').length,13);
  for (const [name, patch, closed, quit = false] of [
    ['no AX windows', {axWindows:[]}, true],
    ['terminated leased process absent from inventory', {apps:[],closureProcessSamples:[
      {...expected,running:false},{...expected,running:false}]}, true, true],
    ['one exit sample followed by a live process', {closureProcessSamples:[
      {...expected,running:false},{...expected,running:true}]}, null],
    ['quit with an unsaved sheet', {axWindows:[{AXRole:'AXWindow',AXWindowNumber:7,children:[{AXRole:'AXSheet'}]}]}, false],
    ['different app exited', {closureProcessSamples:[
      {...expected,bundleId:'other.fixture',running:false},{...expected,bundleId:'other.fixture',running:false}]}, null],
    ['pid relaunched after exit', {apps:[{id:'test.fixture',name:'Fixture',pid:43,processStart:'2.3'}],closureProcessSamples:[
      {...expected,running:false},{...expected,running:false}]}, null],
    ['off-Space window', {axWindows:[{AXRole:'AXWindow',AXWindowNumber:7,onScreen:false}]}, false],
    ['minimized window', {axWindows:[{AXRole:'AXWindow',AXWindowNumber:7,AXMinimized:true}]}, false],
    ['off-screen window', {axWindows:[{AXRole:'AXWindow',AXWindowNumber:7}]}, false],
    ['another window', {axWindows:[{AXRole:'AXWindow',AXWindowNumber:8}]}, false],
    ['AX omitted another Space', {axWindows:[],closureCGWindows:[{kCGWindowOwnerPID:42,kCGWindowLayer:0,kCGWindowNumber:7}]}, false],
    ['AX omitted a panel', {axWindows:[],closureCGWindows:[{kCGWindowOwnerPID:42,kCGWindowLayer:3,kCGWindowNumber:8}]}, false],
    ['missing CG layer', {axWindows:[],closureCGWindows:[{kCGWindowOwnerPID:42}]}, false],
    ['unlisted AX child window', {axWindows:[],closureAXChildren:[{AXRole:'AXWindow'}]}, false],
    ['unlisted AX child sheet', {axWindows:[],closureAXChildren:[{AXRole:'AXSheet'}]}, false],
    ['AX child metadata failed', {axWindows:[],closureAXChildren:[{AXRole:'AXGroup',AXChildren:{axError:-25204}}]}, null],
    ['missing CG proof', {axWindows:[],closureCGWindows:null}, null],
    ['no AX proof', {}, null],
    ['replacement process', {axWindows:[],apps:[{id:'test.fixture',name:'Fixture',pid:42,processStart:'2.3'}]}, null],
  ]) await t.test(name, async () => {
    const fixture=join(root,name.replace(/[^A-Za-z0-9.-]/g,'-')+'.json');
    await writeFile(fixture,JSON.stringify({apps:[{id:'test.fixture',name:'Fixture',pid:42,processStart:'1.2'}],windows:[],closureAXChildren:[],closureCGWindows:[],...patch}));
    const client=createMacDriverClient({platform:'darwin',requiredMethods:['verifyWindowIdentity'],prepare:async()=>({status:'ready',build:info.build,
      spawn:({nonce})=>spawn(binary,['--fixture',fixture],{env:{...process.env,SLEIGHT_DRIVER_NONCE:nonce},stdio:['pipe','pipe','pipe']})})});
    try {
      const request=client.request('verifyWindowIdentity',{windowId:'7',processStart:'1.2',args:[expected]});
      if (closed === null) await assert.rejects(request,e=>['AX_UNAVAILABLE','IDENTITY_UNVERIFIED'].includes(e.code));
      else {
        const result=await request; assert.equal(result.closedLastWindow,closed);
        assert.equal(result.appQuit === true,quit);
        for(const key of Object.keys(expected)) assert.equal(result[key],expected[key]);
        assert.equal(result.match,'native-ax+leased-pid');
      }
    } finally {await client.close();}
  });
  t.diagnostic('Recorded metadata: 71 sessions, 73 decisions, 13 engine close candidates. These records contain no raw census, so they cannot measure a Glide skip rate.');
});
