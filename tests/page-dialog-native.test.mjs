// Chrome's own alert(), confirm() and prompt() are windows of their own. Accessibility lists their rows under the page's window
// too, inside the window's container (live, 2026-12-25 11:57Z: AXGroup/AXApplicationDialog, whose parent is AXWindow/AXUnknown).
// The production registrar and the real gate core run here with the gate's fixture counter. Nothing posts input.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { compilePointerGateFixture } from './fixtures/ggconvb-pointer-gate.mjs';

const darwin = process.platform === 'darwin';
const native = (name, fn) => test(name, { skip: !darwin && 'native fixture needs macOS', timeout: 900000 }, fn);
const bounds = { x: 0, y: 0, width: 800, height: 600 }, frame = { x: 20, y: 20, width: 120, height: 30 };
const node = (key, AXRole, extra = {}) => ({ key, AXRole, AXTitle: key, pid: 42, frame, ...extra });
const group = (...children) => node('', 'AXGroup', { children });
const button = key => node(key, 'AXButton', { AXEnabled: true });
const field = (extra = {}) => node('Name', 'AXTextField', { AXEnabled: true, AXValue: 'none', settable: true, ...extra });
const own = { AXSubrole: 'AXApplicationDialog', AXParent: { key: 'own window', AXRole: 'AXWindow', AXSubrole: 'AXUnknown', pid: 42 } };
const dialog = (rows, extra = own) => node('127.0.0.1:60689 says', 'AXGroup', { ...extra, children: [group(group(...rows))] });
// Inside the window's container, after the page and the tabs, as live. A page has a dialog of its own drawing, too.
const inWindow = shown => [node('Menu test', 'AXGroup', { frame: bounds, children: [
  node('Web', 'AXWebArea', { frame: bounds, children: [node('Drawn', 'AXGroup', { AXSubrole: 'AXApplicationDialog', children: [button('Inside')] })] }), group(button('New Tab')), shown] })];
let run;
before(() => { if (darwin) run = compilePointerGateFixture(); });
const act = (children, label, method, ...rest) => {
  const root = node('root', 'AXWindow', { AXTitle: 'Fixture', AXFullScreen: false, AXMinimized: false, frame: bounds, children });
  // The numbers follow the read's own order, depth first.
  let count = 0, number, path;
  const walk = (row, at) => { if (row.key === label) { number = count; path = at; } count++; (row.children ?? []).forEach((child, i) => walk(child, `${at}/${i}`)); };
  walk(root, '7');
  const [read, reply] = run({ method, args: [number, ...rest], fixture: { apps: [{ id: 'test.browser', name: 'Fixture', pid: 42, processStart: '1.2' }],
    windows: [{ windowId: '7', processStart: '1.2', bounds, pid: 42, bundleId: 'test.browser', app: 'Fixture', title: 'Fixture', onScreen: true, layer: 0, hidden: false }], trees: { 7: root } } });
  assert.equal(read.ok, true, JSON.stringify(read).slice(0, 2000));
  return { read, reply, number, path };
};

native('the read says which row is such a dialog, and leaves out one that the page draws', () => {
  const { read, number } = act(inWindow(dialog([button('Cancel'), button('OK')])), '127.0.0.1:60689 says', 'click');
  assert.match(read.result.text, new RegExp(`^\\t\\t${number} container 127\\.0\\.0\\.1:60689 says`, 'm'));
  assert.deepEqual(read.result.pageDialogs, [number]);
});

native('a button of the dialog is pressed, also when it is the only one', () => {
  for (const [rows, label] of [[[button('Cancel'), button('OK')], 'OK'], [[button('Cancel'), button('OK')], 'Cancel'], [[button('OK')], 'OK']]) {
    const { reply, path } = act(inWindow(dialog(rows)), label, 'click');
    assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 1500));
    assert.deepEqual(reply.events, [path + ':AXPress']);
  }
});

native('the field of the dialog takes text, and a password field does not', () => {
  const rows = extra => inWindow(dialog([field(extra), button('Cancel'), button('OK')]));
  const { reply, path } = act(rows(), 'Name', 'setValue', 'Kit');
  assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 1500));
  assert.deepEqual(reply.events, [path + ':AXValue', '42:12', '42:12'], 'the text, then the Shift tap that follows every text write');
  const secret = act(rows({ AXRole: 'AXSecureTextField' }), 'Name', 'setValue', 'Kit').reply;
  assert.equal(secret.error?.code, 'SECURE_FIELD', JSON.stringify(secret).slice(0, 1500));
  assert.deepEqual(secret.events, []);
});

native('a row that ends at any other window is still stale', () => {
  for (const [name, extra] of [['not a dialog', { AXParent: own.AXParent }], ['another process', { ...own, AXParent: { ...own.AXParent, pid: 99 } }]]) {
    const { reply } = act(inWindow(dialog([field()], extra)), 'Name', 'setValue', 'Kit');
    assert.equal(reply.error?.code, 'STALE_ELEMENT', name + JSON.stringify(reply).slice(0, 1000));
    assert.deepEqual(reply.events, [], name);
  }
});
