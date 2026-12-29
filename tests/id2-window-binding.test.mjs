import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// id2 (D157): no IDENTITY_UNVERIFIED for a window of the approved app's own process. Round 5's recorded bindings
// (int6pair r1, id1's offline replay): CG ids, bounds and titles are from the refusals and the reads around them. The
// AX side is a reconstruction (the runs kept no AXWindows sample). Before id2 the first two refused step=candidates,
// the close refused step=candidates and the helper step=ambiguous.
const processStart = 'fixture-start', pid = 42;
const textEdit = { id: 'com.apple.TextEdit', name: 'TextEdit' }, safari = { id: 'com.apple.Safari', name: 'Safari' };
const settled = { x: 152, y: 73, width: 656, height: 422 }, zoom = { x: 154, y: 74, width: 652, height: 420 };
const helper = { x: 0, y: 0, width: 1512, height: 33 };
const row = (app, windowId, title, bounds, onScreen = true) => ({ windowId, title, bounds, onScreen, pid, processStart,
  app: app.name, bundleId: app.id, layer: 0, hidden: false, windowSubrole: 'AXStandardWindow' });
const ax = (title, frame, content = 'fixture content', extra = {}) => ({ AXRole: 'AXWindow', AXSubrole: 'AXStandardWindow',
  AXTitle: title, AXMain: true, AXMinimized: false, AXFullScreen: false, pid, frame,
  children: [{ AXRole: 'AXStaticText', AXValue: content }], ...extra });
const edit = '6320e87e-edit.txt';
// Keep the same number, PID and role in every case. Only the AX candidate's
// own subrole can supply AX evidence, never a hint on the inventory row.
const blank = (name, bounds, window, attributes, binds) => ({
  name, app: textEdit, read: '793834',
  windows: [{ ...row(textEdit, '793834', '', bounds, false), ...window }],
  axWindows: [ax('', bounds, 'fixture content', { AXMain: false, AXWindowNumber: 793834, AXSubrole: undefined, ...attributes })],
  want: binds ? { content: 'fixture content', corroboration: 'window-number' } : { code: 'WINDOW_NOT_FOUND' },
});
const cases = [
  blank('D194: an offscreen numbered strip is still a helper', helper, {}, {}, false),
  blank('D194: a narrow offscreen strip is still a helper', { ...settled, width: 33 }, {}, {}, false),
  blank('D194: a floating layer alone cannot establish a blank document', settled, { layer: 3 }, {}, false),
  blank('D194: a blank document on another Space binds by normal layer and size', settled, {}, {}, true),
  blank('D194: a small standard window binds by its AX subrole', helper, {}, { AXSubrole: 'AXStandardWindow' }, true),
  blank('D157: a visible blank window needs no extra evidence', helper, { onScreen: true }, {}, true),
  blank('D157: the main window still binds', helper, {}, { AXMain: true }, true),
  blank('D157: a file document still binds', helper, {}, { AXDocument: 'file:///fixture/draft.txt' }, true),
  { name: 'textedit open zoom binds (154,74,652,420 against 152,73,656,422)', app: textEdit, read: '793838',
    windows: [row(textEdit, '793838', edit, zoom)], axWindows: [ax(edit, settled)], want: { content: 'fixture content', corroboration: 'pid-near' } },
  { name: 'safari binds with the new page in CG and the old title in AX', app: safari, read: '793923',
    windows: [row(safari, '793923', 'sleight benchmark — Shipping rates · Tidewell Demo Shop', { x: 0, y: 33, width: 1280, height: 900 })],
    axWindows: [ax('sleight benchmark — Tidewell Demo Shop', { x: 0, y: 33, width: 1280, height: 900 })],
    want: { content: 'fixture content', corroboration: 'pid-near' } },
  { name: 'settled control', app: textEdit, read: '793838', windows: [row(textEdit, '793838', edit, settled)],
    axWindows: [ax(edit, settled)], want: { content: 'fixture content', corroboration: 'pid-bounds-ax-title' } },
  { name: 'textedit close: the AX window has gone while CG still draws it', app: textEdit, read: '793838',
    windows: [row(textEdit, '793838', edit, zoom)], axWindows: [], want: { code: 'WINDOW_NOT_FOUND' } },
  { name: 'the closed window\'s off-screen helper reads as gone', app: textEdit, read: '793834',
    windows: [row(textEdit, '793834', '', helper, false), row(textEdit, '793835', '', helper, false)], axWindows: [],
    want: { code: 'WINDOW_NOT_FOUND' } },
  { name: 'a cascaded second document is not the closed one', app: textEdit, read: '793838',
    windows: [row(textEdit, '793838', edit, zoom), row(textEdit, '793840', 'other.txt', { ...settled, x: 174, y: 95 })],
    axWindows: [ax('other.txt', { ...settled, x: 174, y: 95 })], want: { code: 'WINDOW_NOT_FOUND' } },
  // Candidates rank by evidence (window number, then exact frame and title, then near), and within a rank the main window.
  { name: 'several candidates: the main window', app: textEdit, read: '793838', windows: [row(textEdit, '793838', edit, settled)],
    axWindows: [ax(edit, settled, 'back window', { AXMain: false }), ax(edit, settled, 'main window')],
    want: { content: 'main window', corroboration: 'pid-bounds-ax-title' } },
  { name: 'another process\'s window is still refused', app: textEdit, read: '793838', windows: [row(textEdit, '793838', edit, settled)],
    axWindows: [{ ...ax(edit, settled), pid: 99 }], want: { code: 'IDENTITY_UNVERIFIED' } },
];

test('id2 window binding replays through the native helper', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-id2-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = macDriverSource(), swift = join(root, 'driver.swift'), binary = join(root, 'driver');
  await writeFile(swift, source);
  const compile = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES',
    '-module-cache-path', join(root, 'modules'), swift, '-o', binary],
  { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compile.status, 0, compile.stderr);
  let serial = 0;
  for (const c of cases) {
    await t.test(c.name, async t => {
      const fixture = join(root, `fixture-${++serial}.json`);
      const app = { id: c.app.id, name: c.app.name, pid, processStart };
      await writeFile(fixture, JSON.stringify({ apps: [app], windows: c.windows,
        trees: Object.fromEntries(c.windows.map(w => [w.windowId, c.axWindows[0] ?? ax(w.title, w.bounds)])), axWindows: c.axWindows }));
      const driver = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready',
        build: /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1], spawn({ nonce }) {
          return spawn(binary, ['--fixture', fixture], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        } }) });
      t.after(() => driver.close());
      const read = driver.request('getAXState', { windowId: c.read, processStart });
      if (c.want.content) {
        const result = await read;
        assert.match(result.text, new RegExp(c.want.content));
        assert.equal(result.window.windowId, c.read);
        assert.equal(result.window.identityCorroboration, c.want.corroboration);
        return;
      }
      await assert.rejects(read, error => {
        assert.equal(error.code, c.want.code, error.message);
        assert.doesNotMatch(error.message, /fixture content/);
        return true;
      });
    });
  }
});
