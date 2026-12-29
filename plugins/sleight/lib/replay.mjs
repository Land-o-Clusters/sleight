// Replay: a run Claude finished, turned into a script that runs again through sleight with no model.
//
//   sleight-mcp record <transcript.jsonl | session id> [out.json]
//   sleight-mcp replay <script.json> [--allow-positions]
//
// Recording reads the Claude Code transcript and keeps the sleight calls that succeeded, in order.
// An element number names an element only in the tree Claude saw, so each literal number becomes the
// element's AX ID or label from that tree, and the guard finds it again in the replay's own read (or
// stops when it can't find exactly one). Coordinates, drags and computed numbers depend on the
// window's layout, so a script with them replays only with --allow-positions.
// Replay starts a fresh sleight relay, the same one Claude Code runs, and stops at the first error.

import { invalidHandleNames, literalValue, memberCall, parseCell, walk, withCellCache } from './code-ast.mjs';
import { spawn } from 'node:child_process';
import { cutListNumber, replayIdentity, role, selectorMatches, treeRowFields } from './tree-fields.mjs';
import { parentPingReply, messageLines } from './stdio-lifetime.mjs';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { collectOwnedGroup } from './owned-group.mjs';
import { documentKey, windowFromText, windowMatches } from './document-scope.mjs';

const PREFIX = 'mcp__plugin_sleight_computer__';
const REPLAYED = new Set(['js', 'drag']);
const ELEMENT_ACTIONS = new Set(['click', 'doubleClick', 'rightClick', 'hover', 'setValue', 'performSecondaryAction', 'selectText', 'scroll', 'choose']);
const READ_ONLY = /^(?:\s*(?:await\s+)?(?:cua\.getState|cua\.listApps|[A-Za-z_$][\w$]*\.(?:getAXState|getScreenshot|getAXStateAndScreenshot))\([^;]*?\)\s*;?)+\s*$/;

// The line an element number had in the latest text Claude saw that lists it, with that text: a full
// tree line ("\t\t12 button Seven, ID: Seven") or an added line of a diff ("+ 12 button Seven").
// Removed diff lines carry old numbers and are skipped.
export function elementLine(texts, number) {
  const pattern = new RegExp(`^(?:\\+ ?)?\\t*${number} (.+)$`);
  for (let i = texts.length - 1; i >= 0; i--) {
    if (cutListNumber(texts[i]) !== undefined) return undefined;
    for (const line of texts[i].split('\n').reverse()) {
      if (line.startsWith('-')) continue;
      const m = pattern.exec(line);
      if (m) return { line: m[1], text: texts[i] };
    }
  }
  return undefined;
}

const lines = text => text.split('\n').map(l => /^(?:\+ ?)?\t*\d+ (.+)$/.exec(l)?.[1]).filter(Boolean);

// How the guard can find this element again: an ID or a label that only it has in the text it came
// from, or else its whole line.
function uniqueLine(others, line) {
  const identity = replayIdentity(line);
  return others.filter(other => replayIdentity(other) === identity).length === 1;
}

export function elementSpec(found, preferLabel = false) {
  if (!found || cutListNumber(found.text) !== undefined) return undefined;
  const { line, text } = found;
  const others = lines(text);
  const unique = spec => {
    const matches = others.filter(body => selectorMatches({ body, role: role(body) }, spec));
    return matches.length === 1 && matches[0] === line;
  };
  const { label: title, fields } = treeRowFields(line);
  const id = fields.find(([key]) => key === 'ID')?.[1];
  const identifier = id && unique({ id }) ? { id } : undefined;
  if (identifier && !preferLabel) return identifier;
  const described = fields.find(([key]) => key === 'Description')?.[1];
  for (const label of [title, described]) {
    if (label && unique({ label })) return { label };
  }
  return identifier ?? (uniqueLine(others, line) ? { line } : undefined);
}

