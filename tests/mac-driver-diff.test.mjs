import { assertCurrent } from './fixtures/legacy-read.mjs';
import { tableTest } from './helpers/table-test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAC_DRIVER_ROLES, compareMacElement, createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { GUARD_MARK, GUARD_END, GUARD_OMIT_MARK } from '../plugins/sleight/lib/compact-reads.mjs';
import { keyboardArguments } from '../plugins/sleight/lib/mac-driver/keys.mjs';

const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.example.Editor',
  app: 'Editor', title: 'Draft', identityVerified: true };
const header = 'Window: "Draft", App: Editor.\n0 standard window Draft';
const before = header + '\n\t1 button Add\n\t2 text Ready\n\t3 button Cancel, ID: cancel';
const banner = header + '\n\t1 button Add\n\t2 text Ready\n\t3 button Undo Banner $500, ID: banner\n\t4 button Cancel, ID: cancel';
const keys = (...ids) => ({ [Symbol.for('sleight.rowKeys')]: () => [ids] });
const row = (readId, text = before, patch = {}) => ({ window, readId, text, truncated: false,
  ...text === before ? keys(1,2,3,4) : text === banner ? keys(1,2,3,5,4) : {}, ...patch });
const params = (readId, target = 3) => ({ windowId: '101', processStart: '100.25', readId, args: [target] });
const fault = { code: 'APP_NOT_ACQUIRED' };
const content = text => [{ type: 'text', text }];
const deliver = (state, snapshots, text = snapshots.at(-1).text) => state.endCell(content(text), snapshots);

for (const state of ['down', 'up']) test(`INT22G validated modifiers ${state} survive a delivered read`, () => {
  const reads = createMacReadState(), first = reads.read(row(1)); deliver(reads, [first]);
  const options = { keys: ['meta'], state }, request = params(1, options);
  assert.deepEqual(keyboardArguments('modifiers', request.args), options);
  assert.equal(typeof assertCurrent(reads, 'modifiers', request), 'function');
  assert.deepEqual(request.args, [options]);
  reads.read(row(2, banner));
  assert.equal(typeof assertCurrent(reads, 'modifiers', { ...request, readId: 2 }), 'function');
  assertCurrent(reads, 'modifiers', request);
});

test('INT22G modifiers cannot carry element selectors through the option exemption', () => {
  const reads = createMacReadState(), first = reads.read(row(1)); deliver(reads, [first]);
  for (const target of [{ label: 'Add' }, { id: 'cancel' }, { line: 1 }, { focused: true }, { target: 1 }]) {
    const request = params(1, { keys: ['meta'], state: 'down', ...target });
    assert.throws(() => keyboardArguments('modifiers', request.args), { code: 'INVALID_PARAMS' });
  }
});

for (const method of ['click', 'doubleClick', 'rightClick', 'scroll', 'setValue', 'selectText',
  'performSecondaryAction', 'drag', 'typeText', 'pressKey', 'paste', 'modifiers', 'hover', 'longPress', 'futureInput']) {
  test(`${method} does not depend on a delivered number`, () => {
    const state = createMacReadState(), first = row(1);
    const snapshot = state.read(first); deliver(state, [snapshot ?? first]); state.read(row(2, banner));
    assertCurrent(state, method, method === 'performSecondaryAction' ? { ...params(2), args: [3, 'Show'] } : params(2));
  });
}

test('drag checks both endpoints and coordinate arrays are not element numbers', () => {
  const state = createMacReadState(), first = state.read(row(1)); deliver(state, [first]);
  state.read(row(2, banner));
  assert.deepEqual(assertCurrent(state, 'drag', { ...params(2), args: [[1, 2], 3] }).targets, [4]);
  assertCurrent(state, 'drag', { ...params(2), args: [[1, 2], [3, 4]] });
  assertCurrent(state, 'resolveElement', { ...params(2), target: 1, args: undefined });
  assert.throws(() => assertCurrent(state, 'resolveElement', { ...params(2), target: 8, args: undefined }), { code: 'ELEMENT_NOT_FOUND' });
});

