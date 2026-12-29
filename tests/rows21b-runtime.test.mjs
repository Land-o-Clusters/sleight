import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { elementLine, elementSpec } from '../plugins/sleight/lib/replay.mjs';

const root = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator\n\t1 button Clear\n\t2 table Items';
const hint = '\nsleight: list 2, 1/80 rows. Scroll for more.';
const top = root + '\n\t\t3 row First\n\t\t4 row Other';
const middle = root + '\n\t\t3 row Next' + hint;
const acquire = 'let app = await cua.getApp("Calculator");';
const output = result => result.content.map(c => c.text).join('\n');
const runtime = { skip: replWorkerSkip };

for (const ref of ['saved', '3']) test('scroll cannot retarget ' + ref + ' to another row through the relay', runtime, async t => {
  let scrolled = false;
  const f = await fixture(t, { initial: top, realPolicy: true, onRequest(method, params, state) {
    if (method === 'scroll') {
      scrolled = true;
      return { window: state.window, delivery: 'sent-verified' };
    }
    if (method === 'getAXState') return { window: state.window, readId: state.nextReadId(), truncated: true,
      text: scrolled ? middle : top, [addresses]: () => [scrolled ? [1,2,3,6] : [1,2,3,4,5]] };
  } });
  const reply = await f.js(acquire + ' const saved = await app.find({label:"First"}); await app.scroll(2,"down",1); ' +
    'await app.getAXState(); await app.click(' + ref + ');');
  assert.equal(scrolled, true, output(reply));
  assert.equal(f.calls.filter(c => c.method === 'click').length, 0, output(reply));
  assert.match(output(reply), /STALE_ELEMENT|no longer matches|read again/i);
  const retry = await f.js('const view = await app.getAXState(); await app.click(Number(view.match(/(\\d+) row Next/)[1]));');
  assert.equal(f.calls.filter(c => c.method === 'click').length, 1, output(retry));
});

test('a cut cannot transfer a saved row or its child to another file with the same name', () => {
  const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
    app: 'Calculator', title: 'Calculator', identityVerified: true };
  for (const n of [3, 4]) {
    const state = createMacReadState();
    const read = (readId, dir) => state.read({ window, readId, truncated: true, [addresses]: () => [[1,2,3,4,5]],
      text: root + '\n\t\t3 row ID: same\n\t\t\t4 text A, URL: file:///' + dir + '/A' + hint });
    const old = read(1, 'X'), handle = state.handle(old, n);
    state.returnToCell(old, 'c');
    read(2, 'Y');
    for (const target of [n, { handle }]) assert.throws(() => assertCurrent(state, 'click',
      { ...window, readId: 2, args: [target] }, 'c'), { code: 'STALE_ELEMENT' });
  }
});

test('relay makes no unchanged claim when a toolbar action leaves a cut list looking identical', runtime, async t => {
  const f = await fixture(t, { initial: middle, sentVerified: true, realPolicy: true, readTruncated: () => true });
  await f.js(acquire);
  const result = await f.js('await app.click(1); await app.getAXState();');
  assert.equal(f.calls.some(c => c.method === 'click'), true, output(result));
  assert.doesNotMatch(output(result), /nothing changed|changed nothing|no change since|UI unchanged/i);
});

test('the window mask carries a bullet in an offscreen filename into later requests', runtime, async t => {
  const first = root + '\n\t\t3 row First\n\t\t\t4 text field Value: • Notes.txt\n\t5 search field Value: Keep private';
  const f = await fixture(t, { initial: first, realPolicy: true, readTruncated: () => true });
  const result = await f.js(acquire + ' await app.getAXState();');
  assert.doesNotMatch(output(result), /Keep private/);
  const reads = f.calls.filter(c => c.method === 'getAXState');
  assert.ok(reads.length > 1, output(result));
  assert.equal(reads.at(-1).params.ordinaryRows, true);
});

