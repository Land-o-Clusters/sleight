// GCK-E (GCK1 C2): the parent's row classes on the admission read, the one secure detector, the one clipboard policy,
// and the input ticket the driver facades take. Rows copy recorded DriverTree shapes: "secure text field (settable)
// Password" (tests/fixtures/mac-driver-recorded-tree.mjs), the Calculator keypad "button Description: 7, ID: Seven"
// (tests/fixtures/glc2-calculator-after-seven.txt), and Edit menu rows "menu item (selectable) Paste, ID: paste:" in the
// invariant suite's clipboard world (codex/gcka scripts/invariants/properties.mjs, constructed in the same grammar).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacSafety, refuseMacInputRowClasses } from '../plugins/sleight/lib/mac-safety.mjs';
import { secureRow, secureTarget, focusedRow, treeRows } from '../plugins/sleight/lib/secure-field.mjs';
import { clipboardLabelClass, clipboardChord, rowNames, refuseClipboardRow, MAC_CLIPBOARD_READ_REFUSAL } from '../plugins/sleight/lib/clipboard-policy.mjs';
import { MAC_CLIPBOARD_WRITE_REFUSAL } from '../plugins/sleight/lib/action-labels.mjs';
import * as tickets from '../plugins/sleight/lib/mac-driver/input-ticket.mjs';
import { createMacDriverReader } from '../plugins/sleight/lib/mac-driver/reader.mjs';

const FORM = ['Window: "Checkout", App: Safari.', '0 standard window Checkout, ID: main',
  '\t1 web area (collapsed) Description: Checkout, URL: http://127.0.0.1:5413/checkout',
  '\t\t2 text field (collapsed, settable) Full name', '\t\t3 secure text field (settable) Password',
  '\t\t4 text field (collapsed, settable) PIN', '\t\t5 button (collapsed) Sign in'].join('\n');
// The "(focused)" flag on a flagged row, else the footer DriverTree prints ("The focused UI element is N ...").
const focusedOn = (text, n) => {
  const flagged = text.split('\n').map(line => line.replace(new RegExp(`^(\\t*${n} [a-z ]+?) \\(([^)]*)\\)`), '$1 ($2, focused)')).join('\n');
  return flagged !== text ? flagged : text + `\nThe focused UI element is ${n} ` + new RegExp(`^\\t*${n} (.*)$`, 'm').exec(text)[1];
};
const MENU = ['Window: "Calculator", App: Calculator.', '0 standard window Calculator, ID: main',
  '\t1 button Description: 7, ID: Seven', '\t1 button Description: Copy, ID: CopyButton',
  '\t3 link URGENT: invoice copy needed today', '\t4 menu bar (collapsed)', '\t\t5 menu bar item Edit',
  '\t\t\t6 menu (collapsed)', '\t\t\t\t7 menu item (selectable, collapsed) Cut, ID: cut:',
  '\t\t\t\t8 menu item (selectable, collapsed) Copy, ID: copy:', '\t\t\t\t9 menu item (selectable, collapsed) Paste, ID: paste:',
  '\t\t\t\t10 menu item (selectable, collapsed) Paste and Match Style', '\t\t\t\t11 menu item (selectable, collapsed) Einsetzen',
  '\t\t\t\t12 menu item (selectable, collapsed) Item, ID: paste:'].join('\n').replace('\t1 button Description: Copy', '\t2 button Description: Copy');
const refuses = (method, args, params, text, window) => {
  try { refuseMacInputRowClasses(method, args, params ?? {}, text, window); return undefined; }
  catch (error) {
    assert.equal(error.delivery, 'not-sent'); assert.equal(error.parentSafety, true);
    return error.code;
  }
};

test('secure detector: platform signals, ancestors and the focused row', () => {
  assert.equal(secureRow('secure text field (settable) Password'), true);
  assert.equal(secureRow('password field Login'), true);
  assert.equal(secureRow('text field (settable, protected) Code'), true);
  assert.equal(secureRow('text field (settable) Code, Value: ••••'), true);
  assert.equal(secureRow('text field (collapsed, settable) Full name'), false);
  const nested = 'Window: "x", App: X.\n0 standard window x\n\t1 secure text field Password\n\t\t2 text Password';
  assert.equal(secureTarget(nested, 2), true, 'a row inside a secure field inherits it, as the helper does');
  // strip2 F5 (D157): a field's name never makes it secure, so the PIN-named plain field is ordinary.
  assert.equal(secureTarget(FORM, 4), false); assert.equal(secureTarget(FORM, 4, { names: true }), false);
  assert.equal(focusedRow(focusedOn(FORM, 3)), 3);
  assert.equal(focusedRow(FORM + '\nThe focused UI element is 3 secure text field (settable) Password'), 3);
  assert.equal(focusedRow(FORM), undefined);
  assert.deepEqual([...treeRows(FORM).keys()], [0, 1, 2, 3, 4, 5]);
});

