import { MOD_META } from './fixtures/mod-attribution.mjs';
// Execute the real hooks with an in-memory host. No Claude process, engine, app, pane snapshot or browser starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createV3Bridge, serveV3Worker } from '../plugins/sleight/lib/direct-browser/worker.mjs';
import { prepareInstalledStartup } from '../plugins/sleight/lib/launch.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { packageSkip } from './requirements.mjs';
import { hostStatError, hostStatValue } from './fixtures/host-fs-stat.mjs';
const parserSkip = packageSkip('typescript');
const ts = parserSkip ? undefined : (await import('typescript')).default;
import { costSnapshot, turnSummary, statsFromReply, turnStatsText } from '../plugins/sleight/hooks/turn-stats.mjs';

const root = fileURLToPath(new URL('../plugins/sleight/hooks/', import.meta.url));
const prefix = 'mcp__plugin_sleight_computer__';
const metrics = { calls: 3, reads: 1, characters: 55, text: { docs: 10, tree: 40, other: 5 }, errors: 0, pending: 0, omitted: 0, unclassified: 0, toolMs: 700,
  paths: { native: { actions: 2, estimatedActions: 2, estimatedCalls: 1, actionMs: 0, timedActions: 0 }, turbo: { actions: 0, estimatedActions: 0, estimatedCalls: 0, actionMs: 0, timedActions: 0 }, engine: { actions: 0, estimatedActions: 0, estimatedCalls: 0, actionMs: 0, timedActions: 0 } } };
const usage = { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 56, cache_creation_input_tokens: 78, model: 'host-model' };

function host({ cwd = '/fixture/project', cost = true, missingUsage = false, marker = false, malicious = false, paneOpen = false, paneSnapshot = false, usageRead, messages, narration = 'off', settingRead, moduleRegister, envRead, statRead, turboSession, turnCall, logThrows = false, beginFails = false, beginCall, connectCall, privateCall, personCall, atomUpdate } = {}) {
  const hooks = [], state = new Map(), work = [], begins = [], statuses = [], replies = [], forwarded = [], hookRuns = [], logs = [], toasts = [];
  const timers = [];
  const executedHooks = new Set();
  const privateFrames = [], traffic = [];
  let usageReads = 0;
  const elements = Object.fromEntries(['Box', 'Text', 'Button'].map(name => [name, name]));
  const api = {
    atom: (id, initial) => { if (!state.has(id.key)) state.set(id.key, initial); return { ...id, initial }; },
    read: async ($, id) => $.testState.has(id.key) ? $.testState.get(id.key) : id.initial,
    update: async ($, id, fn) => { if (atomUpdate) await atomUpdate(id); $.testState.set(id.key, fn($.testState.has(id.key) ? $.testState.get(id.key) : id.initial)); },
  };
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    let input = readFileSync(file, 'utf8');
    const mutation = process.env.INT22I_MOD_MUTANT;
    const variants = {
      'no-generation': ['register.tsx', 'state.stopGeneration === stopGeneration ? false : value', 'false'],
      'command-generation': ['register.tsx', "if (e.args.trim() === 'stop') {\n      state.stopGeneration++", "if (e.args.trim() === 'stop') {"],
      'button-generation': ['register.tsx', 'onPress={() => {\n              state.stopGeneration++', 'onPress={() => {'],
      'mod-notice': ['stop-notice.mjs', 'person ? (pane ? paneRecovery : personRecovery) : sessionRecovery', 'paneRecovery'],
    };
    if (mutation) {
      assert.ok(Object.hasOwn(variants, mutation), 'known INT22I mod variant');
      const [target, before, after] = variants[mutation];
      if (file.endsWith(target)) {
        assert.ok(input.includes(before), 'INT22I mod mutation anchor: ' + mutation);
        input = input.replace(before, after);
      }
    }
    const source = ts.transpileModule(process.env.MB1B_MOD_MUTANT === 'no-refusal-log' && file.endsWith('register.tsx')
      ? input.replace("if (refused) debugLog($, 'sleight: turn_ended was refused;", "if (false) debugLog($, 'sleight: turn_ended was refused;") : input, { fileName: file.replace(/\.mjs$/, '.ts'),
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, jsxFactory: 'h' } }).outputText;
    const require = name => {
      if (name === 'claude-code') return api;
      assert.ok(name.startsWith('.'), `unexpected runtime dependency ${name}`);
      let target = resolve(dirname(file), name);
      if (!existsSync(target)) target += '.ts';
      return load(target);
    };
    runInNewContext('(function(require,module,exports){' + source + '\n})', { crypto: webcrypto, atob, h: (type, props, ...children) => ({ type, props, children }), console })(require, module, module.exports);
    return module.exports;
  }
  const registerMod = moduleRegister ?? load(resolve(root, 'register.tsx')).register;
  registerMod((name, filter, handler) => {
    if (typeof filter === 'function') { handler = filter; filter = {}; }
    const hook = { name, filter, handler }; hooks.push(hook);
    return { catch(handler) { hook.errorHandler = handler; } };
  });
  let usd = 1;
  const $ = {
    testState: state,
    env: { get: async key => envRead ? envRead(key) : key === 'HOME' ? '/fixture/home' : undefined },
    // Answers in the mod host's recorded shapes: a missing path (statRead's undefined) rejects as Claude Code 2.1.309 does.
    fs: { stat: async path => {
      const answer = statRead ? statRead(path) : { realPath: path };
      if (answer === undefined) throw hostStatError(path, 'ENOENT');
      return hostStatValue(answer.realPath === undefined ? { kind: 'other', size: 30, ...answer } : answer);
    } },
    ui: { status: text => statuses.push(text), log: (text, options) => { logs.push({ text, options }); if (logThrows === 'async') return Promise.reject(Error('debug unavailable')); if (logThrows) throw Error('debug unavailable'); }, toast: text => toasts.push(text), panes: async () => paneOpen ? [{ id: 'sleight' }] : [], open: async () => work.push('open'), resolve: () => elements },
    plugin: { root: '/fixture/plugin' },
    process: { run: async () => settingRead ? settingRead() : ({ exitCode: 0, stdout: JSON.stringify({ enabled: false, narration, presence: { idleSeconds: 0, locked: false } }) }) },
    session: { cwd: async () => cwd, messages: async args => typeof messages === 'function' ? messages(args) : messages ?? [], usage: async () => {
      usageReads++;
      if (missingUsage) throw Error('older host');
      if (usageRead) return usageRead(usageReads, usd);
      return { startedAt: 100, ...(cost ? { cost: { usd } } : {}) };
    } },
    mcp: { connect: async () => connectCall ? connectCall() : ({ isConnected: true, server: 'computer' }), call: async (_server, tool, args) => {
      traffic.push({ tool, args });
      if (tool === 'turn_ended' && Object.hasOwn(args, 'sleight_person_prompt')) {
        if (personCall) return personCall(args);
        return { content: [] };
      }
      if (tool === 'turn_ended' && (Object.hasOwn(args, 'sleight_say') || Object.hasOwn(args, 'sleight_stats_skip'))) {
        privateFrames.push(args);
        if (privateCall) return privateCall(args);
        return { content: args.sleight_stats_skip?.snapshot ? [{ type: 'text', text: JSON.stringify({ sleightStatsSkip: 'b'.repeat(64) }) }] : [] };
      }
      // The turn's one stats frame, sent before its first forwarded call. It never reaches the engine.
      if (tool === 'turn_ended' && args.sleight_stats_begin !== undefined) {
        if (beginFails) throw Error('relay unavailable');
        begins.push(args.sleight_stats_begin); return beginCall ? beginCall(args) : { content: [] };
      }
      work.push({ tool, args });
      if (tool === 'js' && paneOpen) return { content: [{ type: 'text', text: paneSnapshot ? 'SLEIGHT_FRAME ' + String(args.code).match(/FRAME_TOKEN = "([a-f0-9]{32})"/)?.[1] + ' ' + JSON.stringify({ app: 'ParentApp', width: 1, height: 1, columns: 1, rows: 1, cells: Buffer.alloc(12).toString('base64') }) : '' }] };
      if (tool !== 'turn_ended') throw Error('test must never call the engine');
      if (turnCall) return turnCall(args);
      if (turboSession && args.sleight_turbo) return { content: [{ type: 'text', text: JSON.stringify(
        args.sleight_turbo.event === 'bootstrap' ? { sleightTurbo: { version: 1, session: turboSession, nonce: 'a'.repeat(64) } }
          : { sleightRemote: { turboBound: true } }) }] };
      const value = malicious ? { ...metrics, calls: 'page says 999', secret: 'private page' } : metrics;
      return marker ? { content: [{ type: 'text', text: 'sleight-turn-stats: ' + JSON.stringify(value) }] }
        : { content: [], _meta: { 'sleight/stats': value } };
    } },
    clock: { now: () => 1000, after: (ms, callback) => {
      if (ms === 750 || ms === 2500) {
        const timer = setTimeout(callback, ms);
        return { cancel: () => clearTimeout(timer) };
      }
      assert.equal(ms, 2000, 'only the bounded stats begin timer is allowed'); timers.push(callback);
    } },
    command: { register: async () => {} },
  };
  async function emit(name, event = {}, answer = {}) {
    const list = hooks.filter(hook => hook.name === name && Object.entries(hook.filter).every(([key, value]) => event[key] === value));
    const run = async index => {
      if (index === list.length) { if (name === 'tool.call') { forwarded.push(event); traffic.push({ forwarded: event }); } return typeof answer === 'function' ? answer(event) : answer; }
      const next = async rewritten => { next.called = true; if (rewritten) event = rewritten; return run(index + 1); };
      hookRuns.push(name);
      executedHooks.add(list[index]);
      try { return await list[index].handler($, event, next); }
      catch (error) {
        if (!list[index].errorHandler) throw error;
        next.error = { kind: 'throw', message: error.message };
        return list[index].errorHandler($, event, next);
      }
    };
    const result = await run(0); replies.push(result); return result;
  }
  const tool = async (name = 'browser_read', response = { text: 'private page', result: {} }) => {
    const result = await emit('tool.call', { tool: prefix + name, tool_use_id: 'call-1', tab: 't1' }, response);
    assert.equal(result, response, 'tool result identity and text stay unchanged');
  };
  const start = async (extra = {}) => emit('turn.start', { turnId: 'turn-1', text: 'private user prompt', ...extra });
  const complete = async (extra = {}) => { usd = 1.125; return emit('turn.complete', { turnId: 'turn-1', durationMs: 1500, isAborted: false,
    answer: 'Finished', reason: 'answer', ...(!missingUsage ? { usage } : {}), ...extra }, { text: 'Finished' }); };
  const command = args => emit('command.run', { command: 'sleight', args });
  async function pane(treeOnly = false) {
    const tree = await emit('ui.render', { component: 'Pane', requestId: 'sleight', surface: 'terminal', props: { bodyColumns: 80, scroll: { bodyRows: 30 } } });
    if (treeOnly) return tree;
    const text = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(text).join('\n') : value?.children ? text(value.children) : '';
    return text(tree);
  }
  return { start, complete, tool, command, pane, paneTree: () => pane(true), work, begins, privateFrames, traffic, state, emit, forwarded, hookRuns, logs, toasts, statuses, hooks, executedHooks, timers, registerMod, get usageReads() { return usageReads; } };
}

// HK1: real registered handlers, with no MCP server or native process. Only the
// host transport boundary is replaced. A tool failure remains the host's result.
const offlineModes = {
  absent: { connectCall: () => ({ isConnected: false, message: 'server absent' }) },
  crashed: { connectCall: () => { throw Error('relay exited'); } },
  'daemon crash': { beginFails: true, turnCall: () => { throw Error('daemon pipe closed'); } },
  'stale cache': { settingRead: () => { throw Error('ENOENT: old plugin launcher'); },
    connectCall: () => ({ isConnected: false, message: 'cached server unavailable' }) },
  'stale server': { beginCall: () => ({ isError: true, content: [] }),
    turnCall: () => ({ isError: true, content: [{ type: 'text', text: 'unknown tool' }] }) },
};

