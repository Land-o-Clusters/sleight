import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { readConstant } from '../bench/arms-freshness.mjs';
import * as ff from '../bench/freefall-arm.mjs';
import { dryRun, ownerSteps, parseArgs } from '../bench/freefall-arm-setup.mjs';

const temp = t => registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-freefall-arm-')));
const exec = (file, text = '#!/bin/sh\n') => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, text); chmodSync(file, 0o755); };
function makeApp(app) {
  exec(join(app, 'Contents/MacOS/Freefall'), 'app');
  exec(join(app, 'Contents/Resources/brain/bin/freefall'), 'cli');
  exec(join(app, 'Contents/MacOS/freefall-client'), 'client');
  writeFileSync(join(app, 'Contents/Info.plist'), '<plist/>');
}
const fakeRun = (info = {}) => (command, args) => {
  if (command.endsWith('PlistBuddy')) {
    const key = args[1].replace('Print :', '');
    return `${{ CFBundleShortVersionString: '0.3.0', CFBundleExecutable: 'Freefall', CFBundleIdentifier: 'run.freefall.app', ...info }[key]}\n`;
  }
  if (command.endsWith('hdiutil')) { if (args[0] === 'attach') makeApp(join(args[args.indexOf('-mountpoint') + 1], 'Freefall.app')); return ''; }
  if (command.endsWith('ditto')) { cpSync(args[0], args[1], { recursive: true }); return ''; }
  if (command.endsWith('codesign') || command.endsWith('pkill')) return '';
  throw Error(`unexpected ${command}`);
};
function installed(t, settings = { spendCapUsd: 1 }) {
  const dir = temp(t);
  makeApp(join(dir, 'Freefall.app'));
  ff.writeReceipt(dir, { run: fakeRun() });
  if (settings) ff.writeSettings(dir, settings);
  const keyFile = join(dir, 'key');
  writeFileSync(keyFile, 'sk-ant-test_KEY\n', { mode: 0o600 });
  return { dir, keyFile };
}

test('the pin is a literal the freshness report reads, with the release digest', () => {
  const pin = readConstant(readFileSync(new URL('../bench/freefall-arm.mjs', import.meta.url), 'utf8'), 'FREEFALL_PIN');
  assert.deepEqual(pin, { ...ff.FREEFALL_PIN });
  assert.equal(pin.version, '0.3.0');
  assert.equal(pin.sha256, '2a86c581c55e96d7a2e3fcbcff136808734fe26e5398c5364826ddaafe6a7a97');
  assert.ok(pin.url.endsWith(`/download/v${pin.version}/${pin.asset}`));
});

test('H2H serve gets a private TOML, and focus follows connection but precedes submission', async t => {
  const { dir, keyFile } = installed(t, { spendCapUsd: 1, serveArgs: ['--no-confirm'] });
  const port = await freePort(), fake = fakeStart(port, () => ({ status: 'done', turns: 2 }));
  let config, focused = false;
  const result = await ff.runFreefall('In Finder', { dir, keyFile, port, taskApp: 'Finder', run: fakeRun(),
    endpoint: { token: 'trial', url: 'http://127.0.0.1:1234' },
    start(command, args, options) {
      if (args.includes('serve')) {
        assert.ok(!args.includes('--no-confirm'));
        config = args[args.indexOf('--config') + 1];
        assert.equal(readFileSync(config, 'utf8'), 'confirmations = false\n');
      }
      return fake.start(command, args, options);
    },
    async refocus() {
      assert.equal(fake.calls.at(-1).params.name, 'freefall_set_mode');
      focused = true;
    } });
  assert.equal(result.code, 0, result.reason);
  assert.ok(focused);
  assert.equal(existsSync(config), false);
});

test('the target app is named only when the task prompt names it', () => {
  assert.equal(ff.targetAppFor('Finder', 'In Finder, work only in /tmp/x. Rename alpha.txt.'), 'Finder');
  assert.equal(ff.targetAppFor('Finder', 'Rename alpha.txt to renamed.txt.'), null);
  assert.equal(ff.targetAppFor('Finder', 'In Finders, rename it.'), null);
  assert.equal(ff.targetAppFor('Microsoft Word', 'In Microsoft Word, write the memo.'), 'Microsoft Word');
  assert.equal(ff.targetAppFor(undefined, 'In Finder'), null);
});

