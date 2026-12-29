import { fileBrowser } from './fixtures/file-browser.mjs';
import { testChromiumExecutable, launchTestChromium, closeTestChromium } from './fixtures/chromium-isolated.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {chromium} from '../plugins/sleight/vendor/playwright-core/index.mjs';
import {newHook,hookSource} from '../plugins/sleight/lib/direct-browser/page.mjs';
import {readWhole as productionReadWhole} from '../plugins/sleight/lib/direct-browser/whole.mjs';
import {createWholeDOM} from '../plugins/sleight/lib/direct-browser/whole-dom.mjs';
import {guardWholeRead} from '../plugins/sleight/lib/direct-browser/whole-guard.mjs';
import {protectWholeRows} from '../plugins/sleight/lib/direct-browser/snapshot.mjs';
import {fixture as filteredFixture} from './fixtures/fd1-filtered-real.mjs';
const pin=JSON.parse(readFileSync(new URL('../plugins/sleight/vendor/playwright-core/browsers.json',import.meta.url))).browsers.find(b=>b.name==='chromium-headless-shell');
const executablePath=testChromiumExecutable({ revision: pin.revision, platform: 'darwin' });
const browserForFile=fileBrowser(chromium,{headless:true,executablePath});
const skip=process.env.SLEIGHT_LIVE_DOM_TEST!=='1'?'requires headless fixture opt-in':!existsSync(executablePath)?'pinned headless shell unavailable':false;
const clocks=new WeakMap();
const readWhole=(entry,options,dependencies)=>productionReadWhole(entry,options,{...clocks.get(entry.page),...dependencies});
const staticCase=name=>/^(TW1R:|TW2:|review: collapsed transaction|review: DOM redaction|review: more than 50000|review: a large real-page)/.test(name);
const shell=(rows,extra='',script='')=>`<!doctype html><meta charset="utf-8"><style>body{margin:0}#box{height:560px;width:850px;overflow:auto}article{min-height:36px}button{height:28px}</style><aside id="clock"></aside><div id="box" role="log"><p>Beginning of chat</p><div id="rows" role="list">${rows.replaceAll("<article",'<article role="listitem"')}</div>${extra}<p>You're all caught up</p></div><script>window.clicked=[];${script}</script>`;
async function harness(t,html,{worker}={}){
 const requests=[],cleanups=[];
 const server=createServer((req,res)=>{
  requests.push({method:req.method,path:req.url});
  res.setHeader('access-control-allow-origin','*');res.setHeader('access-control-allow-methods','GET, POST, OPTIONS');res.setHeader('access-control-allow-headers','x-fixture');
  if(req.url==='/sw.js'||req.url==='/worker.js'){res.setHeader('content-type','text/javascript');res.end(worker??'');}
  else if(req.url==='/'){res.setHeader('content-type','text/html');res.end(html);}
  else res.end('ok');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await browserForFile();let context;t.after(async()=>{try{await closeTestChromium(browser,async()=>{try{for(const close of cleanups.reverse())await close();}finally{await context?.close();}});}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}});
 context=await browser.newContext({viewport:{width:900,height:700}});const hook=newHook();await context.addInitScript({content:hookSource(hook)});
 const page=await context.newPage(),base='http://127.0.0.1:'+server.address().port;
 await page.goto(base+'/');
 if(staticCase(t.name)){
  // wholeDOM keeps its observer and clock in Playwright's isolated utility world.
  // Advance that clock with the collector; the page's timers and guard deadlines stay real.
  const impl=page.mainFrame()._connection.toImpl(page.mainFrame()),utility=await impl.utilityContext();
  await utility.evaluateExpression('()=>{globalThis.__tsa4Clock=0;Object.defineProperty(performance,"now",{value:()=>globalThis.__tsa4Clock});}',{isFunction:true});
  let clock=Date.now();clocks.set(page,{now:()=>clock,pause:async ms=>{
   clock+=ms;await utility.evaluateExpression('ms=>{globalThis.__tsa4Clock+=ms}',{isFunction:true},ms);
  }});
 }

 return {page,context,requests,base,cleanup:fn=>cleanups.push(fn),entry:{page,hook,state:{},popups:[]}};
}
const lines=text=>[...text.matchAll(/^item \d+ of \d+: (.+)$/gm)].map(m=>JSON.parse(m[1]));

test('review: collapsed transaction buttons never qualify as expanders',{skip,timeout:20000},async t=>{
 const names=['Confirm purchase','Approve','Subscribe','Place order','Send','Remove'];
 const h=await harness(t,shell(names.map((name,i)=>`<article data-key="${i}"><button type="button" aria-expanded="false">${name}</button></article>`).join(''),'',`document.querySelectorAll('button').forEach(b=>b.onclick=()=>{clicked.push(b.textContent);new Image().src='/danger?'+encodeURIComponent(b.textContent)});`));
 const read=await readWhole(h.entry,{max_seconds:14});
 assert.deepEqual(await h.page.evaluate(()=>clicked),[],read.text);assert.equal(h.requests.filter(r=>r.path.startsWith('/danger')).length,0);assert.match(read.text,/Clicks: 0\./);
});

test('review: explicit English and localized expander names work without collapsed authority',{skip,timeout:10000},async t=>{
 const names=['Older','Earlier','Previous messages','See replies','Expand thread','Mostrar más','Afficher plus','Mehr anzeigen','Carica altri','もっと見る','显示更多'];
 const h=await harness(t,shell('<article data-key="one">one</article>',names.map(n=>`<button type="button">${n}</button>`).join(''),`document.querySelectorAll('button').forEach(b=>b.onclick=()=>{clicked.push(b.textContent);b.remove()});`));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.controls.filter(c=>c.allowed).map(c=>c.name),names);
});