for (const verb of ['find({label:"Other"})', 'findAll({label:"Other"})', 'choose(2,"Other")',
  'waitFor("Other", 0)', 'pickFromList(2,"Other")']) test(verb + ' reads in ordinary order', runtime, async t => {
  const f = await fixture(t, { initial: top.replace('table', 'list'), realPolicy: true });
  await f.js(acquire);
  const start = f.calls.length;
  const result = await f.js('await app.' + verb + ';');
  const reads = f.calls.slice(start).filter(c => c.method === 'getAXState');
  assert.equal(reads[0]?.params.ordinaryRows, true, output(result));
});

test('a saved ordinary row cannot become a toolbar button after the cut', () => {
  const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
    app: 'Calculator', title: 'Calculator', identityVerified: true };
  const state = createMacReadState();
  const old = state.read({ window, readId: 1, truncated: true, text: top });
  const handle = state.handle(old, 4);
  state.returnToCell(old, 'c');
  state.read({ window, readId: 2, truncated: true, text: middle.replace(hint, '\n\t4 button Clear' + hint) });
  for (const target of [4, { handle }]) assert.throws(() => assertCurrent(state, 'click',
    { ...window, readId: 2, args: [target] }, 'c'), { code: 'STALE_ELEMENT' });
});

test('a replay cannot infer uniqueness from a cut list or reuse an older number', () => {
  assert.equal(elementSpec(elementLine([middle], 3)), undefined);
  assert.equal(elementSpec(elementLine([top, middle], 4)), undefined);
  assert.deepEqual(elementSpec(elementLine([top], 3)), { label: 'First' });
});

const duplicate = root + '\n\t\t3 row Work, ID: twin';
const ordinary = duplicate + '\n\t\t4 row Work, ID: twin\n\t\t5 row Elsewhere';
const sliced = duplicate + hint;

const addresses = Symbol.for('sleight.rowKeys');
async function listRuntime(t, before, after, full, keys = new Map()) {
  let scrolled = false;
  return fixture(t, { initial: before, realPolicy: true, sentVerified: true, onRequest(method, params, state) {
    if (method === 'setValue') return { window: state.window, delivery: 'sent-verified' };
    if (method === 'scroll') {
      scrolled = true;
      return { window: state.window, delivery: 'sent-verified' };
    }
    if (method === 'getAXState') {
      const text = params.ordinaryRows && full ? full : scrolled ? after : before;
      return { window: state.window, readId: state.nextReadId(), truncated: true, text,
        [addresses]: () => [[1, 2, 3, ...keys.get(text) ?? [4, 5, 6]]] };
    }
  } });
}

for (const selector of ['{label:"Work"}', '{id:"twin"}', '"twin"']) test('a cut cannot prove a unique click for ' + selector, runtime, async t => {
  const f = await listRuntime(t, sliced, sliced, ordinary);
  await f.js(acquire);
  const result = await f.js('await app.click(' + selector + ');');
  assert.equal(f.calls.some(c => c.method === 'click'), false, output(result));
  assert.equal(f.calls.some(c => c.method === 'getAXState' && c.params.ordinaryRows), true, output(result));
});

test('a selector can reach a hidden unique row on the ordinary map', runtime, async t => {
  const f = await listRuntime(t, sliced, sliced, ordinary);
  await f.js(acquire);
  const result = await f.js('await app.click({label:"Elsewhere"});');
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [5], output(result));
});

test('a quiet read cannot switch Preview to Remove below the list', runtime, async t => {
  const first = top + '\n\t5 button Preview\n\t6 button Remove' + hint.replace('1/80','2/80');
  const last = middle.replace(hint, '\n\t4 button Preview\n\t5 button Remove' + hint);
  const f = await listRuntime(t, first, last, undefined, new Map([[last, [7, 6, 8]]]));
  await f.js(acquire);
  const result = await f.js('await app.scroll(2,"down",1); await app.getAXState({emit:false}); await app.click(5);');
  assert.equal(f.calls.some(c => c.method === 'scroll'), true, output(result));
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [4], output(result));
});

test('choose clicks its own fresh match despite the earlier slice', runtime, async t => {
  const f = await listRuntime(t, sliced, sliced, ordinary);
  const result = await f.js(acquire + ' await app.choose(2,"Elsewhere");');
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [5], output(result));
});