test('only the Anthropic key reaches Freefall, on Glide\'s model, with the turn cap lifted', () => {
  const env = ff.armEnv({ dir: '/arm', key: 'sk-ant-x', base: { OPENAI_API_KEY: 'o', GEMINI_API_KEY: 'g', OPENROUTER_API_KEY: 'r', LANG: 'en_US.UTF-8', HOME: '/home/me' } });
  assert.equal(env.ANTHROPIC_API_KEY, 'sk-ant-x');
  assert.equal(env.FREEFALL_PROVIDER, 'anthropic:claude-haiku-5-5');
  assert.equal(env.FREEFALL_DECIDER, 'structured:anthropic:claude-haiku-5-5');
  assert.equal(env.FREEFALL_MAX_TURNS, '100');
  assert.equal(env.HOME, '/arm/home');
  assert.equal(env.LANG, 'en_US.UTF-8');
  assert.ok(!Object.keys(env).some(key => /OPENAI|GEMINI|OPENROUTER/.test(key)));
  assert.equal(ff.armEnv({ dir: '/arm', withKey: false }).ANTHROPIC_API_KEY, undefined);
  assert.throws(() => ff.armEnv({ dir: '/arm' }), /FREEFALL_KEY_MISSING/);
});

test('extra settings cannot change the model, add a key or pass odd serve flags', () => {
  assert.deepEqual(ff.checkExtraEnv({ FREEFALL_RISK_TIMEOUT_S: '2.5' }), { FREEFALL_RISK_TIMEOUT_S: '2.5' });
  for (const bad of [{ FREEFALL_PROVIDER: 'openai:x' }, { FREEFALL_DECIDER: 'local' }, { FREEFALL_MAX_TURNS: '6' }, { OPENAI_API_KEY: 'x' },
    { FREEFALL_OPENAI_KEY: 'x' }, { FREEFALL_X: 5 }]) assert.throws(() => ff.checkExtraEnv(bad), /FREEFALL_EXTRA_ENV/);
  assert.throws(() => ff.checkSettings({ serveArgs: ['--decider', 'local'] }), /serveArgs/);
  assert.throws(() => ff.checkSettings({ serveArgs: ['a b'] }), /serveArgs/);
  assert.throws(() => ff.checkSettings({ port: 80 }), /port/);
  assert.equal(ff.checkSettings({ port: 8775, serveArgs: ['--port', '8775'] }).port, 8775);
});

test('cost estimate prices Haiku 5.5 from turns', () => {
  assert.deepEqual(ff.estimateCost({ turns: 3 }), { input: 30000, output: 1080, usd: 0.00354 });
  assert.equal(ff.estimateCost({ turns: 3, model: 'unknown' }), null);
  assert.equal(ff.measuredCost({ input: 1e6, output: 1e6 }), 0.6);
});

test('install refuses a DMG that is not the pinned bytes, before writing anything', async t => {
  const dir = join(temp(t), 'arm');
  await assert.rejects(ff.installFreefall({ dir, download: async () => Buffer.from('not it'), run: fakeRun(), platform: 'darwin' }), /CHECKSUM/);
  assert.equal(existsSync(dir), false);
  await assert.rejects(ff.installFreefall({ dir, download: async () => Buffer.from(''), run: fakeRun(), platform: 'linux' }), /needs macOS/);
});

