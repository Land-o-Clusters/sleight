import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
const mutations = {
  removal: ['removalDiffs: !actionNumbers', 'removalDiffs: true'],
  stored: ["if (previous && snapshot.readId < previous.snapshot.readId)", "if (false)"],
  valid: ["belief?.get(target) !== beliefKey(delivered.lines[target])", 'false'],
  frame: ['entry.delivered = observed; entry.actions = undefined;', 'entry.delivered ??= observed; entry.actions = undefined;'],
  worker: ["if (item.type !== 'text' || candidates.get(item.text)?.size === 1 || exactCurrentRows(item)) return [];", 'if (true) return [];'],
  removed: ['if (belief.get(n) === beliefKey(removed)) belief.delete(n);', ''],
  truncated: ['snapshot.truncated', 'false'],
  deferred: ['reset() { epoch++; pendingDisplays.clear(); windows.clear(); }', 'reset() {}'],
  windows: ['const bindingKey = value => JSON.stringify([value?.windowId, value?.processStart]);', "const bindingKey = value => 'shared';"],
};
if (process.env.GLS2_MUTANT) {
  const pair = mutations[process.env.GLS2_MUTANT];assert.ok(pair);
  registerHooks({load(url,ctx,next){const loaded=next(url,ctx);if(!url.endsWith('/mac-driver/diff.mjs'))return loaded;
    assert.ok(String(loaded.source).includes(pair[0]));return {...loaded,source:process.env.GLS2_MUTANT==='truncated' ? String(loaded.source).replaceAll('snapshot.truncated','snapshot.__ignoredTruncated') : String(loaded.source).replace(pair[0],pair[1])};}});
}
const {createMacReadState,MAC_DELIVERED_CONTEXT_NOTICE,MAC_STRING_TARGET_NOTICE}=await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const w={windowId:'101',pid:120,processStart:'100.25',bundleId:'com.example.Editor',app:'Editor',title:'Draft',identityVerified:true};
const txt=text=>({type:'text',text});
const tree=(rows=Array.from({length:100},(_,i)=>'\tbutton Row '+i+', ID: row-'+i))=>'Window: "Draft", App: Editor.\n'+['standard window Draft',...rows].map((r,n)=>r.replace(/^(\t*)(.*)/,(_,tabs,body)=>tabs+n+' '+body)).join('\n');
const base=tree();
const shifted=tree(['\ttext New',...Array.from({length:100},(_,i)=>i===27?null:'\tbutton Row '+i+', ID: row-'+i).filter(Boolean)]);
// Keys follow each fixture's insertions and removals. Other rows update in place.
const keys = (text, position) => ({ [Symbol.for('sleight.rowKeys')]: () => [
  [...text.matchAll(/^\t*\d+ /gm)].map((_, i) => 1 + position(i))
] });
const obs=(s,id,text=base,window=w,extra={})=>s.read({window,readId:id,text,truncated:false,
  ...keys(text, i => {
    if (text === shifted) return i === 1 ? 101 : i > 1 && i <= 28 ? i - 1 : i;
    // Result view and its child disappear, as does the alternate Quit item.
    if (window.app === 'Calculator' && id === 2 && i >= 6) return i + (i >= 131 ? 3 : 2);
    if (text.includes('102 menu (expanded)') && i >= 102) return i <= 104 ? i + 3 : i - 3;
    return i;
  }), ...extra});