// Literal element numbers in action calls become specs; anything still tied to positions is listed.
export function portableCode(code, texts, bindings = new Map()) {
  const unresolved = [], positions = new Set(), edits = [];
  const reads = [], inputs = [], repeated = [], numbers = [];
  function note(method, node) {
    if (['getApp', 'getAXState', 'getAXStateAndScreenshot', 'getScreenshot', 'screenshot', 'read', 'waitFor', 'find', 'findAll', 'ifVisible'].includes(method))
      reads.push({ start: node.start, acquisition: method === 'getApp' });
    if (ELEMENT_ACTIONS.has(method) || ['fill', 'fillBatch', 'form', 'drag', 'pickFromList', 'open', 'pressKey', 'typeText', 'paste', 'key', 'press', 'type'].includes(method))
      inputs.push(node.end);
  }
  const computed = () => positions.add('a computed element number');
  const key = p => p.computed ? literalValue(p.key) : p.key?.name ?? p.key?.value;
  function target(node, uncertain = false, method) {
    if (node?.type === 'ArrayExpression' || node?.properties?.some(p => ['x', 'y'].includes(key(p))))
      return positions.add('screen coordinates');
    if (node?.type === 'ObjectExpression' || node?.type === 'TemplateLiteral' || typeof node?.value === 'string') return;
    if (!Number.isSafeInteger(node?.value)) return computed();
    if (uncertain) return positions.add('possible row number');
    numbers.push({ node, method });
  }
  // Plan queries match differently and steps can refresh the map. Keep all plan rows positional.
  function steps(list) {
    if (!list?.elements) return computed();
    for (const step of list.elements) {
      if (!step?.properties) { computed(); continue; }
      for (const property of step.properties) {
        const name = key(property), arg = property.value;
        note(name, step);
        if (typeof name !== 'string') computed();
        else if (name === 'then' || name === 'else') steps(arg);
        else if (name === 'click') target(arg, true);
        else if (name === 'fill' || name === 'choose') target(arg.elements?.[0], true);
        else if (name === 'fillBatch') positions.add('fillBatch row numbers');
      }
    }
  }
  const { ast } = withCellCache(() => parseCell(code), { script: true });
  const array = node => node?.type === 'ArrayExpression' || node?.callee?.name === 'Array';
  if (!ast) bindings.clear();
  else {
    const invalid = invalidHandleNames(ast);
    for (const name of invalid) bindings.delete(name);
    for (const statement of ast.body) for (const decl of statement.declarations ?? []) {
      const name = decl.id.name, call = memberCall(decl.init);
      bindings.delete(name);
      if (!name || invalid.has(name)) continue;
      if (array(decl.init)) bindings.set(name, 'array');
      if (decl.init?.type === 'AwaitExpression' && call?.receiver.name === 'cua' && call.method === 'getApp') bindings.set(name, 'app');
    }
  }
  if (!ast && /\.\s*\w+\s*\(/.test(code)) computed();
  for (const node of walk(ast)) {
    if (/^(?:For(?:In|Of)?Statement|(?:Do)?WhileStatement|(?:Arrow)?FunctionExpression|FunctionDeclaration)$/.test(node.type)) repeated.push(node);
    if (node.type !== 'CallExpression') continue;
    const call = memberCall(node);
    if (!call) continue;
    const { method, args: [a, b] } = call;
    if (method !== 'fill') note(method, node);
    if (method === 'run') steps(a);
    else if (method === 'fillBatch') positions.add('fillBatch row numbers');
    else if (method === 'drag') { target(a); target(b); }
    else if (method === 'click' && b?.properties?.some(p => ['key', 'modifiers'].includes(key(p))))
      positions.add('command-click row number');
    else if (method === 'pickFromList' && b && b.type !== 'ObjectExpression') target(a, true);
    else if (method === 'fill' && (b || a?.type === 'SpreadElement')) {
      // Array.fill(value, start) is not an app action.
      const receiver = call.receiver;
      const kind = receiver.type === 'Identifier' && bindings.get(receiver.name);
      if (!array(receiver) && kind !== 'array') {
        note(method, node);
        target(a, kind !== 'app', method);
      }
    } else if (ELEMENT_ACTIONS.has(method)) target(a, false, method);
  }
  // Only an initial acquisition preserves the prior map. Code can inspect any explicit read.
  // In a loop or helper the input may precede the read on a previous invocation.
  const firstInput = inputs.reduce((first, end) => Math.min(first, end), Infinity);
  let changed = Infinity;
  for (const { start, acquisition } of reads) if (!acquisition || start > firstInput) changed = Math.min(changed, start);
  for (const block of repeated) {
    const inside = offset => block.start <= offset && offset <= block.end;
    if (inputs.some(inside) && reads.some(read => inside(read.start))) changed = Math.min(changed, block.start);
  }
  for (const { node, method } of numbers) {
    if (node.start > changed) { positions.add('element number after a read'); continue; }
    const preferLabel = ['fill', 'setValue', 'selectText', 'choose'].includes(method);
    const spec = elementSpec(elementLine(texts, node.value), preferLabel);
    if (!spec) unresolved.push(node.value);
    else edits.push([node.start, node.end, JSON.stringify(spec)]);
  }
  if (unresolved.length) positions.add(`element ${unresolved.join(', ')} has no ID or label in the tree Claude saw`);
  for (const [start, end, replacement] of edits.sort((a, b) => b[0] - a[0]))
    code = code.slice(0, start) + replacement + code.slice(end);
  return { code, positions: [...positions] };
}

const textOf = content => Array.isArray(content)
  ? content.filter(c => c?.type === 'text').map(c => c.text).join('\n')
  : typeof content === 'string' ? content : '';

// app.run reports a flow stop in the progress line of a successful JS reply.
function planStop(text) {
  const progress = /^run -> (\{"status":"stopped".*)/m.exec(text);
  if (!progress) return;
  try {
    const { stop } = JSON.parse(progress[1]);
    if (stop?.reason) return `plan stopped${stop.step == null ? '' : ' at step ' + stop.step}: ${stop.reason}`;
  } catch { /* The progress line may have been cut short. */ }
  return 'plan stopped without a complete report';
}

// Steps from a transcript's parsed lines, in order: the sleight calls that succeeded.
export function recordSteps(entries) {
  const bindings = new Map();
  const calls = new Map(), texts = [], steps = [], skipped = [], appNames = new Map();
  let window;
  for (const entry of entries) {
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'tool_use' && typeof block.name === 'string' && block.name.startsWith(PREFIX)) {
        calls.set(block.id, { tool: block.name.slice(PREFIX.length), input: block.input ?? {}, seen: texts.length });
      } else if (block?.type === 'tool_result' && calls.has(block.tool_use_id)) {
        const call = calls.get(block.tool_use_id);
        calls.delete(block.tool_use_id);
        const priorTexts = texts.slice(0, call.seen);
        const text = textOf(block.content);
        texts.push(text);
        if (!window) window = windowFromText(text);
        if (block.is_error) { bindings.clear(); continue; }
        if (call.tool === 'js') {
          const stop = planStop(text);
          if (stop) return { steps, skipped: [...skipped, stop + ' (this cell and later calls omitted)'], window };
          const selector = /\bcua\.getApp\(\s*("(?:[^"\\]|\\.)*")\s*\)/.exec(call.input.code ?? '')?.[1];
          const acquired = windowFromText(text);
          if (selector && acquired) {
            try { appNames.set(JSON.parse(selector), acquired.app); }
            catch { /* JavaScript-only string escapes cannot certify a selector binding. */ }
          }
        }
        if (!REPLAYED.has(call.tool)) { skipped.push(call.tool); continue; }
        if (call.tool === 'drag') {
          // A window id is bound to the recording session; the relay refuses it in a new one.
          const { windowId, ...args } = call.input, positions = [];
          for (const name of ['from', 'to']) {
            const endpoint = args[name];
            if (Number.isSafeInteger(endpoint) && endpoint >= 0) {
              const current = priorTexts.map(windowFromText).findLast(Boolean);
              let observed;
              const scoped = priorTexts.filter(text => {
                observed = windowFromText(text) ?? observed;
                return current && documentKey(observed) === documentKey(current);
              });
              const found = elementLine(scoped, endpoint);
              if (found && current?.app === (appNames.get(call.input.app) ?? call.input.app) &&
                  uniqueLine(lines(found.text), found.line)) args[name] = { line: found.line };
              else positions.push(`element ${endpoint} has no unique identity in the observed app window`);
            } else if (Array.isArray(endpoint)) {
              if (!positions.includes('drag points')) positions.push('drag points');
            } else if (name === 'from' && endpoint === 'the current text selection' ||
                name === 'to' && typeof endpoint === 'string' && /^end of line [1-9]\d*$/.test(endpoint)) {
              // The selection is whatever is selected at replay time, and visual lines move with the window's width.
              if (!positions.includes('text selection or line layout')) positions.push('text selection or line layout');
            } else positions.push('unresolved drag endpoint');
          }
          steps.push({ tool: 'drag', args, positions });
          continue;
        }
        const code = String(call.input.code ?? '');
        // Reads only show Claude the window; the guard reads for itself before each action.
        if (READ_ONLY.test(code) && !/getApp\(/.test(code)) continue;
        const portable = portableCode(code, priorTexts, bindings);
        steps.push({ tool: 'js', args: { code: portable.code, ...(call.input.title ? { title: call.input.title } : {}) }, positions: portable.positions });
      }
    }
  }
  return { steps, skipped, window };
}

// A session id resolves to its transcript under ~/.claude/projects.
export function transcriptPath(source, home = homedir()) {
  if (existsSync(source)) return source;
  const root = join(home, '.claude', 'projects');
  for (const project of existsSync(root) ? readdirSync(root) : []) {
    const candidate = join(root, project, `${source}.jsonl`);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`no transcript at ${source}, and no session ${source} under ~/.claude/projects`);
}

export function record(source) {
  const path = transcriptPath(source);
  const entries = readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } });
  const { steps, skipped, window } = recordSteps(entries);
  return { sleightReplay: 1, recorded: new Date().toISOString(), steps, ...(skipped.length ? { skipped } : {}), ...(window ? { window } : {}) };
}