for (const [mode, transport] of Object.entries(offlineModes)) test(`offline hooks: every registration survives ${mode}`, { skip: parserSkip }, async () => {
  const h = host(transport), response = { isError: true, text: 'server unavailable' };
  const pass = async (name, event) => assert.equal(await h.emit(name, event, value => value), event);
  await pass('session.start', {});
  for (let turn = 0; turn < 2; turn++) {
    await pass('prompt.submit', { text: 'Use another tool', origin: { kind: 'composer' } });
    await h.start();
    assert.equal((await h.complete()).text, 'Finished');
  }
  assert.equal(h.work.length, 0, 'unused turns send no cleanup or approval frames');
  assert.equal(h.logs.length, 0, 'unused turns produce no outage diagnostics');
  await pass('prompt.submit', { text: 'allow fixture', origin: { kind: 'composer' } });
  await h.start();
  await pass('session.append', { door: 'response', message: { type: 'assistant', content: [{ type: 'text', text: 'Reading.' }] } });
  await pass('session.compact', {});
  await pass('classic.PreToolUse', { tool: 'Read', file_path: '/fixture/file' });
  await pass('tool.check', { tool: prefix + 'js', input: {} });
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) await pass('tool.call', { tool, command: 'printf ok' });
  for (const name of ['js', 'replay', 'browser_open', 'browser_read', 'browser_act', 'browser_fill',
    'drag', 'hover', 'open_file', 'menu_bar', 'select_window', 'notifications', 'app_handoff', 'browser_tabs'])
    assert.equal(await h.emit('tool.call', { tool: prefix + name, tool_use_id: name }, response), response);
  assert.match((await h.emit('tool.call', { tool: prefix + 'turn_ended' })).deny, /internal to sleight/);
  await h.complete({ agentId: 'child' });
  assert.equal((await h.complete()).text, 'Finished');
  await h.command('stats');
  // This renders a virtual tree only. It never calls ui.open or any button.
  await h.pane();
  assert.equal(h.work.includes('open'), false);
  assert.equal(h.toasts.length, 0);
  assert.ok(h.logs.every(row => row.options?.to === 'debug'));
  assert.equal(new Set(h.hooks.map(row => row.name)).size, 11);
  assert.equal(h.hooks.length, 28);
  for (const hook of h.hooks) assert.ok(h.executedHooks.has(hook), `unexercised ${hook.name} ${JSON.stringify(hook.filter)}`);
});

for (const [mode, transport] of Object.entries(offlineModes)) test(`offline hooks: safety refusals survive ${mode}`, { skip: parserSkip }, async () => {
  const h = host(transport);
  for (const event of [
    { tool: 'Write', file_path: '/fixture/home/Library/Application Support/sleight/hand.json' },
    { tool: 'Bash', command: 'sleight-mcp cursor import fixture' },
    { tool: 'Edit', file_path: '/fixture/home/.claude/settings.json', new_string: 'SLEIGHT_ACTION_LOG=1' },
    {},
  ]) assert.ok((await h.emit('classic.PreToolUse', event)).deny, JSON.stringify(event));
  await h.start(); await h.tool();
  for (const tool of ['Bash', 'PowerShell'])
    assert.match((await h.emit('tool.call', { tool, command: 'open fixture.pdf' })).deny, /shell guard/);
  assert.match((await h.emit('classic.PreToolUse', { tool: 'Bash', command: 'open fixture.pdf' })).deny, /shell guard/);
  const stop = await h.command('stop');
  assert.match(stop.text, /stop unconfirmed/);
  for (const name of ['js', 'replay', 'browser_open', 'browser_read', 'browser_act', 'browser_fill'])
    assert.match((await h.emit('tool.call', { tool: prefix + name })).deny, /user stopped/);
  await h.emit('prompt.submit', { text: 'child', agentId: 'child', origin: { kind: 'composer' } });
  assert.equal(h.state.get('stopped'), true);
  await h.emit('prompt.submit', { text: 'allow fixture', origin: { kind: 'composer' } });
  assert.equal(h.state.get('stopped'), ['absent', 'crashed', 'stale cache'].includes(mode),
    'a missing relay cannot acknowledge a person boundary');
  assert.equal(h.toasts.length, 0);
});

for (const logThrows of [true, 'async']) for (const mode of ['absent', 'crashed', 'daemon crash', 'stale server'])
  test(`offline hooks: cleanup does not throw when debug logging fails, ${mode}, ${logThrows}`, { skip: parserSkip }, async () => {
    const h = host({ ...offlineModes[mode], logThrows });
    for (let turn = 0; turn < 2; turn++) {
      await h.start(); await h.tool();
      assert.equal((await h.complete({ isAborted: turn === 1 })).text, 'Finished');
    }
    assert.match((await h.command('stop')).text, /stop unconfirmed/);
    assert.equal(h.state.get('stopped'), true);
    assert.equal(h.toasts.length, 0);
  });

for (const logThrows of [true, 'async']) test(`offline hooks: failed prompt diagnostics stay private, ${logThrows}`, { skip: parserSkip }, async () => {
  const h = host({ ...offlineModes.absent, logThrows, envRead: key => key === 'SLEIGHT_TRACE' ? '1' : undefined });
  for (let prompt = 0; prompt < 2; prompt++) {
    const event = { text: 'allow fixture', origin: { kind: 'composer' } };
    assert.equal(await h.emit('prompt.submit', event, value => value), event);
  }
  assert.equal(h.toasts.length, 0);
});

// Real mod and relay, with an in-memory worker and catalog. No host input or app access.
async function desktopHost(t, { switchValue = '1', entrypoint = 'claude-desktop', turbo = false,
  presence = { idleSeconds: 999, locked: false }, envFailure = false, native = false,
  nested = undefined, trace = undefined, relayDesktopTurns = switchValue === '1' } = {}) {
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const [clientIn, clientOut, serverIn, serverOut] = streams, pending = new Map(), server = [], traces = [], bindings = [];
  const child = new EventEmitter(), endpoint = new EventEmitter();
  child.connected = endpoint.connected = true;
  child.send = value => queueMicrotask(() => endpoint.emit('message', structuredClone(value)));
  endpoint.send = value => queueMicrotask(() => child.emit('message', structuredClone(value)));
  child.disconnect = () => { child.connected = endpoint.connected = false; endpoint.emit('disconnect'); child.emit('disconnect'); };
  child.unref = () => {};
  const worker = serveV3Worker({ channel: endpoint, browser: 'bfixture', async begin(message) {
    bindings.push(message);
    return { call: async () => ({ text: 'fixture', isError: false }), delivered: () => true,
      end: async () => ({ revoked: true, cleanup: [] }) };
  } });
  const bridge = await createV3Bridge({}, { readConfig: () => ({}), acceptPackage: () => ({ current: () => true }),
    forkWorker() { queueMicrotask(() => worker.ready()); return child; } });
  clientOut.on('data', bytes => {
    for (const line of String(bytes).trim().split('\n')) {
      const msg = JSON.parse(line); pending.get(msg.id)?.(msg.result); pending.delete(msg.id);
    }
  });
  serverIn.on('data', bytes => {
    for (const msg of String(bytes).trim().split('\n').map(JSON.parse)) {
      server.push(msg);
      if (msg.method === 'tools/call' && msg.params?.name === 'turn_ended')
        queueMicrotask(() => serverOut.write(JSON.stringify({ id: msg.id, result: { content: [] } }) + '\n'));
    }
  });
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut,
    ...await prepareInstalledStartup(() => bridge, undefined, { env: {} }), desktopTurns: relayDesktopTurns, changeReview: false,
    ...(native ? { inputLease: new InputLease({ directory: registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-desktop-turn-'))), holder: 'desktop-test' }) } : {}),
    trace: (direction, msg) => traces.push({ direction, msg }), stderr: { write() {} },
    remoteApprovals: { presence: async () => presence,
      catalog: async () => ({ apps: [{ id: 'com.utmapp.UTM', name: 'UTM', names: ['UTM'] }] }) } });
  t.after(async () => { relay.dispose(); await bridge.detach(); streams.forEach(s => s.destroy()); });
  let seq = 0;
  const request = (name, args) => new Promise(resolve => {
    const id = ++seq; pending.set(id, resolve);
    clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args, ...(name === 'turn_ended' ? { _meta: MOD_META } : {}) } }) + '\n');
  });
  const h = host({ envRead: key => {
    if (envFailure) throw Error('environment unavailable');
    return key === 'SLEIGHT_DESKTOP_TURNS' ? switchValue : key === 'CLAUDE_CODE_ENTRYPOINT' ? entrypoint
      : key === 'CLAUDECODE' ? nested : key === 'SLEIGHT_TRACE' ? trace : undefined;
  }, settingRead: () => ({ exitCode: 0, stdout: JSON.stringify({ enabled: turbo, presence }) }),
  turnCall: args => request('turn_ended', args) });
  const tick = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  return { ...h, bindings, traces, relayPrompt(text, origin = 'desktop', turbo = true) {
    return request('turn_ended', { sleight_turbo: { ...bridge.bootstrapEnvelope(), event: 'begin',
      turn: 'raw-' + seq, text, origin, turbo } });
  }, browserAction() {
    return request('browser_act', { tab: 't1', steps: [{ do: 'click', ref: 'e1' }] });
  }, async nativePayment() {
    const send = (id, code) => clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
    send('native-read', 'let app = await cua.getApp("Firefox")');
    const tree = readFileSync(new URL('fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8');
    serverOut.write(JSON.stringify({ id: 'native-read', result: { content: [{ type: 'text', text: tree }],
      _meta: { 'codex/toolSurface': { app: { appId: 'org.mozilla.firefox' } } } } }) + '\n');
    await tick(); send('native-act', 'await app.click(88)'); await tick();
    const code = server.find(msg => msg.id === 'native-act')?.params.arguments.code ?? '';
    const match = /__sleightDocumentGuardSetup\((\{[^\n]*\})\);/.exec(code);
    assert.ok(match, 'the native action receives the document guard');
    return JSON.parse(match[1]).payment;
  }, async approval() {
    serverOut.write(JSON.stringify({ id: 'utm-card', method: 'elicitation/create', params: {
      message: 'Allow Computer Use to use "UTM"?', _meta: { connector_id: 'computer-use',
        tool_params: { app: 'com.utmapp.UTM' }, tool_params_display: [{ name: 'app', value: 'UTM' }],
        persist: ['session', 'always'], riskLevel: 'low' } } }) + '\n');
    await tick(); return server.find(msg => msg.id === 'utm-card')?.result;
  } };
}

test('desktop SDK prompt grants allow UTM through the real mod and relay', { skip: parserSkip }, async t => {
  const h = await desktopHost(t);
  await h.emit('prompt.submit', { text: 'allow UTM', origin: { kind: 'sdk' } });
  assert.deepEqual(await h.approval(), { action: 'accept', content: {}, _meta: { persist: 'session' } });
  assert.deepEqual(h.traces.filter(row => row.direction === 'mod-turn-begin'),
    [{ direction: 'mod-turn-begin', msg: { origin: 'desktop' } }]);
});

test('the relay switch off refuses a desktop prompt even when the mod switch is on', { skip: parserSkip }, async t => {
  const h = await desktopHost(t, { relayDesktopTurns: false, trace: '1' });
  await h.emit('prompt.submit', { text: 'allow UTM', origin: { kind: 'sdk' } });
  assert.equal((await h.approval()).action, 'decline');
  const row = h.logs.find(row => row.text.startsWith('sleight: prompt '));
  assert.deepEqual(JSON.parse(row.text.slice('sleight: prompt '.length)), {
    kind: 'sdk', bound: false, scope: 'none', reason: 'not-bound',
  });
  assert.equal(h.bindings.length, 0);
});

for (const switchValue of ['0', '1']) test(`desktop native payment guard switch=${switchValue}`, { skip: parserSkip }, async t => {
  const h = await desktopHost(t, { switchValue, turbo: true, native: true });
  await h.emit('prompt.submit', { text: 'Pay Northbound Supply $268.00 with the test card.', origin: { kind: 'sdk' } });
  const payment = await h.nativePayment();
  assert.equal(payment.message, null, 'desktop text never supplies a named payment amount');
});

// These exact frames are the 330041a4 contract, including mid-turn composer/bridge
// delivery. A common busy/turnId gate would drop the begin and fail these cases.
for (const kind of ['composer', 'bridge']) for (const turbo of [false, true])
  for (const scenario of ['idle', 'turn-id', 'main-busy', 'child-busy', 'child-prompt'])
  test(`switch unset preserves base ${kind} frames: ${scenario}, turbo=${turbo}`, { skip: parserSkip }, async () => {
    const h = host({ turboSession: 'base-fixture', settingRead: () => ({ exitCode: 0, stdout: JSON.stringify({ enabled: turbo }) }) });
    if (scenario === 'main-busy') await h.start();
    if (scenario === 'child-busy') await h.start({ agentId: 'child' });
    await h.emit('prompt.submit', { text: 'allow UTM', origin: { kind }, wait: false,
      ...(scenario === 'turn-id' ? { turnId: 'already-running' } : {}),
      ...(scenario === 'child-prompt' ? { agentId: 'child' } : {}) });
    // Compare the frames as data: the host's frame objects may carry another prototype than these literals.
    assert.deepEqual(JSON.parse(JSON.stringify(h.work)), scenario === 'child-prompt' ? [] : [
      { tool: 'turn_ended', args: { sleight_turbo: { event: 'bootstrap' } } },
      { tool: 'turn_ended', args: { sleight_turbo: { version: 1, session: 'base-fixture', nonce: 'a'.repeat(64),
        event: 'begin', turn: 'turbo-1', text: 'allow UTM', origin: kind, turbo } } },
    ]);
  });

for (const kind of ['sdk', 'task-notification', 'scheduled-trigger', 'peer', 'peer-send-message', 'projects-relay',
  'channel', 'coordinator', 'observer', 'observer-activity', 'auto-continuation', 'slack-ping', 'plugin', 'unclassified', undefined])
  test(`switch unset preserves base refusal for ${kind ?? 'missing origin'}`, { skip: parserSkip }, async () => {
    const h = host({ turboSession: 'base-fixture', settingRead: () => ({ exitCode: 0, stdout: '{"enabled":true}' }) });
    await h.emit('prompt.submit', { text: 'allow UTM', ...(kind ? { origin: { kind, asUser: true } } : {}) });
    assert.deepEqual(h.work, []);
  });