test('install copies the app out of the pinned DMG and records hashes; a changed binary fails verification', async t => {
  const dir = join(temp(t), 'arm'), bytes = Buffer.from('fake dmg');
  const pin = { ...ff.FREEFALL_PIN, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const receipt = await ff.installFreefall({ dir, download: async url => { assert.equal(url, pin.url); return bytes; }, run: fakeRun(), pin, platform: 'darwin' });
  assert.equal(receipt.cli, 'Contents/Resources/brain/bin/freefall');
  assert.equal(receipt.client, 'Contents/MacOS/freefall-client');
  assert.equal(receipt.codesign, 'verified');
  assert.equal(existsSync(join(dir, 'mnt')) || existsSync(join(dir, pin.asset)), false);
  assert.equal(ff.verifyInstall(dir, { run: fakeRun(), pin }).ok, true);
  writeFileSync(join(dir, 'Freefall.app', receipt.cli), 'swapped');
  assert.match(ff.verifyInstall(dir, { run: fakeRun(), pin }).problems.join(), /changed since install/);
  assert.match(ff.verifyInstall(dir, { run: fakeRun({ CFBundleShortVersionString: '0.2.1' }), pin }).problems.join(), /version differs/);
  await assert.rejects(ff.installFreefall({ dir, download: async () => bytes, run: fakeRun(), pin, platform: 'darwin' }), /already has Freefall.app/);
});

test('a run needs the owner\'s spend cap and a private key file', t => {
  const { dir, keyFile } = installed(t, null);
  assert.match(ff.freefallReady({ dir, keyFile, run: fakeRun() }), /spend cap/);
  ff.writeSettings(dir, { spendCapUsd: 1 });
  assert.equal(ff.freefallReady({ dir, keyFile, run: fakeRun() }), true);
  chmodSync(keyFile, 0o644);
  assert.match(ff.freefallReady({ dir, keyFile, run: fakeRun() }), /readable by others/);
  chmodSync(keyFile, 0o600);
  ff.addArmSpend(dir, 1);
  assert.match(ff.freefallReady({ dir, keyFile, run: fakeRun() }), /reached the \$1 cap/);
});

test('MCP helpers read results by schema and status', () => {
  assert.deepEqual(ff.toolData({ content: [{ type: 'text', text: '{"task_id":"t1"}' }] }), { task_id: 't1' });
  assert.deepEqual(ff.toolData({ structuredContent: { status: 'done' } }), { status: 'done' });
  assert.deepEqual(ff.toolData({ content: [{ type: 'text', text: 'started' }] }), { text: 'started' });
  assert.throws(() => ff.toolData({ isError: true, content: [{ type: 'text', text: 'no app' }] }), /no app/);
  assert.equal(ff.findValue({ task: { id: 'x' } }, ['task_id', 'id']), 'x');
  const tool = { name: 'freefall_run_task', inputSchema: { properties: { text: {}, mode: {} }, required: ['text'] } };
  assert.deepEqual(ff.argsFor(tool, { text: 'go', mode: 'background', provider: 'p' }), { text: 'go', mode: 'background' });
  assert.throws(() => ff.argsFor(tool, { mode: 'background' }), /needs text/);
  assert.throws(() => ff.argsFor({ name: 'm', inputSchema: {} }, {}, { require: ['mode'] }), /needs mode/);
  assert.deepEqual(ff.taskIdArgs({ inputSchema: { properties: { taskId: {} } } }, 7), { taskId: 7 });
  for (const status of ['done', 'failed', 'stopped', 'stuck', 'Timed out']) assert.ok(ff.terminalStatus(status), status);
  for (const status of ['running', 'planning', undefined]) assert.ok(!ff.terminalStatus(status));
  assert.deepEqual(ff.ownInterval({ duration_ms: 4249 }), { seconds: 4.2, source: 'task status (ms)' });
  assert.deepEqual(ff.ownInterval({ started_at: '2026-12-16T00:00:00Z', ended_at: '2026-12-16T00:00:03.5Z' }), { seconds: 3.5, source: 'task status timestamps' });
  assert.equal(ff.ownInterval({}).seconds, null);
});

// A stand-in `freefall mcp` that answers newline-delimited JSON-RPC.
function fakeMcp(answer, calls) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stdin = new Writable({ write(chunk, _encoding, done) {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.id === undefined) continue;
      calls.push(message);
      child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answer(message) }) + '\n');
    }
    done();
  } });
  return child;
}
const TOOLS = [
  { name: 'freefall_run_task', inputSchema: { properties: { text: {}, mode: {}, provider: {}, decider: {} }, required: ['text'] } },
  { name: 'freefall_task_status', inputSchema: { properties: { task_id: {} }, required: ['task_id'] } },
  { name: 'freefall_stop', inputSchema: { properties: {} } },
  { name: 'freefall_set_mode', inputSchema: { properties: { mode: {} }, required: ['mode'] } },
  { name: 'freefall_observe', inputSchema: { properties: {} } },
];
const text = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  const { port } = server.address();
  await new Promise(done => server.close(done));
  return port;
}
function fakeStart(port, status) {
  const calls = [], started = [];
  const start = (command, args) => {
    started.push([command, ...args]);
    if (args.includes('serve')) {
      const server = createServer(socket => socket.destroy()).listen(port, '127.0.0.1');
      return { child: { exitCode: null }, stderr: () => '', stop: () => new Promise(done => server.close(() => done(true))) };
    }
    if (args.includes('mcp')) return { child: fakeMcp(message => {
      if (message.method === 'initialize') return { protocolVersion: '2025-06-18', capabilities: { tools: {} } };
      if (message.method === 'tools/list') return { tools: TOOLS };
      const { name } = message.params;
      if (name === 'freefall_observe') return { content: [{ type: 'image', data: '', mimeType: 'image/jpeg' }] };
      if (name === 'freefall_set_mode') return text({ mode: 'background' });
      if (name === 'freefall_run_task') return text({ task_id: 't1' });
      if (name === 'freefall_task_status') return text(status());
      return text({ ok: true });
    }, calls), stderr: () => '', stop: async () => true };
    return { child: { exitCode: null }, stderr: () => '', stop: async () => true };
  };
  return { start, calls, started };
}

