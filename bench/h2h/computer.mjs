import { runCost } from '../api-auth.mjs';
import { reportUsage } from './ownership.mjs';
import { turnLimit } from './messages.mjs';
import { checkKey } from './keys.mjs';
import { needsForeground } from './tools.mjs';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { runOwned } from '../preapproved-process.mjs';
import { GLIDE_MODEL as model } from '../freefall-arm.mjs';
import { pins } from './install.mjs';
import { executor } from './build.mjs';

// https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool
// Keep pointer down, motion and release in one checked request.
const disabled = ['hold_key', 'left_mouse_down', 'left_mouse_up'];
const toolset = { type: pins['claude-cu'].version,
  configs: Object.fromEntries(disabled.map(name => [name, { enabled: false }])) };

async function messages(body, key, signal) {
  const result = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body) });
  if (!result.ok) throw Object.assign(Error('Messages HTTP ' + result.status), { status: result.status });
  return result.json();
}

export function probeComputer(run = execFileSync) {
  try { run(executor('claude-cu'), ['--probe'], { timeout: 5000, killSignal: 'SIGKILL', env: {}, stdio: 'ignore' }); }
  catch (error) { throw Error(error.status === 10 ? 'H2H_GRANT' : 'H2H_EXECUTOR'); }
}

export function clipboardGeneration(run = execFileSync) {
  const value = run(executor('claude-cu'), ['--change-count'], {
    timeout: 5000, killSignal: 'SIGKILL', env: {}, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('H2H_CLIPBOARD_UNOBSERVED');
  return Number(value);
}

export const matchesModel = value => value === model ||
  typeof value === 'string' && value.startsWith(model + '-') && /^\d{8}$/.test(value.slice(model.length + 1));

class InputError extends Error {}
export async function action(call, app, signal, pid, run = runOwned, windowId) {
  if (call.name === 'key') {
    try { checkKey(call.input.text); } catch (error) { throw new InputError(error.message); }
  }
  if (call.name === 'wait') {
    await sleep(Math.min(300, call.input.duration) * 1000, undefined, { signal });
    return 'waited';
  }
  const input = Readable.from([JSON.stringify({ ...call.input, expected: call.name === 'activate' ? call.input.expected : undefined, count: call.input.repeat, app, pid, windowId, name: call.name })]);
  const result = await run(executor('claude-cu'), [], { input, signal, timeoutMs: 15000,
    env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME } });
  if (!result.groupClean) throw Error('H2H_GROUP_UNCLEAN');
  if (result.cancelled && result.exit.code === null) signal.throwIfAborted();
  if (result.exit.code === 14 && ['screenshot', 'zoom'].includes(call.name)) return 'No fixture window remains open.';
  if (result.exit.code === 16) throw new InputError('Fixture capture failed. Try again.');
  if (result.exit.code === 15) throw new InputError('Fixture window changed or is covered. No input sent.');
  if (result.exit.code === 12) throw new InputError('Invalid input, unmapped key or target hit test missed. Inspect the app and try a different action.');
  if (result.exit.code !== 0) throw Error(({ 10: 'H2H_GRANT', 11: 'H2H_FRONT_APP' })[result.exit.code] ?? 'H2H_EXECUTOR');
  return ['screenshot', 'zoom'].includes(call.name)
    ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: result.stdout.trim() } }]
    : result.stdout.trim() || 'ok';
}

// Native setup creates the window lease after this callback is registered.
export function nativePreparation(name, task, ctx, signal, perform) {
  if (needsForeground(name)) return () => {
    const lease = ctx.windowLeases?.at(-1), window = lease?.diagnostics?.fixtureWindow;
    ctx.h2hTarget = { ...(task.id === 'textedit-edit' && { document: ctx.document }), pid: ctx.browser?.pid ?? lease?.pid,
      windowId: window?.windowNumber ?? lease?.diagnostics?.createdWindowNumber,
      title: ctx.browser?.acquisitionPage?.title ?? (ctx.browser ? 'Held-out new-tab ' + ctx.nonce : undefined) };
    return prepareComputer(task.app, ctx.h2hTarget.pid, signal, perform, ctx.h2hTarget);
  };
}

