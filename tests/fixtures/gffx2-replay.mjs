// gffx2: replays one recorded probe call (tests/fixtures/gffx2-probe-trace.jsonl, from the 2026-12-08 05:22Z live run
// on gint40b + gprobe1) through the real runtime. Each native method answers from that call's own recorded answers, in
// order; a method asked more often than it was recorded repeats its last answer, so a changed verb can still finish.
// Actions the recording never made are answered by `act`, else sent-verified; `read` may change a recorded read
// (after a key the recording never sent). Every action is kept in `posts`.
import { readFileSync } from 'node:fs';
import { parityRuntime } from './gpm7-runtime.mjs';
import { promptTurns } from './authenticated-prompt.mjs';
import { runOwnRuntime } from '../../plugins/sleight/lib/runtime-select.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CORE_METHODS } from '../../plugins/sleight/lib/mac-driver/protocol.mjs';

export const trace = readFileSync(new URL('./gffx2-probe-trace.jsonl', import.meta.url), 'utf8').trim().split('\n')
  .map(line => JSON.parse(line));
export const recorded = index => trace.find(row => row.index === index);

// D138 can skip pre-click walks. Return the recorded post-click tree as soon
// as the click is sent instead of consuming unused earlier AX replies.
export function focusReplayRead(row, edit) {
  const click = row.wire.findIndex(wire => wire.method === 'click');
  const after = row.wire.slice(click + 1).find(wire => wire.method === 'getAXState')?.answer;
  if (click < 0 || !after) throw new Error('replay: no read after the refocus click');
  return (reply, posts) => {
    const tree = posts.some(([method]) => method === 'click')
      ? { ...structuredClone(after), readId: reply.readId } : reply;
    return edit ? edit(tree, posts) : tree;
  };
}

export async function replayRuntime(t, row, { act, answer, first, read, prompt, repeat = {}, refuse, openStepFault, acquire = true, rendererHold, replOptions } = {}) {
  const queues = new Map(), last = new Map(), refusals = new Map(), posts = [];
  for (const wire of row.wire) {
    if (!queues.has(wire.method)) queues.set(wire.method, []);
    queues.get(wire.method).push(wire);
  }
  const window = row.wire.find(wire => wire.answer?.window)?.answer.window;
  // The bind before the call reads the call's first recorded tree (the probe's getApp read the same window).
  const firstRead = first ?? row.wire.find(wire => wire.method === 'getAXState')?.answer;
  let bound = false, readId = 0, gatedOpen = false;
  const take = method => {
    const queue = queues.get(method);
    const next = queue?.shift() ?? last.get(method);
    if (next) last.set(method, next);
    return next;
  };
  const runtime = await parityRuntime(t, {
    runtimeFactory: replOptions && (options => runOwnRuntime({ ...options, replOptions })),
    nativeRequest(method, params, _window, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'appModals', 'rendererRestore',
          ...rendererHold ? ['rendererHold'] : []] };
      if (method === 'rendererHold') return rendererHold(params.args[0].hold);
      if (['resolveApp', 'inputGateState', 'rendererRestore', 'modifiers'].includes(method)) return undefined;
      if (method === 'getAXState' && !bound) { bound = true; return { ...structuredClone(firstRead), readId: ++readId }; }
      const custom = answer?.(method, params, posts);
      if (custom !== undefined) return custom;
      if (params.openEnvelope?.phase === 'start') {
        gatedOpen = true;
        return { modal: null, openStepToken: '00000000-0000-4000-8000-000000000001' };
      }
      if (params.openEnvelope?.phase === 'publish') {
        gatedOpen = false;
        return { modal: null, windows: 1 };
      }
      if (method === 'personState' && gatedOpen) return { token: 'fixture', personTookOver: false, targetActive: false,
        touchEpoch: 0, strictMode: false, inputSource: 'hid state' };
      if (DRIVER_ACTION_METHODS.includes(method)) {
        posts.push([method, ...(params.args ?? [])]);
        const own = act?.(method, params);
        if (own !== undefined) return own;
      }
      const next = take(method);
      if (!next && DRIVER_ACTION_METHODS.includes(method)) return { window: structuredClone(window), delivery: 'sent-verified' };
      if (!next) throw new Error('replay: no recorded ' + method);
      if (next.error) return undefined;
      const reply = structuredClone(next.answer);
      if (method !== 'getAXState') return reply;
      // A repeated recorded read is a new read to the client, so it gets its own increasing id.
      reply.readId = ++readId;
      return read ? read(reply, posts) : reply;
    },
    nativeError(method, params) {
      if (params.openStep && openStepFault) return openStepFault(params);
      const queue = queues.get(method);
      let next = queue?.[0];
      // `repeat[method]` answers that many later requests with the method's last recorded refusal; `refuse(method,
      // params)` picks single later requests for it (gint43).
      const forced = refuse?.(method, params) === true;
      if (!next?.error && forced && refusals.has(method)) next = refusals.get(method);
      else if (!next?.error && repeat[method] > 0 && refusals.has(method)) { repeat[method]--; next = refusals.get(method); }
      else if (next?.error) { queue.shift(); refusals.set(method, next); }
      if (!next?.error) return undefined;
      if (DRIVER_ACTION_METHODS.includes(method)) posts.push([method, ...(params.args ?? [])]);
      const { message, ...fields } = next.error;
      return { message, ...fields };
    },
  });
  runtime.patch({ windowId: window.windowId, pid: window.pid, processStart: window.processStart, bundleId: window.bundleId,
    app: window.app, title: window.title, windowSubrole: window.windowSubrole, bounds: window.bounds });
  // The probe's person prompt (D41 reads its exact URLs), sent as the mod's authenticated turn frame.
  if (prompt) {
    const turns = await promptTurns(async (...args) => (await runtime.call(...args)).result);
    const begun = await turns.begin(prompt);
    if (begun.isError) throw new Error('replay: prompt refused');
  }
  const js = async code => (await runtime.call('js', { code })).result;
  const acquired = acquire && await js(`var app = await cua.getApp({windowId: ${JSON.stringify(window.windowId)}});`);
  return { runtime, js, posts, acquired, window };
}
