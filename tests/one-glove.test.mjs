import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cachedSwiftc, swiftModuleCache } from '../bench/swift-cache.mjs';
import { consentHostInputs, readConsentHostSource } from '../bench/consent-host-source.mjs';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { macCommandSkip } from './requirements.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createRuntimeRouter } from '../plugins/sleight/lib/runtime-router.mjs';
import { PassThrough } from 'node:stream';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { replayBridge } from '../plugins/sleight/lib/replay.mjs';

const bank = t => registerTemp(t, trackTemp(mkdtempSync(join(tmpdir(), 'sleight-glove-'))));
let binary;
function build() {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-glove-host-')));
  const path = join(root, 'consent-host');
  const result = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', swiftModuleCache(),
    ...consentHostInputs(root), '-o', path], { encoding: 'utf8', timeout: 600000 });
  assert.equal(result.status, 0, result.stderr);
  return path;
}
for (const mode of ['eof', 'killed', 'crash', 'wrapper', 'wrapper-silent', 'wrapper-slow']) test('MCP server and helper lifetime on ' + mode, { skip: macCommandSkip('xcrun') }, async t => {
  binary ??= build();
  const home = bank(t);
  let writer;
  const transport = createServer(socket => { writer = socket; });
  transport.listen(0, '127.0.0.1');
  await once(transport, 'listening');
  const release = () => writer?.end();
  t.after(() => { writer?.destroy(); transport.close(); });
  const host = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/one-glove-host.mjs', import.meta.url)), mode, transport.address().port, binary],
    { env: { ...process.env, HOME: home, TMPDIR: home, SLEIGHT_RUNTIME: 'own', SLEIGHT_HAND: '0', SLEIGHT_TURBO: '0' } });
  const closed = once(host, 'close');
  // A wrapper can drop out while the actual MCP client retains both pipes.
  // Stay quiet through reparenting, answer server pings, then use the server again.
  let followup, answer;
  if (mode.startsWith('wrapper')) host.once('exit', () => {
    // Count the bound from here. A slow machine can take seconds to reach this point.
    clearTimeout(timer); timer = setTimeout(expire, 10000);
    followup = setTimeout(() => writer.write('{"jsonrpc":"2.0","method":"ping","id":42}\n'), 4200);
  });
  let out = '', err = '', timedOut = false, pending = '';
  host.stderr.on('data', b => { err += b; });
  host.stdout.on('data', b => {
    out += b;
    if (mode === 'eof' && out.includes('ready')) release();
    if (mode.startsWith('wrapper')) {
      const lines = (pending + b).split('\n');
      pending = lines.pop();
      for (const line of lines.filter(line => line.startsWith('{'))) {
        const msg = JSON.parse(line);
        if (msg.method === 'ping' && mode !== 'wrapper-silent')
          answer = setTimeout(() => writer.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n'), mode === 'wrapper-slow' ? 3500 : 0);
        if (msg.id === 42) release();
      }
    }
  });
  // Keep the writer open after a parent death. Releasing it collects a broken implementation too.
  const expire = () => { timedOut = true; release(); };
  let timer = setTimeout(expire, mode.startsWith('wrapper') ? 60000 : 5000);
  const [code, signal] = await closed;
  clearTimeout(timer);
  clearTimeout(followup);
  clearTimeout(answer);
  assert.match(out, /ready/, err);
  if (mode.startsWith('wrapper')) assert.match(out, /"id":42/, 'live MCP client lost after wrapper exit: ' + out + err);
  assert.equal(timedOut, false, 'still alive until forced EOF: ' + out + err);
  assert.match(err, /helper closed\nserver exited/);
  if (mode === 'killed') assert.equal(signal, 'SIGKILL');
  else assert.equal(code, mode === 'crash' ? 1 : 0, err);
});

test('a late parent ping answer never reaches the engine or approval handler', async t => {
  const { watchStdioParent } = await import('../plugins/sleight/lib/stdio-lifetime.mjs');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const input = new PassThrough(), output = new PassThrough(), host = { ppid: 22 };
  const approvals = [], engine = [];
  const bridge = replayBridge({ input, output, onRequest: msg => approvals.push(msg.id) });
  bridge.clientIn.on('data', line => engine.push(JSON.parse(line).id));
  watchStdioParent(input, output, host);
  host.ppid = 1;
  t.mock.timers.tick(250);
  const ping = JSON.parse(output.read());
  assert.equal(ping.method, 'ping');
  t.mock.timers.tick(3500);
  input.write(JSON.stringify({ jsonrpc: '2.0', id: ping.id, result: { action: 'accept' } }) + '\n');
  input.write('{"jsonrpc":"2.0","id":"real","result":{"action":"decline"}}\n');
  assert.deepEqual(approvals, ['real']);
  assert.deepEqual(engine, ['real']);
  input.end(); output.end();
});

