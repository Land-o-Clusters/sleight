// Bind the connection to its release before importing discovery or runtime code.
import { fileURLToPath } from 'node:url';
import { readPluginVersion } from './version.mjs';
import { isMainModule } from './main-module.mjs';

function version(expected) {
  try {
    const current = readPluginVersion({ pluginRoot: fileURLToPath(new URL('../', import.meta.url)) });
    if (expected === undefined || current === expected) return current;
  } catch {}
  throw Error('Sleight was updated or its manifest is unavailable. Restart this connection.');
}

export async function serve(options = {}) {
  const release = version();
  const { platform = process.platform, ownRuntimeOptions: own = {}, toolsMissing } = options;
  if (platform === 'win32' || options.shellRoute) return (await import('./launch.mjs')).run(options);
  const { input = process.stdin, output = process.stdout } = own;
  const { messageLines, parentPingReply, sessionSignals, watchStdioParent } = await import('./stdio-lifetime.mjs');
  if (platform === 'darwin' && !own.input) watchStdioParent(input, output);
  const { startupPlan } = await import('./setup.mjs');
  const plan = await startupPlan({ platform, toolsMissing });
  if (plan.routed || plan.primary !== 'own') {
    version(release);
    return (await import('./launch.mjs')).runSelected(plan, { ...options, idle: true });
  }
  const { OWN_RUNTIME_TOOLS, glideLocalTools, glideHandshake } = await import('./tool-definitions.mjs');
  const { presentTools, toolAudience } = await import('./tool-list.mjs');
  const { REPLAY_TOOL } = await import('./catalog-tools.mjs');
  const { sessionTurbo } = await import('./turbo-startup.mjs');
  const flowRules = process.env.SLEIGHT_FLOW_RULES && process.env.SLEIGHT_FLOW_RULES !== '0'
    ? (await import('./flow-rules.mjs')).loadFlowRules() : undefined;
  let initialize, prepared, owner, forward, closed, pending = Promise.resolve();
  const reply = msg => output.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  async function discover(line) {
    if (closed) return;
    if (owner) return forward(line);
    if (parentPingReply(input, line)) return;
    let message;
    try { message = JSON.parse(line); } catch { reply({ id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    const { id, method, params } = message ?? {};
    if (method === 'initialize') initialize = message;
    const peerStop = method === 'notifications/sleight/peer-stop';
    if (id === undefined && !peerStop) return;
    const handshake = glideHandshake(method, params, release);
    if (method === 'initialize' && toolAudience(params?.clientInfo).modHost) {
      prepared ??= await sessionTurbo(options);
      if (prepared.directBrowser?.deferred) handshake.capabilities.tools.listChanged = true;
    }
    if (handshake) { reply({ id, result: handshake }); return; }
    try {
      if (method === 'tools/list') {
        version(release);
        const audience = toolAudience(initialize?.params?.clientInfo);
        if (audience.modHost || audience.codexTurbo) prepared ??= await sessionTurbo(options);
        const result = presentTools({ tools: OWN_RUNTIME_TOOLS }, { ...audience, nativeMac: true, inputLease: true,
          localTools: { tools: glideLocalTools() }, documentMode: process.env.SLEIGHT_APPROVAL_SCOPE === 'document',
          flowRules, directBrowser: audience.modHost && prepared?.directBrowser?.deferred ? undefined : prepared?.directBrowser });
        result.tools.push(REPLAY_TOOL);
        if (!closed) reply({ id, result });
        return;
      }
      if (method !== 'tools/call' && !peerStop) {
        if (method) reply({ id, error: { code: -32601, message: 'Method not found' } });
        return;
      }
      version(release);
      const launch = await import('./launch.mjs');
      if (closed) return;
      const idle = peerStop || ['turn_started', 'turn_ended'].includes(params?.name);
      owner = await launch.runSelected(plan, { ...options, idle, preparedTurbo: prepared,
        ownRuntimeOptions: { ...own, flowRules, onClosing: stop, readLines: (_, receive) => { forward = receive; } } });
      detach();
      if (closed) return;
      // Preserve identity and elicitation capabilities without another reply.
      if (initialize) forward(JSON.stringify({ ...initialize, id: undefined }) + '\n');
      forward(line);
    } catch (error) {
      if (id !== undefined) reply({ id, error: { code: -32603, message: 'Sleight could not start. Restart this connection.' } });
      throw error;
    }
  }

  // Keep FIFO across imports and yield between frames as on a pipe. Replay
  // takes the same reader and owns EOF and signals after handoff.
  const { promise: done, resolve, reject } = Promise.withResolvers();
  done.catch(() => {});
  const stop = () => { close().catch(() => { process.exitCode = 1; }); };
  const signals = sessionSignals(own.signals ?? process, stop);
  const detach = () => {
    signals();
    input.off('end', stop).off('close', stop).off('error', stop);
    output.off('error', stop);
  };
  function close() {
    if (!closed) {
      detach();
      unread();
      closed = pending.catch(reject).then(() => owner ? owner.close() : prepared?.turnHook?.close());
      closed.then(resolve, reject);
    }
    return closed;
  }
  const unread = messageLines(input, line => {
    pending = pending.then(() => discover(line));
    pending.catch(stop);
  });
  input.once('end', stop).once('close', stop).once('error', stop);
  output.once('error', stop);
  return { close, done };
}

if (isMainModule(import.meta.url)) serve({ ensureTurbo: true }).then(owner => owner?.done).catch(error => {
  process.stderr.write('sleight: ' + error.message + '\n');
  process.exit(1);
});
