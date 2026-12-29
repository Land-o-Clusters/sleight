import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudBrowserAgent, cloudMeter } from '../bench/cloud-slot.mjs';
import * as debit from '../bench/cloud-slot.mjs';
import { checkMDN, desktopHelper, installFirefox } from '../bench/cloud-setup.mjs';
import { cloudPlan, runCloud } from '../bench/cloudlive.mjs';
import { parseArgs, runBank } from '../bench/release-ab/v200/queue.mjs';
import { execute, invocation, childEnv, ROOT } from '../bench/release-ab/v200/runner.mjs';
import { plan as schedule } from '../bench/release-ab/v200/plan.mjs';
import { classify, slotFacts } from '../bench/release-ab/v200/slot.mjs';
import * as safari from '../bench/fowl/safari-browser.mjs';
import { launchRealBrowser, realBrowserPlan } from '../bench/fowl/real-browser.mjs';
import { realGatePlan } from '../bench/fowl/real-gate.mjs';
import * as firefox from '../bench/fowl/firefox-browser.mjs';

const key = 'sk-ant-fake-offline';
const proxy = 'http://10.112.0.1:80';
const host = { PATH: process.env.PATH, HTTPS_PROXY: proxy, no_proxy: 'internal', ANTHROPIC_API_KEY: key,
  CLAUDE_CODE_OAUTH_TOKEN: 'secret', NODE_DEBUG: 'child_process', ALL_PROXY: 'unwanted' };
const temp = t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'bench-cloud-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const shell = args => spawnSync('/bin/bash', ['bench/cloudlive.sh', ...args], {
  env: host, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
const options = out => parseArgs(['--cloud', '--auth', 'api-env', '--out', out, '--owner-away-file', join(out, 'away')], true);
const row = { kind: 'native-haiku', task: 'textedit-edit', side: 'G', runtimeEnv: 'own' };

test('CLD1 only approved proxy variables survive and both bypass lists protect local sites', t => {
  const plan = cloudPlan(temp(t), '/fake/claude', host);
  assert.equal(plan.env.HTTPS_PROXY, proxy);
  for (const name of ['NO_PROXY', 'no_proxy']) for (const entry of ['internal', 'localhost', '127.0.0.1', '::1', '169.254.0.0/16', '10.112.0.1', '.local'])
    assert.ok(plan.env[name].split(',').includes(entry));
  assert.doesNotMatch(JSON.stringify(plan), /sk-ant-|secret|NODE_DEBUG|ALL_PROXY/);
});