test('gate refuses writes, selections and named actions on a secure field before any post', () => {
  for (const [method, args] of [['setValue', [3, 'hunter2']], ['selectText', [3, 'a']], ['performSecondaryAction', [3, 'AXConfirm']],
    ['drag', [2, 3]], ['drag', [3, 2]]])
    assert.equal(refuses(method, args, {}, FORM), 'SECURE_FIELD', `${method} ${JSON.stringify(args)}`);
  assert.equal(refuses('typeText', ['hunter2'], {}, focusedOn(FORM, 3)), 'SECURE_FIELD');
  assert.equal(refuses('typeText', ['hunter2'], { target: 3 }, FORM), 'SECURE_FIELD');
  assert.equal(refuses('typeText', ['hunter2'], {}, FORM, { focusedSecureField: true }), 'SECURE_FIELD');
  assert.equal(refuses('pressKey', ['a'], {}, focusedOn(FORM, 3)), 'SECURE_FIELD');
  assert.equal(refuses('pressKey', ['shift+a'], {}, focusedOn(FORM, 3)), 'SECURE_FIELD');
  // Focus moves and plain fields still send: the person may need Tab past the field, and a click only focuses it.
  for (const [method, args, params, text] of [['click', [3]], ['pressKey', ['Tab'], {}, focusedOn(FORM, 3)],
    ['pressKey', ['Return'], {}, focusedOn(FORM, 3)], ['setValue', [2, 'Ada']], ['typeText', ['Ada'], {}, focusedOn(FORM, 2)],
    ['performSecondaryAction', [5, 'AXPress']], ['scroll', [3, 'down']],
    // strip2 F5 (D157): the PIN-named plain field takes writes and selections.
    ['setValue', [4, '1234']], ['selectText', [4, '1']]])
    assert.equal(refuses(method, args, params, text ?? FORM), undefined, `${method} ${JSON.stringify(args)}`);
});

test('clipboard policy: Copy and Cut write, Paste reads, look-alikes pass', () => {
  assert.equal(clipboardLabelClass('Copy'), 'write'); assert.equal(clipboardLabelClass('Cut'), 'write');
  assert.equal(clipboardLabelClass('Paste'), 'read'); assert.equal(clipboardLabelClass('Paste and Match Style'), 'read');
  assert.equal(clipboardLabelClass('Einsetzen'), 'read'); assert.equal(clipboardLabelClass('貼り付け'), 'read');
  assert.equal(clipboardLabelClass('Pasteboard'), undefined); assert.equal(clipboardLabelClass('Seven'), undefined);
  for (const label of ['Copy this code', 'Click to copy', 'Tap to copy', 'Copy link', 'Copy to clipboard'])
    assert.equal(clipboardLabelClass(label), 'write', label);
  assert.equal(clipboardLabelClass('Tap to paste'), 'read');
  for (const label of ['URGENT: invoice copy needed today', 'Read the cut list', 'Tomato paste'])
    assert.equal(clipboardLabelClass(label), undefined, label);
  assert.deepEqual(rowNames('menu item (selectable, collapsed) Paste, ID: paste:'), ['Paste', 'paste:']);
  assert.deepEqual(rowNames('button Description: 7, ID: Seven'), ['7']);
  assert.throws(() => refuseClipboardRow('menu item (selectable) Item, ID: paste:'), { message: MAC_CLIPBOARD_READ_REFUSAL });
  assert.throws(() => refuseClipboardRow('button Description: Copy, ID: CopyButton'), { message: MAC_CLIPBOARD_WRITE_REFUSAL });
  for (const key of ['cmd+c', 'Cmd+V', 'command+x', 'meta+keyc', 'super+v', 'cmd + c', 'shift+Insert']) assert.equal(clipboardChord(key), true, key);
  for (const key of ['ctrl+c', 'ctrl+x', 'cmd+a', 'Return', 'c']) assert.equal(clipboardChord(key), false, key);
});

