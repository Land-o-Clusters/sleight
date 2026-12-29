// Real mod handlers in a memory-only host. No app or renderer is launched.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { packageSkip } from '../requirements.mjs';
import { hostStatError, hostStatValue } from './host-fs-stat.mjs';
const parserSkip = packageSkip('typescript');
const ts = parserSkip ? undefined : (await import('typescript')).default;
const root = fileURLToPath(new URL('../../plugins/sleight/hooks/', import.meta.url));
const prefix = 'mcp__plugin_sleight_computer__';
const metrics = { calls: 3, reads: 1, characters: 55, text: { docs: 10, tree: 40, other: 5 }, errors: 0, pending: 0, omitted: 0, unclassified: 0, toolMs: 700,
  paths: { native: { actions: 2, estimatedActions: 2, estimatedCalls: 1, actionMs: 0, timedActions: 0 }, turbo: { actions: 0, estimatedActions: 0, estimatedCalls: 0, actionMs: 0, timedActions: 0 }, engine: { actions: 0, estimatedActions: 0, estimatedCalls: 0, actionMs: 0, timedActions: 0 } } };
const usage = { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 56, cache_creation_input_tokens: 78, model: 'host-model' };

export function host({ cwd = '/fixture/project', cost = true, missingUsage = false, marker = false, malicious = false, paneOpen = false, paneSnapshot = false, usageRead, messages, narration = 'off', settingRead, moduleRegister, envRead, statRead, turboSession, turnCall, logThrows = false, beginFails = false, beginCall, connectCall, privateCall, personCall, atomUpdate, callTool, processRun, fileIO = {}, paneSurface = 'terminal', sourceTransform = (_file, source) => source } = {}) {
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
    let input = sourceTransform(file, readFileSync(file, 'utf8'));
    if (file.endsWith('shell-guard.mjs') && process.env.GPR5_MUTANT === 'shell') {
      const anchor = 'export function shellLaunchDenied(event) {';
      assert.equal(input.split(anchor).length, 2);
      input = input.replace(anchor, anchor + ' return false;');
    }
    if (file.endsWith('register.tsx')) {
      const variants = {
        'pane-baseline': ['\n    for (const apps of state.snapshottedApps.values()) apps.add(app)', '\n    void app'],
        'mod-end': ["await endEngineTurn($, state, e.isAborted ? 'Interrupt' : 'Stop', false, completed, owner)", 'void completed'],
      };
      const mutation = variants[process.env.GPR5_MUTANT];
      if (mutation) {
        assert.equal(input.split(mutation[0]).length, 2, 'unique mod mutation anchor');
        input = input.replace(mutation[0], mutation[1]);
      }
    }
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
    // Claude Code 2.1.309's recorded missing-path rejection and stat result shapes.
    fs: { stat: async path => {
      const answer = statRead ? statRead(path) : { realPath: path };
      if (answer === undefined) throw hostStatError(path, 'ENOENT');
      return hostStatValue(answer.realPath === undefined ? { kind: 'other', size: 30, ...answer } : answer);
    }, ...fileIO },
    ui: { status: text => statuses.push(text), log: (text, options) => { logs.push({ text, options }); if (logThrows === 'async') return Promise.reject(Error('debug unavailable')); if (logThrows) throw Error('debug unavailable'); }, toast: text => toasts.push(text), panes: async () => paneOpen ? [{ id: 'sleight' }] : [], open: async () => work.push('open'), resolve: () => elements },
    plugin: { root: '/fixture/plugin' },
    process: { run: async args => processRun ? processRun(args) : settingRead ? settingRead() : ({ exitCode: 0, stdout: JSON.stringify({ enabled: false, narration, presence: { idleSeconds: 0, locked: false } }) }) },
    session: { id: async () => 'offline-parity-session', cwd: async () => cwd, messages: async args => typeof messages === 'function' ? messages(args) : messages ?? [], usage: async () => {
      usageReads++;
      if (missingUsage) throw Error('older host');
      if (usageRead) return usageRead(usageReads, usd);
      return { startedAt: 100, ...(cost ? { cost: { usd } } : {}) };
    } },
    mcp: { connect: async () => connectCall ? connectCall() : ({ isConnected: true, server: 'computer' }), call: async (_server, tool, args) => {
      traffic.push({ tool, args });
      if (callTool) return callTool(tool, args);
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
    const tree = await emit('ui.render', { component: 'Pane', requestId: 'sleight', surface: paneSurface, props: { bodyColumns: 80, scroll: { bodyRows: 30 } } });
    if (treeOnly) return tree;
    const text = value => typeof value === 'string' ? value : Array.isArray(value) ? value.map(text).join('\n') : value?.children ? text(value.children) : '';
    return text(tree);
  }
  return { start, complete, tool, command, pane, paneTree: () => pane(true), work, begins, privateFrames, traffic, state, emit, forwarded, hookRuns, logs, toasts, statuses, hooks, executedHooks, timers, registerMod, get usageReads() { return usageReads; } };
}

