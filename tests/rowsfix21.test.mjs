import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { documentReadText } from '../plugins/sleight/lib/repl/document-read.mjs';
import { actionResultPrivacy, createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const root = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 button Clear\n\t2 table Items';
const before = root + '\n\t\t3 row First\n\t\t4 row Other\n\t5 button Preview\n\t6 button Remove\nsleight: list 2, 2/80 rows. Scroll for more.';
const after = root + '\n\t\t3 row Next\n\t4 button Preview\n\t5 button Remove\nsleight: list 2, 1/80 rows. Scroll for more.';
const quiet = 'await app.scroll(2,"down",1); await app.getAXState({emit:false}); ';
for (const [name, code] of [
  ['direct control', quiet + 'await app.click(5)'],
  ['saved computed number', 'const text = await app.getAXState({emit:false}); const n = Number(text.match(/(\\d+) button Preview/)[1]); ' + quiet + 'await app.click(n)'],
  ['literal in helper', 'const preview = () => app.click(5); ' + quiet + 'await preview()'],
  ['literal in stored plan', 'const plan = [{click:5}]; ' + quiet + 'await app.run(plan)'],
  ['literal in direct plan', quiet + 'await app.run([{click:5}])'],
  ['click via alias', 'const a = app; ' + quiet + 'await a.click(5)'],
  ['click via parenthesized method', quiet + 'await (app.click)(5)'],
]) test(name, { skip: replWorkerSkip }, async t => {
  let scrolled = false;
  const f = await fixture(t, { initial: before, realPolicy: true, sentVerified: true, onRequest(method, params, state) {
    if (method === 'scroll') {
      scrolled = true;
      return { window: state.window, delivery: 'sent-verified' };
    }
    if (method === 'getAXState') return { window: state.window, readId: state.nextReadId(), truncated: true,
      text: scrolled ? after : before, [Symbol.for('sleight.rowKeys')]: () => [scrolled ? [1,2,3,8,6,7] : [1,2,3,4,5,6,7]] };
  }});
  const start = await f.js('let app = await cua.getApp("Calculator");');
  assert.match(JSON.stringify(start.content), /5 button Preview/);
  const answer = await f.js(code);
  assert.ok(scrolled, JSON.stringify(answer));
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [4], JSON.stringify(answer));
  const view = await f.js('await app.getAXState({disableDiffing:true});');
  assert.match(JSON.stringify(view.content), /5 button Preview/);
});

const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
  app: 'Calculator', title: 'Calculator', identityVerified: true };
function setup() {
  const state = createMacReadState();
  let readId = 0;
  const read = (text, keys, helperIncarnation = 'one') => state.read({ window, readId: ++readId, text,
    truncated: text.includes('Scroll for more'), helperIncarnation, rootGeneration: 1,
    ...keys && { [Symbol.for('sleight.rowKeys')]: () => keys } });
  const click = n => assertCurrent(state, 'click', { ...window, args: [n] }, 'c').targets[0];
  return { state, read, click };
}

test('a changed table gets a new number and translates the footer, list and rename hint', () => {
  const { read, click } = setup();
  read(before.split('\nsleight')[0], [[1,2,3,4,5,6,7]]);
  const text = after.replace('3 row Next', '3 row Next\n\t\t\t4 text field (use app.fill on row 3 with the new name) File')
    .replace('4 button', '5 button').replace('5 button Remove','6 button Remove') + '\nThe focused UI element is 4 text field File';
  const view = read(text.replace('table Items', 'table Files'), [[1,2,9,10,11,6,7]]);
  assert.match(view.text, /7 table Files/);
  assert.match(view.text, /list 7,/);
  assert.match(view.text, /9 text field \(use app.fill on row 8 /);
  assert.match(view.text, /element is 9 text field/);
  assert.throws(() => click(3), {code:'STALE_ELEMENT'});
  assert.equal(click(8), 3);
});

test('a return keeps its number across quiet reads and reset, a replacement helper sees a changed view', () => {
  const { state, read, click } = setup();
  read(before, [[1,2,3,4,5,6,7]]);
  read(after, [[1,2,3,8,6,7]]);
  state.reset();
  const back = read(after.replace('3 row Next','3 row Other'), [[1,2,3,5,6,7]]);
  assert.match(back.text, /4 row Other/);
  assert.equal(click(4), 3);
  read(before.split('\nsleight')[0], [[1,2,3,4,5,6,7]], 'two');
  assert.throws(() => click(4), {code:'STALE_ELEMENT'});
});

test('a recycled cell gets a fresh number and an identical rebuild retains it', () => {
  const { read, click } = setup();
  read(before, [[1,2,3,4,5,6,7]]);
  const changed = read(after, [[1,2,3,4,6,7]]);
  assert.match(changed.text, /7 row Next/);
  assert.throws(() => click(3), {code:'STALE_ELEMENT'});
  const expired = read(after, [[20000,20001,20002,20003,20004,20005]]);
  assert.match(expired.text, /7 row Next/);
  assert.equal(click(7), 3);
});

test('the number on an ordinary read after a cut is also the number on handles and choices', () => {
  const { state, read, click } = setup();
  read(before, [[1,2,3,4,5,6,7]]);
  const view = read(after.split('\nsleight')[0], [[1,2,3,8,6,7]]);
  assert.match(view.text, /5 button Preview/);
  assert.equal(click({ handle: state.handle(view, 5) }), 4);
  assert.equal(state.handlesFor(window, [5], 'c')[0].row, 5);
  assert.equal(click({ handle: state.handlesFor(window, [5], 'c')[0].handle }), 4);
  assert.equal(state.resolveRef('click', { ...window, args: [5] }, 'c').row, 5);
  let listed = false;
  state.prepareDisplay([{ type:'text', text:view.text }], [view], {
    decision(snapshot, display, choices) {
      listed = true;
      assert.equal(choices.find(choice => choice.label === 'Preview').n, 5);
    },
  });
  assert.ok(listed);
});

test('a private field and its document supplement follow the same moved control', () => {
  const { state, read } = setup();
  const field = text => text.replace('button Preview', 'text field Card number, Value: 42424242');
  read(field(before), [[1,2,3,4,5,6,7]]);
  const view = read(field(after), [[1,2,3,8,6,7]]);
  const masked = actionResultPrivacy(state.nativeSnapshot(view).text, [], new Map(), new Set(), view.text);
  assert.match(masked.projected, /5 text field \[value hidden\]/);
  assert.doesNotMatch(masked.projected, /42424242/);
  const document = state.displayDocument(view, { version: 1, sections: [{ element: 4, text: 'element 4 cursor offset 1' }],
    needsPixels: false, protected: false });
  assert.equal(documentReadText({ ...view, document }), '\tdocument element 5\n\telement 5 cursor offset 1');
});

test('the first ordinary prefix and a later slice use one numbering through the wire client', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { realPolicy: true, wireClient: true, sentVerified: true, onRequest(method, params, state) {
    if (method !== 'getAXState') return;
    const readId = state.nextReadId();
    return { window: state.window, readId, rootGeneration: 1, helperIncarnation: 'fixture', truncated: true,
      text: readId === 1 ? before.split('\nsleight')[0] : after,
      rowKeys: [readId === 1 ? [1,2,3,4,5,6,7] : [1,2,3,8,6,7]] };
  } });
  const start = await f.js('let app = await cua.getApp("Calculator");');
  assert.match(JSON.stringify(start.content), /5 button Preview/);
  const result = await f.js('const saved = 5; await app.getAXState({emit:false}); await app.click(saved)');
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [4], JSON.stringify(result));
});