const ACTIONS = new Set(['click', 'drag', 'scroll', 'selectText', 'setValue', 'performSecondaryAction', 'paste', 'pressKey', 'typeText']);

// A deliberately small grammar: awaited app calls with JSON arguments, separated by semicolons.
// Anything else may have sent input that a missing-element error doesn't account for. Do not guess.
function literalCalls(code = '') {
  const calls = [], pattern = /\s*await\s+([A-Za-z_$][\w$]*)\.(click|drag|scroll|selectText|setValue|performSecondaryAction|paste|pressKey|typeText|getAXState|getScreenshot|getAXStateAndScreenshot)\(\s*(.*?)\s*\)\s*(?:;|$)/sy;
  let at = 0;
  while (code.slice(at).trim()) {
    pattern.lastIndex = at;
    const found = pattern.exec(code);
    if (!found) return;
    let args;
    try { args = JSON.parse('[' + found[3] + ']'); } catch { return; }
    calls.push({ handle: found[1], method: found[2], args });
    at = pattern.lastIndex;
  }
  return calls;
}

function missingPrefix(call) {
  const spec = call?.args[0];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return;
  const key = ['id', 'label', 'line'].find(key => typeof spec[key] === 'string');
  if (!key || !['click', 'scroll', 'selectText', 'setValue', 'performSecondaryAction'].includes(call.method)) return;
  return `sleight stopped before ${call.method}: no element with ${key === 'id' ? 'ID' : key} ${JSON.stringify(spec[key])} in this window. Use an element number or another ID from the window below.`;
}

