import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { formatMacDriverError, normalizeMacDriverError } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { clipboardClientReply } from './fixtures/mac-driver-clipboard-client.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// CG ids, titles and rectangles are from the 39 Preview samples in the brief.
// AX metadata is a reconstruction: the earlier report observed a decorated AX
// title and file URL, but this run did not record AXWindows or AXWindowNumber.
const bounds = { x: 16, y: 49, width: 720, height: 560 };
const title = 'Read-def88756.pdf', pid = 42, processStart = 'fixture-start';
const app = { id: 'com.apple.Preview', name: 'Preview', pid, processStart };
const row = (windowId, title, bounds, onScreen) => ({ windowId: String(windowId), title, bounds, onScreen,
  pid, processStart, app: app.name, bundleId: app.id, layer: 0, hidden: false });
const document = { AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow', AXTitle: title + ' – 1 page',
  AXDocument: 'file:///fixture/' + title, AXMain: true, AXMinimized: false, AXFullScreen: false, pid, frame: bounds,
  children: [{ AXRole: 'AXStaticText', AXValue: 'fixture document content' }] };
function inventory() {
  const helpers = [943115, 943114, 943113, 943112].map(id => row(id, '', { x: 0, y: 0, width: 1512, height: 33 }, false));
  return { apps: [app], windows: [...helpers, { ...row(943099, title, bounds, true), windowSubrole: 'AXStandardWindow' }],
    trees: Object.fromEntries([...helpers.map(w => [w.windowId, document]), ['943099', document]]), axWindows: [document] };
}

test('Preview document binding through the native helper and real driver client',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gprv2-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = macDriverSource(), swift = join(root, 'driver.swift'), binary = join(root, 'driver');
    await writeFile(swift, source);
    const compile = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
      '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
    assert.equal(compile.status, 0, compile.stderr);
    let serial = 0;
    async function client(t, data) {
      const fixture = join(root, `fixture-${++serial}.json`);
      await writeFile(fixture, JSON.stringify(data));
      const driver = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready',
        build: /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1], spawn({ nonce }) {
          return spawn(binary, ['--fixture', fixture], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        } }) });
      t.after(() => driver.close());
      return driver;
    }
    function safety(t, driver) {
      const result = createMacSafety({ driver, approve: () => true, policy: () => ({ allow: true }),
        targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
        permissions: { app() {}, page() {}, sitesLimited: () => false },
        lease: { acquire: () => 'fixture', renew() {}, release() {}, close() {} } });
      t.after(() => result.close()); return result;
    }
    await t.test('four ordered-out helpers cannot replace the document with a decorated AX title', async t => {
      const driver = await client(t, inventory());
      const resolved = await driver.request('resolveApp', { selector: 'Preview', launch: false });
      assert.equal(resolved.windows.length, 5);
      const verified = resolved.windows.filter(w => w.identityVerified);
      assert.deepEqual(verified.map(w => w.windowId), ['943099']);
      assert.equal(verified[0].identityCorroboration, 'pid-bounds-ax-document');
      const acquired = await safety(t, driver).request('getApp', { selector: 'Preview', launch: false });
      assert.equal(acquired.window.windowId, '943099');
      const read = await driver.request('getAXState', { windowId: '943099', processStart });
      assert.match(read.text, /fixture document content/);
    });
    // id2 (D157): inside Preview's own process the binder no longer refuses on title, URL, frame or duplicates. It
    // binds the document. Another process's AX window is still refused. A helper or a contradictory AX number leaves
    // no AX window that could be the bound one, which reads as the window gone.
    const outcomes = { 'wrong-title': 'bound', 'wrong-url': 'bound', 'remote-url': 'bound', 'wrong-frame': 'bound',
      'duplicate-ax': 'bound', 'duplicate-cg': 'bound', 'wrong-pid': 'IDENTITY_UNVERIFIED',
      'contradictory-number': 'WINDOW_NOT_FOUND', 'helper-only': 'WINDOW_NOT_FOUND', 'numbered-helper': 'WINDOW_NOT_FOUND' };
    for (const [scenario, want] of Object.entries(outcomes)) {
      await t.test(`${scenario}: ${want}`, async t => {
        const data = inventory();
        if (scenario === 'wrong-title') data.windows.at(-1).title = 'Different.pdf';
        if (scenario === 'wrong-url') data.axWindows[0] = { ...document, AXDocument: 'file:///fixture/Different.pdf' };
        if (scenario === 'remote-url') data.axWindows[0] = { ...document, AXDocument: 'https://example.test/' + title };
        if (scenario === 'wrong-frame') data.axWindows[0] = { ...document, frame: { ...bounds, x: 100 } };
        if (scenario === 'wrong-pid') data.axWindows[0] = { ...document, pid: 99 };
        if (scenario === 'contradictory-number') data.axWindows[0] = { ...document, AXWindowNumber: 999 };
        if (scenario === 'duplicate-ax') data.axWindows.push({ ...document });
        if (scenario === 'duplicate-cg') data.windows.push(row(943100, title, bounds, true));
        if (scenario === 'helper-only') data.windows.pop();
        if (scenario === 'numbered-helper') data.axWindows = [{ pid, AXRole: 'AXWindow', AXTitle: '', AXMain: false,
          AXWindowNumber: 943112, frame: data.windows[0].bounds }];
        const driver = await client(t, data);
        const id = ['helper-only', 'numbered-helper'].includes(scenario) ? '943112' : '943099';
        const read = driver.request('getAXState', { windowId: id, processStart });
        if (want === 'bound') {
          assert.match((await read).text, /fixture document content/);
          if (scenario === 'wrong-title') {
            const acquired = await safety(t, driver).request('getApp', { selector: 'Preview', launch: false });
            assert.equal(acquired.window.windowId, '943099');
          }
          return;
        }
        await assert.rejects(read, error => {
          assert.equal(error.code, want, error.message);
          assert.doesNotMatch(error.message, /fixture document content|file:\/\/\/fixture/);
          if (want === 'IDENTITY_UNVERIFIED') {
            assert.equal(error.windowBinding.windowId, Number(id));
            assert.equal(error.windowBinding.axMatch, 'none');
            assert.match(formatMacDriverError(error), new RegExp(`step=candidates; binding cg=${id} bounds=`));
          }
          return true;
        });
      });
    }
    await t.test('an unavailable AX tree is not labelled as a rejected comparison', async t => {
      // Fault injection into the recorded Preview inventory, before any AX comparison.
      const data = inventory(); data.trees = {};
      const driver = await client(t, data);
      await assert.rejects(driver.request('getAXState', { windowId: '943099', processStart }), error => {
        assert.equal(error.code, 'AX_UNAVAILABLE');
        assert.equal(error.windowBinding.axMatch, 'none');
        return true;
      });
    });
    await t.test('an exact AX title still corroborates without AXDocument', async t => {
      const data = inventory(); data.axWindows = [{ ...document, AXTitle: title, AXDocument: undefined }];
      const driver = await client(t, data);
      const result = await driver.request('verifyWindowIdentity', { windowId: '943099', processStart });
      assert.equal(result.window.identityCorroboration, 'pid-bounds-ax-title');
    });
  });

