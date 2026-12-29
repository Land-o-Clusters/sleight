// giv1e (D7a, D7c): the helper's appModals census over the app's whole AX window list, through the production helper
// built with fixture inventory. No desktop is inspected and no window opens. The window shapes copy the recorded
// fixture rows of tests/mac-driver-core-native.test.mjs (window 7 of pid 42) and gnt4's axWindows candidates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const nonce = 'b'.repeat(64);
const envelope = (id, method, params = {}) => ({ protocol: 'sleight.driver/1', platform: 'darwin', nonce,
  id, method, params, deadline: Date.now() + 5000 });
const bounds = { x: 0, y: 0, width: 100, height: 100 };
const window = { windowId: '7', pid: 42, processStart: '1.2', app: 'Fixture', title: 'Untitled', bounds, onScreen: true, layer: 0, hidden: false };
const doc = { AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXTitle: 'Untitled', AXMinimized: false, AXFullScreen: false,
  frame: bounds, pid: 42, actions: ['AXRaise'], children: [{ AXRole: 'AXButton', AXDescription: 'Save', frame: bounds }] };
const other = (attributes, title = 'Other') => ({ AXRole: 'AXWindow', AXTitle: title, AXMinimized: false, AXFullScreen: false,
  frame: { x: 200, y: 0, width: 80, height: 60 }, pid: 42, children: [], ...attributes });
const data = axWindows => ({ apps: [{ id: 'test.fake', name: 'Fixture', pid: 42, processStart: '1.2' }], windows: [window],
  trees: { '7': doc }, ...axWindows ? { axWindows } : {} });

