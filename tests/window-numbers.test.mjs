import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { createReadCompactor, GUARD_MARK, GUARD_END } from '../plugins/sleight/lib/compact-reads.mjs';

const window = { windowId:'101', processStart:'100.25', pid:120, bundleId:'org.test.Editor',
  app:'Calculator', title:'Calculator', identityVerified:true };
const tree = rows => 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n' +
  rows.map((body,i) => '\t' + body.replace(/^(\t*)/, '$1' + (i+1) + ' ')).join('\n');
function scene(footer = '') {
  const state = createMacReadState();
  let readId = 0;
  const read = (rows, keys, helperIncarnation = 'one', root = 1) => state.read({ window, readId:++readId,
    text:tree(rows)+footer, rootGeneration:1, helperIncarnation, truncated:!!footer,
    [Symbol.for('sleight.rowKeys')]: () => [[root,...keys]] });
  const click = ref => assertCurrent(state, 'click', { ...window, args:[ref] }).targets[0];
  return { state, read, click };
}

test('an ordinary getApp after Coast closes cannot click full screen', { skip:replWorkerSkip }, async t => {
  const page = Array.from({ length:42 }, (_,i) => 'text Field-'+i);
  const first = tree([...page,'menu Options','\tmenu item (selected) Coast','\tmenu item Forest','close button','full screen button']);
  const next = tree([...page,'close button','full screen button','minimize button']);
  const f = await fixture(t, { realPolicy:true, wireClient:true, sentVerified:true, onRequest(method, params, state) {
    if (method === 'getAXState') {
      const readId = state.nextReadId();
      return { window:state.window, readId, text:readId === 1 ? first : next, truncated:false,
        helperIncarnation:'one', rootGeneration:1 };
    }
  } });
  const opened = await f.js('let first = await cua.getApp("Calculator");');
  assert.match(JSON.stringify(opened.content), /44 menu item/);
  const answer = await f.js('const app = await cua.getApp("Calculator"); await app.click(44)');
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), []);
  assert.match(JSON.stringify(answer.content), /STALE_ELEMENT|read again/i);
});

const wire = { skip: replWorkerSkip };
const quiet = 'await app.getAXState({emit:false}); ';
const output = answer => answer.content.map(c => c.text).join('\n');
const record = id => ['table Orders', '\trow ID: record-' + id, '\t\tcell', '\t\t\tbutton Remove'];
const orders = id => ['text Order ' + id, ...(id === 'B' ? ['text Ready'] : []), 'button Delete, ID: ' + id];
const tracks = (swap, suffix = '') => ['text Track A', 'button ' + (swap ? 'Pause' : 'Play') + suffix,
  'text Track B', 'button ' + (swap ? 'Play' : 'Pause') + suffix];
const fields = swap => ['text Shipping', 'text field (settable) ' + (swap ? 'Town' : 'City'),
  'text Billing', 'text field (settable) ' + (swap ? 'City' : 'Town')];