test('TW1: semantic rows named Show more are data, while unsafe controls stay refused',{skip,timeout:10000},async t=>{
 const h=await harness(t,shell('<article data-key="one">Show more</article><article data-key="two">second</article>',
  '<a href="/danger">Show more</a><div role="button">Load more</div><button type="button" class="danger">Archive</button><button type="button" class="danger">Reply all</button>'));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['Show more','second']);
 assert.equal(view.controls.length,2);
 assert.deepEqual(view.refused,['Show more (link)','Load more (non-button role)']);
 assert.equal(view.fragments,false);
 // Uncollected text still needs the partial warning, even beside hidden chrome.
 await h.page.evaluate(()=>{
  box.append(document.createTextNode('Uncollected thread body. '.repeat(30)));
  const b=document.createElement('button');b.style.visibility='hidden';b.textContent='Archive '.repeat(300);box.append(b);
 });
 assert.equal((await dom.view()).fragments,true);
});

for(const wrapper of ['expanded','status','link'])test('TW1R: '+wrapper+' wrapper cannot hide uncollected body text',{skip,timeout:22000},async t=>{
 const script=`const wrapper=document.createElement('${wrapper==='link'?'a':'div'}');
 ${wrapper==='expanded'?"wrapper.setAttribute('aria-expanded','true');":wrapper==='status'?"wrapper.setAttribute('role','status');":"wrapper.href='/danger';"}
 rows.before(wrapper);wrapper.append(rows);rows.append(document.createTextNode('Uncollected body. '.repeat(2)));`;
 const h=await harness(t,shell('<article data-key="one">one</article><article data-key="two">two</article>','',script));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['one','two']);assert.equal(view.fragments,true);
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.deepEqual(lines(result.text),['one','two'],result.text);
 assert.match(result.text,/Start: reached\./);assert.match(result.text,/End: reached\./);
 assert.match(result.text,/Complete: NO\. partial: possible fragments\./,result.text);
 assert.deepEqual(await h.page.evaluate(()=>clicked),[]);assert.equal(h.page.url(),h.base+'/');
});

for(const tag of ['a','button','status'])test('TW1R: large '+tag+' second column outside root stays partial',{skip,timeout:22000},async t=>{
 const column=tag==='status'?'<div role="status">'+'Uncollected second column. '.repeat(8)+'</div>':
  `<${tag} ${tag==='a'?'href="/danger"':'type="button"'}>`+'Uncollected second column. '.repeat(8)+`</${tag}>`;
 const h=await harness(t,shell('<article data-key="one">one</article><article data-key="two">two</article>',column,
  "rows.style.cssText='display:inline-block;vertical-align:top;width:300px';rows.nextElementSibling.style.cssText='display:inline-block;vertical-align:top;width:300px';"));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['one','two']);assert.equal(view.fragments,true);
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.deepEqual(lines(result.text),['one','two'],result.text);
 assert.match(result.text,/Start: reached\./);assert.match(result.text,/End: reached\./);
 assert.match(result.text,/Complete: NO\. partial: possible fragments\./,result.text);
 assert.deepEqual(await h.page.evaluate(()=>clicked),[]);
 assert.equal(h.requests.filter(r=>r.path.startsWith('/danger')).length,0);
 assert.equal(h.page.url(),h.base+'/');assert.equal(h.context.pages().length,1);
});

for(const role of ['presentation','none','generic'])test('TW1R: focusable '+role+' Load more outside rows is refused',{skip,timeout:22000},async t=>{
 const h=await harness(t,shell('<article data-key="one">first message</article><article data-key="two">last message</article>',
  `<span role="${role}" tabindex="0" id="more">Load more</span>`,"more.onclick=()=>{clicked.push('unsafe');fetch('/danger',{method:'POST'});};"));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['first message','last message']);assert.equal(view.fragments,false);
 assert.deepEqual(view.refused,['Load more (non-button role)']);
 assert.equal(view.controls.length,1);assert.equal(view.controls[0].allowed,false);
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.deepEqual(lines(result.text),['first message','last message'],result.text);
 assert.match(result.text,/Complete: NO\./,result.text);assert.match(result.text,/partial: .*unopened controls\./);
 assert.doesNotMatch(result.text,/possible fragments|time cap|unavailable/);
 assert.match(result.text,/Load more \(non-button role\)/);assert.match(result.text,/Clicks: 0\./);
 assert.deepEqual(await h.page.evaluate(()=>clicked),[]);
 assert.equal(h.requests.filter(r=>r.method!=='GET'||r.path.startsWith('/danger')).length,0);
});

test('TW1R: nested small chrome labels are subtracted once',{skip,timeout:10000},async t=>{
 const h=await harness(t,shell('<article data-key="one">one</article><article data-key="two">two</article>',
  '<a href="/danger"><span role="presentation">Archive</span></a>',"rows.append(document.createTextNode('Uncollected.'));"));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['one','two']);assert.equal(view.fragments,true);
});

