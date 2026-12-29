import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, readFileSync, realpathSync, existsSync, writeFileSync, chmodSync, symlinkSync, linkSync } from 'node:fs';
import { syncBuiltinESMExports, createRequire } from 'node:module';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { realAgentSetup } from '../bench/fowl/real-gate-setup.mjs';
import { codexSleightRunConfig } from '../bench/codex-sleight.mjs';
import { benchmarkApprovalApps, benchmarkApprovalStorage, prepareBenchmarkApprovals } from '../bench/arm-approvals.mjs';
import { launchBenchmarkArm, approvalServerSelection } from '../bench/approval-server.mjs';
import { benchmarkApps } from '../bench/approve.mjs';
import { raceApps } from '../bench/fowl/support.mjs';
import { macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { permissionsPath, readPermissions } from '../plugins/sleight/lib/permissions.mjs';
import { handConfigPath, readHandConfig, cachedHandSetting } from '../plugins/sleight/lib/hand/settings.mjs';
import { installedConfigPath, readInstalledConfigFile } from '../plugins/sleight/lib/direct-browser/installed-config.mjs';
import { grantStorePath, appOptInPath, readAppOptIns } from '../plugins/sleight/lib/direct-browser/electron-config.mjs';
import { startBenchmarkWorker } from '../bench/settings-worker.mjs';
import { benchmarkWorkerFork } from '../bench/approval-server.mjs';
import { loadMacAppPolicy } from '../plugins/sleight/lib/mac-safety.mjs';

const repo = realpathSync(new URL('..', import.meta.url).pathname);
const temporary = t => registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'sleight-gba1-')));
const browserPlan = (dir, browser, surface = 'sleight') => realAgentSetup({
  task: { name: 'form-checkout', prompt: 'Visit {browser}.', result: 'the result' }, surface, dir, repo,
  realBrowser: { browser, marker: 'Sleight Gate gba1-fixture', profileRoot: join(dir, 'profile') } });

// Removing the descriptor override restores owner storage in both hosts.
test('all real-browser sleight arms select the isolated benchmark launcher', t => {
  const dir = temporary(t);
  for (const [browser, surface] of [['firefox', 'sleight'], ['safari', 'sleight'], ['chrome', 'sleight-turbo'],
    ['firefox', 'codex-sleight'], ['safari', 'codex-sleight-sol']]) {
    const plan = browserPlan(dir, browser, surface);
    const descriptor = JSON.stringify(plan.mcpConfig ?? plan.codexConfig);
    assert.match(descriptor, /bench\/approval-server\.sh/, `${surface} ${browser}`);
    assert.match(descriptor, /--race/);
  }
});

test('pinned runner can synchronously require real-browser setup', () => {
  const setup = createRequire(import.meta.url)('../bench/fowl/real-gate-setup.mjs');
  assert.equal(typeof setup.realAgentSetup, 'function');
});