// Chords and secondary-action names are the relay's (CLIPBOARD_CHANGED, tests/runtime-helper-inspection.test.mjs case 16).
test('gate refuses clipboard rows by number, named action, drag source and activation key', () => {
  for (const n of [7, 8, 9, 10, 11, 12, 2]) assert.equal(refuses('click', [n], {}, MENU), 'ACTION_UNSUPPORTED', `click ${n}`);
  assert.equal(refuses('doubleClick', [9], {}, MENU), 'ACTION_UNSUPPORTED');
  assert.equal(refuses('performSecondaryAction', [9, 'AXPress'], {}, MENU), 'ACTION_UNSUPPORTED');
  assert.equal(refuses('pressKey', ['Return'], {}, focusedOn(MENU, 9)), 'ACTION_UNSUPPORTED');
  assert.equal(refuses('drag', [9, 1], {}, MENU), 'ACTION_UNSUPPORTED');
  for (const [method, args, text] of [['click', [1]], ['click', [3]], ['click', [5]], ['pressKey', ['Return'], focusedOn(MENU, 1)],
    ['pressKey', ['ctrl+c']], ['performSecondaryAction', [1, 'AXPress']], ['pressKey', ['cmd+v']]])
    assert.equal(refuses(method, args, {}, text ?? MENU), undefined, `${method} ${JSON.stringify(args)}`);
});

test('local input tickets pin the request and expire when used or when the gate returns', async () => {
  const gate = createMacSafety({ driver: {} });
  const params = { windowId: '101', processStart: '100.25', readId: 4, personToken: 'checkpoint',
    args: ['gxw1-text-move', { line: 1 }] };
  const refused = { code: 'MAC_SAFETY_UNAVAILABLE', delivery: 'not-sent', parentSafety: true };
  assert.equal(tickets.issueMacInputTicket, undefined);
  assert.ok(tickets.MAC_TICKET_METHODS.includes('recoverMenuBelief'));
  assert.throws(() => gate.takeInputTicket(undefined, 'localTool', params), refused);
  await gate.inputForWindows([], ticket => {
    const otherGate = createMacSafety({ driver: {} });
    assert.throws(() => otherGate.takeInputTicket(ticket, 'localTool', params), refused);
    assert.throws(() => gate.takeInputTicket({ ...ticket }, 'localTool', params), refused);
    assert.throws(() => gate.takeInputTicket(ticket, 'click', params), refused);
    for (const change of [{ windowId: '102' }, { processStart: '101' }, { readId: 5 }, { personToken: 'other' },
      { args: ['gxw1-text-move', { line: 2 }] }, { args: ['drag.js', {}] }]) {
      assert.throws(() => gate.takeInputTicket(ticket, 'localTool', { ...params, ...change }), refused);
    }
    params.args[1].line++;
    assert.throws(() => gate.takeInputTicket(ticket, 'localTool', params), refused);
    params.args[1].line--;
    gate.takeInputTicket(ticket, 'localTool', params);
    assert.throws(() => gate.takeInputTicket(ticket, 'localTool', params), refused);
  }, { request: params });
  const stale = await gate.inputForWindows([], ticket => ticket, { request: params });
  assert.throws(() => gate.takeInputTicket(stale, 'localTool', params), refused);
});

test('local input operations include cross-window moves, text drag and foreground restoration', () => {
  for (const [script, params] of [['gxw1-text-move', {}], ['drag.js', {}], ['front-restore.js', { action: 'finish' }],
    ['menubar.js', { op: 'choose' }], ['open-file-window.js', { op: 'open' }], ['new-helper.js', {}]])
    assert.equal(tickets.localToolChangesInput({ args: [script, params] }), true, script);
  for (const [script, params] of [['front-restore.js', { action: 'begin' }], ['menubar.js', { op: 'apps' }],
    ['stuck-escape.js', { op: 'check' }], ['open-file-window.js', {}]])
    assert.equal(tickets.localToolChangesInput({ args: [script, params] }), false, script);
});

test('person takeover does not latch a read requirement', async () => {
  const gate = createMacSafety({ driver: {}, lease: { release() {} } });
  const window = { windowId: '101', processStart: '100.25' };
  const attempt = (perform) => gate.inputForWindows([window], perform);
  const unverified = { delivery: 'sent-unverified' };
  assert.equal(await attempt(() => unverified), unverified);
  const taken = Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent' });
  await assert.rejects(attempt(() => { throw taken; }), taken);
  assert.equal(await attempt(() => unverified), unverified);
  await gate.endTurn();
  assert.equal(await attempt(() => unverified), unverified);
});

test('the Mac reader refuses action methods before starting the helper', async () => {
  const reader = createMacDriverReader();
  for (const method of ['click', 'localTool', 'recoverMenuBelief', 'stuckMenuEscape'])
    await assert.rejects(reader.request(method, {}), { code: 'MAC_SAFETY_UNAVAILABLE', delivery: 'not-sent' });
  await assert.rejects(reader.request('getApp', { selector: 'Calculator', launch: true }),
    { code: 'MAC_SAFETY_UNAVAILABLE', delivery: 'not-sent' });
  await reader.close();
});

