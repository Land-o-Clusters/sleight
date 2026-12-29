import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createIntentVerbs } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { createCua } from '../plugins/sleight/lib/repl/cua.mjs';
import { fixture } from './fixtures/gls2-runtime.mjs';
import { decisions } from './fixtures/operation-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const recorded = readFileSync(new URL('./fixtures/gtf15-finder-tree.txt', import.meta.url), 'utf8');
const selected = recorded.replace('96 row (selectable)', '96 row (selected)');

const gtf15h = readFileSync(new URL('./fixtures/gtf15h-finder-tree.txt', import.meta.url), 'utf8');
const [initialName] = gtf15h.split(/^--- .* ---\n/m).slice(1);

// strippair trace-3777. Keep the list subtree and numbers, replacing unrelated sidebar items.
const finder = { app: 'Finder', bundleId: 'com.apple.finder', title: 'Files-4c8f9bee-d71c0995e5e43b54',
  windowId: '705766', pid: 735, processStart: '1795814162.30710' };
const list = [
  'Window: "' + finder.title + '", App: Finder.',
  '0 standard window ' + finder.title + ', ID: FinderWindow',
  ...Array.from({ length: 104 }, (_, i) => '\t' + (i + 1) + ' container'),
  '\t105 outline (focused) Description: list view, ID: ListView',
  '\t\t106 row (selectable) Secondary Actions: Show Default UI, Show Alternate UI',
  '\t\t\t107 cell (focused) Secondary Actions: Open Finder item',
  '\t\t\t\t108 image',
  '\t\t\t\t109 text field (file name, use app.fill on row 106 with the new name) Value: alpha.txt, URL: file:///tmp/alpha.txt, Secondary Actions: Open Finder item, confirm',
  '\t\t\t110 cell (focused)',
  '\t\t\t\t111 text Today',
].join('\n');

for (const target of [106, 107, 109]) test('Finder fill(' + target + ') selects and renames in the second call',
  { skip: replWorkerSkip }, async t => {
    let selection;
    const previous = process.env.SLEIGHT_GLIDE_DECISIONS;
    process.env.SLEIGHT_GLIDE_DECISIONS = '1';
    t.after(() => {
      if (previous === undefined) delete process.env.SLEIGHT_GLIDE_DECISIONS;
      else process.env.SLEIGHT_GLIDE_DECISIONS = previous;
    });
    const f = await fixture(t, { initial: list, windowPatch: finder, realPolicy: true, onRequest(method, params, ctx) {
      if (method === 'resolveApp') return { app: { ...finder, id: finder.bundleId, name: finder.app,
        path: '/System/Library/CoreServices/Finder.app' }, windows: [ctx.window] };
      if (method === 'getAXState' && !selection) return { window: ctx.window, readId: ctx.nextReadId(), text: list, truncated: false,
        [Symbol.for('sleight.rowKeys')]: () => [Array.from({ length: 112 }, (_, i) => i + 1)] };
      if (method === 'click') selection = params.args[0];
      else if (method === 'setValue') {
        // Finder's opening Return has no editor to type into without a selected row.
        if (selection !== 106 || !params.rowFill || params.args[0] !== selection)
          throw Object.assign(Error('No rename editor'), { code: 'STALE_ELEMENT', delivery: 'sent-unverified' });
        f.change(list.replaceAll('alpha.txt', params.args[1]));
      } else if (method !== 'pressKey') return;
      return { window: ctx.window, readId: ctx.readId, delivery: 'sent-unverified' };
    } });
    const plain = reply => reply.content.map(item => item.text).join('\n');
    const read = await f.js('let app = await cua.getApp("Finder"); await app.getAXState();');
    assert.deepEqual(decisions(read).find(row => row.op === 'getAXState').choices,
      [{ n: 106, role: 'row', label: 'alpha.txt', op: 'fill', batch: false }]);
    const result = await f.js('await app.fill(' + target + ', "renamed.txt"); await app.getAXState();');
    assert.equal(result.isError, false, plain(result));
    assert.deepEqual(f.calls.filter(c => ['click', 'setValue', 'pressKey'].includes(c.method))
      .map(c => [c.method, ...c.params.args]), [['click', 106], ['setValue', 106, 'renamed.txt'], ['pressKey', 'Return']]);
    assert.match(plain(result), /file:\/\/\/tmp\/renamed\.txt/);
    assert.match(plain(result), /fill 106 -> typed and sent Return/);
    assert.equal(result._meta['codex/toolSurface'].window.windowId, finder.windowId);
  });