const diagnostic = { windowId: 943099, bounds: [16, 49, 720, 560], onScreen: true, axMatch: 'none', step: 'candidates' };
test('binding diagnostics use structured fields and survive repeated parent formatting', () => {
  const message = 'IDENTITY_UNVERIFIED step=candidates binding cg=943099 bounds=16,49,720,560 on-screen=true ax-match=none PRIVATE';
  assert.doesNotMatch(formatMacDriverError({ code: 'IDENTITY_UNVERIFIED', message }), /binding cg=|PRIVATE/);
  const error = { code: 'IDENTITY_UNVERIFIED', message, windowBinding: diagnostic };
  const formatted = formatMacDriverError(error);
  assert.match(formatted, /step=candidates; binding cg=943099 bounds=16,49,720,560 on-screen=true ax-match=none/);
  assert.doesNotMatch(formatted, /PRIVATE/);
  assert.equal(formatMacDriverError(normalizeMacDriverError(error)), formatted);
  error.message = formatted;
  assert.equal(formatMacDriverError(error), formatted);
});

test('the real client validates binding metadata before exposing an identity refusal', async () => {
  const wire = windowBinding => ({ ok: false, error: { code: 'IDENTITY_UNVERIFIED', message: 'PRIVATE provider text',
    next: DRIVER_CODES.IDENTITY_UNVERIFIED.next, unhealthy: false, delivery: 'not-sent', retry: 'safe', windowBinding } });
  const good = await clipboardClientReply(wire(diagnostic));
  assert.equal(good.error.code, 'IDENTITY_UNVERIFIED');
  assert.deepEqual(good.error.windowBinding, diagnostic);
  for (const windowBinding of [
    { ...diagnostic, windowId: '943099' }, { ...diagnostic, windowId: 0 }, { ...diagnostic, windowId: 4294967296 },
    { ...diagnostic, bounds: [16, 49, 720] }, { ...diagnostic, bounds: [16, 49, null, 560] },
    { ...diagnostic, bounds: [16, 49, -1, 560] }, { ...diagnostic, bounds: [1e10, 49, 720, 560] },
    { ...diagnostic, onScreen: 'true' }, { ...diagnostic, axMatch: 'PRIVATE' }, { ...diagnostic, step: 'PRIVATE' },
    { ...diagnostic, title: 'PRIVATE' },
  ]) {
    assert.doesNotMatch(formatMacDriverError({ code: 'IDENTITY_UNVERIFIED', windowBinding }), /binding cg=|PRIVATE/);
    const result = await clipboardClientReply(wire(windowBinding));
    assert.equal(result.error.code, 'DRIVER_PROTOCOL', JSON.stringify(windowBinding));
    assert.equal(result.error.unhealthy, true);
  }
});