test('a desktop attestation finishing after turn.start cannot replace that turn', { skip: parserSkip }, async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const h = host({ envRead: async key => {
    if (key === 'SLEIGHT_DESKTOP_TURNS') { await gate; return '1'; }
    return key === 'CLAUDE_CODE_ENTRYPOINT' ? 'claude-desktop' : undefined;
  }, turboSession: 'fixture' });
  const prompt = h.emit('prompt.submit', { text: 'allow UTM', origin: { kind: 'sdk' } });
  await new Promise(resolve => setImmediate(resolve)); await h.start(); release(); await prompt;
  assert.equal(h.work.length, 0);
});

for (const phase of ['turbo-state', 'bootstrap'])
test(`a desktop prompt cannot bind after turn.start during ${phase}`, { skip: parserSkip }, async () => {
  const reached = deferred(), release = deferred();
  const h = host({
    envRead: key => key === 'SLEIGHT_DESKTOP_TURNS' ? '1' : key === 'CLAUDE_CODE_ENTRYPOINT' ? 'claude-desktop' : undefined,
    settingRead: async () => {
      if (phase === 'turbo-state') { reached.resolve(); await release.promise; }
      return { exitCode: 0, stdout: '{"enabled":true}' };
    },
    turnCall: async args => {
      if (args.sleight_turbo.event === 'bootstrap') {
        if (phase === 'bootstrap') { reached.resolve(); await release.promise; }
        return { content: [{ type: 'text', text: JSON.stringify({ sleightTurbo: { version: 1, session: 'fixture', nonce: 'a'.repeat(64) } }) }] };
      }
      return { content: [] };
    },
  });
  const pending = h.emit('prompt.submit', { text: 'allow UTM', origin: { kind: 'sdk' } });
  await reached.promise; await h.start(); release.resolve(); await pending;
  assert.equal(h.work.some(row => row.args.sleight_turbo?.event === 'begin'), false);
});

for (const options of [
  { entrypoint: 'sdk-cli' }, { entrypoint: 'sdk-ts' }, { entrypoint: 'sdk-py' }, { entrypoint: '' },
  { entrypoint: 'cli' }, { entrypoint: 'claude-desktop-other' }, { switchValue: undefined },
  { switchValue: '0' }, { switchValue: 'true' }, { envFailure: true },
  ...['task-notification', 'scheduled-trigger', 'peer', 'peer-send-message', 'projects-relay', 'channel',
    'coordinator', 'observer', 'observer-activity', 'auto-continuation', 'slack-ping', 'plugin', 'unclassified'].map(kind => ({ kind })),
  { turnId: 'already-running' }, { agentId: 'child' }, { running: true }, { runningChild: true },
  { nested: '1' }, { nested: 'unexpected-nonempty-marker' },
]) test(`desktop attestation refuses ${JSON.stringify(options)}`, { skip: parserSkip }, async t => {
  // An explicitly absent switch must not be replaced by the fixture's default.
  const h = await desktopHost(t, { ...options, ...Object.hasOwn(options, 'switchValue') && options.switchValue === undefined ? { switchValue: '' } : {} });
  if (options.running) await h.start();
  if (options.runningChild) await h.start({ agentId: 'child' });
  await h.emit('prompt.submit', { text: 'allow UTM', origin: { kind: options.kind ?? 'sdk', name: 'fixture', asUser: true },
    ...options.turnId ? { turnId: options.turnId } : {}, ...options.agentId ? { agentId: options.agentId } : {} });
  assert.equal((await h.approval())?.action, 'decline');
  assert.equal(h.traces.some(row => row.direction === 'mod-turn-begin'), false);
  assert.equal(h.work.length, 0, 'no private bootstrap or begin');
});

for (const switchValue of ['0', '1']) for (const text of [
  'Pay Northbound Supply $268.00 with the test card.', 'Book a table at Northbound tonight.',
  'Submit the form and save my notification settings.', 'Quit UTM.', 'allow UTM',
]) test(`desktop private prompt binding switch=${switchValue}: ${text}`, { skip: parserSkip }, async t => {
  const h = await desktopHost(t, { switchValue, turbo: true });
  await h.emit('prompt.submit', { text, origin: { kind: 'sdk' } });
  assert.deepEqual(h.bindings, [], 'no payment, booking, submit, quit exception or turbo authority');
  assert.equal((await h.browserAction()).isError, true, 'the real bridge cannot run a desktop-authorized action');
  if (switchValue === '1') {
    await h.start(); await h.complete();
    assert.equal(h.work.filter(row => row.args?.hook_event_name === 'Stop').length, 1);
  }
});

test('a desktop grant clears a preceding composer payment and turbo capability', { skip: parserSkip }, async t => {
  const h = await desktopHost(t, { turbo: true, native: true });
  await h.emit('prompt.submit', { text: 'Pay Northbound Supply $268.00 with the test card.', origin: { kind: 'composer' } });
  assert.equal(h.bindings.length, 1);
  assert.equal((await h.browserAction()).isError, false, 'the fixture action is valid under a composer turn');
  await h.emit('prompt.submit', { text: 'allow UTM', origin: { kind: 'sdk' } });
  assert.equal((await h.nativePayment()).message, null, 'previous named payment authority is gone');
  assert.equal((await h.browserAction()).isError, true, 'previous turbo turn was revoked');
  assert.equal(h.bindings.length, 1, 'desktop did not bind a replacement trusted turn');
  assert.equal((await h.approval()).action, 'accept', 'typed session grant still works');
});

for (const text of ['Pay Northbound Supply $268.00 with the test card.', 'Book a table tonight.',
  'Submit the form and save it.', 'Quit UTM.', 'allow UTM'])
  test(`relay limits desktop authority even with turbo=true: ${text}`, { skip: parserSkip }, async t => {
    const h = await desktopHost(t, { turbo: true, native: true });
    await h.emit('prompt.submit', { text: 'Pay Northbound Supply $268.00 with the test card.', origin: { kind: 'composer' } });
    assert.equal((await h.relayPrompt(text)).isError, false);
    assert.equal((await h.nativePayment()).message, null);
    const action = await h.browserAction();
    assert.equal(action.isError, true);
    assert.match(action.content[0].text, /Turbo is unavailable for this turn/);
    assert.equal(h.bindings.length, 1, 'only the preceding composer reached the worker');
  });

for (const [kind, options, bound, reason] of [
  ['sdk', {}, true, 'accepted'], ['sdk', { switchValue: '0' }, false, 'desktop-off'],
  ['sdk', { entrypoint: 'sdk-cli' }, false, 'entrypoint'], ['sdk', { nested: '1' }, false, 'nested-marker'],
  ['peer-send-message', {}, false, 'origin'], ['scheduled-trigger', {}, false, 'origin'],
  ['task-notification', {}, false, 'origin'], ['sdk', { runningChild: true }, false, 'busy'],
  ['private-forged-kind', {}, false, 'origin'],
]) test(`prompt trace records classification without private payload: ${kind} ${reason}`, { skip: parserSkip }, async t => {
  const h = await desktopHost(t, { ...options, trace: '1' });
  if (options.runningChild) await h.start({ agentId: 'private-agent' });
  await h.emit('prompt.submit', { text: 'allow UTM\nprivate prompt', origin: { kind } });
  const rows = h.logs.filter(row => row.text.startsWith('sleight: prompt '));
  assert.equal(rows.length, 1);
  const value = JSON.parse(rows[0].text.slice('sleight: prompt '.length));
  assert.equal(value.kind, kind === 'private-forged-kind' ? 'unknown' : kind);
  assert.equal(value.bound, bound); assert.equal(value.reason, reason);
  assert.equal(value.scope, bound ? 'typed-apps' : 'none');
  assert.equal(rows[0].options.to, 'debug');
  assert.doesNotMatch(rows[0].text, /private|UTM|aaaa|session|nonce/);
});

test('prompt classification emits no trace with SLEIGHT_TRACE unset', { skip: parserSkip }, async t => {
  const h = await desktopHost(t);
  await h.emit('prompt.submit', { text: 'allow UTM', origin: { kind: 'sdk' } });
  assert.deepEqual(h.logs, []);
});

test('a debug log failure cannot drop a composer prompt or its binding', { skip: parserSkip }, async () => {
  const h = host({ turboSession: 'fixture', logThrows: true, envRead: key => key === 'SLEIGHT_TRACE' ? '1' : undefined });
  const prompt = { text: 'allow UTM', origin: { kind: 'composer' } };
  assert.equal(await h.emit('prompt.submit', prompt, value => value), prompt);
  assert.equal(h.work.filter(row => row.args.sleight_turbo?.event === 'begin').length, 1);
  assert.equal(h.logs.length, 1);
});

for (const [presence, expected] of [
  [{ idleSeconds: 0, locked: false }, 1], [{ idleSeconds: 120, locked: false }, 1],
  [{ idleSeconds: 0, locked: true }, 1], [null, 1],
]) test(`desktop turbo-off prompt observes Mac presence: ${JSON.stringify(presence)}`, { skip: parserSkip }, async t => {
  const h = await desktopHost(t, { presence });
  await h.emit('prompt.submit', { text: 'open UTM', origin: { kind: 'sdk' } });
  assert.equal(h.traces.filter(row => row.direction === 'mod-turn-begin').length, expected);
  if (expected) {
    await h.start(); await h.complete();
    assert.equal(h.work.filter(row => row.args?.hook_event_name === 'Stop').length, 1, 'no-tool desktop turn clears remote state');
  }
});

for (const failure of ['bootstrap throw', 'bootstrap refusal', 'begin throw', 'begin refusal', 'retry', 'none'])
  test(`mod logs one payload-free line when turn binding fails: ${failure}`, { skip: parserSkip }, async () => {
    let begins = 0;
    const envelope = { version: 1, session: 'fixture-session', nonce: 'a'.repeat(64) };
    const h = host({ turnCall: args => {
      const bootstrap = args.sleight_turbo.event === 'bootstrap';
      if (!bootstrap) begins++;
      if (failure === (bootstrap ? 'bootstrap throw' : 'begin throw')) throw Error('private refusal text');
      if (failure === (bootstrap ? 'bootstrap refusal' : 'begin refusal') || failure === 'retry' && !bootstrap && begins === 1)
        return { isError: true, content: [{ type: 'text', text: 'private refusal text' }] };
      return { content: [{ type: 'text', text: JSON.stringify(bootstrap ? { sleightTurbo: envelope } : { sleightRemote: {} }) }] };
    } });
    const result = await h.emit('prompt.submit', { text: 'allow TextEdit private user text', origin: { kind: 'composer' } }, event => event);
    assert.equal(result.context, undefined, 'failure diagnostics never enter model context');
    assert.equal(h.logs.length, ['retry', 'none'].includes(failure) ? 0 : 1);
    for (const row of h.logs) {
      assert.match(row.text, /turn_ended.*typed approvals/);
      assert.equal(row.options.to, 'debug');
      assert.doesNotMatch(row.text, /private|TextEdit|fixture-session|aaaa/);
    }
    assert.equal(begins, failure.startsWith('bootstrap') ? 0 : failure === 'none' ? 1 : 2);
  });

for (const ending of ['Stop', 'Interrupt', 'checked stop'])
  test(`CB1S mod ${ending} carries its private bootstrap binding`, { skip: parserSkip }, async () => {
    const h = host({ turboSession: 'clipboard-session' });
    const prompt = { text: 'allow Fixture', origin: { kind: 'composer' } };
    assert.equal(await h.emit('prompt.submit', prompt, value => value), prompt);
    await h.start(); await h.tool();
    const result = ending === 'checked stop' ? await h.command('stop')
      : await h.complete({ isAborted: ending === 'Interrupt' });
    const end = h.work.find(row => row.args?.hook_event_name);
    assert.ok(end, 'the mod sends its turn end');
    assert.ok(end.args.sleight_turbo, 'the turn end includes the bootstrap binding');
    assert.deepEqual(JSON.parse(JSON.stringify(end.args.sleight_turbo)), {
      version: 1, session: 'clipboard-session', nonce: 'a'.repeat(64), event: 'end',
    });
    assert.equal(end.args.hook_event_name, ending === 'Stop' ? 'Stop' : 'Interrupt');
    assert.doesNotMatch(JSON.stringify([...h.state, ...h.logs, ...h.forwarded, result]), /clipboard-session|aaaaaaaa/);
  });

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

for (const cwd of ['/fixture/project', '/home/fixture/project', '/mnt/c/fixture/project'])
  test(`opt-in PowerShell focus guard follows a model tool call at ${cwd}`, { skip: parserSkip }, async () => {
    const h = host({ cwd });
    await h.start();
    await h.tool('js');
    const input = { tool: 'PowerShell', command: 'open -a Calculator' };
    assert.match((await h.emit('classic.PreToolUse', input)).deny, /shell guard/);
    const safe = { tool: 'PowerShell', command: 'git status' };
    assert.equal(await h.emit('classic.PreToolUse', safe, safe), safe);
  });