test('benchmark launcher preserves the installed bundled-Node preference and PATH fallback', t => {
  const dir = temporary(t), bundle = join(dir, 'ChatGPT.app'), bin = join(dir, 'bin');
  const bundled = join(bundle, 'Contents/Resources/cua_node/bin');
  fs.mkdirSync(bundled, { recursive: true }); fs.mkdirSync(bin);
  for (const [directory, label] of [[bundled, 'bundled'], [bin, 'path']])
    writeFileSync(join(directory, 'node'), `#!/bin/sh\nprintf '%s\\n' '${label}' "$@"\n`, { mode: 0o700 });
  for (const [application, label] of [[bundle, 'bundled'], [join(dir, 'absent.app'), 'path']]) {
    const child = spawnSync(join(repo, 'bench/approval-server.sh'), ['--race', 'firefox'], {
      env: { ...process.env, SLEIGHT_CHATGPT_APP: application, PATH: bin + ':/usr/bin:/bin' },
      encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(child.stdout.trim().split('\n'), [label, join(repo, 'bench/approval-server.mjs'), '--race', 'firefox']);
  }
});

test('native Codex descriptor binds the selected world tasks to the private launcher', t => {
  const plan = codexSleightRunConfig({ model: 'gpt-6-luna', suite: 'world', worldTasks: ['textedit-calculator'], dir: temporary(t), repo });
  assert.match(plan.toml, /bench\/approval-server\.sh/);
  assert.match(plan.toml, /textedit-calculator/);
});

test('native Claude dry run binds its selected task without launching an app', t => {
  const dir = temporary(t);
  const child = spawnSync(process.execPath, [join(repo, 'bench/run.mjs'), '--suite', 'world', '--arm', 'sleight',
    '--tasks', 'textedit-calculator', '--runs', '1', '--dry-run', '--no-hub'], {
    env: { ...process.env, BENCH_ARM_HOME: dir, SLEIGHT_RUNTIME: 'own', SLEIGHT_HAND: '0' },
    encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /approval-server\.sh/);
  assert.match(child.stdout, /textedit-calculator/);
});

test('private snapshots come only from the existing allowlists and never persist Always allow', t => {
  for (const browser of ['firefox', 'safari', 'chrome', 'helium'])
    assert.deepEqual(benchmarkApprovalApps({ race: browser }), raceApps(browser));
  const taskIds = ['textedit-calculator'];
  assert.deepEqual(benchmarkApprovalApps({ suite: 'world', taskIds }),
    benchmarkApps({ BENCH_SUITE: 'world', BENCH_WORLD_TASKS: JSON.stringify(taskIds) }));
  const a = prepareBenchmarkApprovals({ suite: 'world', taskIds }), b = prepareBenchmarkApprovals({ race: 'firefox' });
  t.after(() => { a.close(); b.close(); });
  assert.notEqual(a.file, b.file);
  assert.equal(fs.statSync(a.file).mode & 0o777, 0o600);
  assert.equal(a.storage.approveSession({ app: 'com.apple.TextEdit' }), true);
  assert.equal(a.storage.approveSession({ app: 'com.apple.calculator' }), true);
  assert.equal(a.storage.approveSession({ app: 'org.mozilla.firefox' }), false);
  assert.equal(b.storage.approveSession({ app: 'org.mozilla.firefox' }), true);
  assert.equal(b.storage.approveSession({ app: 'org.mozilla.firefox', warning: 'policy warning' }), false);
  assert.equal(b.storage.approveSession({ app: 'com.apple.mail', name: 'Firefox' }), false);
  assert.equal(b.storage.load().allows('org.mozilla.firefox', 'medium'), false);
  const before = readFileSync(b.file, 'utf8');
  assert.throws(() => b.storage.add('com.apple.mail', 'high'), /PERSIST_REFUSED/);
  assert.equal(readFileSync(b.file, 'utf8'), before);
  a.close(); a.close(); assert.equal(existsSync(a.file), false);
  assert.throws(() => benchmarkApprovalApps({ race: 'unknown' }), /No race apps/);
  assert.throws(() => approvalServerSelection(['--approvals', '/elsewhere']), /ARGUMENTS/);
  assert.deepEqual(approvalServerSelection(['--race', 'firefox']), { race: 'firefox' });
});

test('real settings paths are refused before any file operation, including injected home and case aliases', t => {
  const home = temporary(t), accesses = [];
  const io = new Proxy({}, { get(_target, method) { return (...args) => { accesses.push([method, args]); assert.fail('owner storage accessed'); }; } });
  for (const root of [home, userInfo().homedir]) for (const suffix of ['', '/preapproved.json', '/nested/preapproved.json']) {
    const path = join(root, 'Library/Application Support/sleight') + suffix;
    assert.throws(() => benchmarkApprovalStorage(path, { home: root, io }), /REAL_SETTINGS_REFUSED/);
    assert.throws(() => benchmarkApprovalStorage(path.toUpperCase(), { home: root, io }), /REAL_SETTINGS_REFUSED/);
  }
  assert.deepEqual(accesses, []);
});

test('benchmark storage refuses unsafe files and paths without falling back to user storage', t => {
  const dir = temporary(t), file = join(dir, 'preapproved.json');
  const config = JSON.stringify({ version: 1, apps: [] });
  writeFileSync(file, config, { mode: 0o600 });
  assert.equal(benchmarkApprovalStorage(file).load().size, 0);
  chmodSync(file, 0o644);
  assert.throws(() => benchmarkApprovalStorage(file), /UNSAFE_FILE/);
  chmodSync(file, 0o600);
  symlinkSync(file, join(dir, 'link.json'));
  assert.throws(() => benchmarkApprovalStorage(join(dir, 'link.json')), /UNSAFE_FILE/);
  linkSync(file, join(dir, 'hard.json'));
  assert.throws(() => benchmarkApprovalStorage(file), /UNSAFE_FILE/);
  assert.throws(() => benchmarkApprovalStorage('/elsewhere/preapproved.json'), /TEMP_REQUIRED/);
});

// Existing production-wire fixture, extended only with inventory metadata. No AX attributes are invented.
test('benchmark Firefox approval reaches the real runtime and driver client without a card', { skip: replWorkerSkip }, async t => {
  const bank = prepareBenchmarkApprovals({ race: 'firefox' }); t.after(() => bank.close());
  const audits = [];
  const f = await parityRuntime(t, { approvalStorage: bank.storage, grantAudit: row => audits.push(row), answer: 'decline', nativeRequest(method, _params, window) {
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
      processStart: window.processStart, path: '/Applications/Firefox.app', running: true }, windows: [window] };
    if (method === 'getAXState') return { window, readId: 1, truncated: false,
      text: `Window: "${window.title}", App: Firefox.\n0 standard window ${window.title}` };
  } });
  f.patch({ bundleId: 'org.mozilla.firefox', app: 'Firefox' });
  const result = await f.call('js', { code: 'var browser = await cua.getApp("org.mozilla.firefox");' });
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 0);
  assert.ok(f.calls.some(call => call.method === 'getAXState'));
  assert.ok(audits.some(row => row.app === 'org.mozilla.firefox' && row.source === 'benchmark-allowlist'));
});