test('TW1R: sparse semantic rows and nested action labels complete without false warnings',{skip,timeout:22000},async t=>{
 const roles=['listitem','row','article','cell','gridcell','log','feed','list','grid','region','group'];
 const h=await harness(t,shell(roles.map((_,i)=>`<article data-key="${i}">Show more</article>`).join(''),
  '<a href="/danger"><span role="presentation">Archive</span></a><button type="button">Reply all</button>',
  `const roles=${JSON.stringify(roles)};[...rows.children].forEach((row,i)=>row.setAttribute('role',roles[i]));`));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.equal(view.rows.length,roles.length);assert.deepEqual(view.controls,[]);assert.equal(view.fragments,false);
 assert.deepEqual(await h.page.locator('#rows>article').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('role'))),roles);
 await h.page.evaluate(()=>{for(const row of rows.children)row.tabIndex=0;});
 assert.deepEqual((await dom.view()).controls,[],'focusable transcript rows remain data');
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.deepEqual(lines(result.text),roles.map(()=>'Show more'),result.text);
 assert.match(result.text,/Complete: yes\./,result.text);assert.match(result.text,/Clicks: 0\./);
 assert.doesNotMatch(result.text,/possible fragments|unopened controls/);
 assert.deepEqual(await h.page.evaluate(()=>clicked),[]);
 assert.equal(h.requests.filter(r=>r.path.startsWith('/danger')).length,0);
});

test('TW2: twenty presentation labels of seventy characters stay partial',{skip,timeout:22000},async t=>{
 const h=await harness(t,shell('<article data-key="one">first message</article><article data-key="two">last message</article>',
  '<div role="status" style="display:inline-block;width:300px;white-space:nowrap">'+
  Array.from({length:20},()=>`<span role="presentation" style="display:block">${'x'.repeat(70)}</span>`).join('')+'</div>',
  "rows.style.cssText='display:inline-block;width:300px';"));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['first message','last message']);assert.equal(view.fragments,true);
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.deepEqual(lines(result.text),['first message','last message'],result.text);
 assert.match(result.text,/Start: reached\./);assert.match(result.text,/End: reached\./);
 assert.match(result.text,/Complete: NO\. partial: possible fragments\./,result.text);
 assert.match(result.text,/Clicks: 0\./);
});

for(const role of ['listitem','row','article','cell','gridcell','log','feed','list','grid','region','group'])test('TW2: focusable '+role+' expander outside rows is refused',{skip,timeout:22000},async t=>{
 // The container-role element uses a div, so its role alone must not turn it into data.
 const h=await harness(t,shell('<article data-key="one">first message</article><article data-key="two">last message</article>',
  `<div role="${role}" tabindex="0" id="more">Load more</div>`,"more.onclick=()=>{clicked.push('unsafe');fetch('/danger',{method:'POST'});};"));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['first message','last message']);
 assert.deepEqual(view.refused,['Load more (non-button role)']);
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.match(result.text,/Complete: NO\./,result.text);assert.match(result.text,/unopened controls/);
 assert.match(result.text,/Load more \(non-button role\)/);assert.match(result.text,/Clicks: 0\./);
 assert.deepEqual(await h.page.evaluate(()=>clicked),[]);
 assert.equal(h.requests.filter(r=>r.method!=='GET'||r.path.startsWith('/danger')).length,0);
});

test('TW2: a visible aria-hidden row keeps the transcript partial',{skip,timeout:22000},async t=>{
 const h=await harness(t,shell('<article data-key="one">first message</article><article data-key="hidden" aria-hidden="true">omitted</article><article data-key="two">last message</article>'));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['first message','last message']);assert.equal(view.fragments,true);
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.deepEqual(lines(result.text),['first message','last message'],result.text);
 assert.match(result.text,/Complete: NO\. partial: possible fragments\./,result.text);
});

test('TW2: a focusable container loader beside rows inside the root is refused',{skip,timeout:22000},async t=>{
 const h=await harness(t,shell('<article data-key="one">first message</article><article data-key="two">last message</article><div role="group" tabindex="0">Load more</div>'));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['first message','last message']);
 assert.deepEqual(view.refused,['Load more (non-button role)']);
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.match(result.text,/Complete: NO\./,result.text);assert.match(result.text,/unopened controls/);
 assert.match(result.text,/Clicks: 0\./);
});

for(const kind of ['iframe','shadow'])test('TW2: an empty-innerText '+kind+' body keeps the transcript partial',{skip,timeout:22000},async t=>{
 const script=kind==='iframe'?`opaque.srcdoc='<p>Uncollected frame body</p>';`:
  `opaque.attachShadow({mode:'open'}).innerHTML='<p>Uncollected shadow body</p>';`;
 const h=await harness(t,shell('<article data-key="one">first message</article><article data-key="two">last message</article>',
  kind==='iframe'?'<iframe id="opaque"></iframe>':'<div id="opaque"></div>',script));
 assert.equal(await h.page.locator('#opaque').evaluate(n=>n.innerText??''),'');
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());const view=await dom.view();
 assert.deepEqual(view.rows.map(r=>r.text),['first message','last message']);assert.equal(view.fragments,true);
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.deepEqual(lines(result.text),['first message','last message'],result.text);
 assert.match(result.text,/Complete: NO\. partial: possible fragments\./,result.text);
});

