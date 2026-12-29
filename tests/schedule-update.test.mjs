import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { RoutineStore, routineCommand } from '../plugins/sleight/lib/routines.mjs';
import { WatchStore, watchCommand } from '../plugins/sleight/lib/watches.mjs';
import { buildReceipt } from '../plugins/sleight/lib/direct-browser/turbo-setup.mjs';
import { acceptedInstalledPackage } from '../plugins/sleight/lib/direct-browser/installed-config.mjs';
import { readWatch } from '../plugins/sleight/lib/watch-read.mjs';
import { linkCommand, managedShim } from '../plugins/sleight/lib/settings-link.mjs';
import { relayServer } from '../plugins/sleight/lib/replay.mjs';
import { createPaymentCard } from '../plugins/sleight/lib/payment-card.mjs';

const query = { sleightWatch: 1, url: 'https://example.test/', find: 'ready' };
const step = code => ({ tool: 'js', args: { code }, positions: [] });
const script = { sleightReplay: 1, steps: [step('let app = await cua.getApp("com.apple.calculator");'), step('await app.click({"id":"Seven"});')] };
const save = (path, text) => {
  fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path, text, { mode: 0o700 });
};
function fixture(t, { claude = true, ...overrides } = {}) {
  const home = registerTemp(t, fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'schedule-update-'))));
  const calls = [], notices = [], print = () => {};
  const install = (host, version) => {
    const root = join(home, host, 'plugins/cache/sleight/sleight', version);
    save(join(root, 'bin/sleight-mcp'), '#!/bin/sh\necho ' + host + '-' + version + '\n');
    save(join(root, '.claude-plugin/plugin.json'), '{"name":"sleight"}');
    return root;
  };
  if (claude) save(join(home, '.claude/plugins/installed_plugins.json'), JSON.stringify({
    plugins: { 'sleight@sleight': [{ scope: 'user', installPath: install('.claude', '1.6.8') }] } }));
  const opts = { home, launchctl: args => calls.push(args), confirm: () => true, boot: () => 'boot',
    idle: () => 0, preapproved: () => ({ allows: () => true }), notify: row => notices.push(row),
    read: () => ({ matched: false, binding: { browser: 'a', incarnation: 'b', target: 'c' } }), ...overrides };
  return { home, calls, notices, install, print, routine: new RoutineStore(opts), watch: new WatchStore(opts) };
}

test('Codex alone cannot install a job that needs the Claude Code user registry', async t => {
  const f = fixture(t, { claude: false });
  f.install('.codex', '2.1.0');
  for (const [store, task] of [[f.routine, script], [f.watch, query]])
    await assert.rejects(store.add(task, '1m'), /Claude Code/);
  assert.deepEqual(f.calls, []);
  assert.equal(fs.existsSync(join(f.home, 'Library/LaunchAgents')), false);
});

test('upgrade preview identifies the actual scheduled launcher and uninstall removes both jobs only', async t => {
  const f = fixture(t), lines = [];
  const jobs = [];
  for (const [store, task] of [[f.routine, script], [f.watch, query]])
    jobs.push(await store.add(task, '1m', { print: line => lines.push(line) }));
  const other = join(f.home, 'Library/LaunchAgents/another.job.plist');
  save(other, 'other');
  await routineCommand(['remove', 'all'], { store: f.routine, print: f.print });
  await watchCommand(['remove', 'all'], { store: f.watch, print: f.print });
  assert.deepEqual(f.calls.slice(2), jobs.map(job => ['bootout', 'gui/' + process.getuid() + '/' + job.label]));
  for (const job of jobs) {
    for (const path of [job.directory, job.plistPath]) assert.equal(fs.existsSync(path), false);
    assert.ok(lines.some(line => line.includes(job.label) && line.includes('1.6.8/bin/sleight-mcp')));
  }
  assert.equal(fs.readFileSync(other, 'utf8'), 'other');
});

test('remove all keeps the job if declined or bootout fails', async t => {
  const f = fixture(t), plan = await f.routine.add(script, '1m');
  f.routine.confirm = () => false;
  await assert.rejects(f.routine.remove('all'), /cancelled/);
  assert.equal(f.calls.length, 1);
  f.routine.confirm = () => true;
  f.routine.launchctl = () => { throw Error('bootout failed'); };
  await assert.rejects(f.routine.remove('all'), /bootout failed/);
  assert.ok(fs.existsSync(plan.directory) && fs.existsSync(plan.plistPath));
});