test('a failed benchmark grant audit reaches a normal card without reading the app', { skip: replWorkerSkip }, async t => {
  const bank = prepareBenchmarkApprovals({ race: 'firefox' }); t.after(() => bank.close());
  const f = await parityRuntime(t, { approvalStorage: bank.storage, grantAudit() { throw Error('AUDIT_FAILED'); }, answer: 'decline' });
  f.patch({ bundleId: 'org.mozilla.firefox', app: 'Firefox' });
  const result = await f.call('js', { code: 'var browser = await cua.getApp("org.mozilla.firefox");' });
  assert.equal(result.result.isError, true);
  assert.equal(f.cards.length, 1);
  assert.equal(f.calls.some(row => row.method === 'getAXState'), false);
});

test('the benchmark store cannot bypass the real terminal policy through the real client', { skip: replWorkerSkip }, async t => {
  const bank = prepareBenchmarkApprovals({ race: 'firefox' }); t.after(() => bank.close());
  const policy = await loadMacAppPolicy({ executable: () => '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal' });
  const f = await parityRuntime(t, { approvalStorage: bank.storage, policy });
  f.patch({ bundleId: 'com.apple.Terminal', app: 'Terminal' });
  const result = await f.call('js', { code: 'var terminal = await cua.getApp("com.apple.Terminal");' });
  assert.equal(result.result.isError, true);
  assert.match(plain(result.result), /FORBIDDEN_TARGET/);
  assert.equal(f.cards.length, 0);
  assert.equal(f.calls.some(row => row.method === 'getAXState'), false);
});