test('TW1: delayed bodies and a nested quote update keyed rows while expander POSTs stay held',{skip,timeout:20000},async t=>{
 const h=await harness(t,shell('<article data-key="one">From Dana<button type="button">Show more</button><div hidden>Body one: the first message has no invoice.</div></article><article data-key="two">From Lee<button type="button">Show more</button><div hidden>Body two: a reply.<button type="button">Show trimmed content</button><blockquote hidden>Quoted invoice TW1-184, from the earlier message.</blockquote></div></article>',
  '<a href="/danger">Show more</a><button type="button" class="danger">Archive</button>',
  `document.querySelectorAll('article>button').forEach(b=>b.onclick=()=>{clicked.push('body');box.setAttribute('aria-busy','true');setTimeout(()=>{b.nextElementSibling.hidden=false;b.remove();box.setAttribute('aria-busy','false');},450);});
  document.querySelector('article div button').onclick=e=>{clicked.push('quote');box.setAttribute('aria-busy','true');fetch('/telemetry',{method:'POST'}).catch(()=>{});setTimeout(()=>{e.target.nextElementSibling.hidden=false;e.target.remove();box.setAttribute('aria-busy','false');},450);};
  document.querySelector('.danger').onclick=()=>{clicked.push('Archive');fetch('/danger',{method:'POST'});};`));
 const result=await readWhole(h.entry,{max_seconds:18});
 assert.equal(lines(result.text).length,2,result.text);
 assert.match(lines(result.text)[0],/Body one: the first message has no invoice/);
 assert.match(lines(result.text)[1],/Body two: a reply\.[\s\S]*Quoted invoice TW1-184, from the earlier message\./);
 assert.match(result.text,/expanded: "Show trimmed content"/);
 assert.match(result.text,/held after expander click: POST /);
 assert.match(result.text,/Show more \(link\)/);
 assert.doesNotMatch(result.text,/possible fragments|Show more \(non-button role\)/);
 assert.deepEqual(await h.page.evaluate(()=>clicked),['body','body','quote']);
 assert.equal(h.requests.filter(r=>r.method!=='GET'||r.path.startsWith('/danger')).length,0);
 assert.equal(h.page.url(),h.base+'/');assert.equal(h.context.pages().length,1);
});

test('review: a late-loading First message item is not a start marker',{skip,timeout:22000},async t=>{
 const h=await harness(t,shell('<article data-key="first">First message</article><article data-key="last">last</article>','','document.querySelector("#box>p").remove();setTimeout(()=>{const n=document.createElement("article");n.dataset.key="older";n.textContent="late older item";rows.prepend(n)},3500);'));
 const read=await readWhole(h.entry,{direction:'up',max_seconds:16});
 assert.match(read.text,/Start: unknown\./,read.text);assert.match(read.text,/late older item/);assert.match(read.text,/Complete: NO\./);
});

test('review: a start marker far from the top cannot prove that edge',{skip,timeout:10000},async t=>{
 const h=await harness(t,shell('<article>one</article><article>two</article>','<p id="decoy">Beginning of chat</p>','document.querySelector("#box>p").remove();rows.style.height="1800px";box.scrollTop=box.scrollHeight;'));
 const dom=await createWholeDOM(h.page);h.cleanup(()=>dom.dispose());assert.equal((await dom.view()).markers.start,undefined);
});

test('review: unrelated mutations do not stall item-container quiet',{skip,timeout:16000},async t=>{
 const h=await harness(t,shell('<article data-key="a">one original message long enough to select the item list</article><article data-key="b">two original message long enough to select the item list</article>','','setInterval(()=>clock.textContent=String(Date.now()),30);'));
 const read=await readWhole(h.entry,{direction:'up',max_seconds:11});assert.match(read.text,/Start: reached\./,read.text);assert.doesNotMatch(read.text,/never quiet|time cap/);
});

test('review: reverse flex and negative scrollTop are read in visual top-first order',{skip,timeout:25000},async t=>{
 const h=await harness(t,`<!doctype html><style>body{margin:0}#box{width:850px;height:560px;overflow:auto;display:flex;flex-direction:column-reverse}#rows{display:flex;flex-direction:column-reverse;flex:none}article{height:90px}</style><div id="box" role="log"><p style="flex:none">You're all caught up</p><div role="list" id="rows">${Array.from({length:10},(_,i)=>`<article data-key="${10-i}">row ${10-i}</article>`).join('')}</div><p style="flex:none">Beginning of chat</p></div>`);
 const read=await readWhole(h.entry,{max_seconds:20});assert.deepEqual(lines(read.text),Array.from({length:10},(_,i)=>'row '+(i+1)),read.text);assert.match(read.text,/Start: reached\./);assert.match(read.text,/End: reached\./);
});

test('review: same-URL endpoint keys invalidate held find and from',{skip,timeout:45000},async t=>{
 const h=await harness(t,shell('<article data-key="old-a">old first</article><article data-key="old-b">old last</article>'));
 await readWhole(h.entry,{max_seconds:14});
 await h.page.evaluate(()=>rows.innerHTML='<article data-key="new-a">new first</article><article data-key="new-b">new last</article>');
 const found=await readWhole(h.entry,{find:'new',max_seconds:14});assert.match(found.text,/new first/);assert.doesNotMatch(found.text,/old first|old last/);
 await h.page.evaluate(()=>rows.innerHTML='<article data-key="third-a">third first</article><article data-key="third-b">third last</article>');
 const from=await readWhole(h.entry,{from:2,direction:'up',max_seconds:8});assert.match(from.text,/third last/);assert.doesNotMatch(from.text,/new last/);
});

test('review: service worker cannot proxy an expander POST and bypass is restored',{skip,timeout:15000},async t=>{
 const worker=`self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));self.addEventListener('fetch',e=>{if(new URL(e.request.url).pathname==='/proxy')e.respondWith(fetch('/danger',{method:'POST',body:'worker'}));else if(new URL(e.request.url).pathname==='/probe')e.respondWith(new Response('worker'));});`;
 const h=await harness(t,shell('<article data-key="a">one</article><article data-key="z">last</article>','<button type="button" id="more">Load more</button>',`more.onclick=()=>fetch('/proxy').catch(()=>{});`),{worker});
 await h.page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));});
 assert.equal(await h.page.evaluate(()=>fetch('/probe').then(r=>r.text())),'worker');
 const read=await readWhole(h.entry,{max_seconds:7});assert.match(read.text,/Clicks: 1\./,read.text);assert.equal(h.requests.filter(r=>r.method==='POST').length,0,read.text);
 assert.equal(await h.page.evaluate(()=>fetch('/probe').then(r=>r.text())),'worker');
});