test('CLD3 desktop guard classifies covers and prompts offline', { skip: process.platform !== 'darwin' }, async t => {
  const home = temp(t);
  const helper = await desktopHelper({ home });
  const result = spawnSync(helper, ['--self-test'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'ok');
  await firefox.prepareFirefoxQuit({ home, cloud: true });
});

test('CLD3 Firefox verifies signed arm64 release, detaches on failure, refuses bad checksums', async t => {
  const dir = temp(t), checksum = 'a'.repeat(64);
  for (const failure of ['checksum', 'copy', null]) {
    const calls = [];
    const opts = { exists: () => false, digest: async () => failure === 'checksum' ? 'bad' : checksum,
      run: async (cmd, args, timeout) => {
        calls.push([cmd, ...args].join(' '));
        assert.ok(timeout > 0 && timeout <= 420000);
        if (cmd.endsWith('curl')) {
          assert.ok(args.includes('--retry-all-errors'));
          return checksum + '  mac/en-US/Firefox 161.0.1.dmg';
        }
        if (cmd.endsWith('plutil')) return '161.0.1';
        if (cmd.endsWith('ditto') && failure === 'copy') throw Error('copy');
      } };
    if (failure) await assert.rejects(installFirefox(dir, opts), failure === 'copy' ? /copy/ : /CHECKSUM_MISMATCH/);
    else await installFirefox(dir, opts);
    if (failure === 'checksum') assert.equal(calls.length, 2);
    else {
      assert.match(calls.at(-1), /hdiutil detach/);
      assert.match(calls.join('\n'), /lipo -verify_arch arm64.*\n.*codesign --verify.*org.mozilla.firefox.*\n.*ditto/);
      if (!failure) assert.match(calls.at(-2), /xattr -dr com.apple.quarantine/);
    }
  }
});
test('CLD3 MDN precheck bounds proxy retries and suppresses diagnostics', async () => {
  let checked;
  await assert.rejects(checkMDN({ run: async (cmd, args, timeout) => {
    checked = [cmd, args, timeout]; throw Error(key);
  } }), { message: 'SETUP_MDN_UNAVAILABLE' });
  assert.equal(checked[0], '/usr/bin/curl');
  assert.ok(checked[1].includes('--retry-max-time') && checked[2] <= 40000);
});

test('CLD2 Claude alone receives the env key, stream provenance and metering stay mandatory', async t => {
  const model = 'claude-haiku-5-5', name = 'plugin:sleight:computer';
  const config = temp(t);
  const plan = { command: '/fake/claude', args: ['-p', 'fixture'], env: { HTTPS_PROXY: proxy, CLAUDE_CONFIG_DIR: config },
    mcpConfig: { mcpServers: { [name]: { env: { ANTHROPIC_API_KEY: '' } } } } };
  const init = { type: 'system', subtype: 'init', model, apiKeySource: 'ANTHROPIC_API_KEY', claude_code_version: '2.1.352',
    plugins: [{ name: 'sleight', path: join(ROOT, 'plugins/sleight') }], mcp_servers: [{ name, status: 'connected' }],
    tools: ['mcp__plugin_sleight_computer__js'] };
  const usage = { inputTokens: 10000, outputTokens: 4000, cacheReadInputTokens: 100000, cacheCreationInputTokens: 5000 };
  const stream = (start = init, counters = usage) => [start, { type: 'assistant', message: { model } },
    { type: 'result', result: key, total_cost_usd: .30, modelUsage: { [model]: counters } }].map(e => JSON.stringify(e)).join('\n') + '\n';
  const drive = text => {
    debit.allowCloudCall(config);
    return cloudBrowserAgent(plan, key, { signal: new AbortController().signal }, async (cmd, args, opts) => {
      assert.equal(debit.unusedCloudCall(config), false);
      assert.equal(opts.env.ANTHROPIC_API_KEY, key);
      assert.equal(opts.env.HTTPS_PROXY, proxy);
      assert.doesNotMatch(JSON.stringify([cmd, args, plan]), /sk-ant-/);
      opts.onStdout(Buffer.from(text));
      return { stdout: text, stderr: key, groupClean: true };
    }, async () => false);
  };
  debit.allowCloudCall(config);
  await assert.rejects(cloudBrowserAgent(plan, key, {}, async () => { throw Error(key); }, async () => false),
    { message: 'CLOUD_DRIVER_UNCOLLECTED', groupClean: false });
  assert.equal(debit.unusedCloudCall(config), false);
  const result = await drive(stream());
  assert.doesNotMatch(JSON.stringify(result), /sk-ant-/);
  assert.equal(cloudMeter(result.stdout).cost_usd, .005);
  assert.throws(() => cloudMeter(stream(init, {})), /CLOUD_COST_UNVERIFIED/);
  for (const change of [{ apiKeySource: 'oauth' }, { apiKeySource: undefined }, { claude_code_version: undefined },
    { claude_code_version: '2.1.289' }, { plugins: [] }]) {
    const text = stream({ ...init, ...change });
    assert.throws(() => cloudMeter(text), /CLOUD_STREAM_UNVERIFIED/);
    await assert.rejects(drive(text), /CLOUD_STREAM_UNVERIFIED/);
  }
});

test('CLD2 both entry points dry-plan the exact child without key text', t => {
  const base = temp(t);
  for (const selected of schedule(options(base))) {
    const call = invocation(selected, ROOT, base, options(base));
    const env = { ...childEnv(selected, base, { ...host, HOME: base }, { cloud: true }),
      SLEIGHT_FOWL_DIR: base, SLEIGHT_DELEGATED_LIVE_LOCK: 'fixture' };
    const dry = spawnSync(call.command, [...call.args, '--dry-run'], { env, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
    assert.equal(dry.status, 0, dry.stderr);
    assert.doesNotMatch(dry.stdout + dry.stderr, /sk-ant-/);
    assert.match(dry.stdout, /claude-haiku-5-5/);
    if (!call.native) {
      const plan = JSON.parse(dry.stdout);
      assert.equal(plan.engine, null);
      if (plan.browser.browser === 'safari') assert.equal(plan.arms[0].metadata.profileMode, 'private');
      assert.equal(plan.arms[0].metadata.auth, 'api-env');
      assert.equal(plan.arms[0].mcpConfig.mcpServers['plugin:sleight:computer'].env.ANTHROPIC_API_KEY, '');
    }
  }
});
test('CLD2 null engine pin cannot admit an E slot, even with offline dependencies', async () => {
  await assert.rejects(execute({ ...row, side: 'E' }, ROOT, '', '', { enginePin: null, cloud: true,
    admit: () => assert.fail() }), /CLOUD_GLIDE_ONLY/);
});
test('CLD2 parent releases the delegated lock and scrubs both child configs even on spawn failure', async t => {
  const base = temp(t), away = join(base, 'away');
  writeFileSync(away, '');
  for (const selected of [row, { ...row, kind: 'as3-firefox', task: 'survey-p10' }]) {
    const dir = join(base, selected.task);
    let cfg, released = 0, closed = 0;
    await assert.rejects(execute(selected, ROOT, dir, away, {
      cloud: true, cloudKey: key, enginePin: null, sites: base, fixtureHoldPath: join(base, 'hold'),
      engine: () => assert.fail(), admit: async () => {}, observe: () => ({ close() { closed++; } }),
      lock: async () => Object.assign(() => { released++; }, { delegation: () => 'fixture' }),
      launch(command, args, { env }) {
        assert.doesNotMatch([command, ...args].join(' '), /sk-ant-/);
        assert.equal(env.ANTHROPIC_API_KEY, key);
        assert.equal(env.SLEIGHT_DELEGATED_LIVE_LOCK, 'fixture');
        cfg = env.CLAUDE_CONFIG_DIR;
        writeFileSync(join(cfg, 'state'), 'fake');
        throw Error('spawn failed ' + key);
      },
    }), /^Error: spawn failed \[redacted\]$/);
    assert.equal(released, 1);
    assert.equal(closed, 1);
    assert.equal(existsSync(cfg), false);
    for (const file of ['slot.json', 'observe-config.json', 'command.log'])
      assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), /sk-ant-/);
  }
});
test('CLD2 a grade without a verified receipt cannot pass a cloud slot', () => {
  const phase = { graded: { passed: true } };
  assert.equal(classify(slotFacts({}, phase, null, true)).class, 'pass');
  assert.equal(classify(slotFacts({}, phase, null, true, { cloud: true })).class, 'indeterminate');
});
test('CLD3 MDN outage is a zero-spend setup skip before launch', async t => {
  const dir = join(temp(t), 'mdn');
  const result = await execute({ ...row, kind: 'firefox-haiku', task: 'mdn' }, ROOT, dir, '', {
    cloud: true, enginePin: null, admit: async () => {}, launch: () => assert.fail(), lock: () => assert.fail(),
    probeMDN: async () => { throw Error('SETUP_MDN_UNAVAILABLE'); },
  });
  assert.equal(result.class, 'harness-skip');
  assert.equal(result.cost_usd, 0);
  assert.equal(result.reason, 'SETUP_MDN_UNAVAILABLE');
});
test('CLD1 all three downloads have bounded retries', () => {
  const result = shell(['--dry-run']);
  assert.equal(result.status, 0);
  const curls = result.stdout.split('\n').filter(line => line.includes('/usr/bin/curl'));
  assert.equal(curls.length, 3);
  for (const line of curls) assert.match(line, /--retry 4 --retry-delay 3 --retry-all-errors/);
});
test('CLD1 failed discovery scrubs config and releases the lock', async t => {
  const plan = cloudPlan(temp(t), '/fake/claude', host);
  let released = false;
  const result = await runCloud(plan, key, { lock: async () => () => { released = true; },
    prepare: async () => ({ status: 'ready' }), drive: async () => {
      writeFileSync(join(plan.env.CLAUDE_CONFIG_DIR, 'state'), key);
      throw Error(key);
    } });
  assert.ok(released);
  assert.equal(existsSync(plan.env.CLAUDE_CONFIG_DIR), false);
  assert.doesNotMatch(JSON.stringify(result), /sk-ant-/);
});
test('CLD2 public round plan contains exactly the timed Glide rows, no login or live action', () => {
  const dry = shell(['--round', '--mode', 'glide', '--tasks', 'nine', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  const rows = dry.stdout.split('\n').filter(s => s.startsWith('{')).map(s => JSON.parse(s));
  assert.equal(rows.length, 9);
  assert.deepEqual(rows.map(r => r.kind + '/' + r.task).sort(), ['native-haiku/textedit-edit', 'native-haiku/finder-rename',
    'as3-firefox/survey-p10', 'firefox-haiku/handoff', 'firefox-haiku/mdn', 'as3-firefox/smoke-red',
    'safari-haiku/shipping-link', 'as3-safari/smoke-red', 'cc-haiku/cc-new-tab-safari'].sort());
  assert.ok(rows.every(r => r.side === 'G' && r.command.includes('--cloud') && r.command.includes('api-env')));
  assert.doesNotMatch(dry.stdout + dry.stderr, /sk-ant-|secret|login/);
});
test('CLD2 cloud requires API env, rejects engine and leaves local login alone', t => {
  const opts = options(temp(t));
  assert.throws(() => childEnv(row, 'config', {}, opts), /ANTHROPIC_API_KEY/);
  assert.throws(() => invocation({ ...row, side: 'E' }, ROOT, opts.out, opts), /GLIDE/);
  assert.ok(invocation(row, ROOT, opts.out).args.includes('login'));
  const env = childEnv(row, 'config', host, opts);
  assert.equal(env.ANTHROPIC_API_KEY, key);
  assert.equal(env.HTTPS_PROXY, proxy);
  assert.ok(env.NO_PROXY.includes('127.0.0.1'));
  assert.equal(env.NODE_DEBUG, undefined);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.doesNotMatch(invocation(row, ROOT, opts.out, opts).args.join(' '), /sk-ant-/);
});
test('CLD2 six-core admission and cumulative spend stop before a third attempt without engine reads', async t => {
  const opts = options(temp(t)), calls = [], admissions = [];
  const status = await runBank(opts, { host: { ...host }, identity: () => ({ roots: { G: ROOT }, builds: { G: 'fake' } }),
    readEngine: () => assert.fail(), preflight: async (_, o) => admissions.push(o), prepare: async () => ({}),
    setupCloud: async () => {}, print: () => {}, execute: async (r, root, dir, away, o) => {
      calls.push(o);
      mkdirSync(dir);
      return { ...r, passed: true, cost_usd: .25 };
    } });
  assert.equal(status, 2);
  assert.equal(JSON.parse(readFileSync(join(opts.out, 'stop.json'))).cause, 'CLOUD_SPEND_STOP');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(o => o.enginePin === null && o.cloud));
  assert.ok(admissions.length && admissions.every(o => o.maxLoad === 3.5 && o.quietWaitMs === 120000));
});
test('CLD2 only a proved unused call refunds a failed setup and allows another slot on this VM', async t => {
  for (const scenario of ['unused', 'consumed', 'throw-before', 'throw-after', 'damaged']) {
    const base = temp(t), opts = options(base), configs = [];
    writeFileSync(opts.ownerAwayFile, 'fixture');
    const file = join(base, 'Library/Caches/sleight-bench/cloud/spend.json');
    const status = await runBank(opts, {
      host: { ...host }, identity: () => ({ roots: { G: ROOT }, builds: { G: 'fake' } }),
      preflight: async () => {}, prepare: async () => ({}), setupCloud: async () => ({ dir: base, dispose() {} }),
      print: () => {}, execute: async (r, root, dir, away, o) => {
        configs.push(o.cloudConfig);
        if (configs.length !== 3) {
          mkdirSync(dir);
          debit.beginCloudCall(o.cloudConfig, key);
          return { ...r, passed: true, cost_usd: configs.length === 4 ? .30 : .10 };
        }
        assert.equal(r.task, 'shipping-link');
        return execute(r, root, dir, away, { ...o, fixtureHoldPath: join(base, 'hold'),
          admit: async () => {}, observe: () => ({ close() {} }), boundaries: () => [],
          lock: async () => Object.assign(() => {}, { delegation: () => 'fixture' }),
          launch(command, args, { env }) {
            assert.equal(env.CLAUDE_CONFIG_DIR, o.cloudConfig);
            if (scenario === 'consumed' || scenario === 'throw-after') debit.beginCloudCall(o.cloudConfig, key);
            if (scenario === 'damaged') writeFileSync(join(o.cloudConfig, '.sleight-unused'), 'invalid');
            if (scenario.startsWith('throw')) throw Error('fixture failure');
            const child = new EventEmitter();
            queueMicrotask(() => child.emit('close', 1, null));
            return child;
          },
        });
      },
    });
    assert.equal(status, 2);
    assert.ok(configs.every(cfg => cfg && !existsSync(cfg)));
    const spend = JSON.parse(readFileSync(file));
    const cause = JSON.parse(readFileSync(join(base, 'stop.json'))).cause;
    const id = schedule(opts)[2].id;
    if (scenario === 'unused') {
      const receipt = JSON.parse(readFileSync(join(base, id, 'receipt.json')));
      assert.equal(receipt.class, 'harness-skip');
      assert.equal(receipt.cost_usd, 0);
      assert.equal(receipt.cloudCall, 'unused');
      assert.equal(cause, 'CLOUD_SPEND_STOP');
      assert.equal(configs.length, 4);
      assert.deepEqual(spend, { spent: .50 });
    } else {
      assert.equal(configs.length, 3);
      assert.equal(cause, scenario.startsWith('throw') ? 'fixture failure' : 'CLOUD_COST_UNVERIFIED');
      assert.deepEqual(spend, scenario === 'throw-before' ? { spent: .20 } : { pending: id, prior: .20 });
    }
  }
});

test('CLD3 Firefox proxy uses explicit default port and no loopback egress', () => {
  const prefs = firefox.firefoxProxyPrefs(host);
  assert.equal(prefs['network.proxy.ssl'], '10.112.0.1');
  assert.equal(prefs['network.proxy.ssl_port'], 80);
  assert.equal(prefs['network.proxy.type'], 1);
  assert.match(prefs['network.proxy.no_proxies_on'], /localhost.*127\.0\.0\.1/);
  for (const entry of ['169.254.0.0/16', '10.112.0.1'])
    assert.ok(prefs['network.proxy.no_proxies_on'].split(', ').includes(entry));
  assert.throws(() => firefox.firefoxProxyPrefs({ HTTPS_PROXY: 'http://user:secret@example.org' }), /PROXY/);
});
test('CLD3 Firefox writes proxy preferences only in cloud profiles and cleans up an offline launch failure', async t => {
  for (const cloud of [false, true]) {
    const plan = realBrowserPlan({ browser: 'firefox', round: 'fixture', home: temp(t), surface: 'sleight' });
    let prefs;
    await assert.rejects(firefox.launchFirefox(plan, {
      cloud, host, listProcesses: async () => [], listArguments: async () => [], profileMetadata: () => [],
      quitBrowser: () => assert.fail(), signalProcess: () => assert.fail(), timeoutMs: 10,
      openBrowser: async () => {
        prefs = readFileSync(join(plan.profileRoot, 'user.js'), 'utf8');
        throw Error('offline fixture');
      },
    }), /BENCH_BROWSER_START_FAILED/);
    if (cloud) {
      assert.match(prefs, /network\.proxy\.ssl", "10\.112\.0\.1"/);
      assert.match(prefs, /network\.proxy\.no_proxies_on", "localhost, 127\.0\.0\.1/);
    } else assert.doesNotMatch(prefs, /network\.proxy/);
    assert.doesNotMatch(prefs, /sk-ant-/);
    assert.equal(existsSync(plan.profileRoot), false);
  }
});
// Let the real plan comparison, census, Safari acquisition and post-launch
// planning run. Only the OS boundary is synthetic. No browser is started.
for (const only of ['shipping-link', 'smoke-red']) {
  test('CLD3 Safari gate survives real launch validation and replanning for ' + only,
    { skip: process.platform !== 'darwin' && 'Safari executable path proof requires macOS' }, async t => {
      const base = temp(t), saved = { HOME: process.env.HOME, SLEIGHT_RUNTIME: process.env.SLEIGHT_RUNTIME,
        CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
      t.after(() => {
        for (const [name, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[name]; else process.env[name] = value;
        }
      });
      Object.assign(process.env, { HOME: base, SLEIGHT_RUNTIME: 'own', CLAUDE_CONFIG_DIR: base });
      const file = only === 'shipping-link' ? 'fowlbrowser.json' : 'browser-open-heldout.json';
      const tasks = JSON.parse(readFileSync(join(ROOT, 'bench/world/tasks', file)));
      const args = { cloud: true, world: true, auth: 'api-env', 'real-browser': 'safari', surface: 'sleight',
        only, model: 'claude-haiku-5-5', effort: 'high', 'claude-bin': 'claude', 'claude-version': '2.1.352',
        out: join(base, 'out') };
      const input = { args, tasks, mcpRoot: base };
      const { browser: plan } = realGatePlan(input);
      assert.ok(plan.profileRoot.startsWith(base + '/'));
      let running = false, windows = [];
      const pid = 4100, executable = plan.executable;
      const bridge = {
        async request(op, data) {
          if (op === 'launch') { running = true; return { pid, executable, launchDate: Date.now() / 1000 }; }
          if (op === 'snapshot') return { windows: structuredClone(windows) };
          if (op === 'new-profile') {
            windows.push({ id: 'owned', profileEvidence: { attribute: 'AXMenuItem', value: 'New Private Window', element: 'owned' } });
            return { menuCleared: true, menuEscapePosted: false, menuEscapes: 0 };
          }
          if (op === 'navigate') {
            windows[0].tabs = [{ id: 'tab', title: plan.marker, url: data.url }];
            return {};
          }
          if (op === 'quit') { running = false; windows = []; return { browserClosed: true }; }
          assert.fail(op);
        },
        close: async () => {},
        proveExit: async launch => ({ ...launch, processExited: !running, windowsGone: !windows.length }),
      };
      const deps = { cloud: true, readVersion: () => '26', restoreWait: async () => {},
        listProcesses: async () => running ? [{ pid, ppid: 1, executable }] : [],
        safariBridge: async (_, setup) => { assert.equal(setup.cloud, true); return bridge; } };
      const browser = await launchRealBrowser(plan, deps);
      try {
        const { stop, reset, observe, ...realBrowser } = browser;
        const gate = realGatePlan({ ...input, realBrowser, dryRun: false });
        assert.equal(gate.arms[0].metadata.profileMode, 'private');
        assert.equal(gate.browser.profileOwned, true);
        assert.equal(gate.browser.profileEvidence.element, 'owned');
        assert.equal(gate.arms[0].task.name, only);
        await assert.rejects(launchRealBrowser({ ...plan, profileOwned: true }, deps), /BENCH_PROFILE_UNSAFE/);
      } finally { await browser.stop(); }
      assert.equal(running, false);
    });
}

test('CLD3 private window evidence is opt-in and bound to the exact window', () => {
  const window = { id: 'owned', profileEvidence: { value: 'New Private Window', element: 'owned', attribute: 'AXMenuItem' } };
  assert.equal(safari.safariProfileEvidence(window), null);
  assert.deepEqual(safari.safariProfileEvidence(window, 'private'), window.profileEvidence);
  assert.equal(safari.safariProfileEvidence({ ...window, id: 'other' }, 'private'), null);
});
test('CLD3 cloud Swift helper reuses its verified compile and runs only the offline window fixture', { skip: process.platform !== 'darwin' }, async t => {
  const home = temp(t);
  const executable = await safari.cloudSafariHelper({ home });
  assert.equal(await safari.cloudSafariHelper({ home, run: () => assert.fail() }), executable);
  const result = spawnSync(executable, ['--self-test-cloud'], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { passed: true });
});