test('a wrapper gone before startup leaves the lifetime to EOF', async t => {
  const { watchStdioParent } = await import('../plugins/sleight/lib/stdio-lifetime.mjs');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const input = new PassThrough(), output = new PassThrough();
  watchStdioParent(input, output, { ppid: 1 });
  t.mock.timers.tick(60000);
  assert.equal(input.destroyed, false);
  assert.equal(output.readableLength, 0);
  input.destroy(); output.destroy();
});

test('a lost transport closes routed children without waiting for an end event', async t => {
  const clientIn = new PassThrough(), stdin = new PassThrough(), stdout = new PassThrough();
  const exited = once(stdin, 'finish').then(() => 0);
  const router = createRuntimeRouter({ clientIn, clientOut: new PassThrough(), plan: { primary: 'own' },
    spawn: () => ({ stdin, stdout, exited }) });
  t.after(() => { stdout.end(); return router.close(); });
  const closed = once(clientIn, 'close');
  clientIn.destroy();
  await closed;
  assert.equal(stdin.writableEnded, true);
  assert.equal(await router.done, 0);
});

for (const boundary of ['Stop', 'Interrupt', 'idle']) test('one glove from first use through overlapping and sequential calls until ' + boundary, async t => {
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const busy = [];
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false,
    modHost: () => false, idleTurnEndMs: 80, pauseHost: { menuBusy: value => busy.push(value), activity() {} } });
  t.after(() => relay.dispose());
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const end = (id, hook_event_name) => clientIn.write(JSON.stringify({ id, method: 'tools/call',
    params: { name: 'turn_ended', arguments: { hook_event_name } } }) + '\n');
  end(0, 'Stop');
  await tick();
  assert.deepEqual(busy, []);
  for (const id of [1, 2]) clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'fixture', arguments: {} } }) + '\n');
  await tick();
  assert.deepEqual(busy, [true]);
  for (const id of [2, 1]) {
    serverOut.write(JSON.stringify({ id, result: { content: [] } }) + '\n');
    await tick();
    assert.deepEqual(busy, [true]);
  }
  await new Promise(resolve => setTimeout(resolve, 20));
  clientIn.write(JSON.stringify({ id: 3, method: 'tools/call', params: { name: 'fixture', arguments: {} } }) + '\n');
  await new Promise(resolve => setTimeout(resolve, 120));
  if (boundary === 'Interrupt') end(4, boundary);
  assert.deepEqual(busy, [true]);
  serverOut.write(JSON.stringify({ id: 3, result: { content: [] } }) + '\n');
  await tick();
  if (boundary === 'Stop') end(4, boundary);
  if (boundary === 'idle') await new Promise(resolve => setTimeout(resolve, 120));
  await tick();
  assert.deepEqual(busy, [true, false]);
});

test('cancellation without a reply releases just that call and the glove can retire', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clientIn = new PassThrough(), serverOut = new PassThrough(), busy = [];
  const relay = createRelay({ clientIn, serverOut, clientOut: new PassThrough(), serverIn: new PassThrough(),
    changeReview: false, menuHost: { menuBusy: value => busy.push(value) } });
  t.after(() => relay.dispose());
  for (const id of [1, 2]) clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'fixture', arguments: {} } }) + '\n');
  clientIn.write('{"method":"notifications/cancelled","params":{"requestId":1}}\n');
  t.mock.timers.tick(60000);
  assert.deepEqual(busy, [true]);
  serverOut.write('{"id":2,"result":{"content":[]}}\n');
  t.mock.timers.tick(60000);
  assert.deepEqual(busy, [true, false]);
  clientIn.write('{"id":3,"method":"tools/call","params":{"name":"fixture","arguments":{}}}\n');
  clientIn.write('{"method":"notifications/cancelled","params":{"requestId":3}}\n');
  clientIn.write('{"id":4,"method":"tools/call","params":{"name":"fixture","arguments":{}}}\n');
  assert.deepEqual(busy, [true, false, true], 'a cancellation is not the end of a turn');
  clientIn.write('{"method":"notifications/cancelled","params":{"requestId":4}}\n');
  t.mock.timers.tick(30000);
  assert.deepEqual(busy, [true, false, true, false]);
});

test('a cancelled Glide call interrupts it but keeps the glove for the rest of the turn', async t => {
  const clientIn = new PassThrough(), busy = [], stops = [];
  const relay = createRelay({ clientIn, clientOut: new PassThrough(), serverIn: new PassThrough(), serverOut: new PassThrough(),
    changeReview: false, nativeMac: true, idleTurnEndMs: 60, stopEngine: async () => { stops.push(1); },
    menuHost: { menuBusy: value => busy.push(value) } });
  t.after(() => relay.dispose());
  const pass = ms => new Promise(resolve => setTimeout(resolve, ms));
  const call = id => clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code: '1' } } }) + '\n');
  call(1);
  await pass(10);
  clientIn.write('{"method":"notifications/cancelled","params":{"requestId":1}}\n');
  await pass(20);
  assert.equal(stops.length, 1, 'the cancelled action must still be interrupted');
  assert.deepEqual(busy, [true], 'the turn goes on');
  call(2);
  await pass(10);
  assert.deepEqual(busy, [true]);
  clientIn.write('{"method":"notifications/cancelled","params":{"requestId":2}}\n');
  await pass(150);
  assert.deepEqual(busy, [true, false], 'a turn with no further calls still ends');
});