test('watch explains an old Turbo package until manual success', async t => {
  const f = fixture(t), plan = await f.watch.add(query, '1m'), read = f.watch.read;
  const pluginRoot = f.install('.claude', '1.6.8');
  for (const file of ['lib/launch.mjs', 'hooks/register.tsx', 'host.mjs', 'native/peer-host.c',
    'native/consent-host.swift', 'native/character-stage.swift', 'playwright-files.json']) save(join(pluginRoot, file), 'fixture');
  const old = buildReceipt({ pluginRoot });
  assert.equal(acceptedInstalledPackage(old, { pluginRoot }).current(), true);
  save(join(pluginRoot, 'lib/launch.mjs'), 'updated');
  f.watch.read = (q, previous, options) => readWatch(q, previous, { ...options, permissions: {},
    readConfig: () => old, acceptPackage: config => acceptedInstalledPackage(config, { pluginRoot }) });
  assert.equal((await f.watch.run(plan.id, { scheduled: true })).error, 'WATCH_PACKAGE_MISMATCH');
  assert.match(f.notices[0].status, /Turbo.*watch run-now/);
  assert.match((await f.watch.listings())[0].status, /Turbo.*watch run-now/);
  assert.equal(acceptedInstalledPackage(buildReceipt({ pluginRoot }), { pluginRoot }).current(), true);
  f.watch.read = read;
  assert.equal((await f.watch.run(plan.id, { scheduled: true })).paused, true);
  assert.equal((await f.watch.run(plan.id)).ok, true);
  assert.equal((await f.watch.run(plan.id, { scheduled: true })).ok, true);
});

for (const kind of ['routine', 'watch']) test(kind + ' keeps one previous log and rotates stderr too', async t => {
  const store = fixture(t)[kind], plan = await store.add(kind === 'watch' ? query : script, '1m');
  for (const byte of ['a', 'b']) {
    for (const path of [plan.logPath, plan.logPath + '.stderr']) fs.writeFileSync(path, byte.repeat(1024 * 1024));
    await store.run(plan.id, { scheduled: true });
    for (const path of [plan.logPath, plan.logPath + '.stderr'])
      assert.equal(fs.readFileSync(path + '.1', 'utf8'), byte.repeat(1024 * 1024));
    assert.equal(JSON.parse(fs.readFileSync(plan.logPath)).id, plan.id);
  }
});