function retryPrefix(step) {
  if (step.tool !== 'js') return;
  const inputs = literalCalls(step.args.code)?.filter(c => ACTIONS.has(c.method));
  const prefix = missingPrefix(inputs?.[0]);
  // A later action with the same selector could be the one that stopped after earlier input.
  return prefix && !inputs.slice(1).some(c => missingPrefix(c) === prefix) ? prefix : undefined;
}

function dragPositions(args) {
  const line = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 &&
    typeof value.line === 'string' && value.line.length > 0;
  return line(args.from) && line(args.to) ? [] : ['drag points'];
}

function validateReplay(script, allowPositions, waitMs) {
  const steps = script?.steps;
  if (script?.sleightReplay !== 1 || !Array.isArray(steps)) throw new Error('not a sleight replay script');
  if (typeof allowPositions !== 'boolean') throw new Error('allowPositions must be a boolean');
  if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 60000) throw new Error('waitMs must be an integer from 0 to 60000');
  if (steps.some(s => !s || !REPLAYED.has(s.tool) || !s.args || (s.tool === 'js' && typeof s.args.code !== 'string'))) throw new Error('replay steps must be js or drag calls with arguments');
  const positional = steps.map((s, i) => [i + 1, { ...s, positions: [...new Set([
    ...(s.positions ?? []), ...(s.tool === 'drag' ? dragPositions(s.args) : portableCode(s.args.code, []).positions),
  ])] }]).filter(([, s]) => s.positions.length);
  if (positional.length && !allowPositions) {
    throw new Error(`these steps depend on the window's layout, so replay could act in the wrong place: ${positional.map(([i, s]) => `step ${i} (${s.positions.join('; ')})`).join(', ')}. Run with --allow-positions only if the windows are where they were when you recorded it`);
  }
  return steps;
}