test('numeric scroll counts are values, while unknown methods still check their first target', () => {
  const state = createMacReadState(), first = state.read(row(1)); deliver(state, [first]);
  assertCurrent(state, 'scroll', { ...params(1, 1), args: [1, 'down', 80] });
  state.read(row(2, banner));
  assert.throws(() => assertCurrent(state, 'futureInput', { ...params(2), args: [9, 80] }), { code: 'ELEMENT_NOT_FOUND' });
});

test('unchanged full tree allows every number, including root zero', () => {
  const state = createMacReadState(), first = state.read(row(1)); deliver(state, [first]);
  state.read(row(2));
  for (let target = 0; target <= 3; target++) assertCurrent(state, 'click', params(2, target));
});

test('focus then setValue on the same number allows a flags-only change', () => {
  const state = createMacReadState(), original = header + '\n\t1 text field (settable) Name';
  const first = state.read(row(1, original)); deliver(state, [first]);
  assertCurrent(state, 'click', params(1, 1));
  const focused = state.read(row(2, original.replace('(settable)', '(focused, settable)')));
  assertCurrent(state, 'setValue', { ...params(2, 1), args: [1, 'Alice'] });
  deliver(state, [focused]);
  assertCurrent(state, 'setValue', { ...params(2, 1), args: [1, 'Alice'] });
});

test('late display from another turn cannot change the current map', () => {
  const state = createMacReadState(), first = row(1);
  const snapshot = state.read(first); deliver(state, [snapshot ?? first]); state.endTurn();
  deliver(state, [snapshot ?? first], before);
  assert.deepEqual(assertCurrent(state, 'click', params(1)).targets, [3]);
  const second = state.read(row(2)); deliver(state, [second], before);
  assertCurrent(state, 'click', params(2));
});

test('full-tree repeat-read fallback preserves secure-field redaction', () => {
  const state = createMacReadState();
  const secure = header + '\n\t1 secure text field <redacted>\n\t2 text Ready';
  const first = state.read(row(1, secure, keys(1,2,3))); deliver(state, [first], secure);
  const changed = secure.replace('text Ready', 'text Saved');
  const next = state.read(row(2, changed, keys(1,2,4)));
  assert.equal(next.text, changed.replace('2 text Saved','3 text Saved'));
  assert.equal(state.fullTree(params(2)), changed);
  assert.match(next.text, /1 secure text field <redacted>/);
  assert.doesNotMatch(next.text, /Password|Value:/);
  assert.doesNotMatch(next.text, /no change since|lines changed/);
});

test('failed and evicted maps have no targets, truncated maps still resolve their visible numbers', () => {
  const state = createMacReadState(), first = state.read(row(1)); deliver(state, [first]);
  assert.throws(() => state.read(row(1)), { code: 'DRIVER_PROTOCOL' });
  assert.throws(() => assertCurrent(state, 'click', params(1)), fault);
  const partial = state.read(row(2, before, { truncated: true })); deliver(state, [partial], before);
  assertCurrent(state, 'click', params(2));
  const third = state.read(row(3)); deliver(state, [third], before); state.invalidate(params(3));
  assert.throws(() => assertCurrent(state, 'click', params(3)), fault);
  state.read(row(4));
  for (let i = 0; i < 16; i++) state.read(row(5 + i, before, { window: { ...window, windowId: String(200 + i) } }));
  assert.equal(state.fullTree(params(4)), undefined);
  assert.throws(() => assertCurrent(state, 'click', params(4)), fault);
});

for (const [name, patch] of [
  ['unverified identity', { window: { ...window, identityVerified: false } }],
  ['mismatched header', { text: before.replace('App: Editor.', 'App: Other.') }],
  ['duplicate numbers', { text: before + '\n\t3 button Other' }],
  ['missing root', { text: 'Window: "Draft", App: Editor.\n1 button Pretend' }],
  ...[GUARD_MARK, GUARD_END, GUARD_OMIT_MARK].map((mark, i) => [`reserved marker ${i}`, { text: before + '\n' + mark }]),
]) test(`malformed observation revokes its binding: ${name}`, () => {
  const state = createMacReadState(), first = state.read(row(1)); deliver(state, [first]);
  assert.throws(() => state.read(row(2, before, patch)));
  assert.throws(() => assertCurrent(state, 'click', params(1)), fault);
});