test('DMG Python serves and runs MCP in fresh empty directories, with no CLI script or headless client', async t => {
  const { dir, keyFile } = installed(t, { client: 'app', spendCapUsd: 1 });
  const app = join(dir, 'Freefall.app'), brain = join(app, 'Contents/Resources/brain');
  rmSync(join(brain, 'bin/freefall'));
  rmSync(join(app, 'Contents/MacOS/freefall-client'));
  assert.throws(() => ff.writeReceipt(dir, { run: fakeRun() }), /FREEFALL_NO_CLI/);
  const python = join(brain, 'python/bin/python3');
  exec(python + '.13');
  symlinkSync('python3.13', python);
  const module = join(brain, 'python/lib/python3.13/site-packages/freefall/cli.py');
  exec(module, 'def main(): pass');
  assert.throws(() => ff.writeReceipt(dir, { run: fakeRun() }), /FREEFALL_NO_CLI/);
  writeFileSync(join(brain, 'manifest.json'), JSON.stringify({
    runtime: { python: '3.13.18' }, python: 'python/bin/python3', freefall: { version: '0.3.0' },
  }));
  ff.writeReceipt(dir, { run: fakeRun() });
  const events = [], port = await freePort(), fake = fakeStart(port, () => ({ state: 'done', outcome: 'completed', notes: ['RESULT: mug'] }));
  const dirs = [];
  const result = await ff.runFreefall('In Finder', { dir, keyFile, port, endpoint: { token: 'trial', url: 'http://127.0.0.1:1234' }, emit: event => events.push(event), run: fakeRun(), start(command, args, options) {
    assert.deepEqual(readdirSync(options.cwd), []);
    if (args.includes('serve')) {
      assert.equal(options.env.FREEFALL_ANTHROPIC_BASE_URL, 'http://127.0.0.1:1234/v1');
      assert.equal(options.env.ANTHROPIC_API_KEY, 'trial');
    } else assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
    if (args.includes('mcp')) assert.equal(options.env.FREEFALL_PORT, String(port));
    dirs.push(options.cwd);
    return fake.start(command, args);
  } });
  assert.equal(result.code, 0, result.reason);
  assert.equal(result.out.result, 'RESULT: mug');
  assert.equal(events[0].item.tool, 'freefall_run_task');
  assert.equal(new Set(dirs).size, 3);
  assert.ok(dirs.every(path => !existsSync(path)));
  const prefix = [python, '-I', '-B', '-c', 'from freefall.cli import main; raise SystemExit(main())'];
  assert.deepEqual(fake.started[0], [...prefix, 'serve', '--provider', 'anthropic:claude-haiku-5-5',
    '--decider', 'structured:anthropic:claude-haiku-5-5', '--port', String(port)]);
  assert.deepEqual(fake.started[1], [join(app, 'Contents/MacOS/Freefall'), '-autoStartBrain', 'NO',
    '-brainURL', `ws://127.0.0.1:${port}`]);
  assert.deepEqual(fake.started[2], [...prefix, 'mcp']);
  writeFileSync(module, 'changed');
  assert.equal(ff.verifyInstall(dir, { run: fakeRun() }).ok, false);
});

