import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// Explicit file in the Mac batch only. Never start a fixture on a developer desktop.
// The private runner checks the VM account before creating this temporary worktree.
function cloudLane() {
  if (process.platform !== 'darwin' || !process.env.NODE_TEST_CONTEXT || basename(process.cwd()) !== 'lane') return false;
  try {
    const checkout = /^gitdir: (.+)\/\.git\/worktrees\/lane$/.exec(readFileSync('.git', 'utf8').trim())?.[1];
    return checkout && dirname(checkout) === join(homedir(), 'agent', 'repos') &&
      process.cwd().startsWith(realpathSync(tmpdir()) + '/') &&
      /^ref: refs\/heads\/cloud\/ctest-[a-f0-9]{24}$/.test(readFileSync(join(checkout, '.git', 'HEAD'), 'utf8').trim()) &&
      existsSync(join(checkout, '.ctest1', 'argv.zsh')) && existsSync(join(checkout, '.ctest1', 'run.zsh'));
  } catch { return false; }
}
const cloud = cloudLane();
test('Glide reads a status menu and chooses both Tally items on the cloud Mac', { skip: !cloud }, async t => {
  const { acquireLiveLock } = await import('../../bench/live-lock.mjs');
  const { prepareGlide } = await import('../../bench/glide-preflight.mjs');
  const { prepareHandHost } = await import('../../plugins/sleight/lib/direct-browser/host.mjs');
  const { benchmarkApprovalStorage } = await import('../../bench/arm-approvals.mjs');
  const { cachedSwiftc } = await import('../../bench/swift-cache.mjs');
  const { observedHost, PROBE_MOD_META, PROBE_CLIENT } = await import('../../bench/release-ab/v200/driver-probe-live.mjs');
  const { prepareOwnRuntimeHost, runOwnRuntime } = await import('../../plugins/sleight/lib/runtime-select.mjs');
  const { parityRuntime, plain } = await import('./gpm7-runtime.mjs');
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sleight-menu-')));
  const app = 'Tools' + randomBytes(4).toString('hex'), id = 'test.sleight.' + app;
  const bundle = join(dir, app + '.app'), bin = join(bundle, 'Contents/MacOS');
  const file = name => join(dir, name), has = name => existsSync(file(name));
  const wait = async name => {
    for (let i = 0; i < 100 && !has(name); i++) await sleep(50);
    assert.ok(has(name), 'missing fixture marker ' + name);
  };
  let release, relay, started = false, pid;
  try {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bundle, 'Contents/Info.plist'), '<plist version="1.0"><dict>' +
      '<key>CFBundleIdentifier</key><string>' + id + '</string><key>CFBundleName</key><string>' + app +
      '</string><key>CFBundleExecutable</key><string>' + app + '</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
    const compiled = cachedSwiftc('/usr/bin/xcrun', ['swiftc', join(import.meta.dirname, 'menubar-cloud.swift'), '-o', join(bin, app)],
      { encoding: 'utf8', timeout: 60000 });
    assert.equal(compiled.status, 0, compiled.stderr);
    writeFileSync(file('approvals.json'), JSON.stringify({ version: 1, apps: [app, id].map(app => ({ app, riskLevel: 'low' })) }), { mode: 0o600 });
    for (const prepare of [prepareHandHost, prepareGlide]) {
      const check = await prepare();
      assert.equal(check.status, 'ready', check.code);
    }
    release = await acquireLiveLock();
    const host = await prepareOwnRuntimeHost();
    const owned = async () => pid && (await host.driver.request('getState', {})).apps.some(a => a.id === id && a.pid === pid && a.path === bundle);
    const driver = Object.create(host.driver, { request: { value: (method, params, options) => {
      if (method === 'localTool') {
        const [script, payload] = params.args;
        assert.ok(pid && script === 'menubar.js' && payload.app === app &&
          (payload.driverIdentity?.pid ?? payload.boundProcess?.pid) === pid && (payload.driverIdentity?.bundleId ?? payload.appId) === id);
      }
      return host.driver.request(method, params, options);
    } } });
    // Borrow only the fixture's JSON transport. Use the real driver, Stop host and relay.
    relay = await parityRuntime(t, { clientInfo: { name: PROBE_CLIENT, version: '1' },
      launch: ({ ownRuntimeOptions: { input, output, signals } }) => runOwnRuntime({
        ...observedHost(host, driver), input, output, signals, approvalStorage: benchmarkApprovalStorage(file('approvals.json')),
        ask: async message => message.includes(app) && await owned() ? 'accept' : 'decline',
        grantAudit() {}, paymentCardFactory: () => ({ ask: async () => undefined, close() {} }),
        localToolOptions: { fallback: null }, relayOptions: { idleTurnEndMs: 0 },
      }) });
    relay.send({ method: 'notifications/initialized' });
    const turn = async data => plain((await relay.call('turn_ended', { sleight_turbo: data }, PROBE_MOD_META)).result);
    const envelope = JSON.parse(await turn({ event: 'bootstrap' })).sleightTurbo;
    await turn({ ...envelope, event: 'begin', turn: 'menu-1', text: 'Read ' + app + ' and choose both Tally items, then remove its icon.',
      origin: 'composer', turbo: false });
    started = true;
    execFileSync('/usr/bin/open', ['-gn', bundle, '--args', dir], { timeout: 5000, killSignal: 'SIGKILL' });
    await wait('ready');
    pid = Number(readFileSync(file('ready'), 'utf8'));
    await sleep(2700); // Give the hosted icon time to settle after launch.
    const menu = async (path, marker) => {
      assert.ok(await owned());
      for (const name of ['opened', 'closed', 'nested']) rmSync(file(name), { force: true });
      const { result } = await relay.call('menu_bar', { app, item: 0, ...path ? { op: 'choose', path } : { op: 'open' } });
      t.diagnostic(plain(result));
      if (marker) await wait(marker);
      await wait('closed');
      assert.ok(has('opened') && !has('watchdog') && !has('repeated'));
      if (marker === 'removed' && result.isError) return assert.match(plain(result), /unconfirmed|may have been delivered/i);
      assert.ok(!result.isError, plain(result));
      const reply = JSON.parse(plain(result));
      if (path) assert.deepEqual(reply.chose, path);
      else assert.ok(reply.menu.some(item => item.title === 'More' && item.submenu.some(row => row.title === 'Tally')));
    };
    await menu();
    assert.ok(!has('tally') && !has('child'));
    await menu(['Tally'], 'tally');
    assert.ok(!has('child'));
    await menu(['More', 'Tally'], 'child');
    assert.ok(has('nested'));
    await menu(['Remove icon'], 'removed');
  } finally {
    if (started) {
      writeFileSync(file('quit'), '');
      try { await wait('ended'); }
      catch (error) { await release.keep('Menu fixture exit unconfirmed'); throw error; }
    }
    await relay?.owner.close();
    rmSync(dir, { recursive: true, force: true });
    await release?.();
  }
});
