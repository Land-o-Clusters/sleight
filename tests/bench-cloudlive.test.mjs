import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cloudPlan, cloudPermission, driveClaude, eventAudit, reapCloudLock, runCloud } from '../bench/cloudlive.mjs';
import { executeRealTask } from '../bench/real-run.mjs';
import { runDriver } from '../bench/driver.mjs';
import { startupPlan } from '../plugins/sleight/lib/setup.mjs';

const key = 'sk-ant-test-cloud-only';
const model = 'claude-haiku-5-5';
const host = { PATH: '/bin:/usr/bin', ANTHROPIC_API_KEY: key, CLAUDE_CODE_OAUTH_TOKEN: 'host-oauth',
  CLAUDE_CONFIG_DIR: '/host/config', CLAUDECODE: 'host-session', CLAUDE_OTHER: 'host-other',
  ANTHROPIC_AUTH_TOKEN: 'host-token', ANTHROPIC_BASE_URL: 'host-url', SLEIGHT_RUNTIME: 'engine' };
const shell = (args, env = host) => spawnSync('/bin/bash', ['bench/cloudlive.sh', ...args],
  { env, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL' });
const server = 'plugin:sleight:computer';
const plan = cloudPlan(join(tmpdir(), 'test-cloud'), '/tmp/claude', host);
const init = { type: 'system', subtype: 'init', model, apiKeySource: 'ANTHROPIC_API_KEY', claude_code_version: '2.1.352',
  mcp_servers: [{ name: server, status: 'connected' }], tools: ['mcp__plugin_sleight_computer__js'],
  plugins: [{ name: 'sleight', path: plan.plugin }] };
const assistant = { type: 'assistant', message: { model, content: [{ type: 'text', text: key }] } };
const usage = { inputTokens: 10000, outputTokens: 4000, cacheReadInputTokens: 100000,
  cacheCreationInputTokens: 5000, webSearchRequests: 0, costUSD: 0.30, contextWindow: 200000,
  maxOutputTokens: 128000, thinkingTokens: 756, canonicalModel: model, provider: 'firstParty', costBasis: 'list' };
const out = { type: 'result', subtype: 'success', result: key, num_turns: 6, total_cost_usd: 0.30, modelUsage: { [model]: usage } };
const stream = rows => rows.map(row => JSON.stringify(row) + '\n').join('');

test('dry run needs neither Node nor a key and describes the actual isolated command', async () => {
  const dry = shell(['--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(shell(['--dry-run'], { PATH: '/bin' }).stdout, dry.stdout);
  assert.doesNotMatch(dry.stdout + dry.stderr, /sk-ant-|host-|\/host\//);
  assert.match(dry.stdout, /node-v26\.12\.1-darwin-arm64\.tar\.gz/);
  assert.match(dry.stdout, /https:\/\/claude.ai\/install.sh.*\n  \/bin\/bash install.sh 2\.1\.352/);
  const spec = JSON.parse(dry.stdout.slice(dry.stdout.indexOf('{')));
  const expand = s => s.replaceAll('<checkout>', plan.env.BENCH_ROOT).replaceAll('<run>', plan.run);
  assert.deepEqual(spec.command.slice(3).map(expand), plan.args);
  assert.equal(plan.args[plan.args.indexOf('--model') + 1], model);
  assert.equal(plan.args[plan.args.indexOf('--plugin-dir') + 1], plan.plugin);
  assert.equal(plan.args[plan.args.indexOf('--tools') + 1], '');
  assert.ok(!plan.args.includes('--strict-mcp-config'));
  assert.equal(plan.task.id, 'textedit-edit');
  assert.equal(plan.env.BENCH_WORLD_TASKS, '["textedit-edit"]');
  assert.equal(plan.env.CLAUDE_CONFIG_DIR, plan.run + '/config');
  assert.equal(plan.env.SLEIGHT_RUNTIME, 'own');
  assert.deepEqual(Object.keys(plan.mcpConfig.mcpServers), [server]);
  const mcp = plan.mcpConfig.mcpServers[server];
  assert.equal([mcp.command, ...mcp.args].join(' '), expand(spec.serverCommand));
  assert.equal(mcp.env.SLEIGHT_RUNTIME, 'own');
  assert.equal(mcp.env.SLEIGHT_TRACE, plan.env.SLEIGHT_TRACE);
  assert.doesNotMatch(JSON.stringify(plan), /sk-ant-|host-|\/host\//);
  for (const path of ['log', 'receipt', 'result', 'fixture', 'cwd']) assert.equal(plan[path], join(plan.run, spec[path]));
  const startup = await startupPlan({ env: mcp.env, platform: 'darwin', exists: () => false });
  assert.equal(startup.primary, 'own');
  assert.ok(!startup.routed);
});

test('absent and malformed keys fail before the first bootstrap command even with competing logins', async () => {
  for (const value of [undefined, '', ' ', 'bad-key', key + '\nsecret']) {
    const env = { ...host, ANTHROPIC_API_KEY: value };
    const refusal = shell(['--live'], env);
    assert.equal(refusal.status, 64);
    assert.equal(refusal.stdout, '');
    assert.equal(refusal.stderr, 'A valid ANTHROPIC_API_KEY environment variable is required\n');
    await assert.rejects(runCloud(plan, value), /ANTHROPIC_API_KEY required/);
  }
  assert.equal(shell(['--dry-run', '--live']).status, 64);
});

function audit(rows, preflight = false) {
  let stopped = false;
  const a = eventAudit(plan, preflight, () => { stopped = true; });
  for (const byte of Buffer.from(stream(rows))) a.append(Buffer.from([byte]));
  return { ...a.finish(), stopped };
}

test('abort discovery at init, require the key in both streams and reject ambiguous catalogs', () => {
  assert.equal(audit([init], true).stopped, true);
  assert.equal(audit([init], true).refusal, undefined);
  for (const apiKeySource of [undefined, null, 'none', 'oauth', 'ANTHROPIC_AUTH_TOKEN', key]) {
    const altered = { ...init, apiKeySource };
    for (const a of [audit([altered], true), audit([altered, assistant, out])]) {
      assert.equal(a.stopped, true);
      assert.equal(a.refusal, 'credential source');
      assert.ok(!JSON.stringify(a).includes(key));
    }
  }
  for (const rows of [[], [init, init], [{ ...init, plugins: [] }], [{ ...init, tools: [] }],
    [{ ...init, authMethod: 'claude.ai' }], [{ ...init, claude_code_version: '2.1.289' }],
    [{ ...init, mcp_servers: [{ name: server, status: 'failed' }] }],
    [{ ...init, mcp_servers: [...init.mcp_servers, { name: 'extra', status: 'connected' }] }]])
    assert.ok(audit(rows, true).refusal);
});

test('the real stream driver cancels and collects an offline Node probe at init', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cloudlive-probe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = cloudPlan(dir, '/unused', host);
  p.cwd = dir;
  const response = await driveClaude(p, key, { permissionCheck: async () => false,
    driver: (_cmd, _args, options) => runDriver(process.execPath, ['-e',
      `console.log(JSON.stringify(${JSON.stringify(init)})); setTimeout(() => process.exit(1), 5000)`], options) });
  assert.equal(response.code, 0);
  assert.equal(response.cancelled, true);
  assert.equal(response.groupClean, true);
  assert.equal(response.audit.refusal, undefined);
});

test('require actual Haiku replies and reject any foreign model, including usage-only ids', () => {
  assert.deepEqual(audit([init, assistant, out]).models, [model]);
  const other = 'claude-sonnet-5-5';
  for (const rows of [[init, out], [init, assistant], [init, assistant, out, out],
    [{ ...init, model: other }, assistant, out], [init, { type: 'assistant', message: { model: other } }, out],
    [init, assistant, { ...out, modelUsage: { [model]: { canonicalModel: other } } }],
    [init, assistant, { ...out, modelUsage: { [model]: {}, [other]: {} } }]])
    assert.ok(audit(rows).refusal);
});

test('cloud dialog observer checks only authorization titles and rejects broken inventories', async () => {
  const run = titles => async (cmd, args) => {
    if (cmd === '/usr/bin/pgrep') {
      assert.deepEqual(args, ['-x', 'UserNotificationCenter']);
      return { stdout: '123\n' };
    }
    assert.equal(cmd, '/usr/bin/osascript');
    assert.deepEqual(args.slice(-2), ['123', 'stop-on-live-hold']);
    return { stdout: JSON.stringify({ titles }) };
  };
  assert.equal(await cloudPermission(run([])), false);
  assert.equal(await cloudPermission(run([''])), true);
  await assert.rejects(cloudPermission(run(null)));
});

// Keep the real bench lifecycle, file check, window grade and trace reader.
// All app-facing callbacks, input release, process launches and locks are fakes.
async function simulate(t, { credential, content = 'alpha delta gamma', end = 'closed', trace = true, usage = out, changeKey,
  setup, cleanup } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cloudlive-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = cloudPlan(dir, '/test/claude', host);
  const calls = [];
  Object.assign(p.task, { setup: setup ?? p.task.prepare, cleanup: cleanup ?? (async () => {}), observeEnd: () => end });
  const build = 'a'.repeat(64), binarySha256 = 'b'.repeat(64);
  const runtimeReceipt = { driverVersion: '2', driverSourceBuild: build, driverBuild: binarySha256,
    ping: { protocol: 'sleight.driver/1', apiVersion: 2, build } };
  const driver = async (command, args, options) => {
    const probe = args[1] === 'hi';
    calls.push(probe ? 'probe' : 'task');
    assert.equal(command, p.claude);
    assert.equal(options.env.ANTHROPIC_API_KEY, key);
    assert.doesNotMatch(JSON.stringify([args, options.env]), /host-|\/host\//);
    assert.ok(!args.join(' ').includes(key));
    const override = probe ? credential : changeKey;
    options.onStdout(Buffer.from(stream([{ ...init, ...(override && { apiKeySource: override }) }])));
    if (probe || trace) writeFileSync(join(p.env.SLEIGHT_TRACE, 'trace-123.jsonl'), stream([
      { direction: 'call-received', msg: { id: 1, params: { name: 'js' } } },
      { direction: 'to-client', msg: { id: 1, result: { runtimeReceipt } } },
    ]));
    if (probe) {
      assert.ok(options.signal.aborted);
      return { groupClean: true, cancelled: true, code: null, stderr: key };
    }
    options.onStdout(Buffer.from(stream([assistant, usage])));
    const target = args[1].match(/\/[^ ]+-edit\.txt/)[0];
    assert.equal(readFileSync(target, 'utf8'), 'alpha beta gamma\n');
    writeFileSync(target, content);
    return { groupClean: true, code: 0, out: usage, stderr: key };
  };
  const result = await runCloud(p, key, {
    lock: async () => Object.assign(async () => calls.push('release'), { keep: async () => calls.push('keep') }),
    prepare: async () => ({ status: 'ready', build, binarySha256 }),
    permissionCheck: async () => false,
    execute: (task, ctx, options) => {
      ctx.releaseInput = async () => {};
      return executeRealTask(task, ctx, options);
    },
    drive: (plan, credential, options) => driveClaude(plan, credential, { ...options, driver }),
  });
  for (const file of [p.receipt, p.log, p.result, join(dir, 'settings.json'), join(dir, 'mcp.json')])
    assert.doesNotMatch(readFileSync(file, 'utf8'), /sk-ant-|host-|\/host\//);
  assert.deepEqual(JSON.parse(readFileSync(p.result)), JSON.parse(JSON.stringify(result)));
  return { result, calls };
}

test('one graded attempt records elapsed time, cost, turns, observed ids and verified serving identity', async t => {
  const { result, calls } = await simulate(t);
  assert.deepEqual(calls, ['probe', 'task', 'release']);
  assert.equal(result.passed, true, result.failure);
  assert.equal(result.turns, 6);
  assert.equal(result.total_cost_usd, 0.005);
  assert.equal(result.cost_usd, 0.005);
  assert.equal(result.reported_cost_usd, 0.30);
  assert.deepEqual(result.modelUsage, out.modelUsage);
  assert.ok(Number.isFinite(result.seconds));
  assert.deepEqual(result.models, [model]);
  assert.equal(result.runtimeReceiptStatus.status, 'verified');
  assert.equal(result.glideBuildCheck.status, 'match');
});

test('a login preflight never reaches fixture setup or task, changed task auth fails too', async t => {
  const { result, calls } = await simulate(t, { credential: 'none' });
  assert.deepEqual(calls, ['probe', 'release']);
  assert.equal(result.failure, 'credential source');
  assert.equal((await simulate(t, { changeKey: 'none' })).result.passed, false);
});

test('a successful Claude exit cannot replace either bench grade, cost evidence or the Glide trace', async t => {
  for (const options of [{ content: 'wrong' }, { end: 'retained' }, { trace: false }, { usage: { ...out, total_cost_usd: null } }]) {
    const { result } = await simulate(t, options);
    assert.equal(result.passed, false);
    if (options.trace === false) assert.equal(result.runtimeReceiptStatus.observations, 0);
    if (!options.usage) assert.equal(result.total_cost_usd, 0.005);
  }
});

test('all downloads, the installer and the whole run have explicit deadlines', () => {
  const dry = shell(['--dry-run']).stdout;
  const curls = dry.split('\n').filter(line => line.includes('/usr/bin/curl'));
  assert.equal(curls.length, 3);
  for (const cmd of curls) {
    assert.match(cmd, /--connect-timeout 30\b/);
    assert.match(cmd, /--max-time 600\b/);
  }
  assert.match(dry, /installer 600s.*overall 1800s/);
});

test('unpriced or incomplete usage never falls back to CLI dollars', async t => {
  for (const modelUsage of [undefined, {}, { [model]: {} }, { [model]: { ...usage, outputTokens: -1 } }]) {
    const { result } = await simulate(t, { usage: { ...out, modelUsage } });
    assert.equal(result.total_cost_usd, null);
    assert.equal(result.reported_cost_usd, 0.30);
    assert.equal(result.passed, false);
  }
});

test('failed cleanup releases the cloud lock and reports why', async t => {
  const { result, calls } = await simulate(t, { cleanup: () => { throw Error('exit unconfirmed'); } });
  assert.deepEqual(calls, ['probe', 'task', 'release']);
  assert.equal(result.passed, false);
  assert.equal(result.stage, 'cleanup');
  assert.match(result.error, /exit unconfirmed/);
});

test('failure reports stage and sanitized cause in result and receipt', async t => {
  const { result } = await simulate(t, { setup: () => { throw Error('launch denied ' + key); } });
  for (const record of [result, JSON.parse(readFileSync(result.receipt))]) {
    assert.equal(record.stage, 'fixture');
    assert.match(record.error, /launch denied/);
    assert.doesNotMatch(record.error, /sk-ant/);
  }
});

test('the cloud observer never requests System Events or normal fixture quit', async t => {
  const { cloudTextEditTask } = await import('../bench/cloudlive.mjs');
  assert.equal(typeof cloudTextEditTask, 'function');
  const dir = mkdtempSync(join(tmpdir(), 'cloudlive-observe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = { dir, nonce: '12345678', windowLeases: [] }, calls = [];
  const lease = { setupCase: 'cold-launch', running: false, pid: 123, bundle: 'com.apple.TextEdit',
    processStartedAtMs: Date.now() + 1000, diagnostics: {}, close: () => assert.fail(), quit: () => assert.fail() };
  const task = cloudTextEditTask(plan.task, {
    observe: async (ctx, request, { launch }) => {
      ctx.windowLeases.push(lease);
      await launch((owned = true) => assert.equal(owned, false));
      return lease;
    },
    execute: async (cmd, args) => { calls.push(cmd); if (cmd === '/usr/bin/osascript') {
      const source = readFileSync(args[2], 'utf8');
      assert.doesNotMatch(source, /System Events|\bApplication\(/);
      assert.match(source, /kill/);
    } },
    exited: async () => true,
  });
  await task.setup(ctx);
  await task.cleanup?.(ctx);
  await ctx.disposeResources();
  assert.deepEqual(calls, ['/usr/bin/open', '/usr/bin/osascript']);
  assert.equal(lease.diagnostics.appQuit, true);
});

test('an already running TextEdit is never opened or signaled', async t => {
  const { cloudTextEditTask } = await import('../bench/cloudlive.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'cloudlive-warm-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = { dir, nonce: '12345678', windowLeases: [{ running: true, setupCase: 'already-running' }] };
  const task = cloudTextEditTask(plan.task, {
    observe: (_ctx, _req, { launch }) => launch(() => assert.fail()),
    execute: () => assert.fail(),
  });
  await assert.rejects(task.setup(ctx), /must be closed/);
  assert.equal(ctx.disposeResources, undefined);
});

test('real fixture protocol observes without dialog authority and collects before signal even on a prompt', async t => {
  const { cloudTextEditTask } = await import('../bench/cloudlive.mjs');
  const { openFixture } = await import('../bench/real-fixture.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'cloudlive-protocol-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = { dir, nonce: '12345678' }, calls = [], controller = new AbortController();
  let send;
  const run = async (cmd, args, { signal, onStdout }) => {
    assert.equal(cmd, '/usr/bin/osascript');
    assert.equal(JSON.parse(args.at(-1)).mode, 'document');
    send = onStdout;
    send(stream([{ stage: 'identified', running: false, setupCase: 'cold-launch' }, { stage: 'armed', running: false }]));
    await once(signal, 'abort');
    calls.push('collected');
    return { groupClean: true, exit: { code: null } };
  };
  const task = cloudTextEditTask(plan.task, {
    observe: (ctx, req, options) => openFixture(ctx, req, { ...options, run, open: () => assert.fail() }),
    execute: async (cmd, args) => {
      if (cmd === '/usr/bin/open') {
        calls.push('opened');
        send(stream([{ stage: 'ready', pid: 123, processStartedAtMs: Date.now(), bundle: 'com.apple.TextEdit' }]));
      } else {
        assert.equal(cmd, '/usr/bin/osascript');
        assert.match(args[2], /cloudlive-stop\.js$/);
        calls.push('signal');
      }
    },
    exited: async () => true,
  });
  const row = await executeRealTask(task, ctx, { lockHeld: true, signal: controller.signal,
    permissionCheck: async () => false, stop: () => controller.abort(),
    drive: async () => {
      const control = JSON.parse(readFileSync(join(dir, 'window-0-control.json')));
      assert.equal(control.launched, false);
      ctx.onAppDialog({ app: 'TextEdit', category: 'permission' });
      return { code: 1, groupClean: true };
    } });
  assert.equal(row.passed, false);
  assert.equal(row.appDialog?.category, 'permission');
  assert.deepEqual(calls, ['opened', 'collected', 'signal']);
});

test('a shell-only TERM reaches Node and releases its temporary lock before bootstrap removal', async t => {
  assert.ok(readFileSync('bench/cloudlive.sh', 'utf8').includes('exec /usr/bin/perl'));
  const dir = mkdtempSync(join(tmpdir(), 'cloudlive-signal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bootstrap'));
  const worker = `
    import { acquireLiveLock } from './bench/live-lock.mjs';
    import { cloudPlan, runCloud } from './bench/cloudlive.mjs';
    import { existsSync, writeFileSync } from 'node:fs';
    const dir = process.argv[1];
    const controller = new AbortController();
    process.once('SIGTERM', () => controller.abort());
    const plan = cloudPlan(dir, '/unused', { PATH: '/bin' });
    const row = await runCloud(plan, 'sk-ant-test-only', {
      controller, lock: () => acquireLiveLock(dir + '/lock'),
      prepare: ({signal}) => new Promise((_, reject) => {
        const timer = setTimeout(() => reject(Error('signal missed')), 10000);
        signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); });
        console.log('ready');
      }),
    });
    if (row.stage === 'Glide preparation' && existsSync(dir + '/bootstrap')) writeFileSync(dir + '/stopped', 'yes');`;
  const child = spawn('/bin/bash', ['-c', 'exec /usr/bin/perl -e "$1" "${@:2}"', '_',
    'require "./bench/cloudlive.pl"; my $dir = shift; exit supervise($dir, 15, sub { step("node", 15, @ARGV); });',
    dir, process.execPath, '--input-type=module', '-e', worker, dir], { timeout: 20000 });
  const done = once(child, 'close');
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  child.stdout.on('data', data => { if (String(data).includes('ready')) child.kill('SIGTERM'); });
  const [code] = await done;
  assert.equal(code, 143, stderr);
  assert.equal(existsSync(join(dir, 'stopped')), true, stderr);
  assert.equal(existsSync(join(dir, 'lock')), false);
  assert.equal(existsSync(join(dir, 'bootstrap')), false);
});

test('an installer stall and a shorter overall deadline both terminate a stubborn offline worker', t => {
  for (const [budget, limit] of [[2, 0.15], [0.6, 10]]) {
    const dir = mkdtempSync(join(tmpdir(), 'cloudlive-clock-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'bootstrap'));
    const child = spawnSync('/usr/bin/perl', ['-e',
      'require "./bench/cloudlive.pl"; my ($dir, $budget, $limit) = splice @ARGV, 0, 3; exit supervise($dir, $budget, sub { step("installer", $limit, @ARGV); });',
      dir, String(budget), String(limit), '/usr/bin/perl', '-e', '$SIG{TERM}="IGNORE"; sleep 8;'],
    { timeout: 5000, killSignal: 'SIGKILL', encoding: 'utf8' });
    assert.equal(child.status, 124, child.stderr);
    const failure = JSON.parse(readFileSync(join(dir, 'result.json')));
    assert.equal(JSON.parse(child.stdout).result, join(dir, 'result.json'));
    assert.equal(failure.stage, 'installer');
    assert.equal(failure.error, 'deadline exceeded');
    assert.equal(existsSync(join(dir, 'bootstrap')), false);
  }
});

test('an abruptly dead Node leaves only its own exact live lock eligible for reclamation', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cloudlive-dead-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, 'lock');
  const runner = fileURLToPath(new URL('../bench/cloudlive.mjs', import.meta.url));
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { acquireLiveLock } from './bench/live-lock.mjs';
     const prior = process.listeners('exit');
     await acquireLiveLock(process.argv[2]);
     for (const cb of process.listeners('exit')) if (!prior.includes(cb)) process.off('exit', cb);`, runner, lock],
  { timeout: 5000, killSignal: 'SIGKILL' });
  assert.equal(child.status, 0, String(child.stderr));
  reapCloudLock(child.pid + 1, lock);
  assert.equal(existsSync(lock), true);
  reapCloudLock(child.pid, lock);
  assert.equal(existsSync(lock), false);
});

test('the signal helper checks the pid, launch date and bundle again immediately before SIGTERM', () => {
  const code = readFileSync('bench/cloudlive-stop.js', 'utf8');
  const calls = [];
  const app = { isNil: () => false, processIdentifier: 42, bundleIdentifier: 'com.apple.TextEdit',
    launchDate: { isNil: () => false, timeIntervalSince1970: 1234 } };
  const run = overrides => runInNewContext(code + '\nrun(["42", "1234000"])', {
    ObjC: { import() {}, bindFunction() {}, unwrap: value => value },
    $: { NSRunningApplication: { runningApplicationWithProcessIdentifier: () => ({ ...app, ...overrides }) },
      kill: (...args) => { calls.push(args); return 0; } },
  });
  for (const changed of [{ bundleIdentifier: 'other' }, { processIdentifier: 43 },
    { launchDate: { ...app.launchDate, timeIntervalSince1970: 1235 } }])
    assert.throws(() => run(changed), /identity changed/);
  run({ isTerminated: true });
  assert.deepEqual(calls, []);
  run({});
  assert.deepEqual(calls, [[42, 15]]);
});