const realClock = { now: () => performance.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) };

// Shared by the CLI and Claude's tool. `call` reaches the ordinary relay; it never bypasses guards.
export async function replaySteps(script, { call, log = () => {}, allowPositions = false, waitMs = 5000, clock = realClock, cancelled = () => false, window = script.window }) {
  const steps = validateReplay(script, allowPositions, waitMs), waits = [];
  let expectedWindow = window;
  let handle;
  for (const [index, step] of steps.entries()) {
    const acquisition = step.tool === 'js' && /^\s*(?:let|const|var)?\s*([A-Za-z_$][\w$]*)\s*=\s*await\s+cua\.getApp\([^;]*\)\s*;?\s*$/.exec(step.args.code);
    const calls = step.tool === 'js' ? literalCalls(step.args.code) : undefined;
    handle = acquisition?.[1];
    const prefix = retryPrefix(step), started = clock.now();
    let reply, message, waitingAt, waitedMs = 0;
    while (true) {
      try {
        reply = cancelled() ? { error: { message: 'Replay stopped by the client. Read the window before acting.' } } : await call(step.tool, step.args);
      } catch (error) {
        // The routine guard stopped before this step. Earlier inputs may already have gone out.
        if (error.idle && error.interrupted) throw Object.assign(error, { step: index + 1 });
        reply = { error: { message: error.message } };
      }
      if (waitingAt !== undefined) waitedMs = Math.round(clock.now() - waitingAt);
      message = textOf(reply.result?.content);
      const missing = prefix && !reply.error && reply.result?.isError && (message === prefix || message.startsWith(prefix + '\n'));
      // The first refused input can supply its own window. Do not insert a read that could
      // consume the relay's one-call flow exception before an approved identical retry.
      if (index === 0 && expectedWindow === undefined && missing) expectedWindow = windowFromText(message);
      if (!waitMs || !missing || !expectedWindow ||
          documentKey(windowFromText(message)) !== documentKey(expectedWindow) || cancelled()) break;
      waitingAt ??= clock.now();
      const remaining = waitMs - (clock.now() - waitingAt);
      if (remaining <= 0) break;
      await clock.sleep(Math.min(250, remaining));
      waitedMs = Math.round(clock.now() - waitingAt);
      if (clock.now() - waitingAt >= waitMs) break;
    }
    const stop = step.tool === 'js' && !reply.error && !reply.result?.isError ? planStop(message) : undefined;
    const failed = reply.error || reply.result?.isError || stop;
    const observed = windowFromText(message);
    if (!failed && acquisition && window && !windowMatches(window, observed)) {
      waits.push({ step: index + 1, waitedMs });
      return { ok: false, step: index + 1, error: 'replay stopped: window title or URL does not match', remaining: steps.slice(index), waits, window: textOf(reply.result?.content) };
    }
    waits.push({ step: index + 1, waitedMs });
    log(`step ${index + 1}/${steps.length} ${step.tool}${step.args?.title ? ` (${step.args.title})` : ''}: ${failed ? 'failed' : 'ok'} in ${Math.round(clock.now() - started)} ms (waited ${waitedMs} ms)`);
    if (failed) {
      const error = stop ?? reply.error?.message ?? message;
      const stopped = calls?.filter(c => { const prefix = missingPrefix(c); return prefix && error.startsWith(prefix); });
      const candidates = stopped?.length ? stopped : calls?.filter(c => ACTIONS.has(c.method));
      const handles = [...new Set((candidates?.length ? candidates : calls)?.map(c => c.handle) ?? [])];
      if (!acquisition && handles.length === 1) handle = handles[0];
      let window = null, windowError = 'No app handle could be determined. Read the intended window with js.';
      // Any intervening js call clears the relay's pending one-call flow exception.
      const flowRefusal = /^Flow rules:/m.test(error);
      if (flowRefusal) windowError = 'Use flow_exception before another js call; a snapshot would discard the pending user decision.';
      if (handle && !acquisition && !cancelled() && !flowRefusal) {
        try {
          const snapshot = await call('js', { code: `await ${handle}.getAXState({ disableDiffing: true });`, title: 'Read the window where replay stopped' });
          if (snapshot.error || snapshot.result?.isError) windowError = snapshot.error?.message ?? textOf(snapshot.result?.content);
          else { window = textOf(snapshot.result?.content); windowError = undefined; }
        } catch (error) { windowError = error.message; }
      }
      return { ok: false, step: index + 1, error, remaining: steps.slice(index), waits, window, ...(windowError ? { windowError } : {}) };
    }
    expectedWindow = windowFromText(textOf(reply.result?.content));
  }
  return { ok: true, steps: steps.length, waits };
}

