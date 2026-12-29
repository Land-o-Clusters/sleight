// GSG1-6 (lane gwa1): the native closure proof waits out the close animation of the bound window and reports
// closedWindow when that window is gone and nothing of the app is shown.
//
// Recording: canary bank gint27-run1, native-haiku-textedit-edit-G-r1,
// transcript call 7 (pressKey super+w) and call 9. The two post-close reads saw window 39530 still on screen with
// shrinking bounds (156,75,648,418 then 156,76,648,416) and no AX match. Six seconds later TextEdit's only window
// was 39540, bounds 0,0,1512,33, ordered out. The same pair (a closing window on screen, then a 1512x33 ordered-out
// row) shows in all 8 textedit-edit Glide traces of that folder. CG rows give no layer in the error text; the driver's
// inventory listed 39540, so its layer is one of 0, 3, 8 or 19, and 0 is used here.
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const pid = 70475, processStart = '1795383148.711286', bundleId = 'com.apple.TextEdit';
const expected = { windowId: '39530', processStart, pid, bundleId };
const row = (number, bounds, onScreen = false) => ({ kCGWindowOwnerPID: pid, kCGWindowLayer: 0, kCGWindowNumber: number,
  ...onScreen ? { kCGWindowIsOnscreen: true } : {}, kCGWindowBounds: bounds });
const closing = (y, height) => row(39530, { X: 156, Y: y, Width: 648, Height: height }, true);
const menuStrip = row(39540, { X: 0, Y: 0, Width: 1512, Height: 33 });
const orderedOutBound = row(39530, { X: 156, Y: 75, Width: 648, Height: 418 });

test('gwa1 closure proof waits for the closing window and proves the bound window closed', { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gwa1-close-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  let source = macDriverSource();
  if (process.env.GWA1_CLOSURE_MUTANT) {
    const variants = {
      // No second sample while the bound window is still shown.
      wait: ['while stillOnScreen(rows), ProcessInfo', 'while false, ProcessInfo'],
      // Accept an onscreen row.
      shown: ['return driverBoolean(visibility) == false', 'return true'],
      // Accept a bound row that is still listed.
      bound: ['!all.contains { driverInteger($0[kCGWindowNumber as String]) == window } &&', ''],
    };
    const pair = variants[process.env.GWA1_CLOSURE_MUTANT]; assert.ok(pair);
    assert.ok(source.includes(pair[0]), 'native variant anchor'); source = source.replace(pair[0], pair[1]);
  }
  const info = macDriverBuildInfo(source), path = join(root, 'driver.swift'), binary = join(root, 'driver');
  await writeFile(path, source);
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), path, '-o', binary],
    { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
  assert.equal(compile.status, 0, compile.stderr);
  // [name, fixture patch, closedLastWindow, closedWindow], or a refusal code in place of the flags.
  for (const [name, patch, last, closed] of [
    ['recorded textedit close: animation, then the ordered-out strip', { closureCGSamples: [[closing(75, 418), menuStrip], [closing(76, 416), menuStrip], [menuStrip]] }, false, true],
    ['animation, then no row', { closureCGSamples: [[closing(75, 418)], []] }, true, true],
    ['no row at once', { closureCGSamples: [[]] }, true, true],
    ['bound window ordered out (another Space)', { closureCGSamples: [[orderedOutBound]] }, false, false],
    ['bound number remains outside the owned layer range', { closureCGWindows: [{ ...orderedOutBound, kCGWindowLayer: 24 }] }, false, false],
    ['another window of the app on screen', { closureCGSamples: [[row(39541, { X: 10, Y: 10, Width: 400, Height: 300 }, true)]] }, false, false],
    ['an owned row whose window number is missing', { closureCGWindows: [{ ...menuStrip, kCGWindowNumber: undefined }] }, false, false],
    ['leased process PID changed', { closureCGWindows: [menuStrip], closureProcessSamples: [{ ...expected, pid: pid + 1, running: true }] }, 'IDENTITY_UNVERIFIED'],
    ['leased process start changed', { closureCGWindows: [menuStrip], closureProcessSamples: [{ ...expected, processStart: '1795383149.711286', running: true }] }, 'IDENTITY_UNVERIFIED'],
    ['CG sample exceeds the census limit', { closureCGWindows: Array.from({ length: 10001 }, (_, i) => ({ ...menuStrip, kCGWindowNumber: 40000 + i })) }, 'AX_UNAVAILABLE'],
    ['AX still lists a window', { axWindows: [{ AXRole: 'AXWindow', AXWindowNumber: 39541 }], closureCGSamples: [[menuStrip]] }, false, false],
    ['an unlisted AX sheet', { closureAXChildren: [{ AXRole: 'AXSheet' }], closureCGSamples: [[menuStrip]] }, false, false],
    ['bound window shown past the deadline', { closureCGSamples: [[closing(75, 418)]] }, null, null],
  ]) await t.test(name, async () => {
    const fixture = join(root, name.replace(/[^A-Za-z0-9.-]/g, '-') + '.json');
    await writeFile(fixture, JSON.stringify({ apps: [{ id: bundleId, name: 'TextEdit', pid, processStart }], windows: [],
      // A one-sample proof (the base) sees the first sample, as it did live.
      axWindows: [], closureAXChildren: [], closureCGWindows: patch.closureCGSamples?.[0] ?? [], ...patch }));
    const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['verifyWindowIdentity'], prepare: async () => ({ status: 'ready', build: info.build,
      spawn: ({ nonce }) => spawn(binary, ['--fixture', fixture], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] }) }) });
    try {
      const request = client.request('verifyWindowIdentity', { windowId: '39530', processStart, args: [expected] });
      if (typeof last === 'string') {
        await assert.rejects(request, { code: last });
      } else if (last === null) {
        const result = await request.catch(error => error);
        assert.ok(result instanceof Error ? ['AX_UNAVAILABLE', 'IDENTITY_UNVERIFIED'].includes(result.code) : result.closedWindow === false && result.closedLastWindow === false,
          JSON.stringify(result));
      } else {
        const result = await request;
        assert.equal(result.closedLastWindow, last, JSON.stringify(result));
        assert.equal(result.closedWindow, closed, JSON.stringify(result));
        assert.notEqual(result.appQuit, true);
        for (const key of Object.keys(expected)) assert.equal(result[key], expected[key]);
        assert.equal(result.match, 'native-ax+leased-pid');
      }
    } finally { await client.close(); }
  });
});
