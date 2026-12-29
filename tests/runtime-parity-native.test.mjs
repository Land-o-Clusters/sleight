import { spawnDriver } from './fixtures/spawn-driver.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm, stat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createCua } from '../plugins/sleight/lib/repl/cua.mjs';
import { elementLines } from '../plugins/sleight/lib/document-scope.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import * as macSafety from '../plugins/sleight/lib/mac-safety.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';

const exec = promisify(execFile);
const { createMacSafety, MAC_WINDOW_REFUSALS, MAC_LAUNCH_REREAD_NOTICE } = macSafety;
const bounds = { x: 100, y: 50, width: 400, height: 600 };
function inventory({ app = 'Electron', onScreen = false, split = false } = {}) {
  const window = { windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.parity', app,
    title: 'Cold', bounds, onScreen, minimized: false, layer: 0, hidden: false,
    kCGWindowWorkspace: onScreen ? 1 : 2, isOnCurrentSpace: onScreen };
  const node = (role, title, frame = bounds) => ({ AXRole: role, AXTitle: title, frame, pid: 42 });
  const tree = { ...node('AXWindow', 'Cold'), AXMinimized: false, AXFullScreen: split, children: Array.from({ length: 10 }, (_, i) =>
    node('AXGroup', `Cold ${i}`, { x: 120, y: 80 + i * 20, width: 40, height: 20 })) };
  const data = { displays: [bounds], apps: [{ id: 'test.parity', name: app, pid: 42, processStart: '1.2' }],
    windows: [window], trees: { 7: tree } };
  if (split) {
    data.windows[0] = { ...window, onScreen: true, isOnCurrentSpace: true, kCGWindowWorkspace: 3, splitView: true,
      bounds: { ...bounds, width: 200 } };
    data.trees[7].frame = data.windows[0].bounds;
    data.windows.push({ ...window, windowId: '8', pid: 43, bundleId: 'test.companion', app: 'Companion',
      onScreen: true, isOnCurrentSpace: true, kCGWindowWorkspace: 3, splitView: true,
      bounds: { ...bounds, x: 300, width: 200 } });
    data.apps.push({ id: 'test.companion', name: 'Companion', pid: 43, processStart: '1.2' });
    data.trees[8] = { AXRole: 'AXWindow', AXTitle: 'Cold', AXMinimized: false, AXFullScreen: true, pid: 43, frame: data.windows[1].bounds,
      children: [{ AXRole: 'AXGroup', AXTitle: 'Other', pid: 43, frame: { x: 320, y: 80, width: 40, height: 20 } }] };
  }
  return data;
}

