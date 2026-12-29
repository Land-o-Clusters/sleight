import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { PassThrough } from 'node:stream';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { emptyApprovalStorage } from './fixtures/preapproved-storage.mjs';

const lib = new URL('../plugins/sleight/lib/', import.meta.url);
const entry = new URL('mcp-front.mjs', lib);

test('stdio lists the same bytes as a connected Glide session without loading the relay', { timeout: 30000 }, async t => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  process.env.SLEIGHT_RUNTIME = 'own';
  process.env.SLEIGHT_TURBO = '0';
  const seen = new Set();
  const hooks = registerHooks({ load(url, context, next) { seen.add(url); return next(url, context); } });
  t.after(() => hooks.deregister());
  const front = existsSync(entry) ? await import('../plugins/sleight/lib/mcp-front.mjs') : await import('../plugins/sleight/lib/launch.mjs');
  async function session(start, info, turbo = false) {
    let directBrowser;
    if (turbo) {
      const { createDeferredV3Bridge, createV3Frontend } = await import(new URL('direct-browser/worker.mjs', lib));
      const bridge = createDeferredV3Bridge(() => assert.fail('started Turbo'), {
        readConfig: () => ({ profileRoot: '/fixture/chrome-profile', executable: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
        acceptPackage: () => ({ current: () => true }),
      });
      t.after(() => bridge.close());
      directBrowser = createV3Frontend(bridge);
    }
    const input = new PassThrough(), output = new PassThrough();
    const lines = createInterface({ input: output })[Symbol.asyncIterator]();
    const owner = await start({ directBrowser, sweepClipboard() {}, ownRuntimeOptions: { input, output, signals: new EventEmitter(),
      approvalStorage: emptyApprovalStorage, policy: () => ({ allow: true }), browserLookup: async () => ({ ok: true, ids: [] }),
      driverOptions: { platform: 'darwin', prepare: async () => ({ status: 'unavailable', code: 'PLATFORM' }) },
      paymentCardFactory: () => ({ close() {} }),
      relayOptions: { idleTurnEndMs: 0, runtimeHandClient: { enabled: false, close() {} } },
    } });
    try {
      for (const [id, method] of [[1, 'initialize'], [2, 'ping'], [3, 'tools/list']])
        input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: { protocolVersion: '2025-06-18', clientInfo: info } }) + '\n');
      return [(await lines.next()).value, (await lines.next()).value, (await lines.next()).value];
    } finally { input.end(); await owner.close(); output.destroy(); }
  }
  const first = await session(front.serve ?? front.run, { name: 'claude-code' });
  for (const name of ['launch', 'runtime-select', 'relay', 'code-ast', 'driver-client'])
    assert.ok(!seen.has(new URL(name + '.mjs', lib).href), name + ' loaded at rest');
  const { run } = await import(new URL('launch.mjs', lib));
  assert.deepEqual(first, await session(run, { name: 'claude-code' }));
  const dir = mkdtempSync(join(tmpdir(), 'sleight-list-'));
  t.after(() => removeTemp(dir));
  const rules = join(dir, 'rules.json');
  writeFileSync(rules, JSON.stringify({ version: 1, rules: [{ id: 'private', kind: 'pattern', pattern: 'PRIVATE', destinations: ['*'] }] }));
  for (const settings of [{}, { SLEIGHT_FLOW_RULES: rules }, { SLEIGHT_APPROVAL_SCOPE: 'once', SLEIGHT_HOVER: '0' }, { SLEIGHT_PROMPT: 'lean', SLEIGHT_BROWSER_CORE: '1', SLEIGHT_DRAG: '0' },
    { SLEIGHT_APPROVAL_SCOPE: 'document' }, { SLEIGHT_SELECT_WINDOW: '0', SLEIGHT_MENU_BAR: '0', SLEIGHT_OPEN_FILE: '0' }]) {
    process.env = { ...env, SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', ...settings };
    for (const name of ['claude-code', 'codex-mcp-client', 'cursor-vscode', 't3-code', 'grok-shell-sleight', undefined]) {
      const info = name && { name, version: '0.160.0' };
      for (const turbo of [false, true])
        assert.deepEqual(await session(front.serve, info, turbo), await session(run, info, turbo));
    }
  }
});