test('a session decision binds a displayed slice even without complete choices', runtime, async t => {
  const previous = process.env.SLEIGHT_GLIDE_DECISIONS;
  process.env.SLEIGHT_GLIDE_DECISIONS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.SLEIGHT_GLIDE_DECISIONS;
    else process.env.SLEIGHT_GLIDE_DECISIONS = previous;
  });
  const f = await listRuntime(t, sliced, middle);
  const first = await f.js(acquire + ' await app.getAXState({disableDiffing:true});');
  assert.match(output(first), /3 row Work/);
  const last = await f.js('await app.scroll(2,"down",1); await app.getAXState();');
  assert.match(output(last), /4 row Next/);
  const result = await f.js('await app.click(4);');
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [3], output(result));
});

test('a slice delivered unchanged by decision formatting replaces the last number map', () => {
  const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
    app: 'Calculator', title: 'Calculator', identityVerified: true };
  const state = createMacReadState();
  let next;
  for (const [i,text] of [sliced, middle].entries()) {
    const snapshot = state.read({ window, readId: i + 1, text, truncated: true });
    const content = [{ type: 'text', text: snapshot.text }];
    if (i) next = Number(snapshot.text.match(/(\d+) row Next/)[1]);
    const batch = state.prepareDisplay(content, [snapshot], {
      decision: () => assert.fail('a cut cannot issue complete choices'), decisionTargets: new Set([snapshot]),
      forceFull: i === 0 ? new Set([snapshot]) : new Set(),
    });
    assert.deepEqual(batch.content, content);
    batch.commit();
    assert.equal(state.deliveredTree(window), text);
  }
  assert.throws(() => assertCurrent(state, 'click', { ...window, args: [3] }, 'next'), { code: 'STALE_ELEMENT' });
  assert.deepEqual(assertCurrent(state, 'click', { ...window, args: [next] }, 'next').targets, [3]);
});

test('fill by name checks the ordinary list for a second match', runtime, async t => {
  const f = await listRuntime(t, sliced, sliced, ordinary);
  await f.js(acquire);
  const result = await f.js('await app.fill({label:"Work"}, "draft");');
  assert.equal(f.calls.some(c => c.method === 'setValue'), false, output(result));
  assert.equal(f.calls.some(c => c.method === 'getAXState' && c.params.ordinaryRows), true, output(result));
});

const tail = duplicate + '\n\t4 button Preview' + hint;
const prefix = root + '\n\t\t3 row Other';
for (const [label, n] of [['Work', 3], ['Preview', 4]]) test('a timed walk cannot lose visible ' + label, runtime, async t => {
  const f = await listRuntime(t, tail, tail, prefix, new Map([[prefix, [9]]]));
  await f.js(acquire);
  const result = await f.js('await app.click({label:"' + label + '"});');
  assert.ok(f.calls.some(c => c.method === 'getAXState' && c.params.ordinaryRows), output(result));
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [n], output(result));
});

test('the ordinary prefix and the visible twin disagree despite identical lines', runtime, async t => {
  const f = await listRuntime(t, tail, tail, duplicate, new Map([[duplicate, [9]]]));
  await f.js(acquire);
  const result = await f.js('await app.click({label:"Work"});');
  assert.equal(f.calls.some(c => c.method === 'click'), false, output(result));
});

test('a selector followed by the displayed tail number still reaches Preview', runtime, async t => {
  const f = await listRuntime(t, tail, tail, duplicate + '\n\t\t4 row Other', new Map([[tail, [4, 9]]]));
  await f.js(acquire);
  const result = await f.js('await app.click({label:"Work"}); await app.click(4);');
  assert.ok(f.calls.some(c => c.method === 'getAXState' && c.params.ordinaryRows), output(result));
  assert.deepEqual(f.calls.filter(c => c.method === 'click').map(c => c.params.args[0]), [3, 4], output(result));
  assert.equal(f.calls.filter(c => c.method === 'click').at(-1).params.readId, 3);
});

const binding = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'org.test.Editor',
  app: 'Calculator', title: 'Calculator', identityVerified: true };