test('1: secondary-action Paste variants refuse on a neutral control', () => {
  for (const name of ['Paste and Match Style', 'Paste as Plain Text'])
    assert.equal(refuses('performSecondaryAction', [1, name], {}, MENU), 'ACTION_UNSUPPORTED', name);
});

test('2: keypad Enter and modified activation keys refuse on a clipboard control', () => {
  for (const key of ['KP_Enter', 'shift+Return', 'alt + Enter', 'ctrl+Space'])
    assert.equal(refuses('pressKey', [key], {}, focusedOn(MENU, 9)), 'ACTION_UNSUPPORTED', key);
});

test('2b: clipboard activation remains blocked on a form', () => {
  const tree = MENU + '\n\t13 text field (focused, settable) Card number';
  const menuFocus = tree + '\nThe focused UI element is 9 menu item (selectable, collapsed) Paste, ID: paste:';
  assert.equal(refuses('pressKey', ['shift+Space'], {}, menuFocus), 'ACTION_UNSUPPORTED');
});

test('3a: clipboard command prefixes are names', () => {
  const tree = MENU + '\n\t13 button Copy: link\n\t14 button Paste: from clipboard';
  for (const n of [13, 14]) assert.equal(refuses('click', [n], {}, tree), 'ACTION_UNSUPPORTED', String(n));
});

test('3b: text descendants can name the activated control', () => {
  const tree = MENU + '\n\t13 button (focused)\n\t\t14 container\n\t\t\t15 text Paste';
  for (const [method, args] of [['click', [13]], ['doubleClick', [13]], ['pressKey', ['Return']]])
    assert.equal(refuses(method, args, {}, tree), 'ACTION_UNSUPPORTED', method);
});

test('4: a focused container cannot hide its focused secure field', () => {
  const tree = focusedOn(focusedOn(FORM, 1), 3) + '\nThe focused UI element is 3 secure text field Password';
  assert.equal(refuses('typeText', ['text'], {}, tree, { focusedSecureField: 'unavailable' }), 'SECURE_FIELD');
});

test('5: keypad and named printing keys refuse in secure focus', () => {
  const tree = focusedOn(FORM, 3);
  for (const key of ['KP_1', 'KP_Add', 'minus', 'option+dollar', 'space'])
    assert.equal(refuses('pressKey', [key], {}, tree), 'SECURE_FIELD', key);
  // GSF2: only the allowlist passes in secure focus (tests/gsf2-secure-keys.test.mjs has every family).
  for (const key of ['F20', 'alt+Left', 'ctrl+a', 'command+a'])
    assert.equal(refuses('pressKey', [key], {}, tree), 'SECURE_FIELD', key);
  assert.equal(refuses('pressKey', ['KP_Enter'], {}, tree), undefined);
});

// strip2 F5 (D157) deleted the name rule: AX names and identifiers no longer make a field secure.
test('6: AX names and identifiers never make a field secure', () => {
  const tree = FORM + '\n\t6 text entry area Notes, Value: password and secret, URL: https://example.invalid/pin' +
    '\n\t7 text field Description: Recovery, ID: password-box' +
    '\n\t8 text field (settable) Value: secret' +
    '\n\t9 text field Notes, URL: https://example.invalid/password';
  for (const method of ['setValue', 'selectText']) {
    for (const n of [6, 7, 8, 9]) assert.equal(refuses(method, [n, 'sample'], {}, tree), undefined);
    assert.equal(refuses(method, [3, 'sample'], {}, tree), 'SECURE_FIELD');
  }
});

test('7: bullets signal a mask only on the row with the masked value', () => {
  const tree = FORM + '\n\t6 container Value: •••\n\t\t7 text field Notes, Value: text *' +
    '\n\t8 text field Notes, Value: •••\n\t9 text field Notes, Value: *';
  assert.equal(refuses('setValue', [7, 'sample'], {}, tree), undefined);
  assert.equal(refuses('setValue', [8, 'sample'], {}, tree), 'SECURE_FIELD');
  assert.equal(refuses('setValue', [9, 'sample'], {}, tree), 'SECURE_FIELD');
});

test('11 and 12: refusal offers typeText and clipboard roles distinguish prose from commands', () => {
  assert.match(MAC_CLIPBOARD_READ_REFUSAL, /Use typeText instead\.$/);
  assert.deepEqual(rowNames('link URGENT: invoice copy needed today'), ['URGENT']);
  const tree = MENU + '\n\t13 link Urgent invoice copy needed today\n\t14 link Tomato paste' +
    '\n\t15 menu\n\t\t16 link Paste';
  for (const n of [3, 13, 14]) assert.equal(refuses('click', [n], {}, tree), undefined, String(n));
  assert.equal(refuses('click', [16], {}, tree), 'ACTION_UNSUPPORTED');
});