// Native provider is inert; the actual launch.run, runtime, relay, REPL and driver client all run.
// Inventory keys and bounds copied from E5 textedit-two-windows trace-59915.jsonl, result id 2 (2026-11-12).
// App identity and title values are replaced for this inert browser. No AXWindowNumber attribute is added.
async function launcher(t, app = 'org.mozilla.firefox') {
  const directory = temporary(t), cards = [], calls = [], pending = new Map();
  const name = app === 'org.mozilla.firefox' ? 'Firefox' : 'Mail';
  const window = { windowId: '101', pid: 120, processStart: '100.25', bundleId: app, app: name,
    title: 'Sleight Gate gba1-fixture', identityVerified: true, onScreen: true, minimized: false,
    bounds: { x: 752, y: 49, width: 720, height: 560 } };
  const build = macDriverBuildInfo().build;
  const input = new PassThrough(), output = new PassThrough(), signals = new EventEmitter();
  let buffer = '', serial = 0;
  output.on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
    }
  });
  const prepare = async () => ({ status: 'ready', build, spawn({ nonce }) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdin = new Writable({ write(bytes, _encoding, done) {
      const request = JSON.parse(bytes); calls.push(request.method); done();
      let result;
      if (request.method === 'ping') result = { protocol: request.protocol, apiVersion: 2, build,
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore'] };
      else if (request.method === 'inputGateState') result = { enabled: true };
      else if (request.method === 'resolveApp') result = { app: { id: app, name, pid: window.pid, running: true,
        path: '/Applications/' + name + '.app', processStart: window.processStart }, windows: [window] };
      else if (request.method === 'verifyWindowIdentity') result = { window };
      else if (request.method === 'personState') result = { token: 'fixture', personTookOver: false };
      else if (request.method === 'rendererRestore') result = { restored: true, token: request.params.args[0].lease.token };
      else if (request.method === 'getAXState') result = { window, readId: 1, truncated: false,
        text: `Window: "${window.title}", App: ${name}.\n0 standard window ${window.title}` };
      else assert.fail('unexpected native request: ' + request.method);
      queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce,
        id: request.id, ok: true, result }) + '\n'));
    } });
    child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
    return child;
  } });
  const old = { ...process.env };
  Object.assign(process.env, { SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', SLEIGHT_HAND: '0', SLEIGHT_APPROVAL_PROMPT: 'dialog', HOME: directory });
  t.after(() => { process.env = old; });
  const reads = [];
  for (const method of ['lstatSync', 'statSync', 'existsSync', 'realpathSync', 'openSync', 'readFileSync', 'writeFileSync', 'renameSync', 'utimesSync']) {
    const original = fs[method];
    t.mock.method(fs, method, function(path, ...args) {
      if (typeof path === 'string' && /\/Library\/Application Support\/sleight(?:\/|$)/.test(path)) {
        reads.push([method, path]); throw Error('OWNER_APPROVAL_ACCESSED');
      }
      return original.call(this, path, ...args);
    });
  }
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const bank = await launchBenchmarkArm({ race: 'firefox' }, { runOptions: {
    sweepClipboard: async () => {}, ownRuntimeOptions: { input, output, signals, driverOptions: { platform: 'darwin', prepare },
      leaseDirectory: directory, policy: () => ({ allow: true }), ancestry: () => [{ pid: 500, path: '/fixture/Host' }],
      targetParents: () => [1], ownHostPid: () => false,
      grantAudit() {}, ask: Object.assign(async (...args) => { cards.push(args); return 'decline'; }, { allowsAlways: true }),
      replOptions: { environment: () => ({}) }, relayOptions: { idleTurnEndMs: 0,
        runtimeHandClient: { enabled: false, beginGlideStop: async () => () => {}, showPersonInput: async () => () => {}, close() {} } } },
  } });
  t.after(async () => { await bank.close(); input.destroy(); output.destroy(); });
  const request = (method, params = {}) => new Promise(resolve => {
    const id = ++serial; pending.set(id, resolve); input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  await request('initialize', { clientInfo: { name: 'claude-code', version: 'fixture' }, capabilities: {} });
  return { bank, cards, calls, reads, request };
}

test('real launcher approves allowlisted Firefox with zero owner approval access', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const f = await launcher(t);
  const result = await f.request('tools/call', { name: 'js', arguments: { code: 'var browser = await cua.getApp("org.mozilla.firefox");' } });
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 0);
  assert.ok(f.calls.includes('getAXState'));
  await f.bank.close(); assert.deepEqual(f.reads, []);
});

test('real launcher sends an unlisted app to its normal card with zero owner approval access', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const f = await launcher(t, 'com.apple.mail');
  const result = await f.request('tools/call', { name: 'js', arguments: { code: 'var mail = await cua.getApp("com.apple.mail");' } });
  assert.equal(result.result.isError, true);
  assert.equal(f.cards.length, 1);
  assert.match(f.cards[0][0], /Allow Computer Use to use "Mail"/);
  assert.equal(f.calls.includes('getAXState'), false);
  await f.bank.close(); assert.deepEqual(f.reads, []);
});

