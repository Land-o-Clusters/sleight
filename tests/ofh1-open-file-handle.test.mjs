// Sitting 3bc81de5 (button.txt) and 5eb4dd6d (touch.txt): recorded open identities and first chord.
// No trace of the individual CG samples was retained. Reconstruct a transient pair with id2's TextEdit
// zoom frame. Drive the real relay, worker, safety gate, native read and personState. Only the in-memory
// wire sees the launch, local tool and keyboard requests. The Swift child runs exclusively in fixture mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { spawn } from './helpers/native-launch.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const settled = { x: 152, y: 73, width: 656, height: 422 };
const resized = { ...settled, width: 700 };
const moved = { ...settled, x: 300 };
const zoom = { x: 154, y: 74, width: 652, height: 420 };
const button = { app: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 97223, processStart: '1797779097.305628',
  title: 'button.txt', windowId: '95761', bounds: settled, onScreen: true, layer: 0, hidden: false, minimized: false,
  identityVerified: true, windowSubrole: 'AXStandardWindow', focusedTextInput: true, focusedSecureField: false, secureInput: false };
const touch = { ...button, title: 'touch.txt', windowId: '95878', bounds: { x: 209, y: 131, width: 658, height: 422 } };
const touchStable = { ...touch, bounds: { x: 210, y: 130, width: 656, height: 422 } };
const zooming = { ...button, bounds: zoom };
const path = '/System/Applications/TextEdit.app';
const identity = { bundleId: button.bundleId, path, executablePath: path + '/Contents/MacOS/TextEdit',
  codeIdentifier: button.bundleId, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) };

// The driver gives a read 5 s. A busy cloud Mac once took longer, and these tests are about identity, not speed.
const READ_MS = 12000;
async function compile(t) {
  const dir = registerTemp(t, await mkdtemp(join(tmpdir(), 'sleight-ofh1-')));
  const source = macDriverSource(), swift = join(dir, 'driver.swift'), binary = join(dir, 'driver');
  await writeFile(swift, source);
  const result = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(dir, 'modules'), swift, '-o', binary],
  { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(result.status, 0, result.stderr);
  return fixture => createMacDriverClient({ platform: 'darwin', timeoutMs: READ_MS, prepare: async () => ({ status: 'ready',
    build: /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1], spawn({ nonce }) {
      return spawn(binary, ['--fixture', fixture], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
    } }) });
}

