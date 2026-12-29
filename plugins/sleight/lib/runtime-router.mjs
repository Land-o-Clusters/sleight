// A routed session (runtime-groups.json splits the groups): one MCP server for the client, and each runtime as its own
// complete sleight server child (SLEIGHT_RUNTIME=engine or own), so every safety rule of that runtime applies unchanged
// to its targets. The router reads only the target names a call states. It never rewrites tool arguments.
import { createInterface } from 'node:readline';
import { parentPingReply } from './stdio-lifetime.mjs';
import { getAppTargets } from './own-host.mjs';
import { targetGroup } from './runtime-choice.mjs';
import { stopText } from './checked-stop.mjs';
import { withLauncher } from './launcher-command.mjs';
import { stopRecoveryNoMod, stopRecoveryUnknown } from '../hooks/stop-notice.mjs';
import { MAC_DRIVER_SENTENCES, GLIDE_STOP_SESSION_NOTICE, GLIDE_STOP_PERSON_NOTICE, GLIDE_INTERRUPT_NOTICE } from './mac-driver/errors.mjs';

const runtimeName = runtime => runtime === 'own' ? 'Glide engine' : 'ChatGPT engine';
// Literal browser ids: createBrowserTab("safari", ...) and { browser: "firefox" } or { id: "safari" } options.
const BROWSER_TAB = /\bcua\s*\.\s*createBrowserTab\s*\(\s*(["'`])([^"'`\\]+)\1/g;
const BROWSER_OPTION = /\bcua\s*\.\s*(?:getTab|getBrowser)\s*\([^)]*?\b(?:browser|id)\s*:\s*(["'`])([^"'`\\]+)\1/g;
const APP_TOOLS = new Set(['drag', 'hover', 'menu_bar', 'open_file', 'select_window', 'app_handoff']);
const PEER_STOP = 'notifications/sleight/peer-stop';
const BROADCAST = new Set(['js_reset', 'turn_ended']);
// Turbo's tab state, replay and notification banners belong to the client-facing server.
const primaryOnly = name => /^browser_/.test(name) || name === 'replay' || name === 'notifications';
// The mod's mid-turn frames (register.tsx) ride on turn_ended. Only a hook's end, or a bare end from another host, ends a turn.
const turnEnds = args => Object.hasOwn(args, 'hook_event_name') || Object.keys(args).length === 0;
// C3 (GCK1): the router decides no lift. Its stop is the union of its children's: it latches when a child reports a stop,
// and clears only when every running child answers the person prompt with 'sleight/stop-state': 'running'
// and no newer Stop has arrived.
// Each relay checks that prompt's attribution itself (mod-attribution.mjs), so a host without the mod keeps a stop for
// the rest of the session, as Glide's own Stop does.
const personPrompt = args => ['sleight_person_prompt', 'sleight_person_resume'].some(key => Object.hasOwn(args, key));
const reportsRunning = result => !!result && result.isError !== true && result._meta?.['sleight/stop-state'] === 'running';
const reportsStopped = result => result?._meta?.['sleight/stop-state'] === 'stopped';
// Glide's stopped and interrupted results carry these sentences (mac-driver/errors.mjs). Each runtime still refuses its
// own input after a stop; the router also stops its peer.
const GLIDE_STOPPED = [MAC_DRIVER_SENTENCES.USER_STOPPED, GLIDE_STOP_SESSION_NOTICE, GLIDE_STOP_PERSON_NOTICE, GLIDE_INTERRUPT_NOTICE, stopRecoveryNoMod];
const TURN_END_WAIT_MS = 5000;
const stopReport = result => result?.content?.find(item => String(item.text ?? '').startsWith('sleight stop:'))?.text;

export function callTargets(name, args = {}) {
  if (name === 'js') {
    const code = String(args.code ?? '');
    return [...getAppTargets(code), ...[...code.matchAll(BROWSER_TAB), ...code.matchAll(BROWSER_OPTION)].map(match => match[2])];
  }
  return APP_TOOLS.has(name) && typeof args.app === 'string' ? [args.app] : [];
}

// spawn(runtime) returns { stdin, stdout, exited: Promise } for a sleight server child pinned to that runtime.
export function createRuntimeRouter({ clientIn, clientOut, plan, spawn, trace = () => {}, turnEndWaitMs = TURN_END_WAIT_MS }) {
  const children = new Map(); // runtime -> child state
  const pending = new Map(); // client request id -> forwarded call or a tool awaiting child startup
  const childRequests = new Map(); // router id sent to the client -> { runtime, id }
  let initialize, initialized = false, sticky = plan.primary, stopped, nextId = 0, closed = false;
  let stopGeneration = 0;
  const send = message => { if (!closed) clientOut.write(JSON.stringify(message) + '\n'); };
  const refusal = text => ({ isError: true, content: [{ type: 'text', text }] });
  // One reply per client id: only the path that still holds the pending row answers.
  const answer = (id, text) => { if (pending.delete(id)) send({ jsonrpc: '2.0', id, result: refusal(text) }); };
  const stoppedText = () => `sleight: the ${runtimeName(stopped)} stopped this turn. Nothing else runs until the user's /sleight resume or two messages, or until sleight restarts in a host without its mod.`;

  function start(runtime) {
    if (children.has(runtime)) return children.get(runtime);
    const proc = spawn(runtime);
    const child = { runtime, proc, own: new Map(), tools: undefined, ready: undefined, alive: true };
    children.set(runtime, child);
    proc.stdin.on('error', () => {}); // A child that has exited fails later writes; its exit handler answers for it.
    createInterface({ input: proc.stdout }).on('line', line => fromChild(child, line));
    Promise.resolve(proc.exited).then(code => {
      child.alive = false;
      trace('runtime-router-exit', { runtime, code });
      if (children.get(runtime) === child) children.delete(runtime);
      for (const [id, row] of pending) if (row.runtime === runtime) answer(id, `sleight: the ${runtimeName(runtime)} server stopped. Retry the call.`);
      for (const { reject } of child.own.values()) reject(Error('RUNTIME_CHILD_EXITED'));
      child.own.clear();
      if (runtime === plan.primary && !closed) close(code ?? 1);
    });
    if (runtime !== plan.primary) child.ready = (async () => {
      if (initialize) await request(child, 'initialize', initialize);
      if (initialized) write(child, { jsonrpc: '2.0', method: 'notifications/initialized' });
      child.tools = new Set((await request(child, 'tools/list', {})).tools?.map(tool => tool.name) ?? []);
    })();
    child.ready?.catch(() => {});
    return child;
  }
  const write = (child, message) => {
    if (closed || !child.alive || child.proc.stdin.destroyed || child.proc.stdin.writableEnded) return false;
    child.proc.stdin.write(JSON.stringify(message) + '\n');
    return true;
  };
  function request(child, method, params) {
    const id = `sleight-router-${++nextId}`;
    return new Promise((resolve, reject) => {
      // Registered before the write: a child may answer before write returns.
      child.own.set(id, { resolve, reject });
      if (!write(child, { jsonrpc: '2.0', id, method, params })) { child.own.delete(id); reject(Error('RUNTIME_CHILD_CLOSED')); }
    });
  }

  function latchStop(runtime, notifyPeers = true) {
    stopped = runtime;
    stopGeneration++;
    trace('runtime-router-stop', { runtime });
    if (notifyPeers) for (const other of children.values()) if (other.runtime !== runtime)
      Promise.resolve(other.ready).then(() => write(other, { jsonrpc: '2.0', method: PEER_STOP })).catch(() => {});
    for (const [id, row] of pending) {
      if (!row.queuedTool) continue;
      if (row.cancelled) pending.delete(id); else answer(id, stoppedText());
    }
  }

  function fromChild(child, line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id !== undefined && message.method === undefined) {
      const own = child.own.get(message.id);
      if (own) {
        child.own.delete(message.id);
        return message.error ? own.reject(Object.assign(Error(message.error.message), { rpc: message.error })) : own.resolve(message.result);
      }
      const row = pending.get(message.id);
      if (!row || row.runtime !== child.runtime) return;
      if (message.result && row.route) message.result._meta = { ...message.result._meta, 'sleight/runtime': row.route };
      if (!stopped && !row.merge && row.stopGeneration === stopGeneration && (reportsStopped(message.result) ||
          message.result?.isError && message.result.content?.some(item => GLIDE_STOPPED.some(text => String(item.text ?? '').includes(text)))))
        latchStop(child.runtime);
      if (row.merge) return row.merge.then(others => {
        if (!pending.delete(message.id)) return;
        // The broadcast already reached every runtime. A receipt can back up a missing notice.
        if (!stopped && row.stopGeneration === stopGeneration) {
          const stop = [[child.runtime, message.result], ...others].find(([, result]) => reportsStopped(result));
          if (stop) latchStop(stop[0], false);
        }
        if (row.person && stopped && row.stopGeneration === stopGeneration &&
            reportsRunning(message.result) && others.every(([, result]) => reportsRunning(result))) {
          trace('runtime-router-running', { runtime: stopped });
          stopped = undefined;
        }
        // The client reads the primary's turn-end receipt; another runtime's failure and receipt ride beside it.
        // The mod shows the first Stop report, so a clean one may not stand ahead of a runtime that confirmed nothing.
        const clean = stopReport(message.result) && !message.result.isError;
        if (message.result) for (const [runtime, result] of others) {
          message.result._meta = { ...message.result._meta, [`sleight/runtime-${runtime}`]: result?._meta ?? {} };
          if (!result || result.isError) message.result.content = [...message.result.content ?? [],
            { type: 'text', text: `${runtimeName(runtime)} turn end: ${result ? result.content?.map(item => item.text).join(' ') : 'no reply'}` }];
          if (clean && (!result || result.isError)) message.result.content = [{ type: 'text', text: stopReport(result) ??
            stopText({ inFlight: [], engine: 'unconfirmed', leases: 'unconfirmed', resources: 'unconfirmed',
              error: `${runtimeName(runtime)}: ${result?.content?.[0]?.text ?? 'no reply'}` }, stopRecoveryUnknown) }, ...message.result.content];
        }
        send(message);
      });
      pending.delete(message.id);
      return send(message);
    }
    if (message.id !== undefined) {
      const id = `sleight-router-${child.runtime}-${++nextId}`;
      childRequests.set(id, { runtime: child.runtime, id: message.id });
      return send({ ...message, id });
    }
    // Withdraw the same client-visible form, even if both children used the same local ID.
    if (message.method === 'notifications/cancelled') {
      for (const [id, row] of childRequests) {
        if (row.runtime !== child.runtime || row.id !== message.params?.requestId) continue;
        childRequests.delete(id);
        return send({ ...message, params: { ...message.params, requestId: id } });
      }
      return;
    }
    // A child's stop, the moment it happens (relay.mjs routedStopNotice). It is the router's alone, never the client's.
    if (message.method === 'notifications/sleight/stop-state') {
      if (message.params?.state === 'stopped') latchStop(child.runtime);
      return;
    }
    // Only the client-facing server's tool list is the session's.
    if (child.runtime !== plan.primary && message.method === 'notifications/tools/list_changed') return;
    send(message);
  }

  async function forward(runtime, message, route, merge, person = false) {
    const child = start(runtime);
    const row = { runtime, route, merge, person, stopGeneration, queuedTool: !merge && message.method === 'tools/call' };
    pending.set(message.id, row);
    try { await child.ready; }
    catch {
      if (pending.get(message.id) === row)
        answer(message.id, withLauncher(`sleight: the ${runtimeName(runtime)} did not start for ${route?.group ?? 'these'} targets. Run sleight-mcp --doctor.`));
      return;
    }
    if (pending.get(message.id) !== row) return;
    if (row.cancelled) { pending.delete(message.id); return; }
    if (row.queuedTool && stopped) return answer(message.id, stoppedText());
    if (route && child.tools && !child.tools.has(message.params?.name))
      // The group's runtime has no such tool. Its own js covers the same action.
      return answer(message.id, `sleight: ${route.group} targets run on the ${runtimeName(runtime)}, which has no ${message.params.name} tool. Use js.`);
    row.queuedTool = false;
    if (!write(child, message)) answer(message.id, `sleight: the ${runtimeName(runtime)} server stopped. Retry the call.`);
  }

  // Every running runtime gets the frame; the primary's reply answers the client once the others have answered.
  function broadcast(message, person) {
    const others = [...children.values()].filter(child => child.runtime !== plan.primary);
    const replies = Promise.all(others.map(child => {
      let timer;
      return Promise.race([Promise.resolve(child.ready).then(() => request(child, 'tools/call', message.params)),
        new Promise(resolve => { timer = setTimeout(resolve, turnEndWaitMs, undefined); })])
        .catch(() => undefined).then(result => { clearTimeout(timer); return [child.runtime, result]; });
    }));
    return forward(plan.primary, message, undefined, replies, person);
  }

  function call(message) {
    const name = message.params?.name, args = message.params?.arguments ?? {};
    if (BROADCAST.has(name)) {
      // A person's Stop arrives as a hook's turn end (sleight_stop), and the broadcast takes it to every running runtime.
      // So does the mod's person prompt, whose replies are the only thing that clears the router's stop.
      if (name === 'js_reset' || name === 'turn_ended' && turnEnds(args)) sticky = plan.primary;
      return broadcast(message, name === 'turn_ended' && personPrompt(args));
    }
    if (stopped) return send({ jsonrpc: '2.0', id: message.id, result: refusal(stoppedText()) });
    const routes = new Map();
    for (const target of callTargets(name, args)) {
      const group = targetGroup(target);
      if (group) routes.set(plan.groups[group], { group, runtime: plan.groups[group], target });
    }
    if (routes.size > 1) {
      const named = [...routes.values()].map(route => `${route.target} on the ${runtimeName(route.runtime)}`).join(', ');
      return send({ jsonrpc: '2.0', id: message.id, result: refusal(`sleight: this call names apps on two runtimes (${named}). Send one call per app.`) });
    }
    const [route] = routes.values();
    if (name === 'js') {
      // A js call that names no app continues on the runtime of the last js call that did.
      if (route) sticky = route.runtime;
      return forward(route?.runtime ?? sticky, message, route ?? { group: 'unnamed', runtime: sticky });
    }
    if (route) return forward(route.runtime, message, route);
    if (primaryOnly(name) || sticky === plan.primary) return forward(plan.primary, message);
    // Session tools (document_scope, review_changes, flow_exception) follow the js session they act on, when it has them.
    const current = children.get(sticky);
    return forward(current?.tools?.has(name) ? sticky : plan.primary, message, current?.tools?.has(name) ? { group: 'unnamed', runtime: sticky } : undefined);
  }

  function fromClient(line) {
    if (parentPingReply(clientIn, line)) return;
    let message;
    try { message = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (message.id !== undefined && message.method === undefined) {
      const row = childRequests.get(message.id);
      if (!row) return;
      childRequests.delete(message.id);
      const child = children.get(row.runtime);
      return child && write(child, { ...message, id: row.id });
    }
    // Only the router can send a peer Stop on a child pipe.
    if (message.method === PEER_STOP) {
      if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    if (message.method === 'initialize') initialize = message.params;
    if (message.method === 'notifications/initialized') initialized = true;
    if (message.method === 'notifications/cancelled') {
      const row = pending.get(message.params?.requestId);
      if (!row) return;
      row.cancelled = true; // Not yet written: it never runs. Written: its runtime gets the cancel.
      const child = children.get(row.runtime);
      return child && write(child, message);
    }
    if (message.method === 'tools/call' && message.id !== undefined) return call(message);
    if (message.id !== undefined) return forward(plan.primary, message);
    // Other notifications reach every running child.
    for (const child of children.values()) write(child, message);
  }

  let resolveClosed;
  const done = new Promise(resolve => { resolveClosed = resolve; });
  function close(code = 0) {
    if (closed) return done;
    closed = true;
    const running = [...children.values()];
    for (const child of running) child.proc.stdin.end();
    Promise.all(running.map(child => child.proc.exited)).then(() => resolveClosed(code));
    return done;
  }
  start(plan.primary);
  createInterface({ input: clientIn }).on('line', fromClient).on('close', () => close(0));
  // Parent loss destroys the stream. Readline need not see an EOF then.
  clientIn.once('close', () => close(0));
  if (clientIn.destroyed || clientIn.readableEnded) close(0);
  return { close, done, children };
}

// The production child: this launcher again, with the runtime pinned for that child.
export async function runRuntimeRouter({ plan, script, args = [], env = process.env, input = process.stdin, output = process.stdout } = {}) {
  const { spawn } = await import('node:child_process');
  const router = createRuntimeRouter({ clientIn: input, clientOut: output, plan, spawn: runtime => {
    const proc = spawn(process.execPath, [...process.execArgv, script, ...args], {
      env: { ...env, SLEIGHT_RUNTIME: runtime, SLEIGHT_RUNTIME_ROUTED: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
    // A failed spawn is an exit, so its calls are answered and a failed primary ends the session.
    const exited = new Promise(resolve => { proc.once('close', code => resolve(code)); proc.once('error', () => resolve(1)); });
    return { stdin: proc.stdin, stdout: proc.stdout, exited };
  } });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => router.close(0));
  process.exitCode = await router.done;
}
