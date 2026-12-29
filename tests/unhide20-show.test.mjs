// D226 (the owner, 2026-12-27): sleight may show an app again that its own Cmd+H just hid, without bringing it to the
// front, and the sentence about it has to reach Claude. An app the person hid stays hidden. Three Word memo runs ended
// at Cmd+H, which is Replace on Windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { replay } from './helpers/native-gate-replay.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { PreapprovedApps } from '../plugins/sleight/lib/preapproved.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

const SENTENCE = /Cmd\+H hides an app on the Mac\. sleight showed it again\./;
const scripted = `
final class ScriptedApp {
    // isHidden at each look, the last one repeating. Showing the app wins unless it is stubborn.
    static var hides = [false], looks = 0, shows = 0, stubborn = false, gone = false
    init?(processIdentifier: pid_t) { if Self.gone { return nil } }
    var isHidden: Bool {
        if Self.shows > 0 && !Self.stubborn { return false }
        defer { Self.looks += 1 }
        return Self.hides[min(Self.looks, Self.hides.count - 1)]
    }
    // macOS 27.3 answers false although it works.
    func unhide() -> Bool { Self.shows += 1; return false }
}
`;

// The show-again type reads the scripted app, runs over a fixture inventory too, and finds nothing held down.
function seams(source) {
  const once = (from, to) => { assert.equal(source.split(from).length, 2, from); source = source.replace(from, () => to); };
  const at = source.indexOf('struct DriverKeyHide {'), end = source.indexOf('\n}\n', at);
  assert.ok(at > 0 && end > at, 'DriverKeyHide');
  source = source.slice(0, at) + source.slice(at, end).replaceAll('NSRunningApplication(', 'ScriptedApp(')
    .replace('-> NSRunningApplication?', '-> ScriptedApp?') + source.slice(end);
  once(' || core.inventory.fixture != nil ? nil', ' ? nil');
  once('down: () -> Bool = driverSomethingDown)', 'down: () -> Bool = { false })');
  return source + scripted;
}