test('reset leaves named and numbered targets available on the next map', () => {
  const state = createMacReadState(), first = state.read(row(1)); deliver(state, [first]);
  assertCurrent(state, 'click', params(1, { id: 'cancel' }));
  assertCurrent(state, 'click', params(1, { label: 'Cancel' }));
  state.reset(); state.read(row(2)); deliver(state, [first], before);
  assert.deepEqual(assertCurrent(state, 'click', params(2)).targets, [3]);
});

const probeTree = lines => 'Window: "Draft", App: Editor.\n' + lines.map((line, i) =>
  line.replace(/^(\t*)/, `$1${i} `)).join('\n');
const complete = (state, method, args, readId = 1, cell = 'probe') =>
  assertCurrent(state, method, { ...params(readId), args }, cell)?.();

test('numeric strings need a unique ID while untargeted numeric text remains text', () => {
  const state = createMacReadState(), first = state.read(row(1)); deliver(state, [first]);
  assert.throws(() => assertCurrent(state, 'click', { ...params(1), args: ['3'] }), { code: 'ELEMENT_NOT_FOUND' });
  assertCurrent(state, 'typeText', { ...params(1), args: ['123'] });
  assertCurrent(state, 'pressKey', { ...params(1), args: ['1'] });
});

import { attacks } from './fixtures/rt11f-attacks.mjs';
test('RT11F table contains exactly 120 distinct cases', () => {
  assert.equal(attacks.length, 120);
  assert.equal(new Set(attacks.map(p => p.id)).size, 120);
});
tableTest('a keyless pair keeps numbers only when the entire view matches apart from state', test => {
  // No native addresses in this archive. Even a unique label cannot identify a new control.
  const same = new Set(('S1 S2 S3 S4 S5 S7 S8 T1 T2 T3 T4 T5 T6 T7 T8 T9 T10 T11 ' +
    'W5 X1 X2 F1 F2 F3 F4 F5 F6 F10 F11').split(' '));
  for (const probe of attacks) test('RT11F ' + probe.id, () => {
    const state = createMacReadState();
    const first = state.read(row(1, probeTree(probe.before)));
    deliver(state, [first]);
    state.read(row(2, probeTree(probe.after)));
    const act = () => assertCurrent(state, 'click', params(1, probe.n));
    if (!same.has(probe.id)) assert.throws(act, { code: 'STALE_ELEMENT' });
    else assert.deepEqual(act().targets, [probe.n]);
  });
}, 120);