// Runs through a fresh stdio relay for the CLI. Claude's tool uses replaySteps in its own session.
export async function replay(script, { server, ask = async () => false, beforeCall, ...options }) {
  validateReplay(script, options.allowPositions ?? false, options.waitMs ?? 5000);
  if (typeof server === 'function') server = server();
  let nextId = 0;
  const pending = new Map();
  let connectionError;
  server.onClose?.(error => {
    connectionError = error;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  });
  server.onMessage(async msg => {
    if (msg.method && msg.id !== undefined) {
      // Approvals go to the person running the replay. Anything else is declined.
      const isApproval = msg.method === 'elicitation/create' && !Object.keys(msg.params?.requestedSchema?.properties ?? {}).length ||
        msg.params?._meta?.connector_id === 'computer-use';
      const yes = isApproval && await ask(msg.params?.message ?? 'Allow Computer Use?');
      server.send({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'elicitation/create' ? { action: yes ? 'accept' : 'decline', content: {} } : {} });
    } else if (pending.has(msg.id)) { pending.get(msg.id).resolve(msg); pending.delete(msg.id); }
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    if (connectionError) { reject(connectionError); return; }
    const id = nextId++;
    pending.set(id, { resolve, reject });
    try { server.send({ jsonrpc: '2.0', id, method, params }); }
    catch (error) { pending.delete(id); reject(error); }
  });
  const meta = { 'x-codex-turn-metadata': JSON.stringify({ session_id: randomUUID(), turn_id: randomUUID() }) };
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: { form: {} } }, clientInfo: { name: 'sleight-replay', version: '1' } });
    server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await request('tools/list', {});
    const call = (name, args) => request('tools/call', { name, arguments: args, _meta: meta });
    const guarded = async (name, args) => {
      await beforeCall(name, args, call);
      const reply = await call(name, args);
      // Routine steps contain one literal call. A cold first acquisition can use one more
      // bounded preparation wait in this relay, after checking the person and window again.
      if (args === script.steps[0].args && name === 'js' && /^let [\w$]+ = await cua\.getApp\(/.test(args.code) &&
          reply.result?.isError && /^DRIVER_PREPARING: .*No cell code ran\./m.test(textOf(reply.result.content))) {
        await beforeCall(name, args, call);
        return call(name, args);
      }
      return reply;
    };
    return await replaySteps(script, { ...options, window: options.window ?? script.window, call: beforeCall ? guarded : call });
  } finally { await server.close(); }
}

import { REPLAY_TOOL } from './catalog-tools.mjs';
export { REPLAY_TOOL } from './catalog-tools.mjs';