for (const claude of [true, false]) test('link updates an authenticated old Codex resolver, Claude present=' + claude, async t => {
  const { home, install } = fixture(t, { claude });
  const old = install('.codex', '1.6.8'), recorded = install('.codex', '2.1.0');
  const opts = { home, recorded, env: {}, ask: () => true, out() {} };
  await linkCommand('link', [], { ...opts, recorded: old });
  const file = join(home, '.local/bin/.sleight-shim-v1'), receipt = join(home, 'Library/Application Support/sleight/settings-link.json');
  const earlier = fs.readFileSync(file, 'utf8').split('\n').slice(0, 3).join('\n') + '\necho old\n';
  fs.writeFileSync(file, earlier);
  fs.writeFileSync(receipt, JSON.stringify({ version: 1, sha256: createHash('sha256').update(earlier).digest('hex') }));
  if (!claude) fs.rmSync(old, { recursive: true });
  assert.equal(managedShim(home), true);
  assert.equal(await linkCommand('link', [], { ...opts, automatic: true }), 0);
  assert.equal(fs.readFileSync(file, 'utf8'), earlier);
  assert.equal(await linkCommand('link', [], opts), 0);
  assert.equal(managedShim(home), true);
  const result = spawnSync(join(home, '.local/bin/sleight'), [], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
    env: { HOME: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin', SLEIGHT_CHATGPT_APP: home } });
  assert.equal(result.stdout.trim(), '.codex-2.1.0', result.stderr);
});

test('only scheduled replay cancels the native card before opening it', async t => {
  let env, opened = 0;
  const f = fixture(t, { idle: () => 120,
    host: () => ({ state: () => ({ idleSeconds: 120, apps: [{ name: 'Calculator', bundle: 'com.apple.calculator', pid: 123, windows: [{ title: 'Calculator' }] }] }) }),
    replay: (_, { server }) => server(),
    server: (_, options) => relayServer('fixture', { ...options, spawn(bin, args, opts) { env = opts.env; throw Error('captured'); } }) });
  const job = await f.routine.add(script, '1m');
  await f.routine.run(job.id, { scheduled: true });
  assert.ok(env);
  const card = createPaymentCard({ env, open: () => { opened++; } });
  assert.equal(await card.ask({ session: 'test', site: 'example.test', shown: '$2', control: 'Pay' }), 'cancel');
  assert.equal(opened, 0);
  await card.close();
  const interactive = createPaymentCard({ env: {}, open: () => { opened++; } });
  await interactive.ask({ session: 'test', site: 'example.test', shown: '$2', control: 'Pay' });
  assert.equal(opened, 1);
  await interactive.close();
});

import { EventEmitter } from 'node:events';

test('explicit link replaces a setup link and selects the invoked copy', async t => {
  const { home, install } = fixture(t), config = join(home, 'custom');
  const old = install('custom', '1.6.8'), chosen = install('custom', '2.0.0');
  install('custom', '2.1.0');
  const other = install('.codex', '2.1.0');
  const link = (recorded, automatic = false) => linkCommand('link', [], { home, recorded, automatic,
    env: automatic ? {} : { CLAUDE_CONFIG_DIR: config }, ask: () => true, out() {} });
  const run = () => spawnSync(join(home, '.local/bin/sleight'), [], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
    env: { HOME: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin', SLEIGHT_CHATGPT_APP: home } }).stdout.trim();
  await link(old, true);
  await link(other, true);
  save(join(config, 'plugins/installed_plugins.json'), JSON.stringify({ plugins: { 'sleight@sleight': [{ scope: 'user', installPath: old }] } }));
  await link(chosen);
  await link(other, true);
  assert.equal(run(), 'custom-2.0.0');
  await link(other);
  assert.equal(run(), '.codex-2.1.0');
});

for (const fault of ['failed upgrade spawn', 'restore during notice', 'expiry']) test('missing plugin: ' + fault, async t => {
  let at = Date.now(), launches = 0;
  const now = () => at, f = fixture(t, { now }), job = await f.watch.add(query, '1m', { expires: '1d' });
  const registry = join(f.home, '.claude/plugins/installed_plugins.json');
  const register = () => save(registry, JSON.stringify({ plugins: { 'sleight@sleight': [
    { scope: 'user', installPath: f.install('.claude', '2.1.0') }] } }));
  const notices = [], removed = [];
  let fail = false;
  const tick = () => launchRoutine(job.id, { home: f.home, kind: 'watch', now,
    notify(text) { notices.push(text); if (fault === 'restore during notice') register(); },
    launchctl: args => removed.push(args), spawnChild(bin) {
      if (fail) { assert.match(bin, /2\.1\.0/); throw Error('spawn failed'); }
      launches++;
      const child = new EventEmitter();
      queueMicrotask(() => { child.emit('spawn'); child.emit('close', 0); });
      return child;
    } });
  assert.equal(await tick(), 0);
  fs.rmSync(f.install('.claude', '1.6.8'), { recursive: true });
  if (fault === 'failed upgrade spawn') {
    register();
    fail = true;
    assert.equal(await tick(), 1);
    fail = false;
  }
  fs.unlinkSync(registry);
  await tick();
  if (fault === 'expiry') {
    assert.equal((await f.watch.listings())[0].paused, true);
    at += 86400000;
    await tick();
    assert.equal(removed.length, 1);
    assert.match(fs.readFileSync(job.logPath, 'utf8'), /WATCH_EXPIRED/);
    assert.ok(!fs.existsSync(job.directory) && !fs.existsSync(job.plistPath));
    return;
  }
  await tick();
  await tick();
  assert.ok(fs.existsSync(job.directory) && fs.existsSync(job.plistPath));
  assert.deepEqual(removed, []);
  assert.equal(notices.length, 1);
  assert.doesNotMatch(notices[0], /retired|create a new/i);
  assert.match(notices[0], /paused/i);
  if (fault === 'failed upgrade spawn') register();
  const before = launches;
  assert.equal(await tick(), 0);
  assert.equal(launches, before + 1);
  assert.equal((await f.watch.listings())[0].paused, false);
});

test('a watch pauses through repeated launcher permission errors and resumes after repair and run-now', async t => {
  const f = fixture(t), job = await f.watch.add(query, '1m');
  const bin = join(f.install('.claude', '1.6.8'), 'bin/sleight-mcp');
  const notices = [], removed = [];
  const tick = () => launchRoutine(job.id, { home: f.home, kind: 'watch', notify: text => notices.push(text),
    launchctl: args => removed.push(args), spawnChild() { throw Object.assign(Error('permission denied'), { code: 'EACCES' }); } });
  fs.chmodSync(bin, 0o600);
  for (let n = 0; n < 4; n++) assert.equal(await tick(), 1);
  assert.ok(fs.existsSync(job.directory) && fs.existsSync(job.plistPath));
  assert.deepEqual(removed, []);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /paused.*launcher.*run-now/i);
  assert.match((await f.watch.listings())[0].status, /paused.*launcher.*run-now/i);
  fs.chmodSync(bin, 0o700);
  assert.equal((await f.watch.run(job.id, { scheduled: true })).paused, true);
  assert.equal((await f.watch.run(job.id)).ok, true);
  assert.equal((await f.watch.run(job.id, { scheduled: true })).ok, true);
});

import fsDefault from 'node:fs';
import { runInNewContext } from 'node:vm';
import { readCode, guardedCode, windowFromText } from '../plugins/sleight/lib/document-scope.mjs';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { launchRoutine, resolveInstall } from '../plugins/sleight/lib/routine-launcher.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { glide, page } from './fixtures/gpay6-glide.mjs';

function migration(t) {
  const { home, install } = fixture(t);
  const target = join(home, '.local/bin/.sleight-shim-v1'), receipt = join(home, 'Library/Application Support/sleight/settings-link.json');
  const link = (recorded = install('custom', '2.1.0')) => linkCommand('link', [], {
    home, recorded, env: { CODEX_HOME: join(home, 'custom') }, ask: () => true, out() {} });
  const run = () => spawnSync(join(home, '.local/bin/sleight'), [], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL',
    env: { HOME: home, PATH: dirname(process.execPath) + ':/usr/bin:/bin', SLEIGHT_CHATGPT_APP: home } }).stdout.trim();
  return { link, run, target, receipt, setup: () => link(install('custom', '1.6.8')) };
}

test('plain link recovers after any interrupted publication, even when further writes fail', async t => {
  for (const failAt of [2, 3, 1]) {
    const f = migration(t);
    await f.setup();
    const rename = fsDefault.renameSync;
    let calls = 0;
    try {
      fsDefault.renameSync = (...args) => {
        if (++calls >= failAt) throw Error('interrupted');
        return rename(...args);
      };
      syncBuiltinESMExports();
      await assert.rejects(f.link(), /interrupted/);
    } finally { fsDefault.renameSync = rename; syncBuiltinESMExports(); }
    assert.equal(await f.link(), 0);
    assert.equal(f.run(), 'custom-2.1.0');
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f.receipt))).sort(), ['sha256', 'version']);
    fs.writeFileSync(f.target, 'foreign');
    assert.equal(await f.link(), 1);
    assert.equal(fs.readFileSync(f.target, 'utf8'), 'foreign');
  }
});