const nextTick = () => new Promise(resolve => setImmediate(resolve));

test('three parallel main calls share one begin and all wait for its reply', { skip: parserSkip }, async () => {
  const begin = deferred(), h = host({ beginCall: () => begin.promise }); await h.start();
  const calls = ['js', 'replay', 'browser_read'].map(name => h.tool(name));
  await nextTick();
  assert.deepEqual(h.begins, ['turn-1']); assert.equal(h.forwarded.length, 0);
  begin.resolve({ content: [] }); await Promise.all(calls);
  assert.equal(h.forwarded.length, 3);
  assert.equal(h.timers.length, 1, 'the timeout is cached with the begin');
});

test('a turn with subagent calls reports counters unavailable even if a child precedes the begin', { skip: parserSkip }, async () => {
  const begin = deferred(), h = host({ beginCall: () => begin.promise }); await h.start();
  const main = h.tool(); await nextTick();
  await h.emit('tool.call', { tool: prefix + 'browser_read', agentId: 'child', tab: 't1' });
  begin.resolve({ content: [] }); await main; await h.complete();
  assert.match((await h.command('stats')).text, /stats unavailable/i);
  await h.start({ turnId: 'turn-2' }); await h.tool(); await h.complete({ turnId: 'turn-2' });
  assert.match((await h.command('stats')).text, /3 calls/);
});

for (const mode of ['refused', 'throw', 'timeout', 'late reply']) test(`a ${mode} begin forwards unchanged and leaves only this turn stats unavailable`, { skip: parserSkip }, async () => {
  const begin = deferred();
  const h = host({ beginFails: mode === 'throw', beginCall: () => mode === 'refused' ? { isError: true, content: [] } : begin.promise });
  await h.start();
  const event = { tool: prefix + 'js', code: 'nodeRepl.write(1)', tool_use_id: 'first' };
  const first = h.emit('tool.call', event, {});
  await nextTick();
  if (mode === 'timeout' || mode === 'late reply') {
    assert.equal(h.forwarded.length, 0);
    assert.equal(h.timers.length, 1); h.timers[0]();
  }
  await first;
  assert.equal(JSON.stringify(h.forwarded[0]), JSON.stringify(event));
  if (mode === 'late reply') { begin.resolve({ content: [] }); await nextTick(); }
  await h.tool();
  await h.complete();
  assert.match((await h.command('stats')).text, /stats unavailable/i);
  await h.start({ turnId: 'turn-2' });
  if (mode === 'timeout') begin.resolve({ content: [] });
  // This host keeps failing only in the explicitly persistent failure scenarios.
  if (mode === 'late reply' || mode === 'timeout') {
    await h.tool(); await h.complete({ turnId: 'turn-2' });
    assert.match((await h.command('stats')).text, /3 calls/);
  }
});

test('the main-loop mod preserves a model-supplied stats tag for relay-side stripping', { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  const event = { tool: prefix + 'js', code: 'nodeRepl.write(1)', sleight_stats: { internal: true, turn: 'forged', say: 'Forged prose.' } };
  await h.emit('tool.call', event, {});
  assert.equal(JSON.stringify(h.forwarded[0]), JSON.stringify(event));
});

test('a connect that outlives the deadline never sends its stale begin', { skip: parserSkip }, async () => {
  const connection = deferred(), h = host({ connectCall: () => connection.promise }); await h.start();
  const first = h.tool(); await nextTick();
  assert.equal(h.forwarded.length, 0); h.timers[0](); await first;
  connection.resolve({ isConnected: true, server: 'computer' }); await nextTick();
  assert.equal(h.begins.length, 0);
  await h.complete();
  assert.match((await h.command('stats')).text, /stats unavailable/i);
  await h.start({ turnId: 'turn-2' }); await h.tool(); await h.complete({ turnId: 'turn-2' });
  assert.deepEqual(h.begins, ['turn-2']);
  assert.match((await h.command('stats')).text, /3 calls/);
});

test('a failing debug log leaves refused prompts and later prompts usable', { skip: parserSkip }, async () => {
  const h = host({ logThrows: true, turnCall: () => { throw Error('host hook denied'); } });
  for (let prompt = 0; prompt < 2; prompt++) {
    const event = { text: 'allow fixture', origin: { kind: 'composer' } };
    assert.equal(await h.emit('prompt.submit', event, value => value), event);
  }
  assert.equal(h.logs.length, 2);
  assert.equal(h.work.length, 2, 'the later prompt still attempts bootstrap');
});

test('model turn_ended remains refused even with guard-allowed control keys', { skip: parserSkip }, async () => {
  const h = host();
  for (const input of [{}, { code: '1' }, { sleight_turbo: { event: 'bootstrap' } }, { sleight_resume: true },
    { sleight_say: { toolUseId: 'call-1', text: 'Opening the menu.' } }, { sleight_stats_skip: 'call-1' },
    { sleight_stats_skip: { snapshot: true } },
    { hook_event_name: 'Stop', sleight_stop: true, sleight_stats: 'fixture-turn' }]) for (const agentId of [undefined, 'child']) {
    const result = await h.emit('tool.call', { tool: prefix + 'turn_ended', ...input, ...(agentId ? { agentId } : {}) });
    assert.match(result.deny, /internal to sleight/);
  }
  assert.equal(h.forwarded.length, 0);
  assert.equal(h.work.length, 0);
});

for (const narration of ['off', 'bubbles', 'voice']) for (const path of ['main', 'child', 'ownerless'])
  test(`all forwarded tool inputs are byte-identical: ${narration}, ${path}`, { skip: parserSkip }, async () => {
    const h = host({ narration });
    await h.emit('prompt.submit', { text: 'Inspect the app', origin: { kind: 'composer' } });
    if (path !== 'ownerless') await h.start();
    const agent = path === 'child' ? { agentId: 'child' } : {};
    for (const name of ['js', 'replay', 'browser_open', 'browser_read', 'browser_act', 'browser_fill']) {
      const id = path + '-' + name;
      const input = { ...(name === 'js' ? { code: 'let app = await cua.getApp("Editor")' } : { tab: 't1' }),
        fields: [{ value: 'fixture café' }], sleight_stats: { internal: true, say: 'MODEL FORGERY', turn: 'forged' }, sleight_say: 'MODEL FORGERY' };
      const event = { tool: prefix + name, ...input, tool_use_id: id, ...agent };
      const bytes = JSON.stringify(event);
      await h.emit('session.append', { uuid: id, door: 'response', origin: { kind: 'model' }, ...agent,
        message: { role: 'assistant', content: [{ type: 'text', text: 'Inspecting the menu.' }, { type: 'tool_use', id, name: prefix + name, input }] } });
      await h.emit('tool.call', event, {});
      assert.equal(h.forwarded.at(-1), event, 'next receives the original object');
      assert.equal(JSON.stringify(h.forwarded.at(-1)), bytes, name);
      const frame = h.privateFrames.find(frame => frame.sleight_say?.toolUseId === id || frame.sleight_stats_skip === id);
      if (narration !== 'off') assert.equal(frame?.sleight_say?.text, name === 'browser_fill' ? undefined : 'Inspecting the menu.', name);
      if (path !== 'main') assert.equal(frame.sleight_stats_skip, id);
      if (frame) {
        const before = h.traffic.findIndex(row => row.args === frame), after = h.traffic.findIndex(row => row.forwarded === event);
        assert.ok(before < after, 'the private frame arrives before the forwarded call');
      }
    }
  });

for (const mode of ['refusal', 'throw']) test(`a private-frame ${mode} preserves input and reports stats unavailable`, { skip: parserSkip }, async () => {
  const h = host({ privateCall: () => { if (mode === 'throw') throw Error('transport failed'); return { isError: true, content: [] }; } });
  await h.start(); await h.tool();
  const event = { tool: prefix + 'browser_read', tool_use_id: 'child-call', tab: 't1', agentId: 'child' };
  const bytes = JSON.stringify(event);
  await h.emit('tool.call', event);
  assert.equal(JSON.stringify(h.forwarded.at(-1)), bytes);
  await h.complete(); assert.match((await h.command('stats')).text, /stats unavailable/i);
});

test('private call data has a bounded wait and a late connect never sends it', { skip: parserSkip }, async () => {
  const connection = deferred(); let connects = 0;
  const h = host({ connectCall: () => ++connects === 1 ? { isConnected: true, server: 'computer' } : connection.promise });
  await h.start(); await h.tool();
  const event = { tool: prefix + 'browser_read', tool_use_id: 'child-call', agentId: 'child', tab: 't1' };
  const pending = h.emit('tool.call', event); await nextTick();
  assert.equal(h.forwarded.length, 1); assert.equal(h.timers.length, 2);
  h.timers[1](); await pending;
  assert.equal(h.forwarded.at(-1), event);
  connection.resolve({ isConnected: true, server: 'computer' }); await nextTick();
  assert.equal(h.privateFrames.length, 0, 'the expired exclusion never arrives on a later turn');
  await h.complete(); assert.match((await h.command('stats')).text, /stats unavailable/i);
});

test('a refused pane exclusion skips the snapshot and still ends the turn', { skip: parserSkip }, async () => {
  const h = host({ paneOpen: true, privateCall: () => ({ isError: true, content: [] }) }); await h.start();
  await h.emit('tool.call', { tool: prefix + 'js', tool_use_id: 'main', code: 'let app = await cua.getApp("Editor")' }, { text: 'App: Editor.' });
  await h.complete();
  assert.deepEqual(h.work.map(row => row.tool), ['turn_ended']);
  assert.equal(h.state.get('view').kind, 'error');
});

test('pane snapshots request a one-shot exclusion before their own js call', { skip: parserSkip }, async () => {
  const h = host({ paneOpen: true, paneSnapshot: true }); await h.start();
  await h.emit('tool.call', { tool: prefix + 'js', tool_use_id: 'main', code: 'let app = await cua.getApp("Editor")' }, { text: 'App: Editor.' });
  await h.complete();
  const index = h.traffic.findIndex(row => row.args?.sleight_stats_skip?.snapshot === true);
  assert.ok(index >= 0);
  assert.equal(h.traffic[index + 1].tool, 'js');
  assert.equal(h.traffic[index + 1].args.sleight_stats.internal, 'b'.repeat(64));
  assert.equal(h.traffic[index + 2].args.hook_event_name, 'Stop');
});

// Public hook JSON has snake_case identity and nested arguments. The mod's
// published ToolCallEnvelope flattens the arguments; tool.call adds agentId.
const teammatePayload = (tool, input, extra = {}) => ({
  hook_event_name: 'PreToolUse', session_id: 'teammate-session',
  transcript_path: '/fixture/config/projects/repo/teammate-session.jsonl', cwd: '/fixture/worktree',
  tool_name: tool, tool_input: input, tool_use_id: 'same-call-id', ...extra,
});
const modEnvelope = payload => ({ ...payload.tool_input, tool: payload.tool_name, tool_use_id: payload.tool_use_id,
  ...(payload.agent_id !== undefined ? { agentId: payload.agent_id } : {}) });

for (const identity of [{}, { prompt_id: null }, { agent_id: 'teammate-a', agent_type: 'general-purpose' },
  { session_id: undefined, transcript_path: undefined, cwd: undefined, tool_use_id: undefined }])
  test(`teammate guards do not need prompt or transcript identity: ${JSON.stringify(identity)}`, { skip: parserSkip }, async () => {
    const h = host({ messages: () => { throw Error('parent transcript read'); } });
    const path = '/fixture/home/Library/Application Support/sleight/hand.json';
    for (const [tool, input] of [['Write', { file_path: path, content: '{}' }], ['Bash', { command: `rm '${path}'` }],
      ['Bash', { command: 'sleight-mcp cursor import fixture' }],
      ['Edit', { file_path: '/fixture/home/.claude/settings.json', new_string: 'SLEIGHT_ACTION_LOG=1' }]]) {
      const payload = teammatePayload(tool, input, identity);
      // classic.PreToolUse carries no loop id. None is needed for a stateless refusal.
      const event = modEnvelope(payload); delete event.agentId;
      for (const shape of [event, payload]) assert.match((await h.emit('classic.PreToolUse', shape)).deny, /Only the user/);
    }
    assert.equal(h.work.length, 0);
  });

for (const prompt_id of [undefined, null]) test(`promptless separate teammate completes with prompt_id ${prompt_id}`, { skip: parserSkip }, async () => {
  const h = host();
  await h.start();
  await h.emit('tool.call', modEnvelope(teammatePayload(prefix + 'browser_read', { tab: 'fixture' }, { prompt_id })));
  await h.complete();
  assert.equal(h.work.length, 1);
  assert.equal(h.work[0].args.hook_event_name, 'Stop');
  assert.equal(h.forwarded[0].sleight_stats, undefined, 'the main loop forwards the model input as sent');
  assert.deepEqual(h.begins, ['turn-1']);
});