test('an app is shown again only when its own Cmd+H hid it, and Claude is told', { skip: process.platform !== 'darwin', timeout: 400000 }, async t => {
  const rows = replay(t, 'unhide20-show', {}, seams);
  const row = name => name + ': ' + JSON.stringify(rows[name]);
  const left = async name => t.test(name + ': left as it is', () => assert.deepEqual([rows[name].shows, rows[name].shown], [0, null], row(name)));
  await t.test('hidden by our key: shown again, and it did not come to the front', () =>
    assert.deepEqual([rows.ours.shows, rows.ours.shown, rows.ours.tookFront], [1, true, false], row('ours')));
  for (const name of ['hidden before the key', 'unsure before the key', 'the person acted after the key', 'stopped while waiting', 'stopped as the app hid',
    'the key hid nothing', 'the app quit instead', 'the process id now belongs to another process']) await left(name);
  await t.test('a stop or the person ends the wait at once', () => {
    for (const name of ['stopped while waiting', 'the person acted after the key']) assert.ok(rows[name].ms < 300, row(name));
  });
  await t.test('cannot be shown: one try, then reported as still hidden', () => {
    assert.deepEqual([rows.stubborn.shows, rows.stubborn.shown], [1, false], row('stubborn'));
    assert.ok(rows.stubborn.ms >= 900 && rows.stubborn.ms < 3000, row('stubborn'));
  });
  await t.test('an app that came to the front is reported', () => assert.equal(rows.fronted.tookFront, true, row('fronted')));
  await t.test('the check itself: only quiet since a second before the key, with nothing held, counts', () =>
    assert.deepEqual(rows.check, { 'no input at all': true, 'input two seconds before': true, 'something held down now': false,
      'input 50 ms before, at another app': false, 'input after the key': false }));
  await t.test('the helper keeps the sentence past the list of a press without a read', () => {
    const { result, shows, hidden } = rows.keys.cmdH;
    assert.deepEqual([shows, hidden, result.delivery, result.text], [1, false, 'sent-unverified', undefined], JSON.stringify(rows.keys.cmdH));
    assert.match(result.notices?.join('\n') ?? '', SENTENCE);
  });
  for (const [name, what] of [['capital', 'super+H, which is Cmd+Shift+H,'], ['escape', 'another key that hides the app']]) {
    await t.test(what + ' is left alone', () => {
      const { result, shows, hidden } = rows.keys[name];
      assert.deepEqual([shows, hidden], [0, true], JSON.stringify(rows.keys[name]));
      assert.doesNotMatch(JSON.stringify(result.notices ?? []), /showed it again/);
    });
  }
  await t.test('and that reply becomes text Claude reads', async t => {
    const build = 'b'.repeat(64), id = 'com.apple.TextEdit';
    const window = { windowId: '7', pid: 4242, processStart: '1.5', bundleId: id, app: 'TextEdit', title: 'Untitled',
      bounds: { x: 0, y: 0, width: 400, height: 300 }, identityVerified: true, onScreen: true, minimized: false };
    const app = { id, name: 'TextEdit', path: '/System/Applications/TextEdit.app', pid: 4242, processStart: '1.5', running: true, useCount: 0 };
    let readId = 0;
    const driver = { async ping() { return { build }; }, async restart() {}, async close() {}, async request(method, params) {
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'resolveApp') return { app: { ...app, ...params.inspectGrant && { identity: { bundleId: id, path: app.path,
        executablePath: app.path + '/Contents/MacOS/TextEdit', codeIdentifier: id, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } } }, windows: [{ ...window }] };
      if (method === 'getAXState') return { window, text: 'Window: "Untitled", App: TextEdit.\n0 standard window Untitled', readId: ++readId, truncated: false };
      if (method === 'personState') return { token: 'person', window };
      if (method === 'pressKey') return { ...structuredClone(rows.keys.cmdH.result), window };
      return { window };
    } };
    const inputRegistrar = await prepareMacInputRegistrar(driver, build);
    const input = new PassThrough(), output = new PassThrough(), pending = new Map();
    createInterface({ input: output }).on('line', line => { const message = JSON.parse(line); pending.get(message.id)?.(message); });
    const list = new PreapprovedApps({ version: 1, apps: [] });
    const dir = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-unhide20-')));
    const runtime = await runOwnRuntime({ driver, inputRegistrar, input, output, signals: new EventEmitter(), leaseDirectory: join(dir, 'leases'),
      policy: () => ({ allow: true }), ancestry: () => [{ pid: process.pid, path: process.execPath }], targetParents: () => [1], ownHostPid: () => false,
      permissions: { app() {}, page() {}, sitesLimited: () => false }, ask: async () => 'accept', grantAudit: () => {}, logging: () => ({ trace() {} }),
      approvalStorage: { load: () => list, live: () => ({ list: () => [], allows: () => false, launchTeam: () => undefined }), add() {} },
      localToolOptions: { fallback: null }, replOptions: { environment: () => ({}) },
      relayOptions: { idleTurnEndMs: 0, runtimeHandClient: { enabled: false, close() {}, beginGlideStop: async () => () => {}, watchInput: async () => () => {} } } });
    t.after(() => runtime.close());
    let next = 0;
    const request = (method, params) => new Promise(resolve => { const number = ++next; pending.set(number, message => resolve(message.result));
      input.write(JSON.stringify({ jsonrpc: '2.0', id: number, method, params }) + '\n'); });
    await request('initialize', { clientInfo: { name: 'claude-code', version: '1' }, capabilities: {} });
    const result = await request('tools/call', { name: 'js', arguments: { code: `var app = await cua.getApp("${id}"); await app.pressKey("super+h");` } });
    assert.match(result.content.filter(item => item.type === 'text').map(item => item.text).join('\n'), SENTENCE);
  });
});