test('GIV1E appModals reads the app\'s whole AX window list (D7a) and refuses what it cannot count (D7c)',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
    const root = trackTemp(await mkdtemp(join(await realpath(tmpdir()), 'sleight-giv1e-modals-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'driver.swift'), binary = join(root, 'driver');
    // GIV1E_MUTANT=<name> builds a broken variant, which must fail.
    const mutations = {
      // gcell1 review round 1 (Astra 7): a standard or floating subrole outranks an explicit alert or dialog role again.
      'role-precedence': [' && marked != true && !["AXDialog", "AXAlert"].contains(role) { continue }', ' && marked != true { continue }'],
    };
    let driver = macDriverSource();
    if (process.env.GIV1E_MUTANT) {
      const [from, to] = mutations[process.env.GIV1E_MUTANT];
      assert.equal(driver.split(from).length, 2, 'mutation anchor');
      driver = driver.replace(from, to);
    }
    await writeFile(source, driver);
    await promisify(execFile)('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(root, 'modules'), source, '-o', binary], { maxBuffer: 1 << 20, timeout: 400000, killSignal: 'SIGKILL' });
    const ask = async (name, fixture) => {
      const path = join(root, name + '.json');
      await writeFile(path, JSON.stringify(fixture));
      const reply = await new Promise((resolve, reject) => {
        const child = spawn(binary, ['--fixture', path], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { stdout += chunk; });
        child.once('error', reject); child.stdin.on('error', () => {});
        child.once('close', () => resolve(stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))));
        child.stdin.end([envelope(1, 'ping'), envelope(2, 'appModals', { windowId: '7', processStart: '1.2' })]
          .map(row => JSON.stringify(row) + '\n').join(''));
      });
      assert.ok(reply[0].result.methods.includes('appModals'), 'the helper advertises appModals');
      return reply[1];
    };
    const cases = [
      ['alone', [doc], { modal: null, windows: 1 }],
      ['dialog', [doc, other({ AXSubrole: 'AXDialog' })], { modal: 'AXDialog', windows: 2 },
        { reason: 'dialog-subrole', role: 'AXWindow', subrole: 'AXDialog', axModal: null }],
      ['system dialog', [other({ AXSubrole: 'AXSystemDialog' }), doc], { modal: 'AXSystemDialog', windows: 2 },
        { reason: 'dialog-subrole', role: 'AXWindow', subrole: 'AXSystemDialog', axModal: null }],
      ['alert role', [doc, other({ AXRole: 'AXAlert', AXModal: false })], { modal: 'AXAlert', windows: 2 },
        { reason: 'alert-role', role: 'AXAlert', subrole: 'absent', axModal: false }],
      // gcell1 review round 1 (Astra 7): an explicit alert role outranks a standard subrole.
      ['alert role under a standard subrole', [doc, other({ AXRole: 'AXAlert', AXSubrole: 'AXStandardWindow', AXModal: false })], { modal: 'AXAlert', windows: 2 },
        { reason: 'alert-role', role: 'AXAlert', subrole: 'AXStandardWindow', axModal: false }],
      ['dialog role', [doc, other({ AXRole: 'AXDialog' })], { modal: 'AXDialog', windows: 2 },
        { reason: 'dialog-role', role: 'AXDialog', subrole: 'absent', axModal: null }],
      ['modal standard window', [doc, other({ AXSubrole: 'AXStandardWindow', AXModal: true })], { modal: 'AXModal', windows: 2 },
        { reason: 'ax-modal', role: 'AXWindow', subrole: 'AXStandardWindow', axModal: true }],
      // D7b: a sheet on another window and a floating palette that isn't modal don't stop a verb.
      ['sheet elsewhere', [doc, other({ AXRole: 'AXSheet' })], { modal: null, windows: 2 }],
      ['floating palette', [doc, other({ AXSubrole: 'AXFloatingWindow', AXModal: false })], { modal: null, windows: 2 }],
      ['plain second window', [doc, other({ AXSubrole: 'AXStandardWindow' })], { modal: null, windows: 2 }],
      // giv1f (giv1e re-review 6): a window whose subrole the helper doesn't know, or that has none, counts as modal
      // unless AXModal reads false (D7c). Any other role that isn't a sheet counts too.
      ['unknown subrole', [doc, other({ AXSubrole: 'AXUnknown' })], { modal: 'AXUnknownSubrole', windows: 2 },
        { reason: 'unknown-window-subrole', role: 'AXWindow', subrole: 'other', axModal: null }],
      ['no subrole', [doc, other({})], { modal: 'AXUnknownSubrole', windows: 2 },
        { reason: 'unknown-window-subrole', role: 'AXWindow', subrole: 'absent', axModal: null }],
      ['unknown subrole, not modal', [doc, other({ AXSubrole: 'AXUnknown', AXModal: false })], { modal: null, windows: 2 }],
      ['drawer role', [doc, other({ AXRole: 'AXDrawer' })], { modal: 'AXDrawer', windows: 2 },
        { reason: 'other-role', role: 'AXDrawer', subrole: 'absent', axModal: null }],
      ['list role', [doc, other({ AXRole: 'AXList' })], { modal: 'AXList', windows: 2 },
        { reason: 'other-role', role: 'AXList', subrole: 'absent', axModal: null }],
    ];
    for (const [name, axWindows, expected, expectedObservation] of cases) {
      const reply = await ask(name.replaceAll(' ', '-'), data(axWindows));
      assert.equal(reply.ok, true, name + ': ' + JSON.stringify(reply.error));
      const { modalObservation, ...verdict } = reply.result;
      assert.deepEqual(verdict, expected, name);
      assert.deepEqual(modalObservation, expectedObservation, name);
    }
    // D7c: no window list, or a list without the bound window, is no answer. id2 (D157): a window elsewhere with the
    // bound window's own title ("Untitled") now binds as that window, so the absent window here has another title.
    for (const [name, fixture] of [['no list', data()], ['bound window absent', data([other({ AXSubrole: 'AXStandardWindow' })])]]) {
      const reply = await ask(name.replaceAll(' ', '-'), fixture);
      assert.equal(reply.ok, false, name);
    }
  });
