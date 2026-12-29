import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { trackApp } from '../bench/h2h/ownership.mjs';
import { webBrowsers } from '../bench/tasks-web.mjs';
import { REAL_APPS } from '../bench/tasks.mjs';

// Run the actual helper selector and launch choreography, replacing only the
// compiler and process boundaries. No helper, app or engine starts.
for (const [app, bundle, opens, initialStage] of [
  ['Safari', 'com.apple.Safari', [['-g', '-a', 'Safari', '--args', '-ApplePersistenceIgnoreState', 'YES']], 'launch'],
  ['Helium', 'net.imput.helium', [['-n', '-g', '-a', 'Helium', '--args', '--new-window', 'http://127.0.0.1:1234/abc123/']], 'armed'],
]) test(`${app} web-page fixtures use the same helper and launch path as its older web tasks`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'web-fixture-routing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = readFileSync(new URL('../bench/real-fixture.mjs', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '')
    .replaceAll('import.meta.url', '"file:///fixture/bench/real-fixture.mjs"');
  const { openFixture } = runInNewContext(`${source}\n({ openFixture })`, {
    trackApp,
    execFile() {}, promisify: () => () => assert.fail('no real process'),
    runOwned: () => assert.fail('no real helper'), heliumHelper: async () => '/fixture/retained-browser-helper',
    renameSync, writeFileSync, join, fileURLToPath, URL, AbortController, AbortSignal, setTimeout, clearTimeout,
  });
  const target = 'http://127.0.0.1:1234/abc123/';
  for (const fixtureKind of [undefined, 'web-page']) {
    const actions = [];
    let finish, control;
    const lease = await openFixture({ dir, lockPath: join(dir, 'live.lock'), ownerAway: true }, { app, bundle, target, token: 'abc123', mode: 'window', ...(fixtureKind && { fixtureKind }) }, {
      run: async (command, args, options) => {
        assert.equal(command, '/fixture/retained-browser-helper', 'use the helper that passed the older web tasks');
        const request = JSON.parse(args.at(-1));
        assert.equal(request.target, target);
        assert.equal(request.app, app);
        assert.equal(request.bundle, bundle);
        assert.equal(request.mode, 'window');
        assert.equal(request.fixtureKind, fixtureKind);
        assert.equal(request.control, join(dir, 'window-0-control.json'));
        control = request.control;
        assert.equal(JSON.parse(readFileSync(control, 'utf8')).command, 'waiting');
        assert.equal(existsSync(control + '.next'), false);
        options.onStdout(JSON.stringify({ stage: initialStage, running: true, pid: 123 }) + '\n');
        setTimeout(() => options.onStdout('{"stage":"armed"}\n{"stage":"ready"}\n'), 0);
        return new Promise(resolve => { finish = resolve; });
      },
      open: async (command, args) => {
        assert.equal(command, '/usr/bin/open');
        assert.equal(JSON.parse(readFileSync(control, 'utf8')).command, 'launching');
        actions.push([...args]);
      },
    });
    assert.deepEqual(actions, opens);
    assert.equal(JSON.parse(readFileSync(control, 'utf8')).command, 'opened');
    const closed = lease.close();
    assert.equal(JSON.parse(readFileSync(control, 'utf8')).command, 'close');
    finish({ exit: { code: 0 }, stdout: '{"stage":"closed"}\n', groupClean: true });
    await closed;
    assert.equal(lease.diagnostics.windowCleanupConfirmed, true);
    assert.equal(await lease.dispose(), true);
    assert.equal(existsSync(control + '.next'), false);
  }
});

test('all browser-table identities are approved in the real suite', () => {
  for (const { app, bundle } of webBrowsers) {
    assert.ok(REAL_APPS.includes(app), app);
    assert.ok(REAL_APPS.includes(bundle), bundle);
  }
});

// Safari's web pages need the profile-proven helper (CF4), so the JXA path refuses Safari before anything else.
test('generic web fixtures reach the same accessibility gate for all five browsers, and JXA refuses Safari', () => {
  const sandbox = { ObjC: { import() {}, unwrap: value => value }, $: { AXIsProcessTrusted: () => false } };
  runInNewContext(readFileSync(new URL('../bench/real-fixture.js', import.meta.url), 'utf8'), sandbox);
  for (const { app, bundle } of webBrowsers) assert.throws(() => sandbox.run([JSON.stringify({
    app, bundle, fixtureKind: 'web-page', mode: 'window', control: '/fixture/control', target: 'http://127.0.0.1:1234/abc123/',
  })]), bundle === 'com.apple.Safari' ? /Safari setup requires the profile-proven created-window helper/ : /Accessibility is unavailable/);
});

test('every web task requests the generic web fixture kind without browser-specific setup', async () => {
  const requests = [];
  const source = readFileSync(new URL('../bench/tasks-web.mjs', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
  const tasks = runInNewContext(`${source}\nwebTasks`, {
    webBrowsers,
    serveWebPage: ctx => { ctx.url = 'http://127.0.0.1:1234/abc123/'; },
    checkWeb() {}, closeFixtures() {}, acquireFixture: (_ctx, _key, operation) => operation(),
    openFixture: (_ctx, request) => { assert.equal(request.fixtureKind, 'web-page'); requests.push(request); },
  });
  for (const task of tasks) await task.setup({ nonce: 'abc123' });
  assert.equal(requests.length, 134);
  assert.equal(new Set(requests.map(request => request.bundle)).size, 5);
});