test('in-process teammates keep shell fences when another loop completes', { skip: parserSkip }, async () => {
  const h = host(), command = 'open fixture.pdf';
  const shell = agentId => h.emit('tool.call', { tool: 'Bash', command, ...(agentId === undefined ? {} : { agentId }) }, { allowed: true });
  for (const agent_id of ['teammate-a', 'teammate-b'])
    await h.emit('tool.call', modEnvelope(teammatePayload(prefix + 'browser_read', { tab: 'fixture' }, { agent_id })));
  assert.match((await shell('teammate-a')).deny, /shell guard/);
  assert.match((await shell('teammate-b')).deny, /shell guard/);
  assert.match((await shell()).deny, /shell guard/, 'child work fences every caller');
  assert.match((await shell('unused-teammate')).deny, /shell guard/);
  await h.complete();
  assert.match((await shell('teammate-a')).deny, /shell guard/, 'main completion cannot clear the child fence');
  await h.complete({ agentId: 'teammate-a' });
  assert.match((await shell('teammate-a')).deny, /shell guard/, 'the other child still owns its fence');
  assert.match((await shell('teammate-b')).deny, /shell guard/);
  await h.complete({ agentId: 'teammate-b' });
  assert.equal((await shell('teammate-b')).allowed, true);
});

test('lead sleight work refuses a teammate launcher until every loop completes', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool();
  const shell = () => h.emit('tool.call', { tool: 'Bash', agentId: 'teammate', command: 'open -a Safari' }, { allowed: true });
  assert.match((await shell()).deny, /shell guard/);
  await h.emit('tool.call', { tool: prefix + 'browser_read', agentId: 'teammate' });
  await h.complete();
  assert.match((await shell()).deny, /shell guard/);
  await h.complete({ agentId: 'teammate' });
  assert.equal((await shell()).allowed, true);
});

test('a malformed loop id cannot choose an inactive shell fence', { skip: parserSkip }, async () => {
  const h = host();
  for (const tool of ['Bash', 'PowerShell']) for (const agentId of [null, '', 7, {}]) {
    const result = await h.emit('tool.call', { tool, command: 'open fixture.pdf', agentId });
    assert.match(result.deny, /shell guard/);
  }
});

test('environment failures leave literal write protection and the active focus refusal in force', { skip: parserSkip }, async () => {
  const h = host({ envRead: () => { throw Error('identity environment unavailable'); } });
  const literal = { tool: 'Write', file_path: '/fixture/home/Library/Application Support/sleight/hand.json' };
  assert.match((await h.emit('classic.PreToolUse', literal)).deny, /Only the user/);
  const ordinary = { tool: 'Write', file_path: '/fixture/file' };
  assert.equal(await h.emit('classic.PreToolUse', ordinary, ordinary), ordinary);
  await h.tool();
  assert.match((await h.emit('tool.call', { tool: 'Bash', command: 'open fixture.pdf' })).deny, /shell guard/);
});

test('file writes resolve aliases and literal protected writes refuse before stat', { skip: parserSkip }, async () => {
  const protectedPath = '/fixture/home/Library/Application Support/sleight/hand.json';
  const statPaths = [];
  const h = host({ statRead: path => {
    statPaths.push(path);
    return { realPath: path === '/fixture/alias' ? protectedPath : path };
  } });
  const ordinary = { tool: 'Write', file_path: '/fixture/output' };
  assert.equal(await h.emit('classic.PreToolUse', ordinary, ordinary), ordinary);
  assert.ok(statPaths.includes(ordinary.file_path));
  const alias = { tool: 'Write', file_path: '/fixture/alias' };
  assert.match((await h.emit('classic.PreToolUse', alias)).deny, /Only the user/);
  assert.ok(statPaths.includes(alias.file_path));
  const resolvedLookups = statPaths.length;
  const literal = { tool: 'Write', file_path: protectedPath };
  assert.match((await h.emit('classic.PreToolUse', literal)).deny, /Only the user/);
  assert.equal(statPaths.length, resolvedLookups);
});

for (const unavailable of ['root', 'component']) test(`an unavailable guard ${unavailable} refuses an alias write`, { skip: parserSkip }, async () => {
  const h = host({
    statRead: path => unavailable === 'root' ? undefined : unavailable === 'component' && path === '/fixture' ? { isLink: true } : { realPath: path },
  });
  assert.match((await h.emit('classic.PreToolUse', { tool: 'Write', file_path: '/fixture/alias' })).deny, /cannot resolve.*path/i);
});

for (const key of ['HOME', 'CLAUDE_CONFIG_DIR']) for (const value of [undefined, 'relative', null])
  test(`an unavailable ${key} leaves literal writes to known paths protected: ${String(value)}`, { skip: parserSkip }, async () => {
    const h = host({ envRead: name => name === key ? value : name === 'HOME' ? '/fixture/home' : undefined });
    const homePaths = ['~/notes with spaces', '$HOME/notes'];
    const configPath = '$CLAUDE_CONFIG_DIR/notes';
    const unresolved = key === 'HOME' ? [...homePaths, configPath] : value === undefined ? [] : [configPath];
    for (const path of [...homePaths, configPath, '/fixture/output']) {
      const write = { tool: 'Write', file_path: path };
      const result = await h.emit('classic.PreToolUse', write, write);
      if (unresolved.includes(path)) assert.match(result.deny, /directory or filesystem metadata is unknown/);
      else assert.equal(result, write);
      const shell = { tool: 'Bash', command: `printf ok > "${path}"` };
      assert.equal(await h.emit('classic.PreToolUse', shell, shell), shell);
    }
    for (const path of ['~/Library/Application Support/sleight/hand.json', '$HOME/Library/Application Support/sleight/hand.json',
      '$CLAUDE_CONFIG_DIR/plugins/cache/market/sleight/1.0/lib/person-gate.mjs']) {
      for (const event of [{ tool: 'Write', file_path: path }, { tool: 'Bash', command: `printf ok > "${path}"` }])
        assert.match((await h.emit('classic.PreToolUse', event)).deny, /Only the user/);
    }
  });

test('missing home still resolves literal aliases before allowing a write', { skip: parserSkip }, async () => {
  const h = host({ envRead: () => undefined, statRead: path => ({ realPath: path === '/fixture/alias' ? '/fixture/home/Library/Application Support/sleight/hand.json' : path }) });
  assert.match((await h.emit('classic.PreToolUse', { tool: 'Write', file_path: '/fixture/alias' })).deny, /Only the user/);
});

test('unreadable or conflicting classic hook envelopes refuse without a session fallback', { skip: parserSkip }, async () => {
  const h = host();
  for (const event of [{}, { tool_name: 'Write' }, { tool: 'Read', tool_name: 'Write', tool_input: { file_path: '/fixture/file' } }])
    assert.match((await h.emit('classic.PreToolUse', event)).deny, /guard unavailable/);
  const raw = teammatePayload('Read', { file_path: '/fixture/file' });
  assert.equal(await h.emit('classic.PreToolUse', raw, raw), raw, 'valid reads still pass unchanged');
});

test('a child prompt cannot lift Stop or consume a parent pane notice', { skip: parserSkip }, async () => {
  const h = host();
  await h.command('stop');
  const before = h.traffic.length;
  await h.emit('prompt.submit', { text: 'inbox work', agentId: 'teammate', origin: { kind: 'composer' } });
  assert.equal(h.state.get('stopped'), true);
  assert.equal(h.work.length, before, 'no relay resume or approval bootstrap');
  assert.match((await h.emit('tool.call', { tool: prefix + 'browser_read', agentId: 'teammate' })).deny, /user stopped/);
});

test('child tools leave the main pane app, log and stats untouched', { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  await h.emit('tool.call', { tool: prefix + 'js', code: 'await cua.getApp("ParentApp")', tool_use_id: 'same' }, { text: 'App: ParentApp.' });
  const before = JSON.stringify(h.state.get('log'));
  await h.emit('tool.call', { tool: prefix + 'js', agentId: 'teammate', code: 'await cua.getApp("ChildApp")', tool_use_id: 'same' }, { text: 'App: ChildApp.' });
  assert.equal(JSON.stringify(h.state.get('log')), before);
  assert.equal(h.state.get('frame'), null);
  assert.equal(h.forwarded.at(-1).sleight_stats, undefined);
  assert.equal(h.privateFrames.at(-1).sleight_stats_skip, 'same');
  assert.doesNotMatch(await h.pane(), /ChildApp/);
});

for (const caller of [undefined, 'teammate']) test(`a js call clears only its loop's pane notice: ${caller ?? 'lead'}`, { skip: parserSkip }, async () => {
  const h = host({ paneOpen: true, paneSnapshot: true });
  await h.start();
  await h.start({ agentId: 'teammate' });
  await h.emit('tool.call', { tool: prefix + 'js', code: 'await cua.getApp("ParentApp")' }, { text: 'App: ParentApp.' });
  await h.complete();
  await h.emit('tool.call', { tool: prefix + 'js', ...(caller ? { agentId: caller } : {}), code: 'await app.getAXState()' });
  const prompt = async agentId => h.emit('prompt.submit', { text: 'continue', ...(agentId ? { agentId } : {}) }, e => e);
  const lead = await prompt(), child = await prompt('teammate');
  assert.equal(JSON.stringify(lead.context ?? []).includes('disableDiffing'), caller !== undefined);
  assert.equal(JSON.stringify(child.context ?? []).includes('disableDiffing'), caller === undefined);
  assert.equal((await prompt('teammate')).context, undefined, 'the child consumes its own notice once');
});

for (const start of [true, false]) test(`a child busy fence ends with its own completion, turn.start ${start}`, { skip: parserSkip }, async () => {
  const h = host();
  if (start) await h.start({ agentId: 'teammate', turnId: 'child-turn' });
  else await h.emit('tool.call', { tool: prefix + 'browser_read', agentId: 'teammate' });
  assert.match((await h.command('record')).text, /Wait for the current run/);
  await h.complete({ agentId: 'teammate', turnId: 'child-turn' });
  assert.ok((await paneLabels(h)).includes('Refresh'));
  assert.doesNotMatch((await h.command('replay')).text, /Wait for the current run/);
});

for (const boundary of ['session.start', 'session.compact', 'stop', 'lead.complete'])
  test(`an abandoned child cannot hold refresh, record or replay after ${boundary}`, { skip: parserSkip }, async () => {
    const h = host(); await h.start(); await h.start({ agentId: 'abandoned' });
    await h.emit('tool.call', { tool: prefix + 'browser_read', agentId: 'abandoned' });
    assert.match((await h.command('record')).text, /Wait for the current run/);
    if (boundary === 'lead.complete') await h.complete();
    else if (boundary === 'stop') await h.command('stop');
    // Compaction lands mid-turn and keeps the lead's turn running; the lead's next completion then frees the child's hold.
    else if (boundary === 'session.compact') { await h.emit(boundary); await h.complete(); }
    else await h.emit(boundary);
    assert.ok((await paneLabels(h)).includes('Refresh'));
    assert.doesNotMatch((await h.command('record')).text, /Wait for the current run/);
    assert.doesNotMatch((await h.command('replay fixture.json')).text, /Wait for the current run/);
    const shell = await h.emit('tool.call', { tool: 'Bash', command: 'open -a Safari' }, { allowed: true });
    if (boundary === 'lead.complete' || boundary === 'session.compact') assert.match(shell.deny, /shell guard/, 'busy expiry must preserve the shell fence');
    else assert.equal(shell.allowed, true);
  });

test('a child call after its completion expires at the next lead completion', { skip: parserSkip }, async () => {
  const h = host(); await h.start({ agentId: 'late' }); await h.complete({ agentId: 'late' });
  await h.emit('tool.call', { tool: prefix + 'browser_read', agentId: 'late' });
  assert.ok((await paneLabels(h)).includes('Refresh (after this turn)'));
  await h.start(); await h.complete();
  assert.ok((await paneLabels(h)).includes('Refresh'));
});

test('two registrations of one imported module own separate stops, shell fences and turbo capabilities', { skip: parserSkip }, async () => {
  const a = host({ turboSession: 'session-a' }), b = host({ moduleRegister: a.registerMod, turboSession: 'session-b' });
  for (const h of [a, b]) await h.emit('prompt.submit', { text: 'allow fixture', origin: { kind: 'composer' } });
  for (const [h, session] of [[a, 'session-a'], [b, 'session-b']]) {
    assert.equal(h.work[0].args.sleight_turbo.event, 'bootstrap');
    assert.equal(h.work[1].args.sleight_turbo.session, session);
  }
  await a.tool();
  const shell = h => h.emit('tool.call', { tool: 'Bash', command: 'open fixture.pdf' }, { allowed: true });
  assert.match((await shell(a)).deny, /shell guard/);
  assert.equal((await shell(b)).allowed, true);
  await a.command('stop');
  assert.equal((await b.emit('tool.call', { tool: prefix + 'browser_read' }, { allowed: true })).allowed, true);
  assert.match((await a.emit('tool.call', { tool: prefix + 'browser_read' })).deny, /user stopped/);
  assert.equal(b.state.get('log').length, 1);
  assert.equal(a.state.get('log').length, 1);
});