test('skip non-executable launchers during preview and scheduled resolution', async t => {
  const f = fixture(t), root = f.install('.claude', '1.6.8');
  fs.chmodSync(join(root, 'bin/sleight-mcp'), 0o600);
  for (const [store, task] of [[f.routine, script], [f.watch, query]]) await assert.rejects(store.add(task, '1m'), /Claude Code/);
  assert.equal(f.calls.length, 0);
  const other = join(root, 'plugins/sleight/bin/sleight-mcp');
  save(other, 'fixture');
  assert.equal(resolveInstall(f.home), other);
});

for (const marker of ['{', '{}', '{"ok":false,"error":"WATCH_UNKNOWN"}', '{"ok":false,"error":"WATCH_NOT_FOUND"}',
  '{"ok":false,"error":"WATCH_NEEDS_ONE_EXISTING_TAB","missingTabs":2}']) test('invalid retirement pauses a live watch: ' + marker, async t => {
  const f = fixture(t), job = await f.watch.add(query, '1m');
  save(f.watch.retirementPath(job.id), marker);
  const [row] = await f.watch.listings();
  assert.ok(fs.existsSync(job.directory) && fs.existsSync(job.plistPath));
  assert.equal(row.paused, true);
  assert.match(row.status, /retirement.*run-now/i);
  assert.equal((await f.watch.run(job.id, { scheduled: true })).paused, true);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.watch.run(job.id)).ok, true);
});

test('missing routine registry rotates stderr before reporting failure', async t => {
  const f = fixture(t, { claude: false }), plan = f.routine.plan(script, '1m');
  const file = plan.logPath + '.stderr';
  save(file, 'a'.repeat(1024 * 1024));
  assert.equal(await launchRoutine(plan.id, { home: f.home, notify() {} }), 1);
  assert.equal(fs.statSync(file + '.1').size, 1024 * 1024);
});

