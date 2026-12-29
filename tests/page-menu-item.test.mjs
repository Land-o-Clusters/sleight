// A menu that the web page draws is made of page controls. Chrome accepts an Accessibility press on such an item and does
// nothing (verbs1, 2026-12-25), so its click goes to the pointer. The production registrar and the real gate core run here
// with the gate's fixture counter. Nothing posts input.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { compilePointerGateFixture } from './fixtures/ggconvb-pointer-gate.mjs';

const darwin = process.platform === 'darwin';
const native = (name, fn) => test(name, { skip: !darwin && 'native fixture needs macOS', timeout: 900000 }, fn);
const bounds = { x: 0, y: 0, width: 800, height: 600 }, frame = { x: 20, y: 20, width: 200, height: 60 };
const node = (key, AXRole, extra = {}) => ({ key, AXRole, AXTitle: key, pid: 42, frame, ...extra });
const item = (key, extra) => node(key, 'AXMenuItem', { AXEnabled: true, ...extra });
const menu = (...children) => node('menu', 'AXMenu', { AXExpanded: true, frame: bounds, children });
const page = child => [node('page', 'AXWebArea', { frame: bounds, children: [child] })];
let run;
before(() => { if (darwin) run = compilePointerGateFixture(); });
const click = (children, number) => {
  const [read, reply] = run({ method: 'click', args: [number], fixture: {
    apps: [{ id: 'test.menu', name: 'Fixture', pid: 42, processStart: '1.2' }],
    windows: [{ windowId: '7', processStart: '1.2', bounds, pid: 42, bundleId: 'test.menu', app: 'Fixture', title: 'Fixture', onScreen: true, layer: 0, hidden: false }],
    trees: { 7: node('root', 'AXWindow', { AXTitle: 'Fixture', AXFullScreen: false, AXMinimized: false, frame: bounds, children }) } } });
  assert.equal(read.ok, true, JSON.stringify(read).slice(0, 2000));
  assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 2000));
  return reply.events;
};
const pointer = ['42:1', '42:2']; // down and up, to the app's process

native('an item, a checkbox item and a submenu row of the page\'s own menu get one pointer click', () => {
  for (const [name, target] of [['item', item('Archive')], ['checkbox item', item('Show grid', { AXMenuItemMarkChar: '\u2713' })],
    ['submenu row', item('Share', { children: [menu(item('Mail'))] })]])
    assert.deepEqual(click(page(menu(target)), 3), pointer, name);
});

native('a select\'s row in the page and a menu beside the page keep the press', () => {
  const select = node('Country', 'AXPopUpButton', { AXExpanded: true, children: [menu(item('Japan'))] });
  for (const [name, children, number] of [['select', page(select), 4], ['beside the page', [menu(item('Japan'))], 2]]) {
    const events = click(children, number);
    assert.equal(events.length, 1, name); assert.match(events[0], /:AXPress$/, name);
  }
});