test('benchmark slots isolate every settings reader and writer, with a default-storage control', async t => {
  const accesses = [], methods = ['lstatSync', 'statSync', 'existsSync', 'realpathSync', 'openSync', 'readFileSync',
    'writeFileSync', 'renameSync', 'utimesSync'];
  for (const method of methods) {
    const original = fs[method];
    t.mock.method(fs, method, function(path, ...args) {
      if (typeof path === 'string' && /\/Library\/Application Support\/sleight(?:\/|$)/.test(path)) {
        accesses.push([method, path]); throw Error('OWNER_SETTINGS_ACCESSED');
      }
      return original.call(this, path, ...args);
    });
  }
  for (const method of ['lstat', 'stat', 'access', 'realpath', 'open', 'readFile', 'writeFile', 'rename', 'utimes']) {
    const original = fs.promises[method];
    t.mock.method(fs.promises, method, async function(path, ...args) {
      if (typeof path === 'string' && /\/Library\/Application Support\/sleight(?:\/|$)/.test(path)) {
        accesses.push([method, path]); throw Error('OWNER_SETTINGS_ACCESSED');
      }
      return original.call(this, path, ...args);
    });
  }
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  // Same production readers without a bank hit the observer before any real file is opened.
  assert.equal(readPermissions().state, 'unsafe');
  assert.equal(readHandConfig().state, 'unsafe');
  assert.throws(() => readInstalledConfigFile(), /INSTALLED_CONFIG_UNSAFE/);
  assert.ok(accesses.length >= 3);
  cachedHandSetting(); // A cached owner-path result must not survive entering the bank.
  accesses.length = 0;
  const original = permissionsPath();
  let root;
  const bank = await launchBenchmarkArm({ race: 'firefox' }, { launch: async options => {
    root = join(options.approvalStorage ? permissionsPath() : '', '..');
    for (const path of [permissionsPath(), installedConfigPath(), handConfigPath(), grantStorePath(), appOptInPath()])
      assert.equal(fs.realpathSync(join(path, '..')), fs.realpathSync(root));
    assert.equal(readPermissions().state, 'absent');
    assert.equal(readInstalledConfigFile(), null);
    assert.equal(readHandConfig().state, 'absent');
    assert.equal(readAppOptIns(), null);
    assert.equal(cachedHandSetting().reason, process.platform === 'darwin' ? 'default' : 'platform');
    for (const [path, data] of [[permissionsPath(), { version: 1, apps: [], sites: [] }],
      [installedConfigPath(), { version: 1, enabled: false }], [handConfigPath(), { version: 1, enabled: false }]])
      writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
    assert.equal(readPermissions().state, 'ok');
    assert.equal(readInstalledConfigFile().enabled, false);
    assert.equal(readHandConfig().state, 'off');
    return { close: async () => assert.equal(permissionsPath(), join(root, 'permissions.json')) };
  } });
  try { assert.deepEqual(accesses, []); } finally { await bank.close(); }
  assert.equal(permissionsPath(), original);
  assert.equal(existsSync(root), false);
});

test('turbo worker keeps the parent bank and restores settings only after worker collection', async t => {
  const dir = temporary(t), original = permissionsPath(), launches = [];
  const fork = benchmarkWorkerFork(dir, (...args) => { launches.push(args); return 'owned-child'; });
  const options = { env: { FIXTURE: '1' }, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc', 4, 5] };
  assert.equal(fork('production-worker.mjs', ['--shared-ui', '--shared-hand-pid=123'], options), 'owned-child');
  assert.equal(launches[0][0], join(repo, 'bench/settings-worker.mjs'));
  assert.deepEqual(launches[0][1], [dir, '--shared-ui', '--shared-hand-pid=123']);
  assert.equal(launches[0][2], options);
  let collected;
  const closed = new Promise(resolve => { collected = resolve; });
  const worker = await startBenchmarkWorker(dir, { start: async () => {
    assert.equal(permissionsPath(), join(dir, 'permissions.json'));
    assert.equal(installedConfigPath(), join(dir, 'turbo.json'));
    assert.equal(handConfigPath(), join(dir, 'hand.json'));
    assert.equal(readPermissions().state, 'absent');
    assert.equal(readHandConfig().state, 'absent');
    assert.equal(readInstalledConfigFile(), null);
    return { closed };
  } });
  assert.equal(permissionsPath(), join(dir, 'permissions.json'));
  collected(); await worker.closed; await Promise.resolve();
  assert.equal(permissionsPath(), original);
});