test('watch recommends setup for a changed Node without diagnosing an unsafe config as stale', async t => {
  const f = fixture(t), job = await f.watch.add(query, '1m');
  f.watch.read = (q, previous, opts) => readWatch(q, previous, { ...opts, permissions: {},
    readConfig() { throw Error('INSTALLED_CONFIG_UNSAFE'); } });
  await f.watch.run(job.id, { scheduled: true });
  assert.match(f.notices[0].status, /Turbo.*setup/);
  assert.doesNotMatch(f.notices[0].status, /package/);
});

async function legacyStop(t, home, paymentCard) {
  const [clientIn, clientOut, serverIn, serverOut] = Array.from({ length: 4 }, () => new PassThrough());
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, paymentCard, changeReview: false,
    inputLease: new InputLease({ directory: home, holder: 'test' }), confirmPayments: 'always' });
  t.after(() => relay.dispose());
  const sent = [];
  serverIn.on('data', bytes => sent.push(JSON.parse(bytes)));
  const call = (id, code) => clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  const reply = (id, text, isError) => serverOut.write(JSON.stringify({ id, result: { isError, content: [{ type: 'text', text }],
    _meta: { 'codex/toolSurface': { app: { appId: 'org.mozilla.firefox' } } } } }) + '\n');
  const tree = fs.readFileSync(new URL('fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8')
    .split('\n').filter(line => !/^\t*(?:89|9[0-7]) /.test(line)).join('\n');
  clientOut.resume();
  call(1, 'let app = await cua.getApp("Firefox")'); reply(1, tree, false);
  call(2, 'await app.click(88)');
  const { guardStopMark, payment } = JSON.parse(/__sleightDocumentGuardSetup\((\{[^\n]*\})\);/.exec(sent.at(-1).params.arguments.code)[1]);
  const writes = [], clicks = [];
  const context = { cua: { getApp: async () => ({ getAXState: async () => tree, click: n => clicks.push(n) }) },
    nodeRepl: { write: text => writes.push(text) } };
  const evaluate = code => runInNewContext('(async () => { ' + code + ' })()', context);
  await evaluate(readCode('await cua.getApp("Firefox");'));
  let error;
  try { await evaluate(guardedCode('await app.click(88);', windowFromText(tree), 'Stopped.', undefined, { payment, guardStopMark })); }
  catch (caught) { error = caught.message; }
  assert.deepEqual(clicks, []);
  assert.match(error, /^sleight stopped this payment/);
  const answer = new Promise(resolve => clientOut.on('data', bytes => {
    const msg = JSON.parse(bytes);
    if (msg.id === 2) resolve(msg.result);
  }));
  reply(2, 'Error: ' + error + '\n' + writes.join(''), true);
  const result = await answer;
  assert.equal(result.isError, true);
  assert.equal(sent.length, 2);
  return result.content.map(item => item.text).join('\n');
}

for (const engine of ['Glide', 'legacy']) test(engine + ' unattended payment explains the pause without blaming the user', async t => {
  let opened = 0, clicks = 0;
  const card = createPaymentCard({ env: { SLEIGHT_SCHEDULED: '1' }, open() { opened++; } });
  const f = fixture(t, { idle: () => 120,
    host: () => ({ state: () => ({ idleSeconds: 120, apps: [{ name: 'Calculator', bundle: 'com.apple.calculator', pid: 123, windows: [{ title: 'Calculator' }] }] }) }),
    replay: async () => {
      if (engine === 'legacy') return { ok: false, error: await legacyStop(t, f.home, card) };
      const h = await glide(t, { paymentCard: card, request(method) { if (method === 'click') clicks++; } });
      await h.read(page('button Pay now', '$49.00'));
      try { await h.click(); } catch (error) {
        assert.equal(error.delivery, 'not-sent');
        return { ok: false, error: error.message };
      }
      return { ok: true };
    } });
  const job = await f.routine.add(script, '1m');
  const result = await f.routine.run(job.id, { scheduled: true });
  assert.equal(result.ok, false);
  assert.deepEqual([opened, clicks], [0, 0]);
  for (const text of [result.error, fs.readFileSync(job.logPath, 'utf8'), fs.readFileSync(join(job.directory, 'paused.json'), 'utf8'), f.notices[0].status]) {
    assert.match(text, /nobody was there to ask/i);
    assert.doesNotMatch(text, /user declined/i);
  }
});