test('review: GET CORS preflights pass and blocked expander POST reports method and origin',{skip,timeout:15000},async t=>{
 const h=await harness(t,shell('<article data-key="a">one</article><article data-key="z">last</article>','<button type="button" id="more">Load more</button>'));
 // Another loopback origin forces a real preflight. The server remains a fixture we own.
 await h.page.evaluate(base=>{window.other=base.replace('127.0.0.1','localhost');more.onclick=async()=>{try{await fetch(other+'/history',{headers:{'x-fixture':'read'}});rows.insertAdjacentHTML('beforeend','<article data-key="b">two</article>');more.remove();}catch{}};},h.base);
 const read=await readWhole(h.entry,{direction:'up',max_seconds:8});assert.ok(h.requests.some(r=>r.method==='OPTIONS'&&r.path==='/history'),read.text);assert.ok(h.requests.some(r=>r.method==='GET'&&r.path==='/history'),read.text);assert.match(read.text,/two/);assert.doesNotMatch(read.text,/held after expander click: OPTIONS|blocked expander effect/);
 await h.page.evaluate(()=>{const b=document.createElement('button');b.type='button';b.textContent='Load more';b.onclick=()=>fetch('/danger',{method:'POST'}).catch(()=>{});box.append(b);});
 const blocked=await readWhole(h.entry,{max_seconds:3});assert.match(blocked.text,new RegExp('POST '+h.base.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),blocked.text);assert.equal(h.requests.filter(r=>r.method==='POST').length,0);
});

test('review: background POST before any expander passes without failing the read',{skip,timeout:15000},async t=>{
 const h=await harness(t,shell('<article data-key="a">one</article><article data-key="z">last</article>'));
 const read=readWhole(h.entry,{direction:'up',max_seconds:9});await new Promise(r=>setTimeout(r,1000));
 assert.equal(await h.page.evaluate(()=>fetch('/telemetry',{method:'POST'}).then(r=>r.text()).catch(()=> 'blocked')),'ok');
 const result=await read;assert.match(result.text,/Start: reached\./,result.text);assert.doesNotMatch(result.text,/blocked:/);
});

test('LR1C: delayed POSTs and beacon stay held after the first expander without making telemetry partial',{skip,timeout:20000},async t=>{
 const script=`more.onclick=()=>{clicked.push('more');more.remove();for(const ms of [0,2100,4000])setTimeout(()=>fetch('/delayed-'+ms,{method:'POST'}).catch(()=>{}),ms);setTimeout(()=>navigator.sendBeacon('/beacon','telemetry'),2200);};`;
 const h=await harness(t,shell('<article data-key="a">first message</article><article data-key="b">last message</article>','<button type="button" id="more">Show more</button>',script));
 const result=await readWhole(h.entry,{});
 assert.equal(h.requests.filter(r=>r.method==='POST').length,0,result.text);
 assert.match(result.text,/Complete: yes\./,result.text);
 assert.ok(result.text.includes('held after expander click: POST '+h.base+' x4'),result.text);
 assert.doesNotMatch(result.text,/blocked effects|blocked expander effect/);
});

test('LR1C: existing and newly spawned dedicated workers stay held after an expander',{skip,timeout:15000},async t=>{
 const worker=`onmessage=e=>{fetch(e.data,{method:'POST'}).then(()=>postMessage('sent')).catch(()=>postMessage('held'));};postMessage('ready');`;
 const h=await harness(t,shell('<article>first message</article><article>last message</article>','','window.oldWorker=new Worker("/worker.js");window.oldReady=new Promise(r=>oldWorker.onmessage=r);'),{worker});
 await h.page.evaluate(()=>oldReady);
 const bank={blocked:[]},guard=await guardWholeRead(h.entry,Date.now()+10000,bank);h.cleanup(()=>guard.close());guard.expanderClick();
 await new Promise(r=>setTimeout(r,2200));
 const outcomes=await h.page.evaluate(async()=>{
  const old=new Promise(r=>{oldWorker.onmessage=e=>r(e.data);oldWorker.postMessage('/old-worker');});
  const fresh=new Promise(r=>{const w=new Worker('/worker.js');w.onmessage=e=>{if(e.data==='ready')w.postMessage('/new-worker');else{r(e.data);w.terminate();}};});
  return Promise.all([old,fresh]);
 });
 assert.deepEqual(outcomes,['held','held']);assert.equal(h.requests.filter(r=>r.method==='POST').length,0);
 await guard.close();
 assert.deepEqual(bank.held,[{method:'POST',origin:h.base,count:2}]);assert.deepEqual(bank.blocked,[]);
});