// A Return with the editor already closed starts another edit (paired round 2).
for (const follow of ['', 'await app.pressKey("Return");']) test('rf7 one row commit for fill ' + (follow || 'alone'),
  { skip: replWorkerSkip }, async t => {
  const previous = process.env.SLEIGHT_GLIDE_DECISIONS;
  process.env.SLEIGHT_GLIDE_DECISIONS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.SLEIGHT_GLIDE_DECISIONS;
    else process.env.SLEIGHT_GLIDE_DECISIONS = previous;
  });
  const selectedList = list.replace('(selectable)', '(selected)');
  let typed, commits = 0;
  const f = await fixture(t, { initial: selectedList, windowPatch: finder, realPolicy: true, onRequest(method, params, ctx) {
    if (method === 'resolveApp') return { app: { ...finder, id: finder.bundleId, name: finder.app,
      path: '/System/Library/CoreServices/Finder.app' }, windows: [ctx.window] };
    if (method === 'setValue') { assert.equal(params.rowFill, true); typed = params.args[1]; }
    else if (method === 'pressKey') {
      if (typed === undefined) typed = 'reopened';
      else { commits++; f.change(selectedList.replaceAll('alpha.txt', typed)); typed = undefined; }
    } else return;
    return { window: ctx.window, readId: ctx.readId, delivery: 'sent-unverified',
      ...method === 'pressKey' ? { keysDelivered: 1 } : {} };
  } });
  const plain = reply => reply.content.map(item => item.text).join('\n');
  await f.js('let app = await cua.getApp("Finder"); await app.getAXState();');
  const result = await f.js('await app.fill(106, "renamed.txt");' + follow);
  assert.equal(result.isError, false, plain(result));
  assert.equal(commits, 1, 'the editor committed once');
  assert.equal(typed, undefined, 'editor closed');
  assert.deepEqual(f.calls.filter(c => ['click', 'setValue', 'pressKey'].includes(c.method))
    .map(c => [c.method, ...c.params.args]), [['setValue', 106, 'renamed.txt'], ['pressKey', 'Return']]);
  assert.match(plain(result), /file:\/\/\/tmp\/renamed\.txt/);
  await f.js('await app.pressKey("Return");');
  assert.equal(typed, 'reopened', 'a later cell still sends Return');
});

test('rf7 a row commit receipt is single use, scoped to the handle and cleared by other input or cancellation', async () => {
  const keys = [];
  const cua = createCua({ platform: 'darwin', write() {}, async request(method, params) {
    if (method === 'getApp') return { window: { ...finder, bundleId: 'example.editor', identityVerified: true, windowId: params.selector.windowId },
      text: list, readId: 1 };
    if (method === 'verbQuery') return { row: params.args[0] };
    if (method === 'setValue') return { rowFill: params.args[0] === 106, delivery: 'sent-unverified' };
    assert.equal(method, 'pressKey');
    keys.push([params.windowId, params.args[0]]);
    return { delivery: 'sent-unverified', keysDelivered: 1, ordinal: keys.length };
  } });
  const a = await cua.getApp({ windowId: '1' }), b = await cua.getApp({ windowId: '2' });
  const fill = () => a.fill(106, 'name');
  await fill();
  assert.equal((await a.pressKey('Return')).ordinal, 1);
  assert.equal((await a.pressKey('Return')).ordinal, 2);
  await fill(); await b.pressKey('Return');
  assert.deepEqual(keys.splice(2), [['1', 'Return'], ['2', 'Return']]);
  await fill(); await a.pressKey('shift+Return'); await a.pressKey('Return');
  assert.deepEqual(keys.splice(2), [['1', 'Return'], ['1', 'shift+Return'], ['1', 'Return']]);
  for (const end of [cua.cancelCell, cua.dropCellReads]) {
    await fill(); end(); await a.pressKey('Return');
    assert.deepEqual(keys.splice(2), [['1', 'Return'], ['1', 'Return']]);
  }
  await a.fill(111, 'ordinary'); await a.pressKey('Return');
  assert.deepEqual(keys.splice(2), [['1', 'Return']]);
});