test('RT19 rows 33 and 35, real Swift core with fake AX and event providers',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(await realpath(tmpdir()), 'sleight-rt19a-native-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = join(root, 'main.swift'), binary = join(root, 'parity');
    // Interpose only fake AX children and fake WindowServer metadata. The
    // production getApp registrar, read path and request clock stay intact.
    let composed = macDriverSource();
    const tree = /^\/\/ Source: DriverTree\.swift\n[\s\S]*?(?=^\/\/ Source: )/m.exec(composed)?.[0];
    assert.ok(tree, 'assembled DriverTree.swift source');
    let instrumentedTree = tree;
    for (const [anchor, replacement] of [
      ['let children = fake["children"] as? [DriverObject] {', 'let children = try parityChildren(fake, path: path, request: request) {'],
      ['let children = fake["children"] as? [DriverObject] ?? []', 'let children = try parityChildren(fake, path: path, request: request) ?? []'],
      ['let root = DriverNode(fake: tree, path: id)', 'let root = DriverNode(fake: parityRoot(tree), path: id)'],
      ['let began = ProcessInfo.processInfo.systemUptime\n        let depthLimit = driverInteger',
        'try parityRetryFault()\n        let began = ProcessInfo.processInfo.systemUptime\n        let depthLimit = driverInteger'],
    ]) {
      assert.equal(instrumentedTree.split(anchor).length, 2, `one DriverTree fixture anchor: ${anchor}`);
      instrumentedTree = instrumentedTree.replace(anchor, replacement);
    }
    composed = composed.replace(tree, () => instrumentedTree);
    assert.equal(composed.split('return normalized').length, 2, 'one window metadata fixture anchor');
    composed = composed.replace('return normalized', 'return parityWindow(normalized)');
    if (process.env.SLEIGHT_PARITY_OLD_GATE === '1') {
      const gate = 'request.operation == "getAXState", driverBoolean(params["launchReread"]) == true,';
      assert.equal(composed.split(gate).length, 2, 'one production retry gate to mutate');
      composed = composed.replace(gate, 'request.operation == "getApp", driverBoolean(params["launchReread"]) == true,');
    }
    if (process.env.SLEIGHT_PARITY_SWALLOW_UNHEALTHY === '1') {
      const guard = 'catch let fault as DriverFault where fault.unhealthy ||';
      assert.equal(composed.split(guard).length, 2);
      composed = composed.replace(guard, 'catch let fault as DriverFault where');
    }
    assert.match(composed, /\ndriverMain\(\)\s*$/);
    let harness = await readFile(new URL('./fixtures/runtime-parity-native.swift', import.meta.url), 'utf8');
    if (process.env.SLEIGHT_PARITY_SKIP_DIAGNOSTIC_FLUSH === '1') {
      // Hold only the text trace long enough to reproduce the fixture's exit race.
      const writer = '\n        writer.async {', flush = '            driverFlushInputDiagnosticsForFixture()\n';
      assert.equal(composed.split(writer).length, 2);
      assert.equal(harness.split(flush).length, 2);
      composed = composed.replace(writer, writer +
        '\n            if record["event"] as? String == "guarded-text" { Thread.sleep(forTimeInterval: 1) }');
      harness = harness.replace(flush, '');
    }
    await writeFile(source, composed.replace(/\ndriverMain\(\)\s*$/, '\n') + harness);
    await exec('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(root, 'modules'), source, '-o', binary], { timeout: 240000, maxBuffer: 65536 });
    t.diagnostic(`fake-only helper: ${(await stat(binary)).size} bytes`);
    async function run(input) {
      const stateDirectory = await mkdtemp(join(root, 'state-'));
      const child = execFile(binary, ['--parity-fixture'], { timeout: 10000, maxBuffer: 1048576 });
      const completed = new Promise((resolve, reject) => {
        let stdout = '', stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.once('error', reject);
        child.once('close', code => {
          try {
            assert.equal(code, 0, stderr);
            const reply = JSON.parse(stdout);
            reply.diagnostics = stderr.trim() ? stderr.trim().split('\n').map(JSON.parse) : [];
            resolve(reply);
          } catch (error) { reject(error); }
        });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ stateDirectory, fixture: inventory(), ...input }) + '\n');
      return completed;
    }
    for (const app of ['Electron', 'Chromium']) await t.test(`row 33: ${app} cold tree grows from 11 to 509 and reaches the real cua facade`, async () => {
      let observation;
      const writes = [];
      const cua = createCua({ platform: 'darwin', write: text => writes.push(text), emitImage: () => assert.fail('no capture'),
        request: async (method, params) => {
          assert.equal(method, 'getApp'); assert.equal(params.selector, app);
          observation = await run({ mode: 'renderer', grow: true, fixture: inventory({ app }) });
          return observation.result;
        } });
      await cua.getApp(app);
      assert.equal(elementLines(writes[0]).size, 509);
      assert.match(writes[0], /508 text entry area Editor/);
      assert.equal(observation.result.truncated, false);
      assert.equal(observation.result.readId, 3, 'initial walk, plain retry, activated walk');
      assert.equal(observation.elements, 509);
      assert.deepEqual(observation.waits, [2]);
      assert.deepEqual(observation.writes, [['AXManualAccessibility', true], ['AXManualAccessibility', false]]);
      assert.deepEqual(observation.attributes, { AXManualAccessibility: false, AXEnhancedUserInterface: false });
      assert.deepEqual(observation.restoreRecords, []);
    });
    await t.test('row 33: unavailable activation reports its recovery limitation without writes', async () => {
      const reply = await run({ mode: 'renderer', noLease: true });
      assert.equal(elementLines(reply.result.text).size, 11);
      assert.equal(reply.result.readId, 2);
      assert.deepEqual(reply.result.rendererNotes, ['activation-recovery-unavailable']);
      assert.deepEqual(reply.writes, []); assert.deepEqual(reply.waits, []);
    });
    await t.test('row 33: a tree that stays at 11 nodes explicitly reports it', async () => {
        const reply = await run({ mode: 'renderer', grow: false });
        assert.equal(reply.elements, 11); assert.equal(reply.result.readId, 3);
        assert.deepEqual(reply.waits, [2]);
        assert.deepEqual(reply.result.rendererNotes, ['tree-still-thin']);
        assert.deepEqual(reply.attributes, { AXManualAccessibility: false, AXEnhancedUserInterface: false });
        assert.deepEqual(reply.restoreRecords, []);
      });
    await t.test('row 33: raw getApp does not retry a running app', async () => {
        const fixture = join(root, 'cold.json'); await writeFile(fixture, JSON.stringify(inventory()));
        const request = { protocol: 'sleight.driver/1', platform: 'darwin', nonce: 'a'.repeat(64), id: 1,
          method: 'getApp', params: { selector: 'Electron' } };
        const child = await spawnDriver(binary, ['--fixture', fixture], [request], { budget: 15000, timeout: 10000,
          env: { ...process.env, SLEIGHT_DRIVER_NONCE: request.nonce } });
        assert.equal(child.status, 0, child.stderr);
        const reply = JSON.parse(child.stdout);
        assert.equal(reply.ok, true); assert.equal(elementLines(reply.result.text).size, 11);
        assert.equal(reply.result.window.windowId, '7'); assert.equal(reply.result.window.pid, 42);
        assert.equal(reply.result.readId, 1, 'only a parent-approved launch can opt in');
      });
    async function dispatched(fixture, timeoutMs, observe, { stopped = true, launchReread = true, runtime = false } = {}) {
      fixture = structuredClone(fixture);
      const app = { ...fixture.apps[0], path: '/fixture/Parity.app', running: true };
      const identity = { bundleId: app.id, path: app.path, executablePath: app.path + '/Contents/MacOS/Parity',
        codeIdentifier: app.id, teamIdentifier: 'FIXTURE123', cdHash: 'a'.repeat(40) };
      fixture.apps = [app];
      if (stopped) {
        fixture.appsAfterLaunch = [app]; fixture.windowsAfterLaunch = fixture.windows;
        fixture.apps = [{ ...app, running: false, pid: null, processStart: null }]; fixture.windows = [];
        fixture.backgroundLaunch = { identity, pid: 42, processStart: '1.2' };
      }
      const file = join(root, 'dispatch.json'); await writeFile(file, JSON.stringify(fixture));
      let wireDiagnostics = '';
      const client = createMacDriverClient({ platform: 'darwin', ...timeoutMs === undefined ? {} : { timeoutMs },
        requiredMethods: ['getAXState'], prepare: async () => ({ status: 'ready', spawn: ({ nonce }) => {
          const child = spawn(binary, ['--fixture', file], { stdio: ['pipe', 'pipe', 'pipe'],
            env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce } });
          child.stderr.on('data', bytes => { wireDiagnostics += bytes; });
          return child;
        } }) });
      const requests = [];
      const driver = new Proxy({}, { get(_target, key) {
        if (key !== 'request') return Reflect.get(client, key);
        return (method, params, options) => {
          requests.push({ method, params, options });
          return client.request(method, params, options);
        };
      } });
      const options = { driver, launchReread,
        policy: () => ({ allow: true }), ancestry: () => [{ pid: 900, path: '/fixture/host' }], targetParents: () => [1],
        approve: () => true, diagnostics: () => {},
        lease: { acquire() { return 'fixture'; }, renew() {}, release() {}, close() {} },
        permissions: { app() {}, page() {}, sitesLimited: () => false } };
      let owner;
      if (runtime) {
        const previous = process.env.SLEIGHT_LAUNCH_REREAD;
        process.env.SLEIGHT_LAUNCH_REREAD = launchReread ? '1' : '0';
        try { owner = createOwnRuntime({ ...options, rendererLog: () => {},
          lease: new InputLease({ directory: await mkdtemp(join(root, 'leases-')), holder: 'cold-launch-fixture' }) }); }
        finally {
          if (previous === undefined) delete process.env.SLEIGHT_LAUNCH_REREAD;
          else process.env.SLEIGHT_LAUNCH_REREAD = previous;
        }
      }
      const safety = owner?.safety ?? createMacSafety(options);
      try {
        const result = await safety.request('getApp', { selector: app.name });
        if (observe) return await observe(result, client, safety, () => wireDiagnostics, requests);
        return result;
      } finally { if (owner) await owner.close(); else await safety.close(); await client.close(); }
    }
    for (const app of ['Electron', 'Chromium']) await t.test(`row 33: launched ${app} reaches 509 nodes through createMacSafety and the real driver client`, async t => {
      const fixture = inventory({ app }); fixture.coldRetry = { grow: true };
      const baselineStart = performance.now();
      const baseline = await dispatched(fixture, undefined, undefined, { launchReread: false });
      const baselineMs = performance.now() - baselineStart;
      assert.equal(baseline.readId, 1); assert.equal(elementLines(baseline.text).size, 11);
      const start = performance.now();
      const writes = [];
      const cua = createCua({ platform: 'darwin', write: text => writes.push(text), emitImage: () => assert.fail('no capture'),
        request: async (method, params) => {
          assert.equal(method, 'getApp'); assert.equal(params.selector, app);
          return dispatched(fixture, undefined, async (result, client) => {
            assert.equal(result.readId, 2); assert.equal(result.window.windowId, '7');
            assert.equal(result.window.pid, 42); assert.equal(result.window.bundleId, 'test.parity');
            // The returned readId names the warm native map, not the cold map.
            const resolved = await client.request('resolveElement', { windowId: '7', processStart: '1.2', readId: 2, target: 508 });
            assert.equal(resolved.element.role, 'text entry area');
            return result;
          });
        } });
      await cua.getApp(app);
      assert.equal(elementLines(writes[0]).size, 509); assert.match(writes[0], /508 text entry area Editor/);
      const retryMs = performance.now() - start;
      t.diagnostic(JSON.stringify({ app, baselineMs, retryMs, addedMs: retryMs - baselineMs }));
    });
    await t.test('row 33: createOwnRuntime with the default client budget retains its renderer lease through the delayed production read', async () => {
      const fixture = inventory(); fixture.coldRetry = { grow: true };
      const result = await dispatched(fixture, undefined, async (result, client, safety, _diagnostics, requests) => {
        assert.equal(result.readId, 3, 'the default client reaches the delayed plain retry');
        assert.equal(elementLines(result.text).size, 509);
        const cold = requests.filter(row => row.method === 'getAXState');
        assert.equal(cold.length, 1);
        assert.equal(cold[0].options?.timeoutMs, 15000);
        assert.equal(cold[0].params.launchReread, true);
        await safety.request('getAXState', { windowId: '7', processStart: '1.2' });
        const ordinary = requests.filter(row => row.method === 'getAXState').at(-1);
        assert.equal(ordinary.options?.timeoutMs, undefined, 'explicit reads keep the 5000 ms client default');
        assert.equal(ordinary.params.launchReread, undefined);
        assert.equal((await client.request('resolveElement', { windowId: '7', processStart: '1.2', readId: 4, target: 508 })).element.number, 508);
        return result;
      }, { runtime: true });
      assert.equal(result.readId, 3, 'two existing renderer walks, then one delayed plain read');
      assert.equal(elementLines(result.text).size, 509);
    });
    for (const options of [{ stopped: false }, { launchReread: false }]) await t.test(`row 33: scope ${JSON.stringify(options)} returns the first read`, async () => {
      const fixture = inventory(); fixture.coldRetry = { grow: true };
      await dispatched(fixture, undefined, (result, _client, _safety, _diagnostics, requests) => {
        assert.equal(result.readId, 1);
        assert.ok(requests.filter(row => row.method === 'getAXState').every(row => row.options?.timeoutMs === undefined));
      }, options);
    });
    await t.test('row 33: an explicit read after acquisition does not repeat the launch wait', async () => {
      const fixture = inventory(); fixture.coldRetry = { grow: true };
      await dispatched(fixture, undefined, async (first, _client, safety) => {
        await assert.rejects(safety.request('getAXState', { windowId: '7', processStart: '1.2', launchReread: true }),
          { code: 'INVALID_PARAMS' });
        const later = await safety.request('getAXState', { windowId: '7', processStart: '1.2' });
        assert.equal(first.readId, 2); assert.equal(later.readId, 3);
      });
    });
    for (const count of [19, 20]) await t.test(`row 33: ${count} nodes obey the engine's below-20 retry threshold`, async () => {
      const fixture = inventory();
      fixture.trees[7].children = Array.from({ length: count - 1 }, (_, i) => ({ AXRole: 'AXGroup', AXTitle: `Cold ${i}`, frame: bounds }));
      fixture.coldRetry = { grow: true };
      const result = await dispatched(fixture);
      assert.equal(result.readId, count === 19 ? 2 : 1);
      assert.equal(elementLines(result.text).size, count === 19 ? 509 : 20);
    });
    await t.test('row 33: a small field tree follows the engine count threshold too', async () => {
      const fixture = inventory(); fixture.trees[7].children[0].AXRole = 'AXTextArea'; fixture.coldRetry = { grow: true };
      assert.equal((await dispatched(fixture)).readId, 2);
    });
    for (const change of ['pid', 'processStart', 'bundleId', 'windowId', 'root']) {
      await t.test(`row 33: ${change} changes during the wait refuse instead of rebinding`, async () => {
        const fixture = inventory(); fixture.coldRetry = { grow: true, change };
        await assert.rejects(dispatched(fixture), error => error.code === 'IDENTITY_CHANGED');
      });
    }
    for (const fault of ['PERSON_TOOK_OVER', 'AX_UNAVAILABLE']) await t.test(`row 33: ${fault} during the reread keeps the first read with a notice`, async () => {
      const fixture = inventory(); fixture.coldRetry = { grow: true, fault };
      await dispatched(fixture, undefined, async (result, client) => {
        const generation = client.helperGeneration;
        assert.equal(result.readId, 1); assert.equal(elementLines(result.text).size, 11);
        assert.deepEqual(result.notices, [MAC_LAUNCH_REREAD_NOTICE]);
        assert.equal((await client.request('resolveElement', { windowId: '7', processStart: '1.2', readId: 1, target: 1 })).element.number, 1);
        assert.equal(client.helperGeneration, generation);
        const writes = [];
        const cua = createCua({ platform: 'darwin', write: text => writes.push(text),
          request: async () => result, emitImage: () => assert.fail('no capture') });
        await cua.getApp('Electron');
        assert.ok(writes.includes(MAC_LAUNCH_REREAD_NOTICE));
        assert.ok(writes.includes(result.text));
      });
    });
    for (const fault of ['DRIVER_INTERNAL', 'AX_TIMEOUT'])
      await t.test(`row 33: unhealthy ${fault} from the reread reaches helper health`, async () => {
        const fixture = inventory(); fixture.coldRetry = { grow: true, fault, unhealthy: true };
        await assert.rejects(dispatched(fixture), { code: fault, unhealthy: true });
      });
    for (const fault of ['IDENTITY_CHANGED', 'IDENTITY_UNVERIFIED', 'WINDOW_NOT_FOUND', 'STALE_ELEMENT', 'USER_STOPPED', 'SCREEN_LOCKED'])
      await t.test(`row 33: ${fault} from the reread still refuses`, async () => {
        const fixture = inventory(); fixture.coldRetry = { grow: true, fault };
        await assert.rejects(dispatched(fixture), { code: fault });
      });
    for (const change of ['title', 'bounds']) await t.test(`row 33: ${change} drift returns the first read`, async () => {
      const fixture = inventory(); fixture.coldRetry = { grow: true, change };
      const start = performance.now();
      const result = await dispatched(fixture, undefined, async (result, client) => {
        const resolve = () => client.request('resolveElement', { windowId: '7', processStart: '1.2', readId: 1, target: 1 });
        if (change === 'bounds') {
          // A missing map would be STALE_READ. The retained map still refuses
          // resolution against the fixture's changed geometry.
          await assert.rejects(resolve(), { code: 'IDENTITY_CHANGED', message: 'IDENTITY_CHANGED step=bounds' });
        } else assert.equal((await resolve()).element.number, 1);
        return result;
      });
      assert.equal(result.readId, 1); assert.equal(result.window.title, 'Cold'); assert.deepEqual(result.window.bounds, bounds);
      assert.ok(performance.now() - start >= 2400, 'the fixture drift happened during the population wait');
    });
    for (const timeoutMs of [3500, 5000]) await t.test(`row 33: a ${timeoutMs} ms budget returns the first read and retains the helper`, async () => {
      await dispatched(inventory(), undefined, async (_first, client) => {
        const result = await client.request('getAXState', { windowId: '7', processStart: '1.2', launchReread: true }, { timeoutMs });
        const generation = client.helperGeneration;
        assert.equal(result.readId, 2);
        assert.equal((await client.request('resolveElement', { windowId: '7', processStart: '1.2', readId: 2, target: 1 })).element.number, 1);
        assert.equal(client.helperGeneration, generation);
      }, { launchReread: false });
    });
    await t.test('row 33: no growth returns the original read and native map', async () => {
      await dispatched(inventory(), undefined, async (result, client) => {
        assert.equal(result.readId, 1); assert.equal(elementLines(result.text).size, 11);
        assert.equal((await client.request('resolveElement', { windowId: '7', processStart: '1.2', readId: 1, target: 1 })).element.number, 1);
      });
    });
    await t.test('row 33: the 5.5 second reread cap propagates an unhealthy deadline', async () => {
      const fixture = inventory(); fixture.coldRetry = { slowRetry: true, grow: true };
      await assert.rejects(dispatched(fixture), { code: 'DEADLINE_EXCEEDED', unhealthy: true });
    });
    // D157 (strip1a) deleted the off-Space and Split View window refusals. Ordinary current-Space input still binds.
    for (const [windowId, pid, x] of [['7', 42, 140], ['8', 43, 340]]) {
      for (const [mode, method, args] of [['pointer', 'click', [1]], ['keyboard', 'typeText', ['Split']], ['pointer', 'drag', [1, 2]]]) {
        await t.test(`row 35: ordinary current-Space ${method} binds window ${windowId} with identical titles`, async () => {
          const fixture = inventory({ split: true });
          for (const window of fixture.windows) delete window.splitView;
          for (const tree of Object.values(fixture.trees)) tree.AXFullScreen = false;
          if (method === 'drag') fixture.trees[8].children.push({ AXRole: 'AXGroup', AXTitle: 'Destination', pid: 43,
            frame: { x: 320, y: 120, width: 40, height: 20 } });
          const reply = await run({ mode, method, args, windowId, fixture });
          assert.equal(reply.ok, true, JSON.stringify(reply)); assert.equal(reply.result.delivery, 'sent-unverified');
          assert.equal(reply.frontPID, 900);
          if (mode === 'keyboard') {
            assert.ok(reply.keyEvents.length > 0); assert.ok(reply.keyEvents.every(event => event.pid === pid));
            assert.equal(reply.keyEvents.filter(event => event.type === 'keyDown').map(event => event.unicode ?? '').join(''), 'Split');
            assert.deepEqual(reply.pointerEvents, []);
          } else {
            assert.equal(reply.pointerEvents.length, method === 'drag' ? 29 : 2);
            assert.ok(reply.pointerEvents.every(event => event.pid === pid && event.windowID === +windowId && event.x === x));
            assert.deepEqual(reply.keyEvents, []); assert.deepEqual(reply.focusEvents, []);
          }
        });
      }
    }
  });