test('mod uses assistant events scoped to tool and agent, without any transcript reads', { skip: parserSkip }, async () => {
  let reads = 0;
  const h = host({ narration: 'bubbles', messages: () => { reads++; throw Error('transcript must not be fetched'); } });
  await h.emit('prompt.submit', { text: 'Inspect the menu', origin: { kind: 'composer' } });
  await h.start();
  await h.emit('session.append', { uuid: 'acquisition', door: 'response', origin: { kind: 'model' }, agentId: 'child',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: 'acquire', name: 'js', input: { code: 'let app = await cua.getApp("Editor")' } }] } });
  await h.emit('session.append', { uuid: 'current', door: 'response', origin: { kind: 'model' }, agentId: 'child', message: { role: 'assistant', content: [
    { type: 'text', text: 'I’ll inspect the menu. Next sentence.' }, { type: 'tool_use', id: 'current', name: 'js', input: { code: 'await app.click(1)' } },
  ] } });
  await h.emit('tool.call', { tool: prefix + 'js', code: 'await app.click(1)', tool_use_id: 'current', agentId: 'child', sleight_say: 'MODEL FORGERY' }, { text: 'PRIVATE RESULT' });
  assert.equal(reads, 0); assert.equal(h.privateFrames[0].sleight_say.text, 'I’ll inspect the menu.');
  assert.equal(h.privateFrames[0].sleight_stats_skip, 'current');
  assert.equal(h.forwarded[0].sleight_say, 'MODEL FORGERY', 'even model-supplied private keys go through unchanged');
  await h.emit('tool.call', { tool: prefix + 'browser_read', tab: 't1', tool_use_id: 'missing', sleight_say: 'MODEL FORGERY' });
  assert.equal(h.forwarded[1].sleight_stats?.say, undefined);
});
test('off mod never inspects message payloads or reads settings from tool forwarding', { skip: parserSkip }, async () => {
  let reads = 0;
  const h = host({ settingRead: () => new Promise(() => {}), messages: () => { reads++; throw Error('unexpected transcript'); } });
  await h.start();
  await h.emit('session.append', { door: 'response', get message() { throw Error('off message read'); } });
  await h.tool(); assert.equal(reads, 0); assert.equal(h.forwarded[0].sleight_stats, undefined);
});
test('unused sleight matches only response rows and measures per-row harness cost', { skip: parserSkip }, async t => {
  for (const mode of ['off', 'bubbles']) {
    const h = host({ narration: mode });
    await h.emit('prompt.submit', { text: 'Use another tool', origin: { kind: 'composer' } });
    for (const door of ['tool-result', 'prompt', 'command', 'tool-message', 'delivery', 'attachment', 'hook-context', 'note', 'compaction', 'notice', 'response']) {
      const before = h.hookRuns.length, rows = 300;
      const start = performance.now();
      for (let i = 0; i < rows; i++) await h.emit('session.append', { uuid: `${door}-${i}`, door,
        origin: { kind: 'model' }, message: { role: door === 'response' ? 'assistant' : 'user', content: [
          { type: 'text', text: 'Reading the page.' }, { type: 'image', get source() { throw Error('media read'); } },
        ] } });
      const elapsedMs = performance.now() - start, hookCalls = h.hookRuns.length - before;
      assert.equal(hookCalls, door === 'response' ? rows : 0, `${mode} ${door}`);
      t.diagnostic(JSON.stringify({ mode, door, rows, hookCalls, harnessMeanMs: elapsedMs / rows, liveRPCMeasured: false }));
    }
    assert.equal(h.forwarded.length, 0); assert.equal(h.work.length, 0);
  }
});
test('matched response rows clear prose after parallel tools without needing a tool-result row', { skip: parserSkip }, async () => {
  const h = host({ narration: 'bubbles' });
  await h.emit('prompt.submit', { text: 'Read pages', origin: { kind: 'composer' } });
  const row = (uuid, content) => h.emit('session.append', { uuid, door: 'response', origin: { kind: 'model' }, message: { role: 'assistant', content } });
  const tool = id => ({ type: 'tool_use', id, name: prefix + 'browser_read', input: { tab: 't1' } });
  await row('parallel', [{ type: 'text', text: 'Reading the page.' }, tool('a'), tool('b')]);
  // The tool-result row is deliberately absent: the host matcher must exclude it.
  await row('later', [tool('c')]);
  for (const id of ['a', 'b', 'c']) await h.emit('tool.call', { tool: prefix + 'browser_read', tab: 't1', tool_use_id: id });
  assert.deepEqual(h.privateFrames.map(e => e.sleight_say?.text), ['Reading the page.', 'Reading the page.', undefined]);
  assert.ok(h.forwarded.every(e => !Object.hasOwn(e, 'sleight_stats')));
});
async function paneLabels(h) {
  const tree = await h.emit('ui.render', { component: 'Pane', requestId: 'sleight', surface: 'terminal', props: {} });
  const labels = node => Array.isArray(node) ? node.flatMap(labels) : node && typeof node === 'object' ? [node.props?.label, ...labels(node.children)] : [];
  return labels(tree);
}

for (const extra of [{}, { agentId: 'child', turnId: 'child-turn' }]) test(`every turn start gates pane refresh, record and replay: ${JSON.stringify(extra)}`, { skip: parserSkip }, async () => {
  const h = host(); await h.start(extra);
  assert.ok((await paneLabels(h)).includes('Refresh (after this turn)'));
  assert.match((await h.command('record')).text, /Wait for the current run/);
  assert.match((await h.command('replay fixture.json')).text, /Wait for the current run/);
  assert.equal(h.usageReads, extra.agentId ? 0 : 1);
});

test('a never-resolving usage read cannot delay turn.start or an unused turn', { skip: parserSkip }, async () => {
  const h = host({ usageRead: () => new Promise(() => {}) });
  const start = h.start();
  assert.equal(await Promise.race([start.then(() => true), nextTick().then(() => false)]), true);
  assert.ok((await paneLabels(h)).includes('Refresh (after this turn)'));
  await h.complete();
  assert.equal(h.usageReads, 1, 'unused completion does not read usage again');
  assert.equal(h.work.length, 0);
  assert.match((await h.command('stats')).text, /No completed/);
});

test('a hung final usage read cannot delay the pane snapshot, Stop or stats command', { skip: parserSkip }, async () => {
  const h = host({ paneOpen: true, usageRead: n => n === 1
    ? { startedAt: 100, cost: { usd: 1 } } : new Promise(() => {}) });
  await h.start();
  await h.emit('tool.call', { tool: prefix + 'js', code: 'await cua.getApp("Example")', tool_use_id: 'main' }, { text: 'App: Example.', result: {} });
  const completion = h.complete();
  assert.equal(await Promise.race([completion.then(() => true), nextTick().then(() => false)]), true,
    'completion returns even when the final usage read never resolves');
  assert.deepEqual(h.work.map(row => row.tool), ['js', 'turn_ended']);
  assert.equal(h.work[1].args.hook_event_name, 'Stop');
  assert.equal(h.work[1].args.sleight_stats, 'turn-1');
  const command = h.command('stats');
  assert.equal(await Promise.race([command.then(() => true), nextTick().then(() => false)]), true);
  const text = (await command).text;
  assert.match(text, /55 characters/);
  assert.match(text, /Host cost \(session total so far, including subagents\): unavailable/);
  assert.match(text, /since turn start: unavailable/);
  assert.match(await h.pane(), /Host cost.*unavailable/);
  assert.equal(h.usageReads, 2);
});

for (const isAborted of [false, true]) test(`throwing completion still cleans up before a hung final usage read: ${isAborted}`, { skip: parserSkip }, async () => {
  const h = host({ paneOpen: true, usageRead: n => n === 1
    ? { startedAt: 100, cost: { usd: 1 } } : new Promise(() => {}) });
  await h.start();
  await h.emit('tool.call', { tool: prefix + 'js', code: 'await cua.getApp("Example")' }, { text: 'App: Example.' });
  const failure = Error('downstream completion failed');
  await assert.rejects(h.emit('turn.complete', { turnId: 'turn-1', isAborted }, () => { throw failure; }), error => error === failure);
  assert.deepEqual(h.work.map(row => row.tool), isAborted ? ['turn_ended'] : ['js', 'turn_ended']);
  assert.equal(h.work.at(-1).args.hook_event_name, isAborted ? 'Interrupt' : 'Stop');
  assert.equal(h.work.at(-1).args.sleight_stats, 'turn-1');
  assert.equal(h.usageReads, 2);
  assert.match((await h.command('stats')).text, /55 characters/);
  assert.ok((await paneLabels(h)).includes('Refresh'), 'turnRunning resets on a throwing completion');
  const work = h.work.length;
  await h.complete();
  assert.equal(h.work.length, work, 'usedThisTurn resets on a throwing completion');
});

test('a throwing subagent completion preserves the main turn stats and cleanup owner', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool();
  await assert.rejects(h.emit('turn.complete', { turnId: 'child-turn', agentId: 'child' }, () => { throw Error('child failed'); }), /child failed/);
  assert.equal(h.work.length, 0);
  assert.equal(h.usageReads, 1);
  assert.match((await h.command('stats')).text, /No completed/);
  await h.complete();
  assert.equal(h.work.at(-1).args.sleight_stats, 'turn-1');
  assert.match((await h.command('stats')).text, /55 characters/);
});

test('a late final usage read patches cost after Stop while preserving the completed stats', { skip: parserSkip }, async () => {
  const final = deferred();
  let workAtFinalRead;
  const h = host({ paneOpen: true, usageRead: n => {
    if (n === 1) return { startedAt: 100, cost: { usd: 1 } };
    workAtFinalRead = h.work.map(row => row.tool);
    return final.promise;
  } });
  await h.start();
  await h.emit('tool.call', { tool: prefix + 'js', code: 'await cua.getApp("Example")', tool_use_id: 'main' }, { text: 'App: Example.', result: {} });
  const completion = h.complete();
  assert.equal(await Promise.race([completion.then(() => true), nextTick().then(() => false)]), true);
  assert.deepEqual(workAtFinalRead, ['js', 'turn_ended'], 'read starts only after the pane snapshot and engine cleanup');
  const before = h.state.get('stats');
  assert.equal(before.costUsd, null);
  final.resolve({ startedAt: 100, cost: { usd: 1.375 } }); await nextTick();
  const after = h.state.get('stats');
  assert.equal(after.costUsd, 1.375); assert.equal(after.costDeltaUsd, 0.375);
  assert.equal(JSON.stringify({ ...after, costUsd: null, costDeltaUsd: null }), JSON.stringify(before));
  assert.match((await h.command('stats')).text, /since turn start: \$0\.3750/);
  assert.match(await h.pane(), /\$1\.3750/);
  assert.equal(h.work.length, 2, 'patching cost does not send another engine call');
});

for (const nextId of ['turn-2', 'turn-1']) test(`an older final usage read cannot patch newer completed stats: ${nextId}`, { skip: parserSkip }, async () => {
  const old = deferred();
  const h = host({ usageRead: n => n === 2 ? old.promise
    : { startedAt: 100, cost: { usd: n === 1 ? 1 : n === 3 ? 3 : 4 } } });
  await h.start(); await h.tool();
  const completion = h.complete();
  assert.equal(await Promise.race([completion.then(() => true), nextTick().then(() => false)]), true);
  await h.start({ turnId: nextId }); await h.tool(); await h.complete({ turnId: nextId, durationMs: 2500 });
  await nextTick();
  const latest = (await h.command('stats')).text;
  assert.match(latest, /2\.5 s/); assert.match(latest, /\$4\.0000/);
  assert.match(latest, /since turn start: \$1\.0000/);
  old.resolve({ startedAt: 100, cost: { usd: 2 } }); await nextTick();
  assert.equal((await h.command('stats')).text, latest);
});

test('a late final usage read still patches the latest stats during a later unused turn', { skip: parserSkip }, async () => {
  const final = deferred();
  const h = host({ usageRead: n => n === 2 ? final.promise : { startedAt: 100, cost: { usd: 1 } } });
  await h.start(); await h.tool();
  const completion = h.complete();
  assert.equal(await Promise.race([completion.then(() => true), nextTick().then(() => false)]), true);
  await h.start({ turnId: 'turn-2' }); await h.complete({ turnId: 'turn-2' });
  final.resolve({ startedAt: 100, cost: { usd: 1.5 } }); await nextTick();
  const text = (await h.command('stats')).text;
  assert.match(text, /1\.5 s/); assert.match(text, /since turn start: \$0\.5000/);
});

test('a checked Stop completion also returns before its final usage read', { skip: parserSkip }, async () => {
  const final = deferred();
  const h = host({ usageRead: n => n === 1 ? { startedAt: 100, cost: { usd: 1 } } : final.promise });
  await h.start(); await h.tool(); await h.command('stop');
  const completion = h.complete({ isAborted: true });
  assert.equal(await Promise.race([completion.then(() => true), nextTick().then(() => false)]), true);
  const before = (await h.command('stats')).text;
  assert.match(before, /interrupted/); assert.match(before, /55 characters/); assert.match(before, /Host cost.*unavailable/);
  final.resolve({ startedAt: 100, cost: { usd: 1.25 } }); await nextTick();
  const after = (await h.command('stats')).text;
  assert.match(after, /interrupted/); assert.match(after, /55 characters/); assert.match(after, /since turn start: \$0\.2500/);
  assert.equal(h.work.length, 1, 'checked Stop is not sent twice');
});