const show=(s,rows,options={})=>{const b=s.prepareDisplay(rows.map(r=>txt(r.text)),rows,{compact:true,...options});b.commit();return b.content.map(r=>r.text).join('\n');};
const seed=()=>{const s=createMacReadState();show(s,[obs(s,1)]);return s;};
const click=(s,readId,n,window=w)=>{const p={...window,readId,args:[n]};const done=assertCurrent(s, 'click',p,'cell');return {p,done};};
const refuses = fn => assert.throws(fn, { code: 'ELEMENT_NOT_FOUND' });
test('E1 unchanged numbered rows remain valid after changed Value lines',()=>{const s=seed(),newTree=base.replace('button Row 8, ID: row-8','text Description: Count, Value: 7');show(s,[obs(s,2,newTree)]);assert.doesNotThrow(()=>click(s,2,22));});
test('omitted rows keep their addresses after insertion',()=>{const s=seed();const result=show(s,[obs(s,2,shifted)],{actionNumbers:false});assert.match(result,/lines changed/);assert.equal(click(s,2,14).p.args[0],15);});
test('E2b the insertion prints a fresh number and the shifted button keeps its own',()=>{const s=seed();const result=show(s,[obs(s,2,shifted)]);assert.match(result,/^\+ \t101 text New$/m);assert.equal(click(s,2,101).p.args[0],1);assert.equal(click(s,2,14).p.args[0],15);assert.ok(Buffer.byteLength(result)<Buffer.byteLength(shifted)*0.6);});
test('a shifted ID resolves even with a withheld display', () => {
  const s=seed();
  show(s,[obs(s,2,shifted)],{actionNumbers:false});
  assert.deepEqual(click(s,2,{id:'row-13'}).done.targets,[15]);
});
test('E4 removed final row refuses while unchanged One binds',()=>{const s=seed();show(s,[obs(s,2,tree(Array.from({length:99},(_,i)=>'\tbutton Row '+i+', ID: row-'+i)))]);assert.throws(()=>click(s,2,100),{code:'STALE_ELEMENT'});assert.doesNotThrow(()=>click(s,2,22));});
test('E8 greater than 60 percent prints whole, establishing every row',()=>{const s=seed(),fresh=base.replaceAll('Row ','Changed row ');const output=show(s,[obs(s,2,fresh)]);assert.equal(output,fresh);assert.doesNotThrow(()=>click(s,2,99));});
test('a truncated read still resolves its available rows', () => {
  const s=seed();
  show(s,[obs(s,2,shifted,w,{truncated:true})]);
  assert.doesNotThrow(()=>click(s,2,15));
  assert.equal(s.displayContext(w).F,undefined);
  assert.equal(s.displayContext(w).Ok,base);
});
test('E10 windows keep distinct F and Ok frames',()=>{const s=seed(),other={...w,windowId:'202'};show(s,[obs(s,1,base,other)]);const a=obs(s,2,shifted),b=obs(s,2,base,other);show(s,[a,b]);assert.doesNotThrow(()=>click(s,2,15));assert.doesNotThrow(()=>click(s,2,14,other));});
test('missing and duplicate IDs fail against only the latest map', () => {
  const s=seed();
  obs(s,2,base.replace('ID: row-14','ID: row-13'));
  refuses(()=>click(s,2,'missing'));
  refuses(()=>click(s,2,'row-13'));
  obs(s,3,shifted);
  assert.equal(click(s,3,'row-13').p.args[0],15);
});
test('E property: 1000 random renumberings, targets and whole or diff displays',()=>{
  let random=3721,whole=0,diffs=0;
  const next=()=>random=(random*1664525+1013904223)>>>0;
  for(let i=0;i<1000;i++){
    const s=seed(),at=1+next()%99,count=1+next()%3;
    const rows=Array.from({length:100},(_,n)=>'\tbutton Row '+n+', ID: row-'+n);
    rows.splice(at-1,0,...Array.from({length:count},(_,n)=>'\tbutton New '+i+'-'+n+', ID: new-'+i+'-'+n));
    const current=tree(rows),snapshot=obs(s,2,current,w,keys(current,
      i => i < at ? i : i < at + count ? 101 + i - at : i - count)),full=i%2===0;
    const output=show(s,[snapshot],{actionNumbers:false,forceFull:full?new Set([snapshot]):new Set()});
    const n=1+next()%(100+count);
    const offset = n > 100 ? at + n - 101 : n < at ? n : n + count;
    assert.equal(click(s,2,n).p.args[0],offset);
    if(output===snapshot.text)whole++;else diffs++;
  }
  assert.equal(whole,500);assert.equal(diffs,500);
});

test('E4 minus lines revoke the removed number while identical rows at stable positions remain valid',()=>{
  const s=createMacReadState(),rows=Array.from({length:100},(_,i)=>'\tbutton Row '+i+', ID: row-'+i);
  rows[9]=rows[8];show(s,[obs(s,1,tree(rows))]);rows.splice(9,1);
  show(s,[obs(s,2,tree(rows),w,keys(tree(rows),i=>i>=10?i+1:i))],{actionNumbers:false});
  assert.doesNotThrow(()=>click(s,2,9));
  rows.splice(8,0,'\tbutton New, ID: new');
  show(s,[obs(s,3,tree(rows),w,keys(tree(rows),i=>i===9?101:i===10?9:i))],{actionNumbers:false});
  assert.throws(()=>click(s,3,10),{code:'STALE_ELEMENT'});
  assert.equal(click(s,3,9).p.args[0],10);
});

test('E parent retains F while Ok and belief advance through changed lines',()=>{const s=seed();const fresh=base.replace('Row 10, ID: row-10','Clear, ID: Clear');show(s,[obs(s,2,fresh)]);assert.equal(s.displayContext(w).F,base);assert.equal(s.displayContext(w).Ok,fresh);const newest=base.replace('Row 10, ID: row-10','Pause, ID: Pause');show(s,[obs(s,3,newest)]);assert.equal(s.displayContext(w).F,base);assert.equal(s.displayContext(w).Ok,newest);});

test('E exact current worker rows add no belief and preserve the parent diff',()=>{const s=seed();const fresh=base.replace('Row 10, ID: row-10','Clear, ID: Clear'),snapshot=obs(s,2,fresh);const b=s.prepareDisplay([txt(fresh),txt('11 button Clear, ID: Clear')],[snapshot],{compact:true});assert.match(b.content[0].text,/lines changed since/);b.commit();assert.doesNotThrow(()=>click(s,2,11));});

