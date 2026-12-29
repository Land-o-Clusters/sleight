import { objectKeys, keyedRead } from './fixtures/row-addresses.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Broken variant: lose the trusted acquisition view when open_file changes the reply id.
const variant = process.env.GLF7_VARIANT;
let hook;
if (variant) hook = registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  const edits = {
    'acquisition-view': ['relay.mjs', 'nativeSession?.transferDisplay?.(id, msg.id);', ''],
    'unconfirmed-transfer': ['relay.mjs', 'if (confirmed) nativeSession?.transferDisplay?.(id, msg.id);', 'nativeSession?.transferDisplay?.(id, msg.id);'],
    'lazy-reopen': ['relay.mjs', 'if (opened) { retainEngineDocs(state.content); acquire(); return; }', 'if (opened) { /* broken: keep the first acquisition */ }'],
    // Broken: substitute the retained identity for the helper's fresh identity.
    // The witness loses IDENTITY_CHANGED, even if the renderer lease still refuses.
    // The dispatch-time check (its request gained a navigation probe on 2026-12-06; the old text only matched the
    // held-title shortcut, which gshown1 removed).
    'identity-after-transfer': ['mac-safety.mjs', '}, recoveryBudget); active();',
      '}, recoveryBudget).then(reply => ({ ...reply, window: { ...window, identityVerified: true } })); active();'],
    'lease-after-transfer': ['mac-safety.mjs', "try { return lease[method](...args); }", "try { return method === 'renew' ? undefined : lease[method](...args); }"],
  };
  const [file, anchor, replacement] = edits[variant] ?? [];
  if (!file || url !== new URL('../plugins/sleight/lib/' + file, import.meta.url).href) return loaded;
  assert.ok(String(loaded.source).includes(anchor), 'variant anchor');
  return { ...loaded, source: String(loaded.source).replace(anchor, replacement) };
} });
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
hook?.deregister();
const plain = result => result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');