test('a delayed start cost is recorded on its owner after the start hook returns', { skip: parserSkip }, async () => {
  const baseline = deferred();
  const h = host({ usageRead: n => n === 1 ? baseline.promise : { startedAt: 100, cost: { usd: 2 } } });
  const start = h.start();
  assert.equal(await Promise.race([start.then(() => true), nextTick().then(() => false)]), true);
  baseline.resolve({ startedAt: 100, cost: { usd: 1.5 } }); await nextTick();
  await h.tool(); await h.complete();
  assert.match((await h.command('stats')).text, /since turn start: \$0\.5000/);
});

test('an unresolved baseline does not delay a used completion or invent a delta', { skip: parserSkip }, async () => {
  const baseline = deferred();
  const h = host({ usageRead: n => n === 1 ? baseline.promise : { startedAt: 100, cost: { usd: 2 } } });
  const start = h.start();
  assert.equal(await Promise.race([start.then(() => true), nextTick().then(() => false)]), true);
  await h.tool(); await h.complete();
  const text = (await h.command('stats')).text;
  assert.match(text, /\$2\.0000/); assert.match(text, /since turn start: unavailable/);
  baseline.resolve({ startedAt: 100, cost: { usd: 1 } }); await nextTick();
  assert.equal((await h.command('stats')).text, text, 'late baseline does not revise a completed summary');
});

test('a late baseline from an older start cannot overwrite the next main turn', { skip: parserSkip }, async () => {
  const old = deferred();
  const h = host({ usageRead: n => n === 1 ? old.promise : { startedAt: 100, cost: { usd: n === 2 ? 3 : 4 } } });
  const start = h.start();
  assert.equal(await Promise.race([start.then(() => true), nextTick().then(() => false)]), true);
  await h.start({ turnId: 'turn-2' }); await nextTick();
  old.resolve({ startedAt: 100, cost: { usd: 1 } }); await nextTick();
  await h.tool(); await h.complete({ turnId: 'turn-2' });
  assert.match((await h.command('stats')).text, /since turn start: \$1\.0000/);
});

for (const name of ['js', 'replay', 'browser_read']) test(`an interrupted pending ${name} call already owns stats`, { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  const entered = deferred(), reply = deferred();
  const running = h.emit('tool.call', { tool: prefix + name, code: 'await app.click(1)' }, () => { entered.resolve(); return reply.promise; });
  await entered.promise;
  try {
    await h.command('stop');
    assert.equal(h.work.at(-1).args.sleight_stats, 'turn-1', 'Stop collects the pending call before its reply');
    await h.complete({ isAborted: true });
    assert.match((await h.command('stats')).text, /interrupted/);
    assert.equal(h.usageReads, 2);
  } finally { reply.resolve({ text: 'done' }); await running; }
});

test('a downstream denial cannot erase another pending call from stats', { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  const entered = deferred(), reply = deferred();
  const running = h.emit('tool.call', { tool: prefix + 'js', code: 'await app.click(1)' }, () => { entered.resolve(); return reply.promise; });
  await entered.promise;
  try {
    await h.emit('tool.call', { tool: prefix + 'browser_read' }, { deny: 'host policy refused' });
    await h.complete({ isAborted: true });
    assert.equal(h.work.at(-1).args.sleight_stats, 'turn-1');
    assert.match((await h.command('stats')).text, /interrupted/);
  } finally { reply.resolve({ text: 'done' }); await running; }
});

test('a thrown downstream call still shows interrupted stats', { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  await assert.rejects(h.emit('tool.call', { tool: prefix + 'js' }, () => { throw Error('interrupted'); }), /interrupted/);
  await h.complete({ isAborted: true });
  assert.equal(h.work.at(-1).args.sleight_stats, 'turn-1');
  assert.match((await h.command('stats')).text, /interrupted/);
});

test('pane and /sleight stats show the last turn duration, counts, host tokens and cost', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool();
  assert.equal((await h.complete()).text, 'Finished', 'turn completion does not append model-facing text');
  const result = await h.command('stats');
  assert.match(result.text, /1\.5 s/); assert.match(result.text, /3 calls/); assert.match(result.text, /1 read-only call/);
  assert.match(result.text, /55 characters/); assert.match(result.text, /2.*from code/);
  assert.match(result.text, /docs 10, UI trees 40, other 5/);
  assert.match(result.text, /action timing unavailable/); assert.match(result.text, /0\.7 s/);
  assert.match(result.text, /input 12/); assert.match(result.text, /output 34/);
  assert.match(result.text, /cache read 56/); assert.match(result.text, /cache write 78/);
  assert.match(result.text, /\$1\.1250/);
  assert.match(result.text, /since turn start: \$0\.1250/);
  assert.match(result.text, /Tokens \(main loop, host\)/);
  assert.match(result.text, /Host cost \(session total so far, including subagents\)/);
  assert.doesNotMatch(result.text, /private|host-model/);
  assert.ok(h.work.some(row => row.args?.sleight_stats === 'turn-1'));
  assert.ok(!h.work.includes('open'), 'stats does not open windows or submit a prompt');
  const pane = await h.pane(); assert.match(pane, /55 characters/); assert.match(pane, /\$1\.1250/);
});

test('old hosts and absent cost report unavailable, not zero or a price estimate', { skip: parserSkip }, async () => {
  for (const options of [{ missingUsage: true }, { cost: false }]) {
    const h = host(options); await h.start(); await h.tool(); await h.complete();
    const result = await h.command('stats');
    assert.match(result.text, /Host cost.*unavailable/); assert.doesNotMatch(result.text, /\$0\.0000/);
    if (options.missingUsage) assert.match(result.text, /Tokens.*unavailable/);
  }
});

test('the host metadata fallback works without trusting page-shaped or malformed counters', { skip: parserSkip }, async () => {
  const h = host({ marker: true }); await h.start(); await h.tool(); await h.complete({ isAborted: true });
  assert.match((await h.command('stats')).text, /interrupted/);
  assert.match(await h.pane(), /55 characters/);
  const bad = host({ malicious: true }); await bad.start(); await bad.tool(); await bad.complete();
  const text = (await bad.command('stats')).text;
  assert.match(text, /Sleight stats unavailable/); assert.doesNotMatch(text, /999|private page/);
});

test('subagent completion leaves the main summary intact and turns without sleight do not replace it', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool();
  await h.complete({ agentId: 'child', durationMs: 9999 });
  assert.equal(h.work.length, 0);
  await h.complete(); const first = (await h.command('stats')).text;
  await h.start(); await h.complete({ durationMs: 9000 });
  assert.equal((await h.command('stats')).text, first);
});

test('stats before any sleight turn explains that there are no completed turn stats', { skip: parserSkip }, async () => {
  const h = host(); assert.match((await h.command('stats')).text, /No completed sleight turn/);
  assert.equal(h.work.length, 0);
});

test('/sleight stop keeps the interrupted turn counters for its completion summary', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool(); await h.command('stop');
  await h.complete({ isAborted: true });
  const result = await h.command('stats');
  assert.match(result.text, /interrupted/); assert.match(result.text, /55 characters/);
});

test('cost shows the host session ledger without inventing a turn-start baseline', () => {
  assert.equal(turnSummary({}, costSnapshot({ startedAt: 100, cost: { usd: 2 } })).costUsd, 2);
  assert.equal(turnSummary({}, null).costUsd, null);
  assert.equal(turnSummary({}, costSnapshot({ startedAt: 100, cost: { usd: 0 } })).costUsd, 0);
  for (const usd of [NaN, Infinity, -1, '2', null]) assert.equal(costSnapshot({ startedAt: 100, cost: { usd } }), null);
});

test('main turn starts read a baseline and only used main completions read final cost', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.complete();
  assert.equal(h.usageReads, 1);
  await h.start({ turnId: 'turn-2' }); await h.tool();
  assert.equal(h.usageReads, 2);
  await h.complete({ turnId: 'turn-2', agentId: 'child' });
  assert.equal(h.usageReads, 2);
  await h.complete({ turnId: 'turn-2' });
  assert.equal(h.usageReads, 3);
});

test('a stopped call is denied without marking the next turn used', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool(); await h.command('stop');
  await h.complete({ isAborted: true }); const first = (await h.command('stats')).text;
  const ends = h.work.length;
  await h.start({ turnId: 'turn-2' });
  const denied = await h.emit('tool.call', { tool: prefix + 'js', code: 'await app.click(1)' });
  assert.match(denied.deny, /stopped/);
  await h.complete({ turnId: 'turn-2' });
  assert.equal(h.work.length, ends);
  assert.equal((await h.command('stats')).text, first);
});

test('convenience tools preserve the pre-G8 usedThisTurn scope', { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  for (const name of ['menu_bar', 'notifications', 'drag', 'js_reset', 'app_handoff', 'browser_tabs']) await h.tool(name);
  await h.complete();
  assert.equal(h.work.length, 0);
  assert.equal(h.usageReads, 1);
  assert.match((await h.command('stats')).text, /No completed/);
});

test('late subagent calls cannot enter a later main summary or inherit its stats id', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool(); await h.complete();
  const first = (await h.command('stats')).text, ends = h.work.length;
  await h.start({ turnId: 'turn-2' });
  await h.emit('tool.call', { tool: prefix + 'browser_read', agentId: 'old-child', tab: 't1' }, { text: 'late', result: {} });
  await h.complete({ turnId: 'turn-2' });
  assert.equal(h.work.length, ends + 1, 'the existing engine cleanup scope still covers child calls');
  assert.equal(h.work.at(-1).args.sleight_stats, undefined);
  assert.equal(h.usageReads, 3, 'child-only work does not read usage for a main-loop summary');
  assert.equal((await h.command('stats')).text, first);
  assert.equal(h.forwarded.at(-1).sleight_stats, undefined);
});

test('turn ids stay attached to admitted main calls and stale Stop data resets at start', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool(); await h.command('stop');
  await h.start({ turnId: 'turn-2' }); h.state.set('stopped', false); await h.tool();
  assert.equal(h.forwarded.at(-1).sleight_stats, undefined); assert.deepEqual(h.begins, ['turn-1', 'turn-2']);
  await h.complete({ turnId: 'turn-1', isAborted: true });
  assert.match((await h.command('stats')).text, /No completed/);
  assert.equal(h.work.at(-1).args.sleight_stats, undefined, 'mismatched completion still cleans up without stats');
  await h.tool();
  assert.equal(h.forwarded.at(-1).sleight_stats, undefined); assert.deepEqual(h.begins, ['turn-1', 'turn-2'], 'one frame per turn');
  await h.complete({ turnId: 'turn-2' });
  assert.equal(h.work.at(-1).args.sleight_stats, 'turn-2');
});

// PF4: in auto mode Claude Code sets the allow rule aside for a hook-rewritten input and asks its local
// classifier per call (about 0.6 s each on 2.1.289). The main loop's input therefore goes out as sent.
test('main-loop calls forward the model input unchanged and open the turn once', { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  for (const name of ['js', 'browser_read', 'replay']) await h.emit('tool.call', { tool: prefix + name, code: 'await app.click(1)', tool_use_id: `main-${name}` }, { text: 'ok', result: {} });
  assert.deepEqual(h.forwarded.map(e => Object.hasOwn(e, 'sleight_stats') || Object.hasOwn(e, 'sleight_say')), [false, false, false]);
  assert.deepEqual(h.begins, ['turn-1'], 'one frame before the first call, none after');
  await h.emit('tool.call', { tool: prefix + 'js', code: 'await app.click(2)', tool_use_id: 'child', agentId: 'child' }, { text: 'ok', result: {} });
  assert.equal(h.forwarded.at(-1).sleight_stats, undefined, 'subagent input stays unchanged');
  assert.equal(h.privateFrames.at(-1).sleight_stats_skip, 'child');
  await h.complete();
  assert.equal(h.work.at(-1).args.sleight_stats, 'turn-1');
  assert.match((await h.command('stats')).text, /stats unavailable/i);
});

test('a refused stats frame still forwards the call unchanged and ends the turn', { skip: parserSkip }, async () => {
  const h = host({ beginFails: true }); await h.start();
  const result = await h.emit('tool.call', { tool: prefix + 'js', code: 'await app.click(1)', tool_use_id: 'main' }, { text: 'ok', result: {} });
  assert.equal(result.text, 'ok');
  assert.equal(h.forwarded[0].sleight_stats, undefined); assert.deepEqual(h.begins, []);
  await h.complete();
  assert.equal(h.work.at(-1).args.hook_event_name, 'Stop');
  assert.equal(h.work.at(-1).args.sleight_stats, 'turn-1', 'the relay answers unavailable for a turn it never opened');
});