test('one task: Background mode, Glide\'s model, the named app, and both intervals recorded', async t => {
  const { dir, keyFile } = installed(t);
  const port = await freePort();
  let polls = 0;
  const fake = fakeStart(port, () => ++polls < 3 ? { status: 'running' } : { status: 'done', duration_ms: 4200, turns: 3, summary: 'Renamed alpha.txt' });
  const prompt = 'In Finder, work only in /tmp/f. Rename alpha.txt to renamed.txt. Leave the fixture window open.';
  const result = await ff.runFreefall(prompt, { dir, keyFile, taskApp: 'Finder', port, start: fake.start, run: fakeRun() });
  assert.equal(result.code, 0, result.reason);
  assert.equal(result.groupClean, true);
  assert.equal(result.out.result, 'Renamed alpha.txt');
  assert.equal(result.out.num_turns, 3);
  assert.ok(result.agentSeconds >= 0.2 && result.agentSeconds < 5, String(result.agentSeconds));
  assert.equal(result.agentTiming.startupIncluded, false);
  assert.deepEqual(result.ownInterval, { seconds: 4.2, source: 'task status (ms)' });
  assert.ok(result.armSeconds >= result.agentSeconds);
  assert.deepEqual(result.out.modelUsage, {});
  assert.equal(result.freefall.costSource, 'estimate from turns');
  assert.equal(result.freefall.costUsd, 0.00354);
  assert.equal(ff.spent(dir), 0.00354);
  const [serve, client, mcp] = fake.started;
  assert.deepEqual(serve.slice(1), ['serve', '--provider', 'anthropic:claude-haiku-5-5', '--decider', 'structured:anthropic:claude-haiku-5-5', '--port', String(port)]);
  assert.deepEqual(client.slice(1), ['connect', '--brain', `ws://127.0.0.1:${port}`, '--mode', 'background', '--target-app', 'Finder']);
  assert.deepEqual(mcp.slice(1), ['mcp']);
  const run = fake.calls.find(call => call.params?.name === 'freefall_run_task').params.arguments;
  assert.deepEqual(run, { text: prompt, mode: 'background', provider: 'anthropic:claude-haiku-5-5', decider: 'structured:anthropic:claude-haiku-5-5' });
  assert.deepEqual(fake.calls.find(call => call.params?.name === 'freefall_set_mode').params.arguments, { mode: 'background' });
  assert.ok(!fake.calls.some(call => call.params?.name === 'freefall_stop'));
  assert.equal(result.freefall.targetApp, 'Finder');
});

test('a task that never ends is stopped at the harness timeout and fails', async t => {
  const { dir, keyFile } = installed(t);
  const port = await freePort();
  const fake = fakeStart(port, () => ({ status: 'running' }));
  const result = await ff.runFreefall('Rename alpha.txt.', { dir, keyFile, taskApp: 'Finder', port, start: fake.start, run: fakeRun(), timeoutMs: 400 });
  assert.equal(result.code, 1);
  assert.equal(result.timedOut, true);
  assert.equal(result.agentSeconds, null);
  assert.match(result.reason, /timeout/);
  assert.ok(fake.calls.some(call => call.params?.name === 'freefall_stop'));
  assert.ok(!fake.started[1].includes('--target-app'), 'the prompt does not name Finder');
  assert.match(result.freefall.costSource, /turns not reported \(priced as 15\)/);
  assert.equal(result.freefall.costUsd, ff.estimateCost({ turns: 15 }).usd);
});