// Multiplex the tool's calls into the current relay, preserving its session, guards and prompts.
// Internal replies return here; elicitation and every other server request still reach Claude.
export function replayBridge({ input, output, readLines = messageLines, onFirstCall, clock = realClock, onRequest, onReply, onClose, acknowledgeOutput = false, runtimeNotice }) {
  const clientIn = new PassThrough(), clientOut = new PassThrough();
  const internal = new Map(), lists = new Map();
  const prefix = `sleight-replay-${randomUUID()}-`;
  let sequence = 0, active, ended = false;
  // Only the outer replay reply reaches the model. Share the notice with ordinary relay replies.
  const takeRuntimeNotice = id => {
    if (internal.has(id)) return;
    const notice = runtimeNotice;
    runtimeNotice = undefined;
    return notice;
  };
  const write = msg => {
    const notice = takeRuntimeNotice(msg.id);
    if (notice) msg.result.content.push({ type: 'text', text: notice });
    return output.write(JSON.stringify(msg) + '\n');
  };
  const refuse = (id, message) => write({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: message }] } });
  const request = params => new Promise(resolve => {
    if (ended) return resolve({ error: { message: 'The replay connection closed. Read the window before acting.' } });
    const id = prefix + sequence++;
    if (active) active.inFlight = id;
    internal.set(id, resolve);
    clientIn.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }) + '\n');
  });
  // Glide's delivery transport writes one complete JSON line at a time and
  // must retain the final sink's callback. PassThrough acknowledges too early.
  const receiveReply = (line, callback) => {
    // With no replay or tool-list reply pending, even image payloads pass without inspection.
    if (!onReply && ((!internal.size && !lists.size) || (!line.includes('\\u') && !line.includes('\\/') &&
        !(internal.size && line.includes(prefix)) && ![...lists.values()].some(matches => matches.test(line))))) {
      return output.write(line, callback);
    }
    let msg;
    try { msg = JSON.parse(line); } catch { return output.write(line, callback); }
    if (!msg.method && msg.id !== undefined) onReply?.(msg);
    if (!msg.method && internal.has(msg.id)) {
      if (active?.inFlight === msg.id) active.inFlight = undefined;
      const resolve = internal.get(msg.id); internal.delete(msg.id); resolve(msg); callback?.(); return true;
    }
    if (!msg.method && lists.delete(msg.id) && Array.isArray(msg.result?.tools)) {
      msg.result.tools.push(REPLAY_TOOL);
      return output.write(JSON.stringify(msg) + '\n', callback);
    }
    return output.write(line, callback);
  };
  messageLines(clientOut, receiveReply);
  let acknowledgedOut;
  if (acknowledgeOutput) {
    acknowledgedOut = new EventEmitter();
    Object.defineProperties(acknowledgedOut, {
      destroyed: { get: () => output.destroyed },
      writableEnded: { get: () => output.writableEnded },
    });
    const onError = error => acknowledgedOut.emit('error', error);
    output.on('error', onError);
    acknowledgedOut.write = receiveReply;
    acknowledgedOut.destroy = () => { output.off('error', onError); clientOut.destroy(); };
  }
  readLines(input, line => {
    if (parentPingReply(input, line)) return;
    const toolCall = line.includes('"tools/call"');
    // Escaped envelope fields are uncommon, but may spell the same methods, names and IDs.
    if (!onRequest && !line.includes('\\u') && !line.includes('\\/') && !line.includes('"tools/list"') && !(toolCall && (onFirstCall || active || line.includes('"replay"'))) &&
        !(active && line.includes('"notifications/cancelled"'))) {
      clientIn.write(line); return;
    }
    let msg;
    try { msg = JSON.parse(line); } catch { clientIn.write(line); return; }
    if (onFirstCall && msg?.method === 'tools/call' && !['turn_started', 'turn_ended'].includes(msg.params?.name)) {
      const start = onFirstCall;
      onFirstCall = undefined;
      start();
    }
    if (onRequest) { onRequest(msg); line = JSON.stringify(msg) + '\n'; }
    if (active && msg.method === 'notifications/cancelled' && msg.params?.requestId === active.id) {
      active.cancelled = true;
      if (!active.inFlight) return;
      msg = { ...msg, params: { ...msg.params, requestId: active.inFlight } };
      clientIn.write(JSON.stringify(msg) + '\n'); return;
    }
    if (msg.method === 'tools/call' && msg.params?.name === 'turn_ended' && active) active.cancelled = true;
    if (msg.method === 'tools/call' && msg.params?.name !== 'turn_ended') {
      if (active) { refuse(msg.id, 'A replay is running. Wait for it to stop before sending another tool call.'); return; }
      if (msg.params?.name === 'replay') {
        if (msg.id === undefined) return;
        const state = active = { id: msg.id, cancelled: false };
        acknowledgedOut?.emit('replay', true);
        const args = msg.params.arguments ?? {};
        replaySteps(args.script, {
          allowPositions: args.allowPositions, waitMs: args.waitMs, clock,
          cancelled: () => state.cancelled,
          call: (name, arguments_) => request({ name, arguments: arguments_, _meta: msg.params._meta }),
        }).then(result => {
          write({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } });
        }, error => refuse(msg.id, error.message)).finally(() => { active = undefined; acknowledgedOut?.emit('replay', false); });
        return;
      }
    }
    if (msg.method === 'tools/list' && msg.id !== undefined) {
      const id = JSON.stringify(msg.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      lists.set(msg.id, new RegExp(`"id"\\s*:\\s*${id}(?=\\s*[,}])`));
    }
    clientIn.write(line);
  });
  const close = () => {
    if (ended) return;
    ended = true;
    onClose?.();
    if (active) active.cancelled = true;
    for (const resolve of internal.values()) resolve({ error: { message: 'The replay connection closed. Read the window before acting.' } });
    internal.clear();
    clientIn.end();
  };
  input.once('end', close).once('close', close);
  return { clientIn, clientOut: acknowledgedOut ?? clientOut, takeRuntimeNotice };
}