// Small recorded TextEdit slice, off textedit-save T8 and T15. No host calls.
// D157 deleted the input refusals after a failed, held or altered display delivery, a changed identity after the
// transfer and a lease renewal at input, so those cases (and their variants) are gone.
for (const realClient of [false, true]) for (const delivery of ['success', 'unconfirmed-transfer', 'lazy-reopen'])
  test(`GLF7 open_file catches broken ${delivery === 'success' ? 'acquisition-view' : delivery}, realClient=${realClient}`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-glf7-')));
    const path = join(root, '4822e8a6.txt'); writeFileSync(path, '');
    const window = { windowId: '811008', pid: 18150, processStart: '1794331684.1', app: 'TextEdit', bundleId: 'com.apple.TextEdit',
      title: '4822e8a6.txt', identityVerified: true, identityCorroboration: 'window-number', onScreen: true, minimized: false,
      bounds: { x: 48, y: 224, width: 915, height: 436 } };
    const treeFor = file => `Window: "4822e8a6.txt", App: TextEdit.\n0 standard window 4822e8a6.txt, URL: file://${file}\n` +
      '\t1 scroll area ID: _NS:8\n\t\t2 text entry area (focused, settable) Value: , ID: First Text View';
    let readId = 0, reopened = 0, delivered = false, renewals = 0, identityChecks = 0;
    const calls = [];
    const request = async (method, params) => {
      calls.push([method, structuredClone(params)]);
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid, processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') {
        if (delivered) identityChecks++;
        return { window: delivered && delivery === 'identity-after-transfer' ? { ...window, processStart: 'replacement' } : window };
      }
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'getAXState') return { window,
        text: treeFor(delivery === 'unconfirmed-transfer' || delivery === 'lazy-reopen' && !reopened ? join(root, 'other.txt') : path),
        readId: ++readId, truncated: false };
      assert.equal(method, 'setValue');
      return { window, delivery: 'sent-verified', valueVerified: true };
    };
    const build = 'b'.repeat(64);
    const driver = realClient ? createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build,
      spawn() {
        const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.stdin = new Writable({ write(bytes, _encoding, done) {
          const r = JSON.parse(bytes); done();
          Promise.resolve(r.method === 'ping' ? { protocol: r.protocol, apiVersion: 2, build,
            methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'personState', 'inputGateState', 'rendererRestore'] } : request(r.method, r.params)).then(result => {
            if (result.text) result.rowKeys = [objectKeys(result.text)];
            child.stdout.write(JSON.stringify({ protocol: r.protocol, platform: 'darwin', nonce: r.nonce, id: r.id, ok: true, result }) + '\n');
          });
        } });
        child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
        return child;
      },
    }) }) : { request: async (...args) => keyedRead(await request(...args)), ping: async () => ({ build }), restart() {}, close() {} };
    const runtime = createOwnRuntime({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, build),
      lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {
        if (delivered) renewals++;
        if (delivered && delivery === 'lease-after-transfer') throw Error('fixture lease revoked');
      }, renewGrant() {}, release() {}, close() {} },
      approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }],
      ownHostPid: () => false, permissions: { app() {}, page() {}, sitesLimited: () => false }, replOptions: { environment: () => ({}) } });
    const input = new PassThrough(), output = new PassThrough();
    let next = 0, buffer = '', hold;
    const pending = new Map(), write = output.write.bind(output);
    output.write = (bytes, callback) => write(bytes, error => {
      if (JSON.parse(bytes).id === 1 && delivery === 'held') hold = () => callback(error);
      else callback(JSON.parse(bytes).id === 1 && delivery === 'failed' ? Error('fixture write failed') : error);
    });
    const bridge = runtime.createTransport(output, { transform(message) {
      if (delivery === 'altered' && message.id === 1) message.result.content = message.result.content.filter(c =>
        c.type !== 'text' || !c.text.includes('2 text entry area'));
      return message;
    } });
    const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
      nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
      inputLease: { acquire: () => 'fixture', renew() {}, release() {}, close() {} },
      localTools: { tools: [{ name: 'open_file', inputSchema: { type: 'object' } }],
        reopen: async () => { reopened++; },
        call: async () => ({ content: [{ type: 'text', text: 'Opened fixture in TextEdit in the background.' }],
          _meta: { 'sleight/openedApp': window.bundleId, 'sleight/openedFile': { path, real: path, size: 0,
            lazy: delivery === 'lazy-reopen' } } }) },
      permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
      changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, openAutoShot: false, idleTurnEndMs: 0 });
    t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
    output.setEncoding('utf8').on('data', bytes => {
      buffer += bytes;
      for (let at; (at = buffer.indexOf('\n')) >= 0;) {
        const m = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1);
        pending.get(m.id)?.(m.result); pending.delete(m.id);
      }
    });
    const call = (name, args) => new Promise(resolve => {
      const id = ++next; pending.set(id, resolve);
      input.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    });
    const opened = await call('open_file', { app: 'TextEdit', path });
    assert.equal(opened.isError, false, plain(opened));
    if (delivery === 'altered') assert.doesNotMatch(plain(opened), /2 text entry area/);
    else assert.match(plain(opened), /2 text entry area/);
    if (delivery === 'lazy-reopen') {
      assert.equal(reopened, 1, 'broken lazy-reopen retains the first, wrong-file acquisition');
      assert.match(plain(opened), new RegExp(path));
      assert.doesNotMatch(plain(opened), /other\.txt/);
    }
    if (delivery === 'unconfirmed-transfer') assert.match(plain(opened), /Find its window before acting/);
    delivered = true;
    const code = 'let app = __sleightOpenedApp0; await app.setValue(2, "fixture 4822e8a6");';
    if (delivery === 'success' || delivery === 'lazy-reopen') {
      const result = await call('js', { code });
      assert.equal(result.isError, false, plain(result));
      assert.equal(calls.filter(([m]) => m === 'setValue').length, 1);
    } else {
      const refused = await call('js', { code });
      assert.equal(refused.isError, true, plain(refused));
      assert.match(plain(refused), delivery === 'identity-after-transfer' ? /IDENTITY_CHANGED/
        : delivery === 'lease-after-transfer' ? /LEASE_REFUSED/
        : delivery === 'unconfirmed-transfer' ? /window unconfirmed/ : /STALE_READ/);
      if (delivery === 'identity-after-transfer') assert.ok(identityChecks > 0, 'identity is checked after transfer');
      if (delivery === 'lease-after-transfer') assert.ok(renewals > 0, 'lease is checked after transfer');
      assert.equal(calls.filter(([m]) => m === 'setValue').length, 0);
      hold?.();
    }
  });