function addressed() {
  const state = createMacReadState();
  let readId = 0;
  const read = (text, ids, helperIncarnation = 'first') => state.read({ window: binding, readId: ++readId,
    truncated: true, text, helperIncarnation, [addresses]: () => [[1,2,3,...ids]] });
  const display = snapshot => state.prepareDisplay([{ type: 'text', text: snapshot.text }], [snapshot], {
    decision: () => assert.fail(), decisionTargets: new Set([snapshot]),
  }).commit();
  const click = ref => assertCurrent(state, 'click', { ...binding, args: [ref] }, 'c').targets[0];
  return { state, read, display, click };
}

test('the same row and button can become selected and enabled at new offsets', () => {
  const { state, read, display, click } = addressed();
  const old = read(tail.replace('button Preview', 'button (disabled) Preview'), [4, 5]);
  display(old);
  const handle = state.handle(old, 3);
  read(tail.replace('3 row Work', '3 row Other\n\t\t4 row (selected) Work').replace('4 button', '5 button'), [6, 4, 5]);
  assert.equal(click(4), 5);
  assert.equal(click(3), 4);
  assert.equal(click({ handle }), 4);
});

for (const reset of ['endTurn', 'reset']) test('identical lines after ' + reset + ' respect surviving addresses', () => {
  const { state, read, display, click } = addressed();
  display(read(sliced, [4]));
  state[reset]();
  const next = read(sliced, reset === 'reset' ? [4] : [9], reset === 'reset' ? 'second' : 'first');
  state.returnToCell(next, 'c');
  assert.throws(() => click(3), { code: 'STALE_ELEMENT' });
  if (reset === 'reset') {
    // A different helper cannot vouch for the old root or its rows.
    assert.throws(() => click(0), { code: 'STALE_ELEMENT' });
    assert.equal(click(7), 3);
  } else assert.equal(click(4), 3); // Only the row was replaced.
});

test('a delivered ordinary prefix replaces the slice in decision mode', () => {
  const { state, read, display, click } = addressed();
  display(read(sliced, [4]));
  display(read(prefix, [9]));
  assert.equal(state.deliveredTree(binding), prefix);
  assert.throws(() => click(3), { code: 'STALE_ELEMENT' });
  assert.equal(click(4), 3);
});

test('fill checks the prefix then binds a visible control beyond it', runtime, async t => {
  const text = tail.replace('button Preview', 'text field Preview');
  const f = await listRuntime(t, text, text, prefix, new Map([[prefix, [9]]]));
  await f.js(acquire);
  const result = await f.js('await app.fill({label:"Preview"}, "draft");');
  assert.ok(f.calls.some(c => c.method === 'getAXState' && c.params.ordinaryRows), output(result));
  assert.deepEqual(f.calls.filter(c => c.method === 'setValue').map(c => c.params.args[0]), [4], output(result));
});

test('the picker focuses the row it computed on its own walk', runtime, async t => {
  const list = root.replace('table', 'list');
  const text = list + '\n\t\t3 row Delta\n\t\t4 row Victor\n\t\t5 row Zulu' + hint.replace('1/80', '3/80');
  const all = list + '\n\t\t3 row Alpha\n\t\t4 row Bravo\n\t\t5 row Charlie\n\t\t6 row Delta\n\t\t7 row Victor\n\t\t8 row Zulu';
  const f = await listRuntime(t, text, text, all, new Map([[text, [7,8,9]], [all, [4,5,6,7,8,9]]]));
  await f.js(acquire);
  const result = await f.js('await app.pickFromList(2, "Charlie");');
  assert.ok(f.calls.some(c => c.method === 'getAXState' && c.params.ordinaryRows), output(result));
  assert.equal(f.calls.find(c => c.method === 'click')?.params.args[0], 5, output(result));
});

test('two reads of a slice cannot erase the disagreement with a hidden twin', runtime, async t => {
  const f = await listRuntime(t, tail, tail, duplicate, new Map([[duplicate, [9]]]));
  await f.js(acquire);
  const result = await f.js('await app.findAll({label:"Work"}); await app.findAll({label:"Work"}); await app.click({label:"Work"});');
  assert.ok(f.calls.filter(c => c.params.ordinaryRows).length >= 2, output(result));
  assert.equal(f.calls.some(c => c.method === 'click'), false, output(result));
});