async function replay(t, client, { open = button, warm = open === touch, samples, replaceRoot, replaceAttributes, refusal, again, needsRead, nativeFailure }) {
  let running = warm, driver, url, person;
  const failures = [], sent = [], traces = [];
  const { pid, windowId, processStart, title, bundleId } = open;
  const f = await parityRuntime(t, {
    driverTimeoutMs: READ_MS, relayOptions: { openAutoShot: false },
    logging: () => ({ trace(direction, record) {
      if (direction === 'parent-identity-refusal') traces.push(record);
    } }),
    async nativeError(method, params) {
      if (method !== 'personState') return;
      if (nativeFailure) {
        failures.push(nativeFailure);
        return { code: 'IDENTITY_CHANGED', message: nativeFailure, next: DRIVER_CODES.IDENTITY_CHANGED.next, unhealthy: false };
      }
      try { person = await driver.request(method, params); }
      catch (error) {
        failures.push(error.message);
        return { code: error.code, message: error.message, next: DRIVER_CODES[error.code].next, unhealthy: false };
      }
    },
    async nativeRequest(method, params, window, request) {
      if (method === 'resolveApp') {
        if (params.launch) running = true;
        return { app: { id: bundleId, name: open.app, path, running, pid: running ? pid : null,
          processStart: running ? processStart : null, identity }, windows: running ? [open] : [] };
      }
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'getAXState') return driver.request(method, { windowId: params.windowId, processStart: params.processStart });
      if (method === 'personState') return person;
      if (method === 'pressKey' || method === 'typeText') {
        assert.ok(Number.isSafeInteger(request.personStart) && request.personStart > 0);
        assert.equal(params.personToken, undefined);
        sent.push([method, params.windowId]);
        return { window: open, delivery: 'sent-unverified', retry: 'read-first',
          ...method === 'pressKey' ? { keysDelivered: 1 } : { charactersDelivered: params.args[0].length } };
      }
    },
    localReply: () => ({ ok: true, target: { app: open.app, appId: bundleId, title, url },
      identity: { pid, windowNumber: Number(windowId), processStart } }),
  });
  f.patch(open);
  const file = join(f.directory, title), fixture = join(f.directory, 'driver.fixture');
  await writeFile(file, 'S2 button');
  url = pathToFileURL(file).href;
  const tree = { AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXTitle: title, AXDocument: url, AXIdentifier: '_NS:31',
    AXMain: true, AXMinimized: false, AXFullScreen: false, pid, frame: open === touch ? touchStable.bounds : settled,
    children: [{ AXRole: 'AXScrollArea', children: [{ AXRole: 'AXTextArea', AXIdentifier: 'First Text View',
      AXValue: 'S2 button', AXFocused: true }] }] };
  await writeFile(fixture, JSON.stringify({ apps: [{ id: bundleId, name: open.app, pid, processStart }], windows: [open],
    trees: { [windowId]: tree }, ...replaceRoot ? { rootKeys: ['original', 'replacement'] }
      : replaceAttributes ? { rootSnapshots: [{}, replaceAttributes] } : { axWindows: [tree] },
    // Acquisition inventory and recheck, then the first action's personState inventory and recheck.
    windowSnapshots: [[open], [open], ...samples.map(w => w ? [w] : [])] }));
  driver = client(fixture);
  t.after(() => driver.close());
  const opened = (await f.call('open_file', { app: open.app, path: file })).result;
  assert.match(plain(opened), /__sleightOpenedApp0.*, already acquired/, plain(opened));
  assert.equal(f.calls.filter(r => r.method === 'resolveApp' && r.params.launch).length, warm ? 0 : 1);
  const result = (await f.call('js', { code: 'let app = __sleightOpenedApp0; await app.pressKey("super+down"); await app.typeText("1 2");' })).result;
  const explanation = [plain(result), ...failures].join('\n');
  if (refusal) {
    assert.equal(result.isError, true, explanation);
    assert.match(failures.join('\n'), refusal, explanation);
    assert.deepEqual(sent, [], explanation);
  } else {
    assert.notEqual(result.isError, true, explanation);
    assert.deepEqual(failures, []);
    assert.deepEqual(sent, [['pressKey', windowId], ['typeText', windowId]], explanation);
  }
  if (again) {
    const followup = await f.call('js', { code: 'let app = __sleightOpenedApp0; await app.pressKey("super+down");' });
    assert.notEqual(followup.result.isError, true, plain(followup.result));
    assert.deepEqual(sent, refusal ? [['pressKey', windowId]]
      : [['pressKey', windowId], ['typeText', windowId], ['pressKey', windowId]]);
  }
  if (needsRead) {
    const next = await f.call('js', { code: 'await __sleightOpenedApp0.pressKey("super+down");' });
    assert.equal(next.result.isError, true, plain(next.result));
    assert.deepEqual(sent, []);
    const fresh = await f.call('js', { code: 'await __sleightOpenedApp0.getAXState(); await __sleightOpenedApp0.pressKey("super+down");' });
    assert.notEqual(fresh.result.isError, true, plain(fresh.result));
    assert.deepEqual(sent, [['pressKey', windowId]]);
  }
  return { calls: f.calls, message: plain(result), traces };
}