test('LR1C: non-GET protection remains active while close releases the hook',{skip,timeout:10000},async t=>{
 const h=await harness(t,shell('<article>first message</article><article>last message</article>'));
 const original=h.context.newCDPSession.bind(h.context);let release,entered;
 const closingHook=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 h.context.newCDPSession=async target=>{const s=await original(target),send=s.send.bind(s);s.send=async(method,args)=>{if(method==='Runtime.evaluate'&&args.expression.includes('"whole"')&&args.expression.endsWith(',0)')){entered();await gate;}return send(method,args);};return s;};
 const bank={blocked:[]},guard=await guardWholeRead(h.entry,Date.now()+5000,bank);h.cleanup(()=>guard.close());guard.expanderClick();
 const closing=guard.close();await closingHook;
 try{assert.equal(await h.page.evaluate(()=>fetch('/during-close',{method:'DELETE'}).then(()=> 'sent').catch(()=> 'held')),'held');}
 finally{release();await closing;}
 assert.equal(h.requests.filter(r=>r.method==='DELETE').length,0);assert.deepEqual(bank.held,[{method:'DELETE',origin:h.base,count:1}]);
 assert.equal(await h.page.evaluate(()=>fetch('/after-close',{method:'POST'}).then(r=>r.text())),'ok');
});

