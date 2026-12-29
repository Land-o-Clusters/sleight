// Loaded only after --dry-run has returned. Owns compilers, fixture apps, the
// private engine, foreground witness, relay and all their cleanup.
import { mkdtemp, mkdir, readFile, writeFile, copyFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireLiveLock } from './live-lock.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { createHandClient } from '../plugins/sleight/lib/hand/client.mjs';
import { PreapprovedApps } from '../plugins/sleight/lib/preapproved.mjs';

export async function createHoverSmokeBackend(options) {
  if (process.platform !== 'darwin') throw Error('MACOS_REQUIRED');
  const output=resolve(options['--out']), ownerAway=resolve(options['--owner-away-file']);
  await access(ownerAway);
  await mkdir(output,{recursive:false,mode:0o700});
  const bank=await mkdtemp(join(tmpdir(),'sleight-gph2-live-'));
  const children=new Set(), apps=new Map(), leases=join(bank,'leases');
  let unlocked, runtime, driver, stopHost, cancelled=false, witness, lastWitness, serial=0, ownerWatch;
  const pending=new Map(), input=new PassThrough(), wire=new PassThrough();
  const check=async()=>{if(cancelled) throw Error('CANCELLED');await access(ownerAway);};
  const interrupt=()=>{cancelled=true;void driver?.stopHeld?.();};
  process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
  function own(command,args,extra={}) {
    const child=spawn(command,args,{stdio:['pipe','pipe','pipe'],...extra});
    child.collected=new Promise(resolve=>child.once('close',(code,signal)=>{children.delete(child);resolve({code,signal});}));
    child.on('error',()=>{});children.add(child);return child;
  }
  async function command(command,args) {
    const child=own(command,args);let error='';child.stderr.on('data',bytes=>{if(error.length<8192)error+=bytes;});
    child.stdout.resume();child.stdin.end();
    const timer=setTimeout(()=>child.kill('SIGKILL'),180000);
    try {const status=await child.collected;if(status.code!==0)throw Error(error||'BUILD_FAILED');}
    finally {clearTimeout(timer);}
  }
  async function finish(child) {
    if(!children.has(child))return true;
    child.stdin?.end();
    const timer=setTimeout(()=>child.kill('SIGTERM'),1000), hard=setTimeout(()=>child.kill('SIGKILL'),1500);
    try {await child.collected;return true;} finally {clearTimeout(timer);clearTimeout(hard);}
  }
  function request(method,params) {
    return new Promise((resolve,reject)=>{
      const id=++serial,timer=setTimeout(()=>{pending.delete(id);reject(Error('RUNTIME_TIMEOUT'));},10000);
      pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value);}});
      input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    });
  }
  const call=code=>request('tools/call',{name:'js',arguments:{code,timeout_ms:10000}});
  async function app(surface) {
    await check();
    if(apps.has(surface))return apps.get(surface);
    if(surface==='electron') {
      const electron=resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
      try{await access(electron);}catch{return {available:false,reason:'Electron is not installed locally; nothing installed'};}
      // Electron gets an isolated profile in this bank. No debugger or network.
      const child=own(electron,[resolve('bench/fixtures/glide-hover-electron.cjs'),'--user-data-dir='+join(bank,'electron-profile')]);
      child.stdout.resume();child.stderr.resume();apps.set(surface,{available:true,child,selector:'Electron'});
    } else {
      const dir=join(bank,`GPH2-${surface}.app`), mac=join(dir,'Contents','MacOS');await mkdir(mac,{recursive:true});
      await copyFile(join(bank,'fixture'),join(mac,'fixture'));
      const bundle='org.gph2.fixture.'+surface;
      await writeFile(join(dir,'Contents','Info.plist'),`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundleName</key><string>GPH2 ${surface}</string><key>CFBundleExecutable</key><string>fixture</string></dict></plist>`);
      await command('/usr/bin/codesign',['--force','--sign','-',dir]);
      const child=own(join(mac,'fixture'),[surface]);
      child.stderr.resume();
      if(surface==='foreground') {
        witness=child;createInterface({input:child.stdout}).on('line',line=>{try{lastWitness=JSON.parse(line);}catch{}});
      }
      const state={alternateVisible:false,alternate:0,default:0};
      if(surface!=='foreground') createInterface({input:child.stdout}).on('line',line=>{try{const value=JSON.parse(line);if(['alternate','default'].includes(value.action)){state[value.action]++;state.alternateVisible=value.alternateVisible;}}catch{}});
      apps.set(surface,{available:true,child,selector:bundle,state});
    }
    await sleep(400);return apps.get(surface);
  }
  return {
    async start() {
      await check();unlocked=await acquireLiveLock();
      ownerWatch=setInterval(()=>{void check().catch(interrupt);},20);
      const source=macDriverSource();
      const needle='hover ?? DriverHoverNative()';
      if(!source.includes(needle))throw Error('QUALIFICATION_ANCHOR_CHANGED');
      // Exact owned app/process checks still run in the parent. This staged
      // engine qualifies only the fixture identifier, never a user's app.
      const staged=source.replace(needle,'hover ?? DriverHoverNative(qualified: { bound, element in (bound.window["bundleId"] as? String) == "org.gph2.fixture.appkit" && element.identifier == "gph2-hover" })');
      await writeFile(join(bank,'engine.swift'),staged);
      for(const [sourceFile,binary] of [[join(bank,'engine.swift'),'engine'],[resolve('bench/fixtures/glide-hover-app.swift'),'fixture']])
        await command('/usr/bin/nice',['-n','20','/usr/bin/xcrun','swiftc','-module-cache-path',join(bank,'modules'),sourceFile,'-o',join(bank,binary)]);
      await app('appkit');await app('webkit');await app('foreground');
      stopHost=createHandClient();
      driver=createMacDriverClient({platform:'darwin',prepare:async()=>({status:'ready',build:/let driverBuild = "([a-f0-9]+)"/.exec(source)[1],spawn:({nonce})=>own(join(bank,'engine'),[],{env:{...process.env,SLEIGHT_DRIVER_NONCE:nonce}})}),
        stopControl:{begin:async(params,stop)=>{
          const result=await driver.request('verifyWindowIdentity',{windowId:params.windowId,processStart:params.processStart});
          return stopHost.beginGlideStop(result.window,stop);
        }}});
      const registrar=await prepareMacInputRegistrar(driver,/let driverBuild = "([a-f0-9]+)"/.exec(source)[1]);
      const list=new PreapprovedApps({version:1,apps:[]});
      runtime=await runOwnRuntime({input,output:wire,driver,inputRegistrar:registrar,leaseDirectory:leases,
        policy:app=>({allow:[...apps.values()].some(value=>value.child?.pid===app.pid)}),
        ancestry:()=>[{pid:process.pid,path:process.execPath}],targetParents:()=>[1],ownHostPid:()=>false,
        permissions:{app(){},page(){},sitesLimited:()=>false},
        approvalStorage:{load:()=>list,live:()=>({list:()=>[],allows:()=>false,launchTeam:()=>undefined}),add(){throw Error('PERSISTENT_APPROVAL_FORBIDDEN');}},
        ask:async()=> 'accept',grantAudit:()=>{},replOptions:{environment:()=>({})},relayOptions:{runtimeHandClient:stopHost,idleTurnEndMs:0}});
      createInterface({input:wire}).on('line',line=>{const message=JSON.parse(line);pending.get(message.id)?.resolve(message);pending.delete(message.id);});
      await request('initialize',{clientInfo:{name:'gph2-owned-fixture',version:'1'},capabilities:{}});
      await sleep(200);if(!lastWitness)throw Error('WITNESS_UNAVAILABLE');
    },check,
    async surface(surface) {const fixture=await app(surface);if(fixture.available)await app('foreground');return fixture;},
    async trial(fixture,{dwellMs,stop}) {
      await check();await driver.userPrompt?.();
      const before={...lastWitness};if(!(before.idle>=2))throw Error('PERSON_ACTIVE');
      const selector=JSON.stringify(fixture.selector);
      const acquired=await call(`var gphApp = await cua.getApp(${selector}, {launch:false});`);
      if(acquired.result?.isError)throw Error('FIXTURE_ACQUISITION_FAILED');
      const start=performance.now();let stoppedAt;
      const action=call(`await gphApp.hover({id:"gph2-hover"}, {waitMs:${dwellMs}});`);
      let timer;
      if(stop)timer=setTimeout(()=>{stoppedAt=performance.now();void driver.stopHeld();},350);
      let result;try{result=await action;}finally{clearTimeout(timer);}
      const end=performance.now();await sleep(30);const after={...lastWitness};
      const content=result.result?.content??[],text=content.filter(row=>row.type==='text').map(row=>row.text).join('\n');
      const image=content.find(row=>row.type==='image');
      if(image)await writeFile(join(output,`hover-${fixture.child.pid}-${Math.floor(start)}.${image.mimeType==='image/png'?'png':'jpg'}`),Buffer.from(image.data,'base64'),{flag:'wx',mode:0o600});
      const refused=result.result?.isError===true;
      const unsupported=refused&&/ACTION_UNSUPPORTED/.test(text);
      return {observedAlternateUI:false,delivery:refused?(unsupported?'not-sent':'unknown'):'sent-unverified',
        reason:refused?text.slice(0,1500):undefined,tooltip:image?'window capture saved, visual review required':'unobserved',
        css:'unobserved',menu:'unobserved',outsideWindow:'unobserved',
        pointerChanges:after.pointerChanges-before.pointerChanges,focusChanges:after.focusChanges-before.focusChanges,
        spaceChanges:after.spaceChanges-before.spaceChanges,
        cleanup:unsupported || fixture.state?.alternateVisible===false ? 'confirmed':'unconfirmed',
        fixtureActions:fixture.state?{...fixture.state}:undefined,
        stop:stoppedAt!==undefined,stopClock:'control-issued-to-terminal upper bound',stopMs:stoppedAt===undefined?undefined:end-stoppedAt,elapsedMs:end-start};
    },
    async close() {
      clearInterval(ownerWatch);
      process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
      let clean=true;
      try{await runtime?.close();}catch{clean=false;}
      try{await driver?.close();}catch{clean=false;}
      stopHost?.close();
      for(const child of [...children])try{await finish(child);}catch{clean=false;}
      if(children.size)clean=false;
      if(clean)await unlocked?.();
      return clean;
    },
    publish:report=>writeFile(join(output,'report.json'),JSON.stringify({...report,bank},null,2)+'\n',{flag:'wx',mode:0o600}),
  };
}