export async function prepareComputer(app, pid, signal, perform = action, target = {}) {
  signal?.throwIfAborted();
  try {
    if (!Number.isSafeInteger(pid) || pid < 1) return 'H2H_FRONT_APP';
    const response = await perform({ name: 'activate', input: { expected: target.windowId } }, app, signal, pid);
    if (perform === action) {
      const { windowId, bounds } = JSON.parse(response);
      if (!Number.isSafeInteger(windowId) || windowId <= 0 || !bounds) return 'H2H_FRONT_APP';
      Object.assign(target, { windowId, bounds });
    }
  }
  catch (error) {
    if (error.message === 'H2H_GROUP_UNCLEAN') throw Object.assign(error, { groupClean: false });
    return error.message;
  }
}

async function withBackoff(request, body, key, signal, pause) {
  for (let attempt = 0;; attempt++) {
    signal.throwIfAborted();
    try { return await request(body, key, signal); }
    catch (error) {
      if (![429, 529].includes(error.status) || attempt >= 3) throw error;
      await pause(1000 * 2 ** attempt, undefined, { signal });
    }
  }
}

export async function computer(prompt, { app, pid, windowId, key, signal, timeoutMs, emit, request = messages, perform = action, pause = sleep }) {
  const limit = AbortSignal.timeout(timeoutMs);
  signal = signal ? AbortSignal.any([signal, limit]) : limit;
  const history = [{ role: 'user', content: prompt }];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let result = '', reason, turns = 0, calls = 0, attempted = false, groupClean = true, harnessFault, timedOut = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      if (turns >= turnLimit) throw Error('computer turn limit');
      const response = await withBackoff(request, { model, output_config: { effort: 'high' }, max_tokens: 4096, messages: history.slice(), cache_control: { type: 'ephemeral' }, tools: [toolset] }, key, signal, pause);
      turns++;
      if (!matchesModel(response.model) || !Number.isFinite(response.usage?.input_tokens) ||
          !Number.isFinite(response.usage?.output_tokens)) throw Error('unverified API model or usage');
      usage.inputTokens += response.usage.input_tokens;
      usage.outputTokens += response.usage.output_tokens;
      usage.cacheReadInputTokens = (usage.cacheReadInputTokens ?? 0) + (response.usage.cache_read_input_tokens ?? 0);
      usage.cacheCreationInputTokens = (usage.cacheCreationInputTokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0);
      reportUsage(runCost({ modelUsage: { [model]: usage } }));
      signal.throwIfAborted();
      const content = response.content;
      history.push({ role: 'assistant', content });
      emit({ type: 'assistant', message: { content } });
      if (response.stop_reason !== 'tool_use') {
        if (response.stop_reason !== 'end_turn' || !calls) throw Error('incomplete computer run');
        result = content.filter(c => c.type === 'text').map(c => c.text).join('\n');
        break;
      }
      const results = [];
      for (const call of content.filter(c => c.type === 'tool_use')) {
        signal.throwIfAborted();
        if (call.toolset_name !== 'computer' || disabled.includes(call.name)) throw Error('unexpected tool');
        attempted = true;
        try {
          const value = perform === action ? await action(call, app, signal, pid, runOwned, windowId) : await perform(call, app, signal, pid);
          calls++;
          results.push({ type: 'tool_result', tool_use_id: call.id, content: value });
        } catch (error) {
          if (!(error instanceof InputError)) throw error;
          results.push({ type: 'tool_result', tool_use_id: call.id, content: error.message, is_error: true });
        }
      }
      if (!results.length) throw Error('empty action batch');
      history.push({ role: 'user', content: results });
      // Preserve the evidence of the call without persisting the screen.
      emit({ type: 'user', message: { content: results.map(r => Array.isArray(r.content) ? { ...r, content: '[image]' } : r) } });
    }
  } catch (error) {
    reason = error.message;
    groupClean = reason !== 'H2H_GROUP_UNCLEAN';
    timedOut = limit.aborted && signal.reason === limit.reason;
    if (timedOut && (error === limit.reason || error.name === 'AbortError')) {
      reason = 'timeout';
      if (!attempted && !Object.values(usage).some(n => n > 0)) harnessFault = 'DRIVER_TIMEOUT';
    } else if (!['incomplete computer run', 'computer turn limit'].includes(reason)) harnessFault = reason;
  }
  return { harnessFault, code: reason ? 1 : 0, reason, timedOut, groupClean, cancelled: signal.aborted && !timedOut,
    out: { type: 'result', result, is_error: Boolean(reason), num_turns: turns, modelUsage: turns ? { [model]: usage } : {} } };
}