const orders = (indices, cut = false) => 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 table Orders' +
  indices.map((order, i) => '\n\t\t' + (i + 2) + ' row Order-' + order).join('') +
  (cut ? '\nsleight: list 1, 2/80 rows. Scroll for more.' : '');
const opening = Array.from({ length: 12 }, (_, i) => i);
const vector = rows => [1, 2, ...rows.map(i => i + 3)];
for (const mode of ['find', 'screenshot', 'saved plan', 'quiet reorder']) {
  test(mode + ' before the first cut cannot give Order-9’s number to Order-50', { skip: replWorkerSkip }, async t => {
    const second = mode === 'quiet reorder' ? [...opening.slice(0, 9), 50] : opening.slice(0, 9);
    const f = await fixture(t, { realPolicy: true, wireClient: true, sentVerified: true, onRequest(method, params, state) {
      if (method === 'scroll') return { window: state.window, delivery: 'sent-verified' };
      if (!['getAXState', 'getAXStateAndScreenshot'].includes(method)) return;
      const readId = state.nextReadId(), rows = readId === 1 ? opening : readId === 2 ? second : [50, 51];
      return { window: state.window, readId, rootGeneration: 1, helperIncarnation: 'fixture', truncated: true,
        text: orders(rows, readId >= 3),
        ...method === 'getAXStateAndScreenshot' && { screenshot: { data: 'Zml4dHVyZQ==', mimeType: 'image/png' }, coordinateReadId: readId },
        rowKeys: [vector(rows)] };
    } });
    const start = await f.js('let app = await cua.getApp("Calculator");');
    assert.match(JSON.stringify(start.content), /11 row Order-9/);
    const probe = mode === 'screenshot' ? 'getAXStateAndScreenshot({emit:false})' :
      mode === 'quiet reorder' ? 'getAXState({emit:false})' : 'find({label:"Order-0"})';
    const reply = await f.js('const plan = [{click:11}]; await app.scroll(1,"down",1); await app.' + probe +
      '; await app.getAXState({emit:false}); await app.' + (mode === 'saved plan' ? 'run(plan)' : 'click(11)'));
    const output = JSON.stringify(reply.content);
    assert.ok(f.calls.filter(c => c.method.startsWith('getAXState')).length >= 3, output);
    assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [], output);
    assert.match(output, /STALE_ELEMENT|no longer matches|read again|ELEMENT_NOT_FOUND/i);
  });
}

test('losing the first vector on a protocol error cannot restore issued numbers', () => {
  const { read, click } = setup();
  read(orders(opening), [vector(opening)]);
  assert.throws(() => read('broken', [vector([50, 51])]), { code: 'DRIVER_PROTOCOL' });
  const next = read(orders([50, 51], true), [vector([50, 51])]);
  assert.throws(() => click(2), { code: 'STALE_ELEMENT' });
  assert.match(next.text, /14 row Order-50/);
});

test('a longer read from a failed cell still reserves the whole range', () => {
  const { state, read, click } = setup();
  read(orders([0]));
  const long = read(orders(opening), [vector(opening)]);
  state.endCell([{ type: 'text', text: long.text }], [long], { canDeliver: () => false });
  read(orders([0]));
  const view = read(orders([50, 51], true), [vector([50, 51])]);
  for (const n of [4, 15]) assert.throws(() => click(n), { code: 'STALE_ELEMENT' });
  assert.match(view.text, /19 row Order-50/);
  assert.equal(click(19), 2);
});

test('consecutive ordinary reads with lost vectors cannot share shifted offsets', () => {
  const { read, click } = setup();
  read(orders([0, 1]), [vector([0, 1])]);
  const a = read(orders([0]));
  const n = Number(a.text.match(/(\d+) row Order-0/)[1]);
  read(orders([50]));
  assert.throws(() => click(n), { code: 'STALE_ELEMENT' });
});