test('open_file to first action through Glide and native personState', { skip: process.platform !== 'darwin' || replWorkerSkip,
  timeout: 300000 }, async t => {
  const client = await compile(t);
  for (const [name, scenario] of [
    ['cold launch, stable button', { samples: [button] }],
    ['warm touch acquired near and stable at input', { open: touch, samples: [touchStable] }],
    ['warm touch keeps the same CG and AX offsets', { open: touch, samples: [touch] }],
    ['cold button returns to its verified frame during the pre-input bind', { samples: [zooming, button, button] }],
    ['transient on recheck, then settled', { samples: [button, zooming, button, button] }],
    ['two agreeing intermediate samples, then settled', { samples: [zooming, zooming, button, button] }],
    ['relaunch', { samples: [{ ...button, pid: 97300, processStart: '1797779200.000000' }], refusal: /step=process-start/ }],
    ['window closed', { samples: [null], refusal: /WINDOW_NOT_FOUND/ }],
    ['PID reused', { samples: [{ ...button, processStart: '1797779101.000000' }], refusal: /IDENTITY_CHANGED/ }],
    ['other window', { samples: [{ ...button, windowId: '95762' }], refusal: /WINDOW_NOT_FOUND/ }],
    ['replacement at same number, title and frame', { samples: [button], replaceRoot: true, refusal: /IDENTITY_CHANGED/ }],
    ['different process during confirmation', { samples: [zooming, button, { ...button, pid: 97224 }], refusal: /IDENTITY_CHANGED/ }],
    ['new stable frame and another key on the same handle', { samples: [zooming], again: true }],
    ['transient then replacement', { samples: [zooming, button, button], replaceRoot: true, refusal: /step=window-root/ }],
    ['cold resize before the first key', { samples: [{ ...button, bounds: resized }], replaceAttributes: { frame: resized }, again: true }],
    ['warm move before the first key', { warm: true, samples: [{ ...button, bounds: moved }], replaceAttributes: { frame: moved }, again: true }],
    ['stable CG pair despite a changed AX frame', { samples: [button], replaceAttributes: { frame: resized } }],
    ['missing document on the same root', { samples: [button], replaceAttributes: { AXDocument: null }, refusal: /step=document/ }],
    ['disagreeing samples and a changed AX frame need a fresh read', { samples: [zooming, button, button], replaceAttributes: { frame: resized },
      refusal: /step=window-bounds/, needsRead: true }],
    ['transient on recheck, unstable confirmation', { samples: [button, zooming, button, zooming], refusal: /step=bounds/ }],
    ['transient on recheck, then closed', { samples: [button, zooming, button, null], refusal: /step=window-id/ }],
    ['two different frames without an anchor', { samples: [zooming, { ...zooming, bounds: { ...zoom, x: 156 } }, button, button], refusal: /step=bounds/ }],
    ['large excursion', { samples: [{ ...button, bounds: { ...settled, x: 174 } }, button], refusal: /IDENTITY_CHANGED/ }],
    ['frame keeps changing', { samples: [zooming, button, zooming], refusal: /IDENTITY_CHANGED/ }],
    ['closed during confirmation', { samples: [zooming, button, null], refusal: /IDENTITY_CHANGED|WINDOW_NOT_FOUND/ }],
  ]) await t.test(name, { timeout: 15000 }, t => replay(t, client, scenario));
  for (const [name, scenario] of [
    ['successful handoff', { samples: [button] }],
    ['pre-input refusal followed by a separate key', { samples: [zooming, button, zooming, button, button],
      refusal: /step=bounds/, again: true }],
  ]) await t.test('opening read ID consumed once on ' + name, async t => {
    const { calls } = await replay(t, client, scenario);
    assert.deepEqual(calls.filter(r => r.method === 'personState').map(r => r.params.readId), [1]);
  });
  for (const [step, scenario] of [
    ['window-inventory', { samples: [button], nativeFailure: 'IDENTITY_CHANGED step=window-inventory private-detail' }],
    ['native-identity', { samples: [button], nativeFailure: 'IDENTITY_CHANGED step=private-detail' }],
    ['window-id', { samples: [button, null] }],
    ['bundle-id', { samples: [{ ...button, bundleId: 'com.example.Replacement' }] }],
    ['pid', { samples: [button, { ...button, pid: 97300 }] }],
    ['process-start', { samples: [{ ...button, processStart: '1797779200.000000' }] }],
    ['bounds', { samples: [zooming, button, zooming] }],
    ['window-root', { samples: [button], replaceRoot: true }],
    ['document', { samples: [button], replaceAttributes: { AXDocument: 'file:///private-detail/button.txt' } }],
    ['window-bounds', { samples: [zooming, button, button], replaceAttributes: { frame: resized } }],
  ]) await t.test('identity refusal preserves ' + step + ' in the error and trace', async t => {
    const { message, traces } = await replay(t, client, { ...scenario, refusal: /IDENTITY_CHANGED/ });
    assert.match(message, new RegExp('step=' + step + ';'));
    if (step === 'bounds' || step === 'window-bounds') {
      assert.match(message, /The window or its owning process changed after binding/);
      assert.match(message, /next=read-again/);
      assert.doesNotMatch(message, /background app identity changed|stop-tell-user/);
    } else {
      assert.match(message, /background app identity changed or could not be verified\. Tell the user\./);
    }
    assert.doesNotMatch(message, /private-detail/);
    assert.deepEqual(traces, [{ method: 'pressKey', step }]);
  });
});