test('Calculator viewport removal stays compact and all current numbers resolve',()=>{
  const before=readFileSync(new URL('./fixtures/glc1-calculator-closed.txt',import.meta.url),'utf8');
  const after=readFileSync(new URL('./fixtures/glc2-calculator-after-seven.txt',import.meta.url),'utf8');
  const s=createMacReadState(),calc={...w,app:'Calculator',title:'Calculator'};show(s,[obs(s,1,before,calc)]);
  const current=obs(s,2,after,calc), result=show(s,[current],{actionNumbers:false});
  assert.match(result,/lines changed/);assert.match(result,/^- /m);
  assert.ok(Buffer.byteLength(result)<2000,Buffer.byteLength(result));
  for (const line of current.text.split('\n')) {
    const n=Number(/^\t*(\d+) /.exec(line)?.[1]);
    if (/menu item .*\b(?:Cut|Copy),/.test(line)) assert.throws(()=>click(s,2,n,calc),{code:'ACTION_UNSUPPORTED',clipboard:'untouched'});
    else if(Number.isInteger(n)) assert.doesNotThrow(()=>click(s,2,n,calc));
  }
  assert.doesNotThrow(()=>click(s,2,{id:'One'},calc));
});
test('Calculator default refresh keeps stable numbers after viewport removal',()=>{
  const before=readFileSync(new URL('./fixtures/glc1-calculator-closed.txt',import.meta.url),'utf8');
  const after=readFileSync(new URL('./fixtures/glc2-calculator-after-seven.txt',import.meta.url),'utf8');
  const s=createMacReadState(),calc={...w,app:'Calculator',title:'Calculator'};show(s,[obs(s,1,before,calc)]);
  const current=obs(s,2,after,calc);
  assert.match(show(s,[current]),/lines changed/);
  assert.equal(s.displayContext(calc).Ok,current.text);
  assert.match(current.text,/22 button Description: 1, ID: One/);
  assert.equal(click(s,2,22,calc).p.args[0],20);
  // Belief is keyed by the native offset even when the printed numbers have gaps.
  for(const row of after.matchAll(/^\t*(\d+) /gm))assert.ok(s.displayContext(calc).believed.has(Number(row[1])));
  for(const id of ['Seven','One'])assert.doesNotThrow(()=>click(s,2,{id},calc));
});
test('removing a block plus genuine churn over 60 percent still sends the whole tree',()=>{
  const s=seed(),fresh=tree(Array.from({length:99},(_,i)=>'\tbutton Changed '+i+', ID: changed-'+i));
  assert.equal(show(s,[obs(s,2,fresh)]),fresh);
});

test('GLINT1 compact submenu counts and expanded popups keep delivered numbers bound', () => {
  const filler = Array.from({ length: 100 }, (_, n) => '\tbutton Filler ' + n + ', ID: filler-' + n);
  const collapsed = count => tree([...filler, '\tbutton Mode, ID: Mode',
    '\tmenu bar', '\t\tmenu bar item File', '\t\t\tmenu item Recent Items (submenu, ' + count + ' items)']);
  const expanded = tree([...filler, '\tbutton Mode, ID: Mode', '\t\tmenu (expanded)',
    '\t\t\tmenu item Basic', '\t\t\tmenu item Scientific', '\tmenu bar', '\t\tmenu bar item File',
    '\t\t\tmenu item Recent Items (submenu, 1 items)']);
  const s = createMacReadState(); show(s, [obs(s, 1, collapsed(1))]);
  const opening = show(s, [obs(s, 2, expanded)]);
  assert.match(opening, /lines changed/); assert.match(opening, /^\+ \t\t\t107 menu item Scientific$/m);
  assert.equal(click(s, 2, 107).p.args[0],104);
  const closing = show(s, [obs(s, 3, collapsed(1))]);
  assert.match(closing, /lines changed/); assert.match(closing, /^- \t\t\tmenu item Scientific$/m);
  assert.throws(() => click(s, 3, 107), { code: 'STALE_ELEMENT' });
  refuses(() => click(s, 3, { label: 'Scientific' }));
  assert.doesNotThrow(() => click(s, 3, { label: 'Recent Items' }));
  const countChange = show(s, [obs(s, 4, collapsed(2))]);
  assert.match(countChange, /lines changed/);
  assert.match(countChange, /^- .*Recent Items \(submenu, 1 items\)$/m);
  assert.match(countChange, /^\+ .*Recent Items \(submenu, 2 items\)$/m);
  assert.doesNotMatch(countChange, /private-file/);
  assert.doesNotThrow(() => click(s, 4, { label: 'Recent Items' }));
  assert.doesNotThrow(() => click(s, 4, 50));
  obs(s, 5, expanded);
  assert.doesNotThrow(() => click(s, 5, 50));
  show(s, [obs(s, 6, expanded)]);
  obs(s, 7, expanded.replace('104 menu item Scientific', '104 menu item (disabled) Scientific'));
  assert.equal(click(s, 7, 106).p.args[0],103);
});