test('rf7 an unsent row write sends no Return and an unsent commit leaves fill incomplete', async () => {
  for (const stop of ['setValue', 'pressKey']) {
    const calls = [];
    const verbs = createIntentVerbs({ resolve: () => ({ row: 1 }), scope: (_, args, run) => run(), rearm() {}, write() {},
      act: async method => { calls.push(method); return { rowFill: true, delivery: method === stop ? 'not-sent' : 'sent-unverified' }; } });
    assert.equal((await verbs.fill(1, 'name')).done, false);
    assert.deepEqual(calls, stop === 'setValue' ? ['setValue'] : ['setValue', 'pressKey']);
  }
});

for (const [scenario, tree, target, expected] of [
  ['single selection', list.replace('(selectable)', '(selected)'), 109, [['setValue', 106]]],
  ['multiple selection', list.replace('(selectable)', '(selected)') + '\n\t\t112 row (selected)', 106, [['click', 106], ['setValue', 106]]],
  ['other column', list, 110, [['setValue', 110]]],
  ['ordinary field', list.replace('111 text Today', '111 text field (settable) Notes'), 111, [['setValue', 111]]],
  ['unsent selection', list, 106, [['click', 106]]],
  ['Stop', list, 107, [['click', 106]]],
]) test('Finder fill handles ' + scenario, async () => {
  const calls = [];
  const verbs = createIntentVerbs({
    current: () => ({ bundleId: finder.bundleId, text: tree }),
    resolve: async (_, row) => ({ row }), scope: (_, args, run) => run(), rearm() {}, write() {},
    act: async (method, row) => {
      calls.push([method, row]);
      if (scenario === 'Stop') throw Object.assign(Error('Stop'), { code: 'USER_STOPPED' });
      return { delivery: scenario === 'unsent selection' ? 'not-sent' : 'sent-unverified' };
    },
  });
  const result = verbs.fill(target, 'renamed.txt');
  if (scenario === 'Stop') await assert.rejects(result, { code: 'USER_STOPPED' });
  else assert.equal((await result).done, scenario !== 'unsent selection');
  assert.deepEqual(calls, expected);
});

test('GTF15i still writes an ordinary text field in a list row', async () => {
  let text = initialName.replace(/, URL: [^,]+/, '');
  const calls = [];
  const field = { handle: 'ordinary-field', row: 99 };
  const verbs = createIntentVerbs({
    read: async () => ({ text, truncated: false }),
    resolve: async () => field, rebind: async () => field,
    act: async (method, target, replacement) => {
      calls.push([method, target, replacement]);
      text = text.replace('Value: alpha.txt', 'Value: ' + replacement);
      return { delivery: 'sent-verified', valueVerified: true, valueReadback: 'matched' };
    },
    envelope: async () => null, scope: (_name, _args, run) => run(), write() {}, rearm() {},
  });
  assert.equal((await verbs.fill(99, 'replacement')).done, true);
  assert.deepEqual(calls, [['setValue', 99, 'replacement']]);
});

for (const [initiallySelected, receipt, expected, target = 96] of [
  [false, 'matched', true],
  [true, 'matched', true],
  [true, 'uncommitted', true],
  [false, 'matched', true, 97],
]) {
  test(`fill sends the requested row once (${target}, ${initiallySelected}, ${receipt})`, async () => {
    let text = initiallySelected ? selected : recorded;
    const calls = [], lines = [];
    const row = { handle: 'parent-bound-row', row: 96 };
    const cell = { handle: 'parent-bound-cell', row: 97 };
    const verbs = createIntentVerbs({
      read: async () => ({ text, truncated: false }),
      resolve: async (_method, number) => { assert.equal(number, target); return target === 96 ? row : cell; },
      rebind: async handle => {
        assert.ok([row.handle, cell.handle].includes(handle));
        return handle === row.handle ? row : cell;
      },
      handles: async rows => { assert.deepEqual(rows, [96]); return [row]; },
      act: async (method, number, ...args) => {
        assert.equal(number, target);
        calls.push([method, ...args]);
        if (method === 'click') text = selected;
        return { delivery: receipt === 'matched' ? 'sent-verified' : 'sent-unverified', valueReadback: receipt,
          valueVerified: receipt === 'matched' };
      },
      envelope: async () => null,
      scope: (_name, _args, run) => run(),
      write: line => lines.push(line), rearm: () => {},
    });
    assert.equal((await verbs.fill(target, 'renamed.txt')).done, expected, lines.join('\n'));
    assert.deepEqual(calls, [['setValue', 'renamed.txt']]);
  });
}