test('a failed Freefall status fails the run with its reason; a busy port refuses before starting', async t => {
  const { dir, keyFile } = installed(t);
  const port = await freePort();
  const fake = fakeStart(port, () => ({ status: 'stuck', reason: 'repeated actions' }));
  const result = await ff.runFreefall('In Finder, rename it.', { dir, keyFile, taskApp: 'Finder', port, start: fake.start, run: fakeRun() });
  assert.equal(result.code, 1);
  assert.match(result.reason, /ended stuck: repeated actions/);
  const busy = createServer().listen(port, '127.0.0.1');
  t.after(() => busy.close());
  await new Promise(done => busy.once('listening', done));
  const refused = fakeStart(port, () => ({ status: 'done' }));
  const blocked = await ff.runFreefall('In Finder, rename it.', { dir, keyFile, taskApp: 'Finder', port, start: refused.start, run: fakeRun() });
  assert.match(blocked.reason, /FREEFALL_PORT_BUSY/);
  assert.equal(refused.started.length, 0);
});

test('setup options and the dry run report pending owner steps without failing', async t => {
  const dir = join(temp(t), 'arm');
  assert.deepEqual(parseArgs(['--settings', '--dir', dir, '--spend-cap-usd', '5', '--port', '8775', '--serve-arg', '--port', '--serve-arg', '8775']),
    { mode: 'settings', dir, spendCapUsd: 5, port: 8775, serveArgs: ['--port', '8775'], extraEnv: {} });
  assert.throws(() => parseArgs(['--spend-cap-usd', '0']), /positive/);
  assert.throws(() => parseArgs(['--dry-run', '--install']), /choose one/);
  assert.throws(() => parseArgs(['--extra-env', 'FREEFALL_PROVIDER=openai:x']), /arm sets/);
  const result = await dryRun({ dir, run: () => { throw Error('no processes'); }, open: async () => false });
  const status = Object.fromEntries(result.checks.map(check => [check.name, check.status]));
  assert.equal(result.ok, true);
  assert.equal(status.install, 'pending');
  assert.equal(status['spend cap'], 'pending');
  assert.equal(status['same model as Glide'], 'ok');
  assert.equal(result.plan.target, 'Finder');
  assert.equal(existsSync(dir), false, 'the dry run writes nothing');
  const busy = await dryRun({ dir, run: () => { throw Error('no processes'); }, open: async () => true });
  assert.equal(busy.ok, false);
  assert.match(busy.checks.find(check => check.name === 'brain port').detail, /busy/);
  assert.equal(ownerSteps({ dir }).length, 6);
  assert.match(ownerSteps({ dir, client: 'app' })[3], /Freefall.app/);
});

test('Freefall stops a running task at its cap and records the last observed usage', async t => {
  const { dir, keyFile } = installed(t, { spendCapUsd: 5 });
  ff.addArmSpend(dir, 4.97);
  const endpoint = { token: 'trial', url: 'http://127.0.0.1:1234', costUsd: 0 };
  const port = await freePort();
  let polls = 0;
  const fake = fakeStart(port, () => {
    endpoint.costUsd = ++polls * 0.015;
    return { status: 'running', turns: polls };
  });
  const result = await ff.runFreefall('In Finder', { dir, keyFile, port, endpoint, start: fake.start, run: fakeRun(), timeoutMs: 1000 });
  assert.equal(result.code, 1);
  assert.equal(result.reason, 'FREEFALL_CAP');
  assert.equal(result.freefall.costSource, 'stream');
  assert.equal(result.freefall.capReached, true);
  assert.equal(result.freefall.stoppedTask, true);
  assert.equal(polls, 2);
  assert.equal(ff.spent(dir), 5);
});

test('an acknowledged Freefall request denied at the provider is a zero reported usage fault', async t => {
  const { dir, keyFile } = installed(t);
  const port = await freePort(), fake = fakeStart(port, () => ({ status: 'failed' }));
  const endpoint = { token: 'trial', url: 'http://127.0.0.1:1234', costUsd: 0, providerFault: 'Messages HTTP 429' };
  const result = await ff.runFreefall('In Finder', { dir, keyFile, port, endpoint, start: fake.start, run: fakeRun() });
  assert.equal(result.code, 1);
  assert.equal(result.harnessFault, 'Messages HTTP 429');
  assert.equal(result.freefall.submitted, true);
  assert.equal(result.freefall.costSource, 'no-reported-usage');
  assert.equal(result.freefall.costUsd, 0);
  assert.equal(ff.spent(dir), 0);
});