const pair = top + hint.replace('1/80', '2/80');
const swapped = pair.replace('3 row First\n\t\t4 row Other', '3 row Other\n\t\t4 row First');
async function shifted(t, after = swapped, before = pair, restore = false) {
  return fixture(t, { realPolicy: true, sentVerified: true, onRequest(method, params, state) {
    if (method === 'getAXState') {
      const readId = state.nextReadId(), first = readId === 1 || restore && readId > 2;
      const text = first ? before : after;
      return { window: state.window, readId, text, settled: true, truncated: text.includes('Scroll for more.'),
        helperIncarnation: 'fixture', rootGeneration: 42,
        [addresses]: () => [first ? [1,2,3,4,5,6] : [1,2,3,5,4,6]] };
    }
    if (['scroll','setValue','drag'].includes(method)) return { window: state.window, delivery: 'sent-verified' };
  } });
}
const quiet = 'const t = await app.getAXState({emit:false}); ';
const targets = (f, method = 'click') => f.calls.filter(c => c.method === method).map(c => c.params.args[0]);

test('a failed cell prints the same number the next literal uses', runtime, async t => {
  const f = await shifted(t);
  await f.js(acquire);
  const failed = await f.js('await app.scroll(2,"down",1); throw Error("late");');
  assert.ok(failed.isError && output(failed).includes('4 row Other'), output(failed));
  const result = await f.js('await app.getAXState({emit:false}); await app.click(4);');
  assert.deepEqual(targets(f), [3], output(result));
});

test('one cell can use both a computed number and the original literal twice', runtime, async t => {
  const f = await shifted(t);
  await f.js(acquire);
  const result = await f.js(quiet + 'const n = Number(t.match(/(\\d+) row Other/)[1]); await app.click(n); await app.click(3); await app.click(3);');
  assert.deepEqual(targets(f), [3,4,4], output(result));
});

test('each end of a drag can have its own source read', runtime, async t => {
  const f = await shifted(t);
  await f.js(acquire);
  const result = await f.js(quiet + 'const n = Number(t.match(/(\\d+) row Other/)[1]); await app.drag(3,n);');
  assert.deepEqual(f.calls.find(c => c.method === 'drag')?.params.args, [4,3], output(result));
});

test('the same calculation keeps its target before and after a quiet read', runtime, async t => {
  const f = await shifted(t);
  await f.js(acquire);
  const prior = await f.js('const priorText = await app.getAXState({emit:false}); void 0;');
  assert.ok(!output(prior).includes('3 row Other'), output(prior));
  const result = await f.js('const use = () => app.click(1 + 2); await use(); const again = await app.getAXState({emit:false}); await use();');
  assert.deepEqual(targets(f), [4,4], output(result));
});

test('a form step fills the field from the plan read after a list moves', runtime, async t => {
  const f = await shifted(t, root + '\n\t3 text field City\n\t\t4 row First');
  await f.js(acquire);
  const result = await f.js('await app.run([{form:[["City","Oslo"]]}]);');
  assert.deepEqual(targets(f, 'setValue'), [3], output(result));
});

test('focus follows the newest observation after a cut', runtime, async t => {
  const f = await shifted(t, root + '\n\t3 text field (focused) City\n\t4 text field State',
    root + '\n\t3 text field (focused) State\n\t4 text field City' + hint);
  await f.js(acquire);
  const result = await f.js(quiet + 'await app.setValue({focused:true},"Oslo");');
  assert.deepEqual(targets(f, 'setValue'), [3], output(result));
});

test('a JS reset with the same helper preserves the printed row identity', runtime, async t => {
  const f = await shifted(t);
  await f.js(acquire);
  const reset = await f.call('js_reset', {});
  assert.ok(!reset.isError, output(reset));
  const result = await f.js(acquire + ' await app.click(3);');
  assert.deepEqual(targets(f), [4], output(result));
});