test('role vocabulary equals the native driver tables and fallback', () => {
  const source = readFileSync(new URL('../plugins/sleight/lib/mac-driver/native/DriverTree.swift', import.meta.url), 'utf8');
  const tables = source.slice(source.indexOf('let driverRoles ='), source.indexOf('func driverRoleName'));
  const roles = [...tables.matchAll(/"AX[^"\n]+": "([^"\n]+)"/g)].map(m => m[1]);
  assert.deepEqual([...MAC_DRIVER_ROLES].sort(), [...new Set([...roles, 'container'])].sort());
});

// GLS2 E1 plus E2b permits four Calculator remaps the archive refused.
// Keep the archived study unchanged and assert each exact target identity.
const gls2Remaps = new Map([['58:25',27],['63:19',21],['63:20',22],['63:25',27]]);
const replayRow = (tree, n) => tree.split('\n').find(line => Number(/^\t*(\d+) /.exec(line)?.[1]) === n)?.replace(/^(\t*)\d+ /,'$1');
const recordedReplay = JSON.parse(readFileSync(new URL('./fixtures/rt11f-replay.json', import.meta.url), 'utf8'));
test('RT11H recorded replay with evaluated-action evidence: 90 actions, GLR1 whole-read and E2 decisions, zero wrong numbers', t => {
  const counts = { actions: 0, refused: 0, remapped: 0, invariantRefused: 0, moved: 0, wrong: 0 };
  let movedAtOldNumber = 0, unmovedSentElsewhere = 0;
  const mismatches = [];
  for (const row of recordedReplay.actions) {
    const pair = recordedReplay.pairs[row.pair];
    // These are after-whole-cell trees. Include the evaluated action's own
    // effect only in replay evidence, never in the production pre-input check.
    const result = compareMacElement(pair.delivered, pair.current, row.n, {
      acted: [...row.acted, row.n], writes: new Map(row.writes),
    });
    const remap = gls2Remaps.get(`${row.pair}:${row.n}`);
    if (remap !== undefined) {
      assert.equal(result.to,remap);
      assert.equal(replayRow(pair.delivered,row.n),replayRow(pair.current,remap));
    }
    const expected = remap === undefined ? row.expected : `remap:${remap}`;
    const actual = result.to === undefined ? 'refuse' : result.to === row.n ? 'allow' : `remap:${result.to}`;
    if (actual !== expected) mismatches.push({ task: row.task, method: row.method, n: row.n, expected, actual, why: result.why });
    counts.actions++; if (!result.invariant) counts.invariantRefused++;
    if (result.to === undefined) counts.refused++;
    else if (result.to !== row.n) {
      counts.remapped++;
      if (expected !== `remap:${result.to}`) counts.wrong++;
    }
    if (row.moved) counts.moved++;
    if (row.moved && result.to === row.n) movedAtOldNumber++;
    if (!row.moved && result.to !== undefined && result.to !== row.n) unmovedSentElsewhere++;
  }
  t.diagnostic(JSON.stringify(counts));
  t.diagnostic(JSON.stringify(mismatches));
  assert.deepEqual(counts, { actions: 90, refused: 31, remapped: 10, invariantRefused: 41, moved: 37, wrong: 0 });
  assert.deepEqual({ movedAtOldNumber, unmovedSentElsewhere }, { movedAtOldNumber: 0, unmovedSentElsewhere: 0 });
  // The retained ancestor ruling (446fdbe2e, d652bf2bd and b2ea0f0f3)
  // refuses five archived remaps whose parent chain is not proved.
  // Two same-target written-value refusals also remain.
  assert.deepEqual(mismatches.map(({ task, method, n, expected, actual }) => ({ task, method, n, expected, actual })), [
    ['textedit-notes-table', 'click', 20, 'remap:22'],
    ['textedit-notes-table', 'click', 21, 'remap:22'],
    ['textedit-notes-table', 'click', 21, 'remap:22'],
    ['word-brief', 'setValue', 15, 'allow'],
    ['textedit-notes-table', 'click', 21, 'remap:22'],
    ['word-brief', 'setValue', 15, 'allow'],
    ['textedit-calculator', 'click', 7, 'remap:5'],
  ].map(([task, method, n, expected]) => ({ task, method, n, expected, actual: 'refuse' })));

});

for (const field of ['HTML content (focused) page', 'text field (focused) lower'])
  test(`driver role flags parse at the role boundary: ${field}`, () => {
    const state = createMacReadState(), first = state.read(row(1, probeTree(['standard window W', '\t' + field, '\tbutton Go'])));
    deliver(state, [first]); state.read(row(2, probeTree(['standard window W', '\t' + field.replace('(focused)', '(disabled)'), '\tbutton Go'])));
    assertCurrent(state, 'click', params(2, 2), 'probe');
  });

test('a failed second drag endpoint never mutates or authorizes its first endpoint', () => {
  const state = createMacReadState(), first = state.read(row(1, probeTree(['standard window W', '\timage file', '\tbutton Pay']), keys(1,2,3)));
  deliver(state, [first]); state.read(row(2, probeTree(['standard window W', '\ttext Added', '\timage file', '\tbutton Pay']), keys(1,4,2,3)));
  const request = { ...params(2), args: [1, 9] };
  assert.throws(() => assertCurrent(state, 'drag', request, 'probe'), { code: 'ELEMENT_NOT_FOUND' }); assert.deepEqual(request.args, [1, 9]);
});

test('RT11H clicking an Amount cell with an unchanged Recipient still allows Confirm', () => {
  const original = probeTree(['standard window W', '\ttable', '\t\tcell Description: Amount, Value: 5',
    '\t\tcell Description: Recipient, Value: Alice', '\tbutton Confirm']);
  const state = createMacReadState(), first = state.read(row(1, original)); deliver(state, [first]);
  complete(state, 'click', [2]); state.read(row(2, original));
  assertCurrent(state, 'click', params(2, 4), 'probe');
});

tableTest("mac-driver-diff table 671", test => {
for (const kind of ['text', 'button', 'link', 'menu item', 'cell', 'row'])
  for (const flag of ['selected', 'checked', 'expanded', 'collapsed'])
    test(`input allows acted ${kind} ${flag} state`, () => {
      const original = probeTree(['standard window W', '\t' + kind + ' Choice', '\tbutton Next']);
      const state = createMacReadState(), first = state.read(row(1, original)); deliver(state, [first]);
      complete(state, 'click', [1]);
      state.read(row(2, original.replace(kind + ' Choice', `${kind} (${flag}) Choice`)));
      for (const target of [1, 2]) {
        const act = () => assertCurrent(state, 'click', params(2, target), 'probe');
        assert.doesNotThrow(act);
      }
    });
}, 24);

tableTest("mac-driver-diff table 685", test => {
for (const kind of ['checkbox', 'check box', 'radio button', 'switch', 'toggle button', 'pop up button', 'menu button',
  'disclosure triangle', 'tab', 'slider', 'stepper', 'scroll bar', 'value indicator', 'progress indicator', 'splitter',
  'text field', 'text area', 'text entry area', 'search field', 'search text field', 'combo box'])
  test(`RT11H E2 still permits an acted ${kind} state change before Next`, () => {
    const original = probeTree(['standard window W', '\t' + kind + ' Description: Choice, Value: 0', '\tbutton Next']);
    const state = createMacReadState(), first = state.read(row(1, original)); deliver(state, [first]);
    complete(state, 'click', [1]);
    state.read(row(2, original.replace(kind + ' Description: Choice, Value: 0', `${kind} (selected, checked, expanded) Description: Choice, Value: 1`)));
    assertCurrent(state, 'click', params(2, 2), 'probe');
  });
}, 21);

const consequentialLabels = ['Pay now', 'Donate', 'Subscribe', 'Checkout', 'Purchase', 'Upgrade', 'Charge',
  'Confirm', 'Submit', 'Send', 'Transfer', 'Order', 'Place order', 'Place your order', 'Book', 'Buy', 'Delete',
  'Save', 'Finish', 'Complete', 'Reserve', 'Confirm reservation'];
tableTest("mac-driver-diff table 699", test => {
for (const label of consequentialLabels)
  test(`${label} resolves without testing other parts of the tree`, () => {
    const original = ['standard window W', '\ttext Ready', '\tbutton ' + label, '\ttext Description: Total, Value: $5'];
    const unchanged = compareMacElement(probeTree(original), probeTree(original), 2);
    assert.equal(unchanged.to, 2);
    for (const current of [original.map(l => l.replace('Value: $5', 'Value: $500')),
      [...original, '\ttext Later'], original.slice(0, -1),
      [original[0], '\ttext Added', ...original.slice(1)],
      original.map(l => l.replace('text Ready', 'text (focused) Ready'))]) {
      const state = createMacReadState(), first = state.read(row(1, probeTree(original), keys(1,2,3,4)));
      deliver(state, [first]);
      const button = current.indexOf(original[2]);
      state.read(row(2, probeTree(current), button === 3 ? keys(1,5,2,3,4) : keys(...current.map((_,i) => i+1))));
      const request = params(2, 2);
      assertCurrent(state, 'click', request, 'probe');
      assert.equal(request.args[0], button);
    }
  });
}, 22);

for (const target of ['button Confirm', 'button Pay now', 'button Submit'])
  test(`RT11H ${target} cannot use E1, E2 or E4 to waive any tree change`, () => {
    for (const [original, changed, evidence] of [
      [['standard window W', '\ttext field (settable) Value: old, Placeholder: Name', '\t' + target],
        ['standard window W', '\ttext field (settable) Value: Ann, Placeholder: Name', '\t' + target],
        { acted: [1], writes: new Map([[1, 'Ann']]) }],
      [['standard window W', '\tcheckbox Choice, Value: 0', '\t' + target],
        ['standard window W', '\tcheckbox (checked) Choice, Value: 1', '\t' + target], { acted: [1] }],
      [['standard window W', '\tscroll area ID: display;value:$5', '\t\ttext Description: Total, Value: $5', '\t' + target],
        ['standard window W', '\tscroll area ID: display;value:$500', '\t\ttext Description: Total, Value: $500', '\t' + target], {}],
    ]) assert.equal(compareMacElement(probeTree(original), probeTree(changed), original.length - 1, evidence).to, undefined);
  });

test('RT11H payment ancestors and credential targets bind later tree lines too', () => {
  for (const original of [
    ['standard window W', '\tcontainer Billing', '\t\tbutton Next', '\ttext Status'],
    ['standard window W', '\tcontainer Pane', '\t\ttext field (settable) Password', '\ttext Status'],
  ]) assert.equal(compareMacElement(probeTree(original), probeTree(original.map(l => l.replace('text Status', 'text Changed'))), 2).to, undefined);
});

test('RT11H replay fixtures contain no per-user home or temporary paths', () => {
  const fixture = readFileSync(new URL('./fixtures/rt11f-replay.json', import.meta.url), 'utf8');
  assert.equal(/\/var\/folders\/|\/Users\//.test(fixture), false);
});

test('RT11H submit words in secondary-action metadata do not rename a neutral field', () => {
  const original = probeTree(['standard window W', '\tcombo box (settable) Description: Replace With, Secondary Actions: Confirm', '\tbutton Next']);
  const current = original.replace('Description: Replace With', 'Value: Ann, Description: Replace With');
  assert.equal(compareMacElement(original, current, 1, { acted: [1], writes: new Map([[1, 'Ann']]) }).to, 1);
});

for (const [name, original, acted] of [
  ['different parents', ['standard window W', '\tcontainer First', '\t\tradio button A, Value: 1', '\tcontainer Second', '\t\tradio button B, Value: 0', '\tbutton Next'], 4],
  ['different roles', ['standard window W', '\tcontainer Choices', '\t\tradio button A, Value: 1', '\t\ttab B, Value: 0', '\tbutton Next'], 3],
  ['nonexclusive role', ['standard window W', '\tcontainer Choices', '\t\tcheckbox A, Value: 1', '\t\tcheckbox B, Value: 0', '\tbutton Next'], 3],
]) test(`RT11H E3 refuses siblings with ${name}`, () => {
  const before = probeTree(original), current = before.replace('A, Value: 1', 'A, Value: 0');
  assert.equal(compareMacElement(before, current, original.length - 1, { acted: [acted] }).to, undefined);
});

for (const target of ['button Description: Confirm', 'button Value: Submit', 'link Send', 'button (focused) Place your order', 'button bUy'])
  test(`RT11H consequential label parsing: ${target}`, () => {
    const original = probeTree(['standard window W', '\t' + target, '\ttext Later']);
    assert.equal(compareMacElement(original, original.replace('text Later', 'text Changed'), 1).to, undefined);
  });

test('RT11H an acted consequential target cannot change even its own focus or checked flag', () => {
  const original = probeTree(['standard window W', '\tbutton Confirm']);
  for (const flag of ['focused', 'checked', 'disabled']) {
    const current = original.replace('button Confirm', `button (${flag}) Confirm`);
    assert.equal(compareMacElement(original, current, 1, { acted: [1] }).to, undefined);
  }
});

for (const container of ['container Confirm', 'container Description: Reserve', 'container Description: Save'])
  test(`RT11H the existing submit rules cover a nearby ${container} label`, () => {
    const original = probeTree(['standard window W', '\t' + container, '\t\tbutton Next', '\ttext Later']);
    assert.equal(compareMacElement(original, original.replace('text Later', 'text Changed'), 2).to, undefined);
    const shifted = probeTree(['standard window W', '\ttext Added', '\t' + container, '\t\tbutton Next', '\ttext Later']);
    assert.equal(compareMacElement(original, shifted, 2).to, undefined);
  });

test('RT11H an unchanged consequential tree still rejects a Value on a secure field', () => {
  const original = probeTree(['standard window W', '\tsecure text field Value: exposed', '\tbutton Submit']);
  for (const target of [1, 2]) assert.equal(compareMacElement(original, original, target).to, undefined);
});