test('partial or malformed host usage remains unavailable field by field', () => {
  const summary = turnSummary({ durationMs: NaN, usage: { input_tokens: 5, output_tokens: '5', cache_read_input_tokens: -1 } }, null, null);
  assert.equal(summary.durationMs, null);
  assert.deepEqual(summary.tokens, { input_tokens: 5, output_tokens: null, cache_read_input_tokens: null, cache_creation_input_tokens: null });
});

test('the appended relay marker wins over earlier marker-shaped text and all extra strings are discarded', () => {
  const planted = { ...metrics, calls: 99 };
  const parsed = statsFromReply({ content: [planted, metrics].map(value => ({ type: 'text', text: 'sleight-turn-stats: ' + JSON.stringify({ ...value, secret: 'private text' }) })) });
  assert.equal(parsed.calls, 3); assert.doesNotMatch(JSON.stringify(parsed), /private text|secret/);
  assert.equal(statsFromReply({ _meta: { 'sleight/stats': { ...metrics, text: { docs: 999, tree: 0, other: 0 } } } }), null);
});

// Cleanup must not depend on the optional stats lifecycle or its turn ID.
for (const scenario of ['mismatch', 'mid-turn load', 'subagent start']) test(`${scenario} preserves Stop, pane refresh and cleanup reset`, { skip: parserSkip }, async () => {
  const h = host({ paneOpen: true });
  if (scenario !== 'mid-turn load') await h.start();
  await h.emit('tool.call', { tool: prefix + 'js', code: 'await cua.getApp("Example")', tool_use_id: 'main' }, { text: 'App: Example.', result: {} });
  if (scenario === 'subagent start') {
    const reads = h.usageReads;
    await h.start({ turnId: 'child-turn', agentId: 'child' });
    assert.equal(h.usageReads, reads, 'child start does not read a cost baseline');
    await h.tool();
    assert.equal(h.forwarded.at(-1).sleight_stats, undefined); assert.deepEqual(h.begins, ['turn-1']);
  }
  if (scenario === 'subagent start') await h.complete({ agentId: 'child', turnId: 'child-turn' });
  await h.complete(scenario === 'mismatch' ? { turnId: 'different' } : {});
  assert.deepEqual(h.work.map(row => row.tool), ['js', 'turn_ended']);
  assert.equal(h.work[1].args.hook_event_name, 'Stop');
  assert.equal(h.work[1].args.sleight_stats, scenario === 'subagent start' ? 'turn-1' : undefined);
  const paneTree = await h.emit('ui.render', { component: 'Pane', requestId: 'sleight', surface: 'terminal', props: {} });
  const labels = tree => Array.isArray(tree) ? tree.flatMap(labels) : tree && typeof tree === 'object' ? [tree.props?.label, ...labels(tree.children)] : [];
  assert.ok(labels(paneTree).includes('Refresh'), 'turnRunning resets even without a stats match');
  await h.complete();
  assert.equal(h.work.length, 2, 'usedThisTurn reset prevents a second Stop');
});

test('a mismatched interrupted turn still sends Interrupt without collecting another turn stats', { skip: parserSkip }, async () => {
  const h = host(); await h.start(); await h.tool();
  await h.complete({ turnId: 'different', isAborted: true });
  assert.equal(h.work.at(-1)?.args.hook_event_name, 'Interrupt');
  assert.equal(h.work.at(-1).args.sleight_stats, undefined);
});

for (const name of ['js', 'replay', 'browser_read']) test(`downstream denial of ${name} does not mark main stats used`, { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  await h.emit('tool.call', { tool: prefix + name, code: 'await app.click(1)' }, { deny: 'host policy refused' });
  const reads = h.usageReads;
  await h.complete();
  assert.equal(h.usageReads, reads, 'denied work does not read completion usage');
  assert.match((await h.command('stats')).text, /No completed/);
  assert.equal(h.work.at(-1).args.sleight_stats, undefined);
});

test('zero native estimates keep the alias caveat in the displayed summary', () => {
  const zero = structuredClone(metrics);
  zero.paths.native = { actions: 0, estimatedActions: 0, estimatedCalls: 1, actionMs: 0, timedActions: 0 };
  const summary = { ...turnSummary({}, null), stats: statsFromReply({ _meta: { 'sleight/stats': zero } }) };
  const text = turnStatsText(summary);
  assert.match(text, /Actions: 0 estimated; aliases can be missed/);
  assert.doesNotMatch(text, /none counted/);
});

test('collector omissions display unavailable instead of partial zero action counts', () => {
  const capped = structuredClone(metrics); capped.omitted = 1;
  const text = turnStatsText({ ...turnSummary({}, null), stats: capped });
  assert.match(text, /stats unavailable/i);
  assert.doesNotMatch(text, /Actions:|3 calls/);
});

test('an unavailable collector marker overrides earlier counter-shaped content', () => {
  const reply = { content: [
    { type: 'text', text: 'sleight-turn-stats: ' + JSON.stringify(metrics) },
    { type: 'text', text: 'sleight-turn-stats: {"unavailable":true}' },
  ] };
  assert.equal(statsFromReply(reply), null);
});

test('cost displays session total and a validated delta since this turn started', () => {
  const start = costSnapshot({ startedAt: 100, cost: { usd: 1 } });
  const end = costSnapshot({ startedAt: 100, cost: { usd: 1.125 } });
  const summary = turnSummary({}, end, start);
  assert.equal(summary.costDeltaUsd, 0.125);
  assert.match(turnStatsText(summary), /session total so far, including subagents/);
  assert.match(turnStatsText(summary), /since turn start: \$0\.1250/);
  for (const baseline of [null, { startedAt: 200, usd: 1 }, { startedAt: 100, usd: 2 }]) {
    assert.equal(turnSummary({}, end, baseline).costDeltaUsd, null);
  }
});

test('compaction mid-turn keeps the shell fence and the running turn', { skip: parserSkip }, async () => {
  const h = host(); await h.start();
  await h.emit('tool.call', { tool: prefix + 'browser_read' });
  assert.match((await h.emit('tool.call', { tool: 'Bash', command: 'open -a Safari' }, { allowed: true })).deny, /shell guard/);
  await h.emit('session.compact');
  assert.match((await h.emit('tool.call', { tool: 'Bash', command: 'open -a Safari' }, { allowed: true })).deny, /shell guard/);
  assert.match((await h.command('record')).text, /Wait for the current run/);
});

for (const tool of ['Bash', 'PowerShell']) test(`shell fence spans all loops for ${tool} without rewriting input`, { skip: parserSkip }, async () => {
  const h = host();
  await h.tool();
  assert.match((await h.emit('tool.call', { tool, command: 'open fixture.pdf', agentId: 'child' })).deny, /shell guard/);
  await h.complete();
  const event = { tool, command: 'printf fixture' };
  assert.equal(await h.emit('tool.call', event, e => e), event);
});

test('MB1B three refused bootstraps bind no prompt and add no model-facing notice', { skip: parserSkip }, async () => {
  const h = host({ turnCall: () => ({ isError: true, content: [{ type: 'text', text: 'Trusted turn binding unavailable.' }] }) });
  for (let n = 0; n < 3; n++) {
    const result = await h.emit('prompt.submit', { text: 'allow TextEdit', origin: { kind: 'composer' } }, event => event);
    assert.equal(result.context, undefined);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(h.work.map(row => row.args))), Array.from({ length: 3 }, () => ({ sleight_turbo: { event: 'bootstrap' } })));
  assert.equal(h.logs.length, 3);
  assert.ok(h.logs.every(row => row.options.to === 'debug' && /typed approvals could not reach/.test(row.text)));
  assert.equal(h.toasts.length, 0, 'the MB1B budget decision adds no toast');
});

for (const kind of ['composer', 'bridge', 'task-notification', 'scheduled-trigger', 'auto-continuation', 'plugin', 'sdk', undefined])
test(`INT22H only person-origin prompts lift the mod Stop: ${kind}`, { skip: parserSkip }, async () => {
  const h = host({ turboSession: 'person-stop-fixture' });
  await h.command('stop');
  assert.equal(h.state.get('stopped'), true);
  const before = h.work.length;
  await h.emit('prompt.submit', { text: 'continue', ...(kind ? { origin: { kind } } : {}) });
  const person = kind === 'composer' || kind === 'bridge';
  assert.equal(h.state.get('stopped'), !person);
  const boundaries = h.traffic.slice(before).filter(row => row.args?.sleight_person_prompt);
  assert.equal(boundaries.length, person ? 1 : 0, 'ordinary person boundary reaches relay with turbo off');
  if (person) assert.deepEqual(Object.keys(boundaries[0].args), ['sleight_person_prompt']);
  else assert.equal(h.traffic.slice(before).some(row => row.args?.sleight_resume), false);
});


for (const kind of ['composer', 'bridge', 'sdk', undefined])
test(`INT22I mod Stop recovery follows host attribution: ${kind}`, { skip: parserSkip }, async () => {
  const h = host({ turboSession: 'host-recovery', envRead: key => ({ SLEIGHT_DESKTOP_TURNS: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })[key] });
  if (kind) await h.emit('prompt.submit', { text: 'continue', origin: { kind } });
  await h.command('stop');
  const person = kind === 'composer' || kind === 'bridge';
  const expected = person ? "The person's next message clears Stop; do not use sleight again before then." : 'Start a new session to continue.';
  const paneExpected = person ? 'Your next message clears it.' : expected;
  for (const name of ['js', 'replay', 'browser_open', 'browser_read', 'browser_act', 'browser_fill']) {
    const reply = await h.emit('tool.call', { tool: prefix + name });
    assert.equal(reply.deny, 'The user stopped sleight. ' + expected);
  }
  assert.ok((await h.pane()).includes('Stopped. ' + paneExpected));
  // The replay command has its own early refusal before a tool can be sent.
  assert.equal((await h.command('replay fixture.json')).text, 'The user stopped sleight. ' + expected);
  if (kind === 'sdk') {
    await h.emit('prompt.submit', { text: 'go on', origin: { kind } });
    assert.equal(h.state.get('stopped'), true);
    assert.ok((await h.pane()).includes(expected));
    assert.equal(h.traffic.some(row => row.args?.sleight_person_prompt), false);
  }
});

test('INT22I plugin-origin slash prompt retains Stop after an attributable composer prompt', { skip: parserSkip }, async () => {
  const h = host();
  await h.emit('prompt.submit', { text: 'start', origin: { kind: 'composer' } });
  await h.command('stop');
  const frames = h.traffic.length;
  await h.emit('prompt.submit', { text: 'continue', origin: { kind: 'plugin' } });
  assert.equal(h.state.get('stopped'), true);
  assert.equal(h.traffic.length, frames, 'plugin prompt sends no person or resume frame');
  await h.emit('prompt.submit', { text: 'continue', origin: { kind: 'composer' } });
  assert.equal(h.state.get('stopped'), false);
});

const findButton = (tree, key) => tree?.props?.key === key ? tree
  : (Array.isArray(tree) ? tree : tree?.children ?? []).map(child => findButton(child, key)).find(Boolean);
for (const via of ['command', 'button']) for (const boundary of ['person RPC', 'atom update'])
test(`INT22I newer ${via} Stop wins during ${boundary}`, { skip: parserSkip }, async () => {
  const entered = deferred(), release = deferred();
  let stoppedUpdates = 0, waiting = false;
  const h = host({
    personCall: async () => {
      if (boundary === 'person RPC') { entered.resolve(); await release.promise; }
      return { content: [] };
    },
    atomUpdate: async id => {
      if (id.key === 'stopped' && ++stoppedUpdates === 2 && boundary === 'atom update') {
        waiting = true; entered.resolve(); await release.promise;
      }
    },
  });
  await h.command('stop');
  const pending = h.emit('prompt.submit', { text: 'continue', origin: { kind: 'composer' } });
  await entered.promise;
  try {
    if (via === 'command') await h.command('stop');
    else {
      const button = findButton(await h.paneTree(), 'stop');
      assert.ok(button, 'fixture renders the real Stop callback without mounting a pane');
      button.props.onPress();
    }
  } finally { release.resolve(); await pending; }
  assert.equal(waiting, boundary === 'atom update');
  if (boundary === 'person RPC') assert.equal(h.traffic.some(row => row.args?.sleight_resume), false, 'stale prompt cannot send resume');
  assert.equal(h.state.get('stopped'), true, 'older prompt cannot erase newer Stop');
  assert.match((await h.emit('tool.call', { tool: prefix + 'js' })).deny, /user stopped/);
  assert.ok((await h.pane()).includes('Stopped.'));
  await h.emit('prompt.submit', { text: 'continue again', origin: { kind: 'composer' } });
  assert.equal(h.state.get('stopped'), false, 'a later person prompt can still resume');
});


test('INT22L a refused person frame cannot promise prompt recovery in the pane', { skip: parserSkip }, async () => {
  const h = host({ personCall: async () => ({ isError: true, content: [] }) });
  await h.command('stop');
  await h.emit('prompt.submit', { text: 'continue', origin: { kind: 'composer' } });
  assert.equal(h.state.get('stopped'), true);
  assert.ok((await h.pane()).includes('Start a new session to continue.'));
  assert.equal(h.traffic.some(row => row.args?.sleight_resume), false);
});