test('a literal fill target and a computed one resolve on different reads', runtime, async t => {
  const fields = text => text.replaceAll('row ', 'text field ');
  const f = await shifted(t, fields(swapped), fields(pair));
  await f.js(acquire);
  const result = await f.js(quiet + 'const n = Number(t.match(/(\\d+) text field Other/)[1]); await app.fill(n, "abc"); await app.fill(3, "def");');
  assert.deepEqual(targets(f, 'setValue'), [3,4], output(result));
});

test('a batch can mix a computed target and a literal on the same read', runtime, async t => {
  const fields = text => text.replaceAll('row ', 'text field ') + '\n\t5 text field Notes';
  const f = await shifted(t, fields(swapped), fields(pair));
  await f.js(acquire);
  const result = await f.js(quiet + 'const n = Number(t.match(/(\\d+) text field Other/)[1]); await app.fillBatch([[n,"abc"],[5,"def"]]);');
  assert.deepEqual(targets(f, 'setValue'), [3,5], output(result));
});

for (const [reason, plan] of [
  ['stopOn', '[{click:3}],{stopOn:"Sign in"}'],
  ['expect', '[{click:3,expect:"Sent"}],{waitMs:0}'],
  ['a query', '[{read:"Clear"},{click:3}]'],
  ['a nested branch', '[{ifVisible:"Missing",then:[{click:1}],else:[{click:3}]}]'],
]) test('a plan literal keeps the displayed row after ' + reason, runtime, async t => {
  const f = await shifted(t);
  await f.js(acquire);
  const result = await f.js('await app.run(' + plan + ');');
  assert.deepEqual(targets(f), [4], output(result));
});

test('one number means one target across literal and computed plan steps', runtime, async t => {
  const f = await shifted(t);
  await f.js(acquire);
  const result = await f.js(quiet + 'const n = 3; await app.run([{click:3},{click:n}]);');
  assert.deepEqual(targets(f), [4,4], output(result));
});

test('a spread changes the step index but leaves the following literal intact', runtime, async t => {
  const f = await shifted(t);
  await f.js(acquire);
  const result = await f.js(quiet + 'const prefix = [{click:3},{click:3}]; await app.run([...prefix,{click:3}]);');
  assert.deepEqual(targets(f), [4,4,4], output(result));
});

for (const step of ['fill:[3,"abc"]', 'fillBatch:[[3,"abc"]]', 'choose:[3,"Other"]'])
  test('a plan marks the literal target in ' + step, runtime, async t => {
    const fields = text => text.replaceAll('row ', 'text field ');
    const f = await shifted(t, fields(swapped), fields(pair));
    await f.js(acquire);
    const result = await f.js(quiet + 'await app.run([{' + step + '}]);');
    assert.equal(targets(f, step.startsWith('choose') ? 'click' : 'setValue')[0], 4, output(result));
  });

for (const verb of ['find("Clear")', 'findAll("Clear")', 'run([{click:n}],{stopOn:"Sign in"})'])
  test('a private read inside ' + verb + ' cannot supply a computed number', runtime, async t => {
    const f = await shifted(t);
    await f.js(acquire);
    const result = await f.js('const n = 3; await app.' + verb + (verb.startsWith('run') ? ';' : '; await app.click(n);'));
    assert.ok(f.calls.some(c => c.method === 'getAXState' && c.params.ordinaryRows), output(result));
    assert.deepEqual(targets(f), [4], output(result));
  });

for (const source of ['(await app.run([{read:"Clear"}])).state.text', 'await app.getAXState({emit:false})'])
  test('find and waitFor preserve numbers returned by ' + source, runtime, async t => {
    const f = await shifted(t, swapped.replace(hint.replace('1/80','2/80'), ''), pair, true);
    await f.js(acquire);
    const result = await f.js('const text = ' + source + '; const n = Number(text.match(/(\\d+) row Other/)[1]); ' +
      'await app.find("Clear"); await app.waitFor("Clear",0); await app.click(n);');
    assert.deepEqual(targets(f), [4], output(result));
  });