export function replayOptions(args) {
  const options = { allowPositions: false, waitMs: 5000 };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allow-positions') options.allowPositions = true;
    else if (args[i] === '--wait-ms' && /^\d+$/.test(args[i + 1] ?? '')) options.waitMs = Number(args[++i]);
    else throw new Error(`unknown replay option or missing value: ${args[i]}`);
  }
  return options;
}

// A relay process over stdio, as Claude Code starts it.
export function relayServer(bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'sleight-mcp'),
  { spawn: spawnChild = spawn, collect = collectOwnedGroup, signals = process, onSpawn = () => {},
    signalGroup, scheduled = false } = {}) {
  const child = spawnChild(bin, [], { detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
    ...process.env, SLEIGHT_APPROVAL_PROMPT: 'client', SLEIGHT_SCHEDULED: scheduled ? '1' : '0' } });
  const forward = name => {
    if (!child.pid) return;
    try { if (signalGroup) signalGroup(name); else process.kill(-child.pid, name); }
    catch (error) { if (error.code !== 'ESRCH') child.stdin.destroy(error); }
  };
  const interrupt = () => forward('SIGINT'), terminate = () => forward('SIGTERM');
  signals.once('SIGINT', interrupt); signals.once('SIGTERM', terminate);
  let spawnError, collection, resolveClosed, rejectClosed;
  const completion = new Promise((resolve, reject) => { resolveClosed = resolve; rejectClosed = reject; });
  const beginCollection = () => {
    collection ??= Promise.resolve().then(() => collect(child.pid));
    // Failed collection must settle the caller even if inherited pipes never close.
    collection.catch(rejectClosed);
    return collection;
  };
  child.on('error', error => { spawnError = error; beginCollection(); });
  child.stdin.on('error', error => { spawnError ??= error; beginCollection(); });
  // 'exit' precedes 'close' when descendants retain inherited stdout/stderr.
  child.once('exit', beginCollection);
  child.once('close', code => {
    beginCollection().then(() => {
      if (spawnError || code !== 0) rejectClosed(spawnError ?? new Error(`replay relay exited ${code}`));
      else resolveClosed();
    }, rejectClosed);
  });
  const closed = completion.finally(() => {
    signals.removeListener('SIGINT', interrupt); signals.removeListener('SIGTERM', terminate);
  });
  // A child can exit before replay reaches its finally block; retain the rejection for close().
  closed.catch(() => {});
  const output = createInterface({ input: child.stdout });
  // The relay notes each pre-approved call; once per line is enough here.
  const said = new Set();
  createInterface({ input: child.stderr }).on('line', line => { if (!said.has(line)) { said.add(line); process.stderr.write(line + '\n'); } });
  // Persist ownership only after cleanup handlers exist. A failed receipt sends no RPC.
  try { onSpawn(child.pid); }
  catch (error) { spawnError = error; child.stdin.end(); beginCollection(); }
  return {
    send: msg => { if (!spawnError) child.stdin.write(JSON.stringify(msg) + '\n'); },
    onMessage: handler => output.on('line', line => { let msg; try { msg = JSON.parse(line); } catch { return; } handler(msg); }),
    onClose: handler => { closed.then(() => handler(new Error('replay relay closed before a reply')), handler); },
    close: () => { child.stdin.end(); return closed; },
  };
}