const slice = '\nsleight: list 1, 1/80 rows. Scroll for more.';
for (const [name, first, next, code, options = {}] of [
  ['saved order plan', orders('A'), orders('B'), 'await app.run(plan)'],
  ['order handle', orders('A'), orders('B'), 'await app.click(h)', {find:'Delete'}],
  ['other unnamed parent', ['group','\tbutton Delete','group'], ['group','group','\tbutton Delete'],
    'await app.click(h)', {find:'Delete', ids:[1,2,4,8]}],
  ['two viewports', record(1), record(2), 'await app.run([{click:4}])', {slices:true}],
  ['recycled record', record(1), record(2), 'await app.click(4)', {same:true}],
  ['clipped handle', record(1), record(2), 'await app.click(h)', {find:'Remove', clipped:true}],
  ['prefix to slice after restart', record(1), record(2), 'await app.click(4)', {restart:true, cut:true}],
  ['cart after restart', ['text Cart A','button Remove'], ['text Cart B','button Remove'], 'await app.click(2)', {restart:true}],
  ['new generation after restart', ['text A','button Save'], ['text B','button Save'], 'await app.click(2)', {restart:true}],
  ['clipped Delete', ['text A','button Delete'], ['text B','button Delete'], 'await app.click(2)', {bothClipped:true}],
  ['track', tracks(false), tracks(true), 'await app.click(2)'],
  ['clipped player', tracks(false), tracks(true), 'await app.click(2)', {prefix:true}],
  ['duplicate player ID', tracks(false, ', ID: player'), tracks(true, ', ID: player'), 'await app.click(2)'],
  ['second click', tracks(false), tracks(true), 'await app.click(2)', {firstClick:true}],
  ['Shipping', fields(false), fields(true), 'await app.setValue(2,"Draft")'],
  ['Shipping batch', fields(false), fields(true), 'await app.fillBatch([[2,"Draft"],[4,"Test"]])'],
  ['same page', ['web area Orders, URL: https://example.test','\ttext Order A','\tbutton Continue'],
    ['web area Orders, URL: https://example.test','\ttext Order B','\ttext Ready','\tbutton Continue'], 'await app.click(3)'],
  ['payment moved', ['text Order A','button Pay now'], ['text Order A','button Pending','text Order B','button Pay now'],
    'await app.click(2)'],
]) test('no transfer to another recipient — ' + name, wire, async t => {
  let changed = false;
  const recipients = [];
  const f = await fixture(t, { wireClient:true, onRequest(method, params, state) {
    if (options.find && method === 'getAXState' && state.readId >= 2) changed = true;
    const rows = changed ? next : first;
    if (method === 'getAXState') {
      const cut = options.slices || changed && options.cut;
      const restart = changed && options.restart;
      return {window:state.window, readId:state.nextReadId(), text:tree(rows) + (cut ? slice : ''),
        truncated:!!(cut || options.bothClipped || (changed ? options.clipped : options.prefix)),
        rootGeneration:restart ? 2 : 1, helperIncarnation:restart ? 'two' : 'one',
        rowKeys:[changed && options.ids || [1,...rows.map((_,i)=>i+(changed && !options.same ? 20 : 2))]]};
    }
    if (['click','setValue'].includes(method)) {
      const [n,value] = params.args;
      recipients.push([n,rows[n-2],rows[n-1],value]);
      return {window:state.window, delivery:'sent-verified'};
    }
  }});
  const start = await f.js('let app = await cua.getApp("Calculator"); const plan = [{click:2}]; ' +
    (options.firstClick ? 'await app.click(2);' : ''));
  assert.ok(!start.isError, output(start));
  changed = !options.find;
  const find = options.find ? 'const h = await app.find({label:"'+options.find+'"}); if (!h) throw Error("no handle"); ' : '';
  const answer = await f.js(find + quiet + code);
  assert.ok(changed, output(answer));
  assert.deepEqual(recipients, options.firstClick ? [[2,'text Track A','button Play',undefined]] : [], output(answer));
  assert.match(output(answer), /stale|read again|find .*again|not found|no longer|missing|not in|not available|not present|ELEMENT_NOT_FOUND|not done|not sent/i);
});

for (const change of ['expand','clip','status']) test('same item survives ' + change, () => {
  const {state,read,click} = scene();
  const row = ['outline Orders','\trow','\t\tcell','\t\t\ttext Order A','\t\tbutton Open'];
  const before = [...row,'\t\tcell','\t\t\ttext Waiting'];
  const prior = read(before,[2,3,4,5,6,7,8]);
  const handle = state.handle(prior,5);
  const after = change === 'expand' ? [...before,'\t\trow Child'] :
    change === 'clip' ? row : [...before.slice(0,-1),'\t\t\ttext Ready'];
  read(after,after.map((_,i)=>i+2));
  assert.deepEqual([click(2),click(5),click({handle})],[2,5,5]);
});

