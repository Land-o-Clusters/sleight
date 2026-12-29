// GSF2: with a secure field focused, targeted or holding the focused row, pressKey sends only Tab, shift+Tab, Return,
// KP_Enter, Escape and the four arrows. Every other key, modifier or unparsed chord refuses SECURE_FIELD before any
// post. Rows copy the recorded DriverTree shape "secure text field (settable) Password"
// (tests/fixtures/mac-driver-recorded-tree.mjs), as tests/gcke-input-gate.test.mjs does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { refuseMacInputRowClasses, secureFocusKey } from '../plugins/sleight/lib/mac-safety.mjs';

const FORM = ['Window: "Checkout", App: Safari.', '0 standard window Checkout, ID: main',
  '\t1 web area (collapsed) Description: Checkout, URL: http://127.0.0.1:5413/checkout',
  '\t\t2 text field (collapsed, settable) Full name', '\t\t3 secure text field (settable) Password',
  '\t\t\t4 text Password', '\t\t5 button (collapsed) Sign in'].join('\n');
const footer = n => FORM + `\nThe focused UI element is ${n} ` + new RegExp(`^\\t*${n} (.*)$`, 'm').exec(FORM)[1];
const refuses = (key, { params = {}, text = footer(3), window } = {}) => {
  try { refuseMacInputRowClasses('pressKey', [key], params, text, window); return undefined; }
  catch (error) {
    assert.equal(error.delivery, 'not-sent'); assert.equal(error.parentSafety, true);
    return error.code;
  }
};

const REFUSED = {
  editing: ['BackSpace', 'backspace', 'Delete', 'del', 'shift+BackSpace', 'shift+Delete'],
  command: ['cmd+v', 'Cmd+V', 'super+v', 'cmd+x', 'cmd+z', 'shift+cmd+z', 'cmd+shift+z', 'cmd+BackSpace', 'cmd+a',
    'command+Delete', 'meta+x'],
  option: ['alt+BackSpace', 'option+BackSpace', 'alt+Delete', 'alt+d', 'alt+Left', 'option+Tab'],
  control: ['ctrl+d', 'ctrl+h', 'ctrl+k', 'ctrl+y', 'ctrl+t', 'ctrl+o', 'control+h', 'ctrl+a', 'ctrl+Tab', 'ctrl+Return'],
  'modified allowlist key': ['shift+Return', 'shift+KP_Enter', 'shift+Escape', 'shift+Left', 'shift+Up', 'cmd+Left',
    'cmd+Return', 'shift+alt+Tab', 'cmd+shift+Tab'],
  printing: ['a', 'A', 'shift+a', '1', 'KP_1', 'KP_Add', 'minus', 'option+dollar', 'space', 'Space', '+'],
  navigation: ['Home', 'End', 'PageUp', 'page_down', 'prior', 'next', 'F1', 'F20'],
  // Names the canonical parser does not know, spellings it rejects, bare modifiers and non-strings.
  unknown: ['Insert', 'Clear', 'ForwardDelete', 'kp_delete', 'foo', '', 'cmd + v', 'cmd+', '+cmd', 'Tab+Tab', 'shift',
    'cmd', 'shift+shift+Tab', 'Tab\u0000', ['cmd', 'v'], ['Tab'], undefined, null, 9, { key: 'Tab' }],
};
const ALLOWED = ['Tab', 'tab', 'shift+Tab', 'Shift+tab', 'shift_l+Tab', 'Return', 'return', 'enter', 'Enter',
  'KP_Enter', 'kp_enter', 'Escape', 'esc', 'Left', 'Right', 'Up', 'Down', 'left', 'DOWN'];

for (const [family, keys] of Object.entries(REFUSED)) test(`secure focus refuses ${family} keys`, () => {
  for (const key of keys) {
    assert.equal(secureFocusKey(key), false, JSON.stringify(key));
    assert.equal(refuses(key), 'SECURE_FIELD', JSON.stringify(key));
  }
});

test('secure focus sends Tab, shift+Tab, Return, KP_Enter, Escape and the arrows', () => {
  for (const key of ALLOWED) {
    assert.equal(secureFocusKey(key), true, key);
    assert.equal(refuses(key), undefined, key);
  }
});

test('the gate uses every secure signal: focused row, flagged row, inner row, named target, helper fact', () => {
  const flagged = FORM.replace('3 secure text field (settable)', '3 secure text field (settable, focused)');
  for (const options of [{ text: footer(3) }, { text: flagged }, { text: footer(4) }, { text: FORM, params: { target: 3 } },
    { text: FORM, params: { target: 4 } }, { text: footer(2), params: { target: 3 } },
    { text: FORM, window: { focusedSecureField: true } }]) {
    assert.equal(refuses('BackSpace', options), 'SECURE_FIELD', JSON.stringify(options));
    assert.equal(refuses('cmd+v', options), 'SECURE_FIELD', JSON.stringify(options));
    assert.equal(refuses('Tab', options), undefined, JSON.stringify(options));
  }
});

test('plain focus keeps every key the gate allowed before', () => {
  for (const options of [{ text: footer(2) }, { text: FORM }, { text: FORM, params: { target: 2 } }])
    for (const key of ['BackSpace', 'Delete', 'cmd+z', 'alt+BackSpace', 'ctrl+k', 'a', 'Home', 'F20', 'Tab'])
      assert.equal(refuses(key, options), undefined, `${key} ${JSON.stringify(options)}`);
});
