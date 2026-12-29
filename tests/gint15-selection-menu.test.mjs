import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { cachedSwiftc, stageSwiftFixture } from '../bench/swift-cache.mjs';
import { macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { decisions } from './fixtures/operation-runtime.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const plain = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');

test('select_window Source, inspect its menu, getApp, press through the real client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gint15-menu-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const original = macDriverReplaySource(), info = macDriverBuildInfo(original);
    const at = original.lastIndexOf('\ndriverMain()'); assert.ok(at > 0);
    const helper = await readFile(new URL('./fixtures/gmn1-menu.swift', import.meta.url), 'utf8');
    const source = join(root, 'fixture.swift'), binary = join(root, 'fixture');
    stageSwiftFixture(import.meta.url, source, original.slice(0, at).replace('let fixture: DriverObject?', 'var fixture: DriverObject?') + '\n' + helper);
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), source, '-o', binary],
      { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compiled.status, 0, compiled.stderr);

    // gkb1d-live/native-haiku-textedit-window-drag-G-r1, T87: exact Window
    // menu rows and Target tree. T17/T26 supply Source's selected title.
    // Project that recorded root onto Source, retaining the recorded menu.
    // Remove Target's document content from the projection. Adapter pid/start,
    // IDs 7/8 and the inert raise are controlled plumbing, not live evidence.
    const data = recordedFixture(await readFile(new URL('./fixtures/gmb1-textedit-window.txt', import.meta.url), 'utf8'));
    const sourceTitle = 'Source-38ccf151.txt', appId = 'com.apple.TextEdit';
    const target = structuredClone(data.trees['7']);
    const selected = data.trees['7'];
    selected.AXTitle = sourceTitle;
    selected.AXURL = selected.AXURL.replace('Target-38ccf151.txt', sourceTitle);
    function inert(node) {
      if (node.AXRole === 'AXMenuItem') node.actions = ['AXPress'];
      // A recorded menu row prints only "disabled" or "state unknown until opened"; one with neither was read enabled (ggconvC menu checkpoint: the gate reads this fixture's raw rows and needs the bit AppKit always reports).
      if (['AXMenuBarItem', 'AXMenuItem'].includes(node.AXRole) && node.AXEnabled === undefined) node.AXEnabled = true;
      if (node.AXRole === 'AXTextArea') delete node.AXValue;
      for (const child of node.children ?? []) inert(child);
    }
    inert(selected); inert(data.menu);
    data.apps[0].id = appId;
    const selectedWindow = { ...data.windows[0], bundleId: appId, title: sourceTitle };
    data.windows = [{ ...selectedWindow, windowId: '8', title: target.AXTitle }, selectedWindow];
    data.trees['8'] = target;
    const calls = [];
    const client = createMacDriverClient({ platform: 'darwin',
      requiredMethods: ['ping', 'resolveApp', 'verifyWindowIdentity', 'getAXState', 'inputGateState', 'personState', 'click'],
      prepare: async () => ({ status: 'ready', build: info.build, spawn: ({ nonce }) => {
        const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(data) + '\n'); return child;
      } }) });
    const driver = new Proxy({}, { get(_, key) {
      if (key !== 'request') return client[key];
      return async (method, params, options) => {
        const call = { method, params }; calls.push(call);
        if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
        if (method === 'localTool') {
          assert.equal(params.args[0], 'select-window.js');
          assert.equal(params.args[1].title, sourceTitle);
          return { ok: true, target: { app: 'TextEdit', appId, title: sourceTitle, url: selected.AXURL },
            identity: { pid: 42, windowNumber: 7, processStart: '1.2' } };
        }
        const result = await client.request(method, params, options);
        call.result = result; return result;
      };
    } });
    const runtime = createOwnRuntime({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, info.build),
      lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} },
      approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1],
      ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
      permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) } });
    const input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
    const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
      nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
      localTools: runtime.localServices.localTools, ask: async () => 'accept',
      inputLease: { acquire: () => 'fixture', renew() {}, release() {}, close() {} },
      permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
      changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
    t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); await client.close(); input.destroy(); output.destroy(); });
    let id = 0, buffer = ''; const pending = new Map();
    output.setEncoding('utf8').on('data', bytes => {
      buffer += bytes;
      for (let end; (end = buffer.indexOf('\n')) >= 0;) {
        const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
        pending.get(message.id)?.(message.result); pending.delete(message.id);
      }
    });
    const call = (name, args) => new Promise(resolve => {
      pending.set(++id, resolve);
      input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    });
    const js = async code => {
      const result = await call('js', { code });
      assert.equal(result.isError, false, plain(result)); return result;
    };
    const acquireSource = async () => {
      const result = await js('var app = await cua.getApp("TextEdit");');
      assert.deepEqual(decisions(result).map(row => [row.op, row.state?.window, row.state?.title]),
        [['getApp', '7', sourceTitle]]);
    };
    const fullRead = async () => plain(await js('await app.getAXState({ disableDiffing: true });'));
    const selection = await call('select_window', { app: 'TextEdit', title: sourceTitle });
    assert.notEqual(selection.isError, true, plain(selection));
    await acquireSource();
    const initial = await fullRead();
    const menuRow = /^\t(\d+) Window(?:,|$)/m.exec(initial);
    assert.ok(menuRow, initial);
    const menu = Number(menuRow[1]);
    await js(`await app.click(${menu});`);
    const inspected = await fullRead();
    assert.match(inspected, /menu item .*Source-38ccf151.txt/);
    const before = calls.length;
    await acquireSource();
    // Check getApp's native disclosure before any further read. The collapsed
    // menu's items are absent from choices, so show the number again to press it.
    const row = inspected.split('\n').find(line => /menu item .*Source-38ccf151.txt/.test(line));
    assert.ok(calls.slice(before).some(c => c.method === 'getAXState' && c.params.windowId === '7' && c.params.menuReadId > 0 &&
      /menu item .*Source-38ccf151.txt/.test(c.result.text)));
    const current = await fullRead();
    assert.ok(current.split('\n').includes(row), current);
    await js(`await app.click(${Number(row.trimStart().split(' ')[0])});`);
    assert.deepEqual((await client.request('fixtureStats', {})).presses, [sourceTitle]);
  });