for (const host of ['Claude', 'Codex']) test(host + ' turn signals hold through engine idle and expire a lost end', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const busy = [], claude = host === 'Claude';
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false, idleTurnEndMs: 30000,
    modHost: () => claude, menuHost: { menuBusy: value => busy.push(value) } });
  t.after(() => relay.dispose());
  const thread = '01234567-89ab-cdef-0123-456789abcdef';
  const write = msg => clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const call = (id, name, args, _meta) => write({ id, method: 'tools/call', params: { name, arguments: args, _meta } });
  const prompt = (id, turn = id) => claude ? call(id, 'turn_ended', { sleight_person_prompt: 'composer' }, MOD_META) :
    call(id, 'turn_started', { hook_event_name: 'UserPromptSubmit', session_id: thread, turn_id: 'turn-' + turn, prompt: 'read' }, { threadId: thread });
  const tool = id => {
    call(id, 'fixture', {});
    serverOut.write(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [] } }) + '\n');
  };
  if (!claude) write({ id: 0, method: 'initialize', params: { clientInfo: { name: 'codex-mcp-client', version: '0.160.0' } } });
  prompt(1);
  assert.deepEqual(busy, []);
  tool(2);
  prompt(8, 1); // Prompt submitted within the same task.
  if (claude) call(3, 'turn_ended', { sleight_stats_skip: { snapshot: true } }, MOD_META);
  t.mock.timers.tick(60000);
  assert.deepEqual(busy, [true]);
  tool(4);
  assert.deepEqual(busy, [true]);
  call(5, 'turn_ended', { hook_event_name: 'Stop' }, claude ? MOD_META : undefined);
  prompt(6);
  assert.deepEqual(busy, [true, false]);
  tool(7);
  t.mock.timers.tick(299999);
  assert.deepEqual(busy, [true, false, true]);
  t.mock.timers.tick(1);
  assert.deepEqual(busy, [true, false, true, false]);
});

test('idle and in-use sessions, request expiry and a delayed menu Stop without windows', { skip: macCommandSkip('xcrun') }, t => {
  const source = readConsentHostSource(), folder = bank(t);
  const swift = join(folder, 'main.swift'), bin = join(folder, 'probe');
  const stop = source.match(/\/\/ BEGIN GLIDE STOP\n([\s\S]*?)\/\/ END GLIDE STOP/)[1];
  const person = source.match(/\/\/ BEGIN PERSON INPUT\n([\s\S]*?)\/\/ END PERSON INPUT/)[1];
  const plan = source.match(/struct SettingsMenuPlan \{[\s\S]*?\n\}/)[0];
  const gate = source.match(/    func inUse\(\) -> Bool \{[\s\S]*?\n    \}/)?.[0] ??
    'func inUse() -> Bool { SettingsMenuPlan(menuOnly: false).visible(retiring: false, owns: true) }';
  // Exercise the real delegate and reader against fake menu/window state.
  const menus = source.match(/    func menuDidClose\(_ menu: NSMenu\) \{[\s\S]*?    func menuWillOpen\(_ menu: NSMenu\) \{[\s\S]*?\n    \}/)[0]
    .replaceAll('NSMenu', 'FixtureMenu').replaceAll('CursorPickerMenu', 'FixtureMenu');
  const after = source.match(/    func afterStopMenu\(_ expire: @escaping \(\) -> Void\) \{\n[\s\S]*?\n    \}/)?.[0] ?? '';
  const reveal = source.match(/data\["hand"\] as\? String == "menu-busy" \{[\s\S]*?(let shown = DispatchSemaphore[\s\S]*?)\n +continue lines/)?.[1]
    ?.replace('NSMenu.menuBarVisible()', 'true') ?? '';
  const fixture = readFileSync(new URL('./fixtures/one-glove.swift', import.meta.url), 'utf8')
    .replace('// MENUS', menus + '\n' + after).replace('// REVEAL', reveal);
  writeFileSync(swift, 'import AppKit\nimport Carbon.HIToolbox\nimport ObjectiveC\nimport Darwin\nimport os.log\n' +
    person + stop + source.match(/func statusVisible[\s\S]*?\n\}/)[0] + '\n' + plan + '\n' + fixture.replace('// IN USE', gate));
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', swiftModuleCache(), swift, '-o', bin],
    { encoding: 'utf8', timeout: 600000 });
  assert.equal(built.status, 0, built.stderr);
  const result = spawnSync(bin, [], { encoding: 'utf8', timeout: 8000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  t.diagnostic(result.stdout);
});