for (const mode of ['bar','covered','reveal','changed','unlisted']) test('pointer advice uses displayed targets — '+mode, wire, async t => {
  const area = ['scroll area Secondary Actions: AXScrollToVisible','\tscroll bar (settable) Vertical, Value: 0.1'];
  const zoom = 'slider (settable) Zoom, Value: 0.5';
  const first = ['text Heading',...area,zoom], next = ['text Heading',zoom,...area];
  let moved = false;
  const sends = [];
  const f = await fixture(t, { wireClient:true, onRequest(method,params,state) {
    const view = () => ({window:state.window,readId:state.nextReadId(),truncated:false,
      text:tree(moved?next:first),rowKeys:[moved?[1,2,5,3,4]:[1,2,3,4,5]]});
    if (method==='getAXState') return view();
    if (method==='scroll') {
      const advice = {end:'target',cause:'no-movement',route:mode==='reveal'?'reveal':'bar',
        row:mode==='unlisted'?99:mode==='reveal'?3:4};
      if (mode==='covered') throw Object.assign(Error('covered'),{code:'ACTION_UNSUPPORTED',delivery:'not-sent',
        retry:'read-first', pointerAdvice:{...advice,cause:'covered'}});
      if (mode==='changed') {
        moved = true;
        return {...view(),delivery:'sent-unverified',requiresRead:true,reason:'value-changed',
          pointerReceipt:{route:'bar',scroller:3,bar:4,before:0.1,effect:'value-changed',rows:[2],changed:1}};
      }
      return {window:state.window,delivery:'sent-unverified',
        pointerReceipt:{route:'bar',scroller:3,bar:4,before:0.1,effect:'no-movement',advice}};
    }
    if (method==='setValue'||method==='performSecondaryAction') {
      sends.push(next[params.args[0]-1]);
      return {window:state.window,delivery:'sent-verified'};
    }
  }});
  await f.js('let app = await cua.getApp("Calculator");');
  moved = mode!=='changed';
  const text = output(await f.js(quiet+'await app.scroll(2,"down",1);'));
  assert.deepEqual(f.calls.filter(c=>c.method==='scroll').map(c=>c.params.args[0]),[mode==='changed'?2:3],text);
  if (mode==='changed') assert.match(text,/value-changed \(rows 4\)/);
  else if (mode==='unlisted') assert.doesNotMatch(text,/Use app\.setValue/);
  else {
    const n = /Use app\.(?:setValue|performSecondaryAction)\((\d+),/.exec(text)?.[1];
    assert.ok(n,text);
    await f.js(mode==='reveal'?'await app.performSecondaryAction('+n+',"AXScrollToVisible")':'await app.setValue('+n+',0.5)');
    assert.deepEqual(sends,[mode==='reveal'?area[0]:area[1]],text);
  }
  if (mode!=='covered') assert.match(text,/Scroll area 2, bar 3/);
});
test('a label swap cannot blame a click on stable numbers', () => {
  const c = createReadCompactor({stableNumbers:true});
  c.process([{type:'text',text:tree(tracks(false))}]);
  const action = c.beginAction('await app.click(2)');
  const notes = c.process([{type:'text',text:GUARD_MARK+tree(tracks(true))+GUARD_END}],{action});
  assert.doesNotMatch(JSON.stringify(notes), /clicking also swapped|Undo \(Cmd/);
});

const recipients = names => names.map(name => 'text field (settable) Recipient, Value: ' + name);
const ordersView = ['text Order A','button Remove','text Order B','button Remove'];
const shortened = ['text Order','button Remove','text Order','button Remove'];
const twins = ['table','\trow Order','\t\tbutton Remove','\trow Order','\t\tbutton Remove'];
const page = (rows, keys = rows.map((_,i) => i+2), footer = '') => ({ rows, keys:[1,...keys], footer });
const firstSlice = page(twins,[2,3,4,5,6],slice);
const secondSlice = page(twins,[2,5,6,7,8],slice);
const file = (first,second) => page(['table','\trow','\t\t'+first,'\t\t'+second,'\t\tbutton Remove']);
const filename = 'text field (file name) Value: report.pdf';
const link = folder => 'link Invoice, URL: file:///'+folder+'/report.pdf';
const checked = (value,name) => file('checkbox Value: '+value, 'text '+name);
const shared = (a,b,keys) => page(['table Orders','\trow Order '+a,'\t\tbutton Remove, ID: delete',
  '\trow Order '+b,'\t\tbutton Remove, ID: delete'], keys);
const rotated = [2,5,6,3,4];
const i6 = (value,native) => page(['table', ...[value,'c'].flatMap(name => ['\trow',
  '\t\tcell ' + (native ? 'Value: '+name+', ID: nameCol' : 'ID: nameCol, Value: '+name), '\t\tbutton Trash'])]);
const selectedText = (label, selected) => page(['table','\trow','\t\ttext '+(selected ? '(selected)' : '()')+' '+label]);
const job = (role, value, name = 'A', row = 'row') => page(['table','\t'+row,'\t\t'+role+' Value: '+value,
  '\t\ttext Job '+name,'\t\tbutton Pause, ID: pause']);
const pause = [5,6,'\t\tbutton Pause, ID: pause'];
const progress = 'progress indicator (float)';
const save = 'await app.run(plan)';
for (const [name, target, action, history, expected] of [
  ['progress-leading', 5, save, [job(progress,40),job(progress,41)], pause],
  ['progress-ident', 5, save, [40,41].map(n=>job(progress,n,'A','row ID: job42')), pause],
  ['leading-progress-rename', 5, save, [job(progress,40),job(progress,40,'B')]],
  ['slider-leading', 5, save, [job('slider (float)',40),job('slider (float)',41)], pause],
  ['id-reuse-rotated', 3, save, [shared('A','B'),shared('A','B',rotated)]],
  ['id-reuse-shift', 3, save, [shared('A','B'),shared('B','A',rotated)], [5,4,'\t\tbutton Remove, ID: delete']],
  ['id-reuse', 3, save, [shared('A','B'),shared('C','B')]],
  ['id-reuse new row', 3, save, [shared('A','B'),shared('C','B',[2,7,4,5,6])]],
  ['keyed I6', 4, 'await app.click(4)', [i6('a'),i6('b')]],
  ['keyed I6 native', 4, save, [i6('a',true),i6('b',true)]],
  ['keyed I6 neighbour', 7, save, [i6('a',true),i6('b',true)], [7,8,'\t\tbutton Trash']],
  ['shared help URL', 5, save, ['A','B'].map(name=>file('text '+name,'link Help, URL: https://example.test'))],
  ['shared checkbox', 5, save, ['A','B'].map(name=>file('checkbox Value: 0, ID: mark','text '+name))],
  ...['field notes','entry area, draft','(summer)','() notes'].map(label => ['selected '+label, 3, 'await app.click(3)',
    [selectedText(label,false),selectedText(label,true)], [3,4,'\t\ttext (selected) '+label]]),
  ['fields-back', 1, 'await app.setValue(1,"Draft")', [
    page(recipients(['Alpha','Beta'])), page(recipients(['Beta','Alpha']),[3,2]),
    page([...recipients(['Alpha','Beta']),'text Loaded']),
  ], [1,2,'text field (settable) Recipient, Value: Alpha','Draft']],
  ['revealed', 2, save, [page(ordersView),page(shortened),page(shortened,[4,5,2,3]),page(ordersView)],
    [2,3,'button Remove']],
  ['sort-back', 3, save, [page(twins),page(twins,[2,5,6,3,4]),page([...twins,'text Loaded'])],
    [3,4,'\t\tbutton Remove']],
  ['survivor', 5, save, [firstSlice,secondSlice], [3,6,'\t\tbutton Remove']],
  ['gone', 3, save, [firstSlice,secondSlice]],
  ['url-file-reuse', 4, 'await app.click(4)', [file(filename,link('A')),file(filename,link('B'))]],
  ['url-file-reuse plan', 5, save, [file(filename,link('A')),file(filename,link('B'))]],
  ['second URL', 5, save, [file(link('Support'),link('A')),file(link('Support'),link('B'))]],
  ['second file', 5, save, [file(filename,filename+' A'),file(filename,filename+' B')]],
  ['nested ID', 5, save, [file('cell ID: fixed','cell Invoice, ID: A'),file('cell ID: fixed','cell Invoice, ID: B')]],
  ['reused row ID', 4, save, ['A','B'].map(id =>
    page(['table','\trow ID: fixed','\t\tcell Invoice, ID: '+id,'\t\tbutton Remove']))],
  ['evidence after child', 5, save, ['A','B'].map(id =>
    page(['outline','\trow ID: fixed','\t\trow Child','\t\tcell Invoice, ID: '+id,'\t\tbutton Remove']))],
  ['checkbox before name', 5, save, [checked(0,'Invoice A'),checked(0,'Invoice B')]],
  ['checkbox changed', 5, save, [checked(0,'Invoice A'),checked(1,'Invoice A')], [5,6,'\t\tbutton Remove']],
  ['twin', 3, 'await app.click(3)', [page(['table','\trow','\t\ttext area rugs']),
    page(['table','\trow (selected)','\t\ttext (selected) area rugs'])], [3,4,'\t\ttext (selected) area rugs']],
]) test('surviving addresses — '+name, wire, async t => {
  const sent = [];
  let index = 0, observed;
  const f = await fixture(t, { wireClient:true, onRequest(method,params,state) {
    if (method === 'getAXState') {
      observed = history[index];
      const {rows,keys,footer} = observed;
      if (index > 0 && index < history.length-1) index++;
      return {window:state.window, readId:state.nextReadId(), text:tree(rows)+footer,
        truncated:!!footer, rowKeys:[keys], helperIncarnation:'one', rootGeneration:1};
    }
    if (method === 'click' || method === 'setValue') {
      const [n,...args] = params.args, {rows,keys} = observed;
      sent.push([n,keys[n],rows[n-1],...args]);
      return {window:state.window, delivery:'sent-verified'};
    }
  }});
  const start = await f.js('let app = await cua.getApp("Calculator"); const plan = [{click:'+target+'}];');
  assert.ok(!start.isError,output(start));
  index = 1;
  const reply = await f.js(quiet.repeat(history.length-1)+action);
  assert.equal(observed,history.at(-1));
  assert.deepEqual(sent,expected ? [expected] : [],output(reply));
  if (name === 'id-reuse-shift') assert.equal(observed.rows[sent[0][0]-2],'\trow Order A');
  if (!expected) assert.match(output(reply),/stale|read again|not found|missing|ELEMENT_NOT_FOUND/i);
});

for (const role of [progress,'value indicator','value indicator (float)','slider','stepper','scroll bar','splitter'])
  test('Pause follows the job after a leading '+role, () => {
    const {read,click,state} = scene();
    const update = (value,name) => read(job(role,value,name).rows,[2,3,4,5,6]);
    const handle = state.handle(update(40,'A'),5);
    update(41,'A');
    for (const ref of [5,{handle}]) assert.equal(click(ref),5);
    update(41,'B');
    for (const ref of [5,{handle}]) assert.throws(()=>click(ref),{code:'STALE_ELEMENT'});
  });

test('a leading text field can still name the row', () => {
  const {read,click} = scene();
  for (const name of ['A','B']) read(file('text field Value: '+name,'text Same').rows,[2,3,4,5,6]);
  assert.throws(()=>click(5),{code:'STALE_ELEMENT'});
});

test('an identical rebuild can strip the separator without conflating text with a field', () => {
  const {read,click} = scene();
  read(['text () field notes'],[2]);
  read(['text (selected) field notes'],[4],'one',3);
  assert.equal(click(1),1);
  read(['text field notes'],[6],'one',5);
  assert.throws(()=>click(1),{code:'STALE_ELEMENT'});
});

test('literal parentheses in the name cannot disappear as an empty state marker', () => {
  for (const [before,after] of [['() fieldwork','fieldwork'],['() Annual','Annual'],['Notes () (summer)','Notes (summer)'],
    ['() (summer)','(winter)'],['() field notes','field costs']]) {
    const {read,click} = scene();
    read(['table','\trow','\t\ttext '+before],[2,3,4]);
    read(['table','\trow','\t\ttext (selected) '+after],[2,3,4]);
    assert.throws(()=>click(3),{code:'STALE_ELEMENT'});
  }
});

test('200 updates to later status text keep the same row action', () => {
  const {read,click} = scene();
  for (let i=0;i<200;i++) {
    read(['table','\trow','\t\tcell Value: A, ID: nameCol','\t\ttext Status '+i,'\t\tbutton Remove, ID: delete'],[2,3,4,5,6]);
    assert.equal(click(5),5);
  }
});

test('R26 with a surviving Cut item reaches the clipboard guard after the menu moves', () => {
  const {read,click} = scene();
  read(['text A','menu','\tmenu item Cut'],[2,3,4]);
  read(['text A','text B','menu','\tmenu item Cut'],[2,5,3,4]);
  assert.throws(()=>click(3),{code:'ACTION_UNSUPPORTED',clipboard:'untouched'});
});

test('the surviving Remove handle follows key 6 across identical slices', () => {
  const {read,click,state} = scene(slice);
  const view = read(twins,[2,3,4,5,6]);
  const handle = state.handle(view,5);
  read(twins,[2,5,6,7,8]);
  for (const ref of [5,{handle}]) assert.equal(secondSlice.keys[click(ref)],6);
});

test('stable buttons, titles and counters keep their numbers as their names change', () => {
  const { read,click } = scene();
  read(['button Play','button Cart (1)','text Old'],[2,3,4]);
  read(['text New','button Pause','button Cart (2)'],[4,2,3]);
  assert.deepEqual([click(1),click(2),click(3)], [2,3,1]);
});

for (const helper of ['one','two']) test('a different view cannot pass Save to another object, helper '+helper, () => {
  const { state,read,click } = scene();
  const before = read(['group File','\tbutton Save','group Edit','\tbutton Save'],[2,3,4,5]);
  const handle = state.handle(before, 2);
  read(['group Edit','\tbutton Save','group File','\tbutton Save'],helper==='one'?[8,9,10,11]:[2,3,4,5],helper);
  for (const ref of [2,{handle}]) assert.throws(()=>click(ref),{code:'STALE_ELEMENT'});
});

test('a whole rebuild can keep controls through a state change until the helper restarts', () => {
  const { state,read,click } = scene();
  const before = read(['checkbox Save, Value: 0','checkbox Save, Value: 0'],[2,3]);
  const handle = state.handle(before, 2);
  const changed = ['checkbox Save, Value: 0','checkbox (checked) Save, Value: 1'];
  read(changed,[8,9],'one',7);
  assert.deepEqual([click(1),click(2),click({handle})],[1,2,2]);
  read(changed,[8,9],'two',7);
  // Reused keys from another helper cannot prove the old root survived.
  for (const ref of [0,1,2,{handle}]) assert.throws(()=>click(ref),{code:'STALE_ELEMENT'});
  assert.deepEqual([click(3),click(4),click(5)],[0,1,2]);
});

test('one surviving root rules out a rebuild even if both buttons look identical', () => {
  const {read,click} = scene();
  read(['button A','button A'],[2,3]);
  read(['button A','button A'],[4,5]);
  for (const n of [1,2]) assert.throws(()=>click(n),{code:'STALE_ELEMENT'});
  read(['button A','button A','button A'],[2,4,5]);
  assert.deepEqual([click(1),click(3),click(4)],[1,2,3]);
});

test('the exception detaches old addresses before one returns beside its replacement', () => {
  const {read,click} = scene();
  read(['button A','button A'],[2,3]);
  read(['button A','button A'],[4,5],'one',6);
  read(['button A','button A','button A'],[2,4,5],'one',6);
  assert.deepEqual([click(1),click(2),click(3)],[2,3,1]);
});

test('a handle cannot follow a swapped offset without native keys', () => {
  const state=createMacReadState();
  const a=state.read({window,readId:1,text:tree(['button Save','button Cancel'])});
  const handle=state.handle(a,1);
  state.read({window,readId:2,text:tree(['button Cancel','button Save'])});
  assert.throws(()=>assertCurrent(state, 'click',{...window,args:[{handle}]}),{code:'STALE_ELEMENT'});
});

test('a diff uses stable numbers including a changed line after an insertion', () => {
  const { state,read } = scene();
  const rows=Array.from({length:24},(_,i)=>'button Option '+i);
  const ids=rows.map((_,i)=>i+2);
  const show = s => {
    const d=state.prepareDisplay([{type:'text',text:s.text}],[s],{compact:true});
    d.commit();
    return d.content[0].text;
  };
  show(read(rows,ids));
  const display=show(read(['button Top',...rows.slice(0,-1),'button Last'],[30,...ids]));
  assert.match(display,/lines changed/);
  assert.match(display,/\+ \t25 button Top/);
  assert.match(display,/\+ \t24 button Last/);
  assert.doesNotMatch(display,/Option 20|other elements have new numbers/);
});

// The eight radio transitions from the two recorded survey tables.
for (const [name, before, after] of [
  ['S11 row 47', 'radio button (collapsed) The app feels fast: Agree, Description: The app feels fast: Agree, Value: 0',
    'radio button (checked, collapsed) The app feels fast: Agree, Description: The app feels fast: Agree, Value: 1'],
  ['S11 row 62', 'radio button (collapsed) The design is easy to understand: Strongly agree, Description: The design is easy to understand: Strongly agree, Value: 0',
    'radio button (checked, collapsed) The design is easy to understand: Strongly agree, Description: The design is easy to understand: Strongly agree, Value: 1'],
  ['S11 row 69', 'radio button (collapsed) Support answers quickly: Disagree, Description: Support answers quickly: Disagree, Value: 0',
    'radio button (checked, collapsed) Support answers quickly: Disagree, Description: Support answers quickly: Disagree, Value: 1'],
  ['S11 row 84', 'radio button (collapsed) It is good value for money: Neutral, Description: It is good value for money: Neutral, Value: 0',
    'radio button (checked, collapsed) It is good value for money: Neutral, Description: It is good value for money: Neutral, Value: 1'],
  ['S112 row 73', 'radio button Description: The app feels fast: Agree, Value: 0',
    'radio button (checked) Description: The app feels fast: Agree, Value: 1'],
  ['S112 row 88', 'radio button Description: The design is easy to understand: Strongly agree, Value: 0',
    'radio button (checked) Description: The design is easy to understand: Strongly agree, Value: 1'],
  ['S112 row 95', 'radio button Description: Support answers quickly: Disagree, Value: 0',
    'radio button (checked) Description: Support answers quickly: Disagree, Value: 1'],
  ['S112 row 110', 'radio button Description: It is good value for money: Neutral, Value: 0',
    'radio button (checked) Description: It is good value for money: Neutral, Value: 1'],
  ['checkbox', 'checkbox (disabled) Keep, Value: 0', 'checkbox (focused, checked) Keep, Value: 1'],
  ['typed field', 'text field (settable) Note, Value: old', 'text field (settable, focused) Note, Value: new, Selected text: new'],
  ['selected row', 'row (selectable) Item, Value: 0', 'row (selected, expanded) Item, Value: 1'],
]) test(name + ' changes state without replacing its item', () => {
  const { state, read, click } = scene();
  const rows = value => name === 'selected row' ? ['outline Items', '\t' + value, '\t\tcell Name', '\t\t\ttext Alpha']
    : ['table Survey', '\trow Question', '\t\tcell Answer', '\t\t\t' + value];
  const shown = read(rows(before), [2, 3, 4, 5]);
  const handle = state.handle(shown, 4);
  read(rows(after), [2, 3, 4, 5]);
  assert.deepEqual([click(2), click(3), click(4), click({ handle })], [2, 3, 4, 4]);
});

test('a reused list object retires its children when the file, URL or cell text changes', () => {
  for (const cell of ['cell', 'cell Description: Name']) for (const content of [
    'text Value: A', 'text field (settable) Description: Name, Value: A',
    'text field (file name) Value: A', 'link Preview, URL: file:///A',
  ]) {
    const { state, read, click } = scene();
    const rows = label => ['list Files', '\trow', '\t\t' + cell, '\t\t\t' + label, '\t\tbutton Preview'];
    const shown = read(rows(content), [2, 3, 4, 5, 6]);
    const handle = state.handle(shown, 5);
    read(rows(content.slice(0, -1) + 'B'), [2, 3, 4, 5, 6]);
    for (const ref of [2, 3, 4, 5, { handle }]) assert.throws(() => click(ref), { code: 'STALE_ELEMENT' });
  }
});