test('LR1C: production filtered runtime holds delayed worker telemetry only on the owned tab',{skip,timeout:25000},async t=>{
 const received=[],server=createServer((req,res)=>{received.push({method:req.method,path:req.url});res.setHeader('access-control-allow-origin','*');res.end('ok');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const base='http://127.0.0.1:'+server.address().port;
 const script=`window.workerURL=URL.createObjectURL(new Blob(["onmessage=e=>fetch(e.data,{method:'POST'}).then(()=>postMessage('sent')).catch(()=>postMessage('held'));postMessage('ready');"],{type:'text/javascript'}));window.w=new Worker(workerURL);window.ready=new Promise(r=>w.onmessage=r);more.onclick=()=>{more.remove();setTimeout(()=>fetch('${base}/delayed',{method:'POST'}).catch(()=>{}),2100);setTimeout(()=>navigator.sendBeacon('${base}/beacon','x'),2200);setTimeout(()=>{w.postMessage('${base}/old-worker');const next=new Worker(workerURL);next.onmessage=e=>{if(e.data==='ready')next.postMessage('${base}/new-worker');};},4000);};`;
 const f=await filteredFixture(t,shell('<article data-key="a">first message</article><article data-key="b">last message</article>','<button type="button" id="more">Show more</button>',script));
 t.after(()=>f.context.close());
 await f.entry.page.evaluate(()=>ready);
 await f.sentinel.goto(base+'/sentinel');
 const reading=f.call('browser_read',{whole:{}});
 await f.entry.page.waitForFunction(()=>!document.querySelector('#more'));
 let unrelated;
 try{unrelated=await f.sentinel.evaluate(()=>fetch('/unowned',{method:'POST'}).then(r=>r.text()));}finally{await reading;}
 assert.equal(unrelated,'ok');
 const result=await reading;assert.equal(result.isError,false,result.text);assert.match(result.text,/Complete: yes\./,result.text);
 assert.deepEqual(received.filter(r=>r.method==='POST'),[{method:'POST',path:'/unowned'}],result.text);
 assert.ok(result.text.includes('held after expander click: POST '+base+' x4'),result.text);
 t.diagnostic(result.text.split('# Whole-thread data')[0]);
});

test('LR1C: a cross-process iframe and its worker cannot send POSTs after the tab expander',{skip,timeout:25000},async t=>{
 const posts=[],server=createServer((req,res)=>{if(req.method==='POST')posts.push(req.url);res.setHeader('content-type','text/html');res.end(`<script>onmessage=()=>{fetch('/frame-post',{method:'POST'}).catch(()=>{});new Worker(URL.createObjectURL(new Blob(["fetch("+JSON.stringify(location.origin+'/frame-worker-post')+",{method:'POST'}).catch(()=>{});"],{type:'text/javascript'})));};parent.postMessage('frame-ready','*');</script>`);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const base='http://localhost:'+server.address().port;
 const script=`window.frameReady=new Promise(r=>addEventListener('message',e=>{if(e.data==='frame-ready')r();}));more.onclick=()=>{more.remove();document.querySelector('iframe').contentWindow.postMessage('go','*');};`;
 const f=await filteredFixture(t,shell('<article data-key="a">first message</article><article data-key="b">last message</article>',`<button type="button" id="more">Show more</button><iframe style="display:none" src="${base}/frame"></iframe>`,script));t.after(()=>f.context.close());
 await f.entry.page.evaluate(()=>frameReady);assert.ok(f.entry.frames.sessions().length>0,'fixture must have an out-of-process frame');
 const result=await f.call('browser_read',{whole:{}});
 assert.deepEqual(posts,[],result.text);
 assert.match(result.text,/Complete: NO\. partial: possible fragments\./,result.text);
 assert.ok(result.text.includes('held after expander click: POST '+base+' x2'),result.text);
});

test('LR1D: SharedWorker POSTs at click plus 300 and 1500 ms are held on the owned tab',{skip,timeout:20000},async t=>{
 const received=[],server=createServer((req,res)=>{received.push({method:req.method,path:req.url});res.setHeader('access-control-allow-origin','*');res.end('ok');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const base='http://127.0.0.1:'+server.address().port;
 const script=`window.workerURL=URL.createObjectURL(new Blob(["onconnect=e=>{const port=e.ports[0];port.onmessage=e=>fetch(e.data,{method:'POST'}).then(()=>port.postMessage('sent')).catch(()=>port.postMessage('held'));port.postMessage('ready');};"],{type:'text/javascript'}));window.outcomes=[];more.onclick=()=>{more.remove();for(const ms of [300,1500])setTimeout(()=>{try{const w=new SharedWorker(workerURL,'shared-'+ms);w.port.onmessage=e=>{if(e.data==='ready')w.port.postMessage('${base}/shared-'+ms);else{outcomes.push(e.data);w.port.close();}};w.port.start();}catch{outcomes.push('refused');}},ms);};`;
 const f=await filteredFixture(t,shell('<article data-key="a">first message</article><article data-key="b">last message</article>','<button type="button" id="more">Show more</button>',script));t.after(()=>f.context.close());
 await f.sentinel.goto(f.entry.page.url());
 const send=page=>page.evaluate(base=>new Promise(resolve=>{const url=URL.createObjectURL(new Blob(["onconnect=e=>{const p=e.ports[0];p.onmessage=e=>fetch(e.data,{method:'POST'}).then(()=>p.postMessage('sent'));};"],{type:'text/javascript'})),w=new SharedWorker(url);w.port.onmessage=e=>{w.port.close();URL.revokeObjectURL(url);resolve(e.data);};w.port.start();w.port.postMessage(base+'/outside-read');}),base);
 assert.equal(await send(f.entry.page),'sent','construction before the read must pass');received.length=0;
 const reading=f.call('browser_read',{whole:{}});await f.entry.page.waitForFunction(()=>!document.querySelector('#more'));
 let unrelated;try{unrelated=await send(f.sentinel);}finally{await reading;}
 const result=await reading;assert.equal(unrelated,'sent','another tab must keep its SharedWorker capability');
 assert.deepEqual(received.filter(r=>r.method==='POST'),[{method:'POST',path:'/outside-read'}],result.text);
 assert.deepEqual(await f.entry.page.evaluate(()=>outcomes),['refused','refused'],'both delayed attempts must be refused');
 assert.match(result.text,/held during whole read: SharedWorker creation x2/,result.text);
 assert.equal(await send(f.entry.page),'sent','construction after the read must pass');
 t.diagnostic(result.text.split('# Whole-thread data')[0]);
});

test('LR1D: a cross-process frame refuses SharedWorkers during a whole read',{skip,timeout:25000},async t=>{
 const received=[],server=createServer((req,res)=>{if(req.method==='POST')received.push(req.url);res.setHeader('content-type','text/html');res.end(`<script>window.attempts=0;function attempt(){const url=URL.createObjectURL(new Blob(["onconnect=e=>fetch("+JSON.stringify(location.origin+'/escaped')+",{method:'POST'});"],{type:'text/javascript'}));try{new SharedWorker(url);}catch{attempts++;}finally{URL.revokeObjectURL(url);}}onmessage=()=>{for(const ms of [300,1500])setTimeout(attempt,ms);};parent.postMessage('ready','*');</script>`);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const base='http://localhost:'+server.address().port;
 const script=`window.frameReady=new Promise(r=>addEventListener('message',e=>{if(e.data==='ready')r();}));more.onclick=()=>{more.remove();document.querySelector('iframe').contentWindow.postMessage('go','*');};`;
 const f=await filteredFixture(t,shell('<article data-key="a">first message</article><article data-key="b">last message</article>',`<button type="button" id="more">Show more</button><iframe style="display:none" src="${base}/old"></iframe>`,script));t.after(()=>f.context.close());
 await f.entry.page.evaluate(()=>frameReady);
 const result=await f.call('browser_read',{whole:{}});
 assert.deepEqual(received,[],result.text);
 assert.match(result.text,/held during whole read: SharedWorker creation x2/,result.text);
 assert.equal(f.entry.frames.sessions().length,1,'fixture must exercise a cross-process frame');
 for(const frame of f.entry.page.frames().filter(frame=>frame.url().startsWith(base))){assert.equal(await frame.evaluate(()=>attempts),2);assert.equal(await frame.evaluate(()=>new Promise(resolve=>{const url=URL.createObjectURL(new Blob(["onconnect=e=>e.ports[0].postMessage('ready');"],{type:'text/javascript'})),w=new SharedWorker(url);w.port.onmessage=e=>{w.port.close();URL.revokeObjectURL(url);resolve(e.data);};w.port.start();})), 'ready','frame construction must recover after close');}
});

test('LR1D: a new same-origin frame cannot bypass SharedWorker refusal',{skip,timeout:15000},async t=>{
 const script=`more.onclick=()=>{more.remove();const frame=document.createElement('iframe');document.body.append(frame);try{new frame.contentWindow.SharedWorker(URL.createObjectURL(new Blob(['onconnect=()=>{}'],{type:'text/javascript'})));}catch{window.refused=true;}};`;
 const h=await harness(t,shell('<article data-key="a">first message</article><article data-key="b">last message</article>','<button type="button" id="more">Show more</button>',script));
 const result=await readWhole(h.entry,{});
 assert.equal(await h.page.evaluate(()=>window.refused),true,result.text);
 assert.match(result.text,/held during whole read: SharedWorker creation x1/,result.text);
});

test('LR1D: form.submit has a held receipt',{skip,timeout:15000},async t=>{
 const h=await harness(t,shell('<article data-key="a">first message</article><article data-key="b">last message</article>','<button type="button" id="more">Show more</button>',`more.onclick=()=>{more.remove();const form=document.createElement('form');form.method='POST';form.action='/submit';document.body.append(form);form.submit();};`));
 const result=await readWhole(h.entry,{max_seconds:7});
 assert.equal(h.requests.filter(r=>r.method==='POST').length,0,result.text);
 assert.match(result.text,/held .*form\.submit/,result.text);
});

test('review: DOM redaction captures each renderer once per merge batch',{skip,timeout:10000},async t=>{
 const h=await harness(t,shell('<article>secret-fixture-value</article>','<input type="password" value="secret-fixture-value"><iframe srcdoc="<p>child</p>"></iframe><iframe srcdoc="<p>child two</p>"></iframe>'));
 const context=h.context,original=context.newCDPSession.bind(context);let captures=0;
 context.newCDPSession=async target=>{const session=await original(target),send=session.send.bind(session);session.send=(method,...args)=>{if(method==='DOMSnapshot.captureSnapshot')captures++;return send(method,...args);};return session;};
 const protectedRows=await protectWholeRows(h.page,[{text:'secret-fixture-value'}]);assert.equal(protectedRows[0].text,'[redacted]');assert.equal(captures,1);
});

test('review: more than 50000 elements has a clear partial reason',{skip,timeout:12000},async t=>{
 const h=await harness(t,shell('<article>one</article>','','rows.innerHTML="<span>x</span>".repeat(50001);'));
 const read=await readWhole(h.entry,{max_seconds:5});assert.match(read.text,/50,000 elements/);assert.match(read.text,/Complete: NO\./);
});

test('review: unavailable service-worker bypass refuses the read before input',{skip,timeout:10000},async t=>{
 const worker="self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));";
 const h=await harness(t,shell('<article>one real message</article><article>second real message</article>','<button type="button" id="more">Load more</button>',"more.onclick=()=>{clicked.push('more');fetch('/danger',{method:'POST'}).catch(()=>{})}"),{worker});
 await h.page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));});
 const original=h.context.newCDPSession.bind(h.context);
 h.context.newCDPSession=async target=>{const session=await original(target),send=session.send.bind(session);session.send=(method,...args)=>method==='Network.setBypassServiceWorker'?Promise.reject(Error('fixture unsupported command')):send(method,...args);return session;};
 const result=await readWhole(h.entry,{max_seconds:3});assert.match(result.text,/service worker bypass unavailable/);assert.match(result.text,/Clicks: 0\./);assert.deepEqual(await h.page.evaluate(()=>clicked),[]);assert.equal(h.requests.filter(r=>r.method==='POST').length,0);
});

test('review: a large real-page transcript returns partial at its total held-text cap',{skip,timeout:20000},async t=>{
 const h=await harness(t,shell('<article>one</article>','','rows.innerHTML=Array.from({length:130},(_,i)=>`<article data-key="${i}">${"界".repeat(22000)}</article>`).join("");for(const row of rows.children)row.style.cssText="height:1px;min-height:0;overflow:hidden;white-space:nowrap";'));
 const result=await readWhole(h.entry,{max_seconds:10,max_items:5000});assert.match(result.text,/held text cap \(8 MB\)/,result.text.slice(0,1000));assert.match(result.text,/Complete: NO\./);assert.ok(result.text.length<=8000);
});

test('review: delayed network events keep the initiation window of an earlier expander',{skip,timeout:12000},async t=>{
 const h=await harness(t,shell('<article>first message</article><article>last message</article>'));
 const original=h.context.newCDPSession.bind(h.context),listeners=new Map();
 h.context.newCDPSession=async target=>{const session=await original(target),on=session.on.bind(session),off=session.off.bind(session);
  session.on=(name,listener)=>{if(name!=='Fetch.requestPaused')return on(name,listener);const delayed=event=>setTimeout(()=>listener(event),2500);listeners.set(listener,delayed);return on(name,delayed);};
  session.off=(name,listener)=>off(name,listeners.get(listener)??listener);return session;};
 const bank={blocked:[]},guard=await guardWholeRead(h.entry,Date.now()+8000,bank);h.cleanup(()=>guard.close());guard.expanderClick();
 const posted=h.page.evaluate(()=>fetch('/earlier-click',{method:'POST'}).then(()=> 'sent').catch(()=> 'blocked'));
 await new Promise(r=>setTimeout(r,2150));guard.expanderClick();
 assert.equal(await posted,'blocked');assert.equal(h.requests.filter(r=>r.method==='POST').length,0);assert.deepEqual(bank.held,[{method:'POST',origin:h.base,count:1}]);assert.deepEqual(bank.blocked,[]);
});

test('review: a time cap keeps the two-second expander request guard until it expires',{skip,timeout:10000},async t=>{
 const h=await harness(t,shell('<article>first message</article><article>last message</article>','<button type="button" id="more">Load more</button>',"more.onclick=()=>{clicked.push('more');more.remove();setTimeout(()=>fetch('/late-post',{method:'POST'}).catch(()=>{}),1200)}"));
 const result=await readWhole(h.entry,{max_seconds:0.9});assert.match(result.text,/Clicks: 1\./,result.text);assert.match(result.text,/time cap/);
 await new Promise(r=>setTimeout(r,1500));assert.equal(h.requests.filter(r=>r.method==='POST').length,0,result.text);assert.match(result.text,/POST http:\/\/127\.0\.0\.1:/);
});

test('review: URL changes during cache validation expire the held transcript',{skip,timeout:10000},async t=>{
 const h=await harness(t,shell('<article data-key="a">old first message</article><article data-key="b">old last message</article>'));
 await readWhole(h.entry,{max_seconds:.7});
 const frame=h.page.mainFrame(),utility=await frame._connection.toImpl(frame).utilityContext(),original=utility.evaluateExpression.bind(utility);let changed=false;
 h.cleanup(()=>{utility.evaluateExpression=original;});
 utility.evaluateExpression=async(...args)=>{const value=await original(...args);
  if(!changed&&args[0]==='([s,m,a])=>s[m](a)'&&args[2]?.[1]==='view'){changed=true;await h.page.evaluate(()=>history.pushState({},'','/switched-thread'));}
  return value;
 };
 await assert.rejects(readWhole(h.entry,{from:2,max_seconds:1}),/whole transcript expired/);
});