test('a first Stop uses the initialized host and holds the next tool', { timeout: 15000 }, async t => {
  const env = { ...process.env };
  process.env.SLEIGHT_RUNTIME = 'own';
  process.env.SLEIGHT_TURBO = '0';
  t.after(() => { process.env = env; });
  const input = new PassThrough(), output = new PassThrough(), hosts = [];
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const front = existsSync(entry) ? await import('../plugins/sleight/lib/mcp-front.mjs') : await import('../plugins/sleight/lib/launch.mjs');
  const start = front.serve ?? front.run;
  const owner = await start({ sweepClipboard() {}, ownRuntimeOptions: { input, output, signals: new EventEmitter(),
    approvalStorage: emptyApprovalStorage, policy: () => ({ allow: true }), browserLookup: async () => ({ ok: true, ids: [] }),
    driverOptions: { platform: 'darwin', prepare: async () => ({ status: 'unavailable', code: 'PLATFORM' }) },
    paymentCardFactory: () => ({ close() {} }),
    relayOptions: { idleTurnEndMs: 0, runtimeHandClient: { enabled: false, close() {} }, onInitialize: info => hosts.push(info.name) },
  } });
  t.after(async () => { input.end(); await owner.close(); output.destroy(); });
  async function request(id, method, params) {
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (;;) {
      const row = JSON.parse((await lines.next()).value);
      if (row.id !== undefined) { assert.equal(row.id, id); return row.result; }
    }
  }
  await request(1, 'initialize', { clientInfo: { name: 'claude-code' } });
  assert.deepEqual(hosts, []);
  const stop = await request(2, 'tools/call', { name: 'turn_ended', _meta: { 'claudecode/toolUseId': 'toolu_plugin_' + 'a'.repeat(32) },
    arguments: { hook_event_name: 'Interrupt', sleight_stop: true } });
  assert.deepEqual(hosts, ['claude-code']);
  assert.match(JSON.stringify(stop), /stop|resume/i);
  const held = await request(3, 'tools/call', { name: 'js', arguments: { code: 'nodeRepl.write(1)' } });
  assert.equal(held.isError, true);
  assert.match(JSON.stringify(held), /stop|resume/i);
});

for (const update of ['missing at start', 'during discovery imports', 'before list', 'before hook', 'unreadable', 'metadata only'])
test('stdio release version check: ' + update, { timeout: 8000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'sleight-update-')), folder = join(root, 'lib');
  const env = { ...process.env };
  Object.assign(process.env, { SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0' });
  t.after(() => { process.env = env; removeTemp(root); });
  mkdirSync(folder);
  mkdirSync(join(root, '.claude-plugin'));
  const manifest = join(root, '.claude-plugin/plugin.json');
  if (update !== 'missing at start') writeFileSync(manifest, '{"version":"1.0.0"}');
  const copy = join(folder, 'mcp-front.mjs');
  let source = readFileSync(entry, 'utf8').replaceAll("'./", "'" + lib.href);
  if (update === 'during discovery imports') {
    writeFileSync(join(folder, 'swap.mjs'), `import { writeFileSync } from 'node:fs';
      writeFileSync(${JSON.stringify(manifest)}, '{"version":"2.0.0"}');
      export * from '${lib.href}setup.mjs';`);
    source = source.replace(lib.href + 'setup.mjs', './swap.mjs');
  }
  writeFileSync(copy, source);
  const { serve } = await import(pathToFileURL(copy));
  const input = new PassThrough(), output = new PassThrough();
  const start = serve({ ownRuntimeOptions: { input, output, signals: new EventEmitter() } });
  if (update === 'missing at start') return assert.rejects(start, /Restart this connection/);
  const owner = await start;
  t.after(async () => { await owner.close(); input.destroy(); output.destroy(); });
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  input.write('{"id":1,"method":"initialize"}\n');
  const hello = JSON.parse((await lines.next()).value);
  assert.equal(hello.id, 1);
  assert.equal(hello.result.serverInfo.version, '1.0.0');
  if (update === 'metadata only') writeFileSync(join(folder, '.DS_Store'), 'ignored');
  else if (update !== 'during discovery imports')
    writeFileSync(manifest, update === 'unreadable' ? '{' : '{"version":"2.0.0"}');
  const method = update === 'before hook' ? 'tools/call' : 'tools/list';
  input.write(JSON.stringify({ id: 2, method, params: { name: 'turn_ended', arguments: {} } }) + '\n');
  const response = JSON.parse((await lines.next()).value);
  if (update === 'metadata only') return assert.ok(response.result?.tools.length);
  assert.equal(response.error?.code, -32603);
  await assert.rejects(owner.done, /Restart this connection/);
});

for (const handoff of [false, true])
test('SIGTERM releases an open stdio pipe ' + (handoff ? 'after' : 'before') + ' handoff', { timeout: 12000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'sleight-front-exit-'));
  const child = spawn(process.execPath, [fileURLToPath(entry)], { env: {
    PATH: process.env.PATH, HOME: home, TMPDIR: home, SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0',
  } });
  const exit = once(child, 'exit');
  t.after(async () => { child.stdin.end(); await exit; removeTemp(home); });
  const rows = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const frames = [{ id: 1, method: 'initialize', params: { clientInfo: { name: 'claude-code' } } },
    { id: 2, method: 'tools/list' }];
  if (handoff) frames.push({ id: 3, method: 'tools/call', params: { name: 'turn_ended',
    arguments: { sleight_person_prompt: 'composer' }, _meta: { 'claudecode/toolUseId': 'toolu_plugin_' + 'e'.repeat(32) } } });
  child.stdin.write(frames.map(frame => JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\r\n').join(''));
  for (const frame of frames) {
    let response;
    do { response = JSON.parse((await rows.next()).value); } while (response.id === undefined);
    assert.equal(response.id, frame.id);
    assert.ok(response.result && !response.result.isError);
  }
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.stdin.end(), 3000);
  const [code] = await exit;
  clearTimeout(timer);
  assert.equal(code, 0);
  assert.equal(child.stdin.writableEnded, false);
});
