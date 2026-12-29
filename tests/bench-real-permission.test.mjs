import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

test('permission observation targets only the authorization process, never browser windows', async t => {
  const module = await import('../bench/real-permission.mjs').catch(() => ({}));
  assert.equal(typeof module.observePermission, 'function');
  const dir = mkdtempSync(join(tmpdir(), 'real-observer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const inspector = join(dir, 'inspector');
  writeFileSync(inspector, 'fixture');
  const run = async (command, args) => {
    if (command === '/usr/bin/pgrep') { assert.deepEqual(args, ['-x', 'UserNotificationCenter']); return { stdout: '321\n' }; }
    if (command === '/usr/bin/osascript') {
      assert.deepEqual(args.slice(0, 2), ['-l', 'JavaScript']);
      assert.equal(args.at(-1), '321');
      return { stdout: '{"titles":["ChatGPT wants access to control Safari","fixture quit unexpectedly"]}' };
    }
    assert.equal(command, inspector);
    if (args[0] === 'app-info') { assert.deepEqual(args, ['app-info', '321']); return { stdout: '[{"isActive":true,"bundleIdentifier":"com.apple.UserNotificationCenter"}]' }; }
    assert.deepEqual(args, ['windows-for-pid', '321', '--scope', 'on-screen']);
    return { stdout: '[{"ownerPID":321,"ownerName":"UserNotificationCenter","layer":8}]' };
  };
  assert.deepEqual(await module.observePermission({ inspector, run }), {
    process: 'UserNotificationCenter', title: 'ChatGPT wants access to control Safari',
  });
  await assert.rejects(module.observePermission({ inspector: join(dir, 'missing'), run }), /observer unavailable/);
  await assert.rejects(module.observePermission({ inspector, run: async () => { throw new Error('inspection denied'); } }), /inspection denied/);
  const withTitles = titles => async (command, args) => command === '/usr/bin/osascript'
    ? { stdout: JSON.stringify({ titles }) } : run(command, args);
  assert.equal(await module.observePermission({ inspector, run: withTitles(['fixture quit unexpectedly']) }), false);
  await assert.rejects(module.observePermission({ inspector, run: withTitles([]) }), /visible authorization window/);
  assert.deepEqual(await module.observePermission({ inspector, run: withTitles(['(untitled)']) }), {
    process: 'UserNotificationCenter', title: '(untitled)',
  });
});

test('the AX title reader distinguishes a missing value from a window literally titled (untitled)', () => {
  const windows = [{}, { title: '(untitled)' }];
  const $ = value => value;
  Object.assign($, {
    NSRunningApplication: { runningApplicationWithProcessIdentifier: () => ({
      bundleIdentifier: 'com.apple.UserNotificationCenter', isNil: () => false,
    }) },
    AXIsProcessTrusted: () => true,
    AXUIElementCreateApplication() {},
    AXUIElementSetMessagingTimeout() {},
    AXUIElementCopyAttributeValue: (element, attribute, value) => {
      if (attribute === 'AXWindows') value[0] = { count: windows.length, objectAtIndex: index => windows[index] };
      else if (element.title === undefined) return -25212;
      else value[0] = element.title;
      return 0;
    },
  });
  const context = { $, Ref: () => [], ObjC: { import() {}, unwrap: value => value, castRefToObject: value => value } };
  runInNewContext(readFileSync(new URL('../bench/real-permission.js', import.meta.url), 'utf8'), context);
  assert.deepEqual(JSON.parse(context.run(['321'])), { titles: ['', '(untitled)'] });
});

// Bounded /bin/ps -o lstart= -p output from the running UserNotificationCenter.
const kernelStart = 'Fri Dec  4 13:01:28 2026    \n';

for (const mode of ['engine', 'glide', 'baseline', 'hidden', 'foreign', 'reused', 'missing-start', 'hold', 'away-revoked',
  'still-visible', 'titled', 'literal-title', 'mixed-titles', 'changed-title', 'changed-window']) {
  test(`engine-slot notification handling with ${mode}`, async t => {
    const { observePermission } = await import('../bench/real-permission.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'engine-observer-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const inspector = join(dir, 'inspector');
    writeFileSync(inspector, 'fixture');
    // The negative controls give the old LaunchServices check a usable value so
    // an unrelated refusal cannot hide a regression in the new checks.
    const legacyMatch = ['reused', 'missing-start', 'titled', 'literal-title', 'mixed-titles', 'changed-title', 'changed-window'].includes(mode);
    const app = { pid: 321, bundleIdentifier: 'com.apple.UserNotificationCenter',
      executablePath: '/System/Library/CoreServices/UserNotificationCenter.app/Contents/MacOS/UserNotificationCenter',
      launchDate: legacyMatch ? '2026-12-03T00:00:00Z' : '', isTerminated: false };
    const signals = [], receipts = [], operations = [];
    let appReads = 0, startReads = 0, titleReads = 0, windowReads = 0;
    const titled = 'ChatGPT wants access to control Safari';
    const originalTitles = mode === 'titled' ? [titled] : mode === 'literal-title' ? ['(untitled)'] :
      mode === 'mixed-titles' ? ['', titled] : [''];
    const away = join(dir, 'owner-away');
    const result = await observePermission({ inspector, engineSlot: { side: mode === 'glide' ? 'G' : mode === 'baseline' ? 'A' : 'E',
      runtimeEnv: mode === 'glide' ? 'own' : 'engine', away,
      exists: path => path === away ? mode !== 'away-revoked' || appReads < 2 : mode === 'hold',
      signalPid: (...args) => { operations.push('signal'); signals.push(args); },
      wait: async () => {}, record: event => receipts.push(event) },
      run: async (command, args) => {
        if (command === '/usr/bin/pgrep') return { stdout: '321' };
        if (command === '/bin/ps') {
          assert.deepEqual(args, ['-o', 'lstart=', '-p', '321']);
          operations.push('start');
          startReads++;
          const stdout = mode === 'missing-start' ? '    \n' :
            mode === 'reused' && startReads > 1 ? kernelStart.replace('13:01:28', '13:01:29') : kernelStart;
          return { stdout };
        }
        if (command === '/usr/bin/osascript') {
          operations.push('titles');
          titleReads++;
          return { stdout: JSON.stringify({ titles: mode === 'changed-title' && titleReads > 1 ? [titled] : originalTitles }) };
        }
        assert.equal(command, inspector);
        if (args[0] === 'app-info') {
          operations.push('app');
          appReads++;
          return { stdout: JSON.stringify([{ ...app, executablePath: mode === 'foreign' ? '/tmp/copy' : app.executablePath }]) };
        }
        assert.deepEqual(args, ['windows-for-pid', '321', '--scope', 'on-screen']);
        operations.push('windows');
        windowReads++;
        return { stdout: JSON.stringify(mode === 'hidden' || signals.length && mode !== 'still-visible' ? [] :
          [{ ownerPID: 321, ownerName: 'UserNotificationCenter', onScreen: true,
            windowNumber: mode === 'changed-window' && windowReads > 1 ? 43 : 42 }]) };
      },
    });
    const attempted = ['engine', 'still-visible'].includes(mode);
    assert.deepEqual(signals, attempted ? [[321, 'SIGTERM']] : []);
    assert.deepEqual(receipts, attempted ? [{ event: 'engine-notification-sigterm', pid: 321 }] : []);
    assert.deepEqual(result, ['engine', 'hidden'].includes(mode) ? false : {
      process: 'UserNotificationCenter', title: originalTitles[0] || '(untitled)',
    });
    if (attempted) {
      assert.equal(startReads, 2);
      assert.deepEqual(operations.slice(operations.indexOf('signal') - 2, operations.indexOf('signal') + 1),
        ['titles', 'start', 'signal']);
    }
  });
}
