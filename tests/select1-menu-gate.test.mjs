// The open menu of a web page's select can't name its parent (AXParent -25200 in Safari and Chrome). A click on its option
// goes through the production registrar and the real gate core with its fixture counter. Nothing here posts input.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { compilePointerGateFixture, mutants } from './fixtures/ggconvb-pointer-gate.mjs';

const darwin = process.platform === 'darwin';
const native = (name, fn) => test(name, { skip: !darwin && 'native fixture needs macOS', timeout: 900000 }, fn);
const frame = { x: 20, y: 20, width: 200, height: 200 }, bounds = { x: 0, y: 0, width: 800, height: 600 };
const orphan = { AXParent: { axError: -25200 } };
const option = { key: 'option', AXRole: 'AXMenuItem', AXTitle: 'Express', pid: 42, frame };
const menu = (extra = {}, item = option) => ({ key: 'menu', AXRole: 'AXMenu', AXExpanded: true, pid: 42, frame, children: [item], ...extra });
const click = children => {
  const [read, reply] = run({ method: 'click', args: [children[0].children[0].children ? 3 : 2], fixture: {
    apps: [{ id: 'test.menu', name: 'Fixture', pid: 42, processStart: '1.2' }],
    windows: [{ windowId: '7', processStart: '1.2', bounds, pid: 42, bundleId: 'test.menu', app: 'Fixture', title: 'Fixture', onScreen: true, layer: 0, hidden: false }],
    trees: { 7: { key: 'root', AXRole: 'AXWindow', AXTitle: 'Fixture', AXFullScreen: false, AXMinimized: false, pid: 42, frame: bounds, children } } } });
  assert.equal(read.ok, true, JSON.stringify(read).slice(0, 2000));
  return reply;
};
// SELECT1_MUTANT=<name> plants one fault in the secure check. The test below has to fail for each.
const file = 'DriverSemantic.swift', secureRow = `            if role == "AXSecureTextField" || attrs[kAXSubroleAttribute] as? String == "AXSecureTextField" { throw DriverFault("SECURE_FIELD", site: .semanticSecureField2) }
            try valueEvidence(attrs, checkNames: false)
`, end = 'where role == "AXMenu" && fault.axError == AXError.failure.rawValue && current.pid() == element.root.pid() { return }';
const faults = { secure: [file, secureRow, ''], error: [file, end, end.replace('fault.axError == AXError.failure.rawValue', 'fault.code == "AX_UNAVAILABLE"')],
  process: [file, end, end.replace(' && current.pid() == element.root.pid()', '')], role: [file, end, end.replace('role == "AXMenu" && ', '')] };
const planted = process.env.SELECT1_MUTANT;
if (planted) mutants[planted] = faults[planted];
let run;
before(() => { if (darwin) run = compilePointerGateFixture({ mutant: planted }); });

native('an option of a menu without a parent is pressed once, through the gate', () => {
  const reply = click([menu(orphan)]);
  assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 2000));
  assert.deepEqual(reply.events, ['7/0/0:AXPress'], 'one press, counted by the gate');
});

native('every other unreadable parent, and a secure row below the menu, still refuses', () => {
  for (const [name, children, code] of [
    ['a group that can\'t name its parent', [{ key: 'group', AXRole: 'AXGroup', pid: 42, frame, ...orphan, children: [menu()] }], 'AX_UNAVAILABLE'],
    ['an option that can\'t name its menu', [menu({}, { ...option, ...orphan })], 'AX_UNAVAILABLE'],
    ['a menu whose parent read fails another way', [menu({ AXParent: { axError: -25204 } })], 'AX_UNAVAILABLE'],
    ['another process\'s menu', [menu({}, { ...option, AXParent: { ...orphan, key: 'menu', AXRole: 'AXMenu', pid: 99 } })], 'AX_UNAVAILABLE'],
    ['a password field between the option and its menu', [menu({}, { ...option,
      AXParent: { key: 'field', AXRole: 'AXSecureTextField', pid: 42, AXParent: { key: 'menu', AXRole: 'AXMenu', pid: 42, ...orphan } } })], 'SECURE_FIELD'],
    ['a secure row', [menu(orphan, { ...option, AXSubrole: 'AXSecureTextField' })], 'SECURE_FIELD'],
  ]) {
    const reply = click(children);
    assert.equal(reply.ok, false, name);
    assert.equal(reply.error.code, code, name + ': ' + JSON.stringify(reply).slice(0, 1000));
    assert.deepEqual(reply.events, [], name);
  }
});
