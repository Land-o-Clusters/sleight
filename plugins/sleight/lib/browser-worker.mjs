import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { runOwnRuntime } from './runtime-select.mjs';
import { loadMacAppPolicy } from './mac-safety.mjs';
import { createV3Frontend } from './direct-browser/worker.mjs';
import { validatePlan } from './repl/plan-runner.mjs';
import { browserChannel, browserError, browserFailure } from './browser-channel.mjs';
import { runTurboPlan, validateTurboSteps } from './browser-turbo-plan.mjs';

const apps = new Map([['firefox', 'org.mozilla.firefox'], ['safari', 'com.apple.Safari'],
  ['chrome', 'com.google.Chrome'], ['helium', 'net.imput.helium']]);
const invalid = () => Error('Invalid browser plan.');
export function parseBrowserPlan(raw) {
  try { return parse(raw); }
  catch { throw browserError('INVALID_PLAN'); }
}
function parse(raw) {
  const plan = JSON.parse(raw);
  if (!apps.has(plan?.browser) || Object.keys(plan).some(key => !['browser','steps','options'].includes(key))) throw invalid();
  const normalized = validatePlan(plan.steps, plan.options);
  if (plan.browser === 'chrome' || plan.browser === 'helium') validateTurboSteps(normalized.steps);
  function inspect(steps) {
    for (const step of steps) {
      if (step.verb === 'open' && step.args[1] && (Object.keys(step.args[1]).some(k => k !== 'newTab') ||
          typeof step.args[1].newTab !== 'boolean')) throw invalid();
      if (step.verb === 'ifVisible') { inspect(step.then); inspect(step.else); }
    }
  }
  inspect(normalized.steps);
  return plan;
}

// Only JSON literals enter this fixed Glide REPL template. Preserve string
// boundaries across source normalization and line-based transports.
function literal(value) {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

// One dedicated parent-owned Glide session. No inherited MCP stdin, no client
// elicitation forwarding or prompt binding. A prepared driver is mandatory.
export async function startBrowserWorker(options, authority) {
  if (!options || Reflect.ownKeys(options).some(key => !['driver','runtimeHost','inputRegistrar','directHost'].includes(key)) ||
      !options.driver || !options.runtimeHost || !options.inputRegistrar || process.versions.electron)
    throw browserError('HOST_OPTIONS_REFUSED');
  const { driver, runtimeHost, inputRegistrar, directHost } = options;
  const session = browserSession(authority, directHost);
  const owner = await runOwnRuntime({ driver, runtimeHost, inputRegistrar, nativeBrowserApproval: true,
    ...session.transport(await loadMacAppPolicy()) });
  const worker = session.attach(owner);
  try { await session.initialize(); }
  catch { await worker.close(); throw browserError('WORKER_ERROR'); }
  return { run: worker.run, close: worker.close };
}

// The protocol adapter has no authority or runtime of its own. The installed
// entry above owns its private streams and creates the relay without overrides.
export function browserSession(authority, directHost, input = new PassThrough(), output = new PassThrough()) {
  let closed = false, ended = false, active, selected, owner;
  const scope = {};
  const lines = createInterface({ input: output });
  lines.on('line', line => {
    let response;
    try { response = JSON.parse(line); }
    catch {
      const pending = active;
      if (pending) stop();
      active = undefined;
      closed = true;
      pending?.reject(browserError('WORKER_ERROR'));
      return;
    }
    if (!active || response?.id !== active.id || response.method) return;
    const { resolve, reject } = active;
    active = undefined;
    if (response.error || !response.result) reject(Error('Browser request refused.'));
    else resolve(response.result);
  });
  function request(method, params) {
    if (active || closed) throw Error('Browser worker unavailable.');
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      active = { id, resolve, reject };
      input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  const call = (name, args) => request('tools/call', { name, arguments: args });
  const stop = () => {
    owner.runtime.safety.stop();
    void directHost?.endTurn();
    if (active) input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled',
      params: { requestId: active.id } }) + '\n');
  };
  const exchange = browserChannel(authority, parseBrowserPlan, async (plan, binding, current) => {
    const { browser, steps, options: settings = {} } = plan;
    const app = apps.get(browser);
    const acquire = 'var browserApp = await cua.getApp(' + literal(app) + ', {launch:false, emit:false});';
    if (!current() || closed || owner.runtime.safety.stopState.stopped()) throw browserError('USER_STOPPED');
    selected = app;
    if (browser === 'firefox' || browser === 'safari') {
      const code = acquire + ' await browserApp.run(' + literal(steps) + ',' + literal(settings) + ');';
      return call('js', { code });
    }
    if (!directHost || directHost.deferred || directHost.application !== (browser === 'chrome' ? 'Google Chrome' : 'Helium'))
      throw browserError('TURBO_UNAVAILABLE');
    const acquired = await call('js', { code: acquire });
    if (acquired.isError) return acquired;
    return runTurboPlan({ steps, settings, app, call, directHost, binding, current, scope, runtime: owner.runtime, askPayment: owner.askBrowserPayment });
  }, stop);
  async function run(...args) {
    try {
      if (closed || ended || owner.runtime.safety.stopState.stopped()) throw browserError('USER_STOPPED');
      const result = await exchange(...args);
      return owner.runtime.safety.stopState.stopped() ? browserFailure(browserError('USER_STOPPED')) : result;
    } catch (error) {
      // A cancelled admitted request has already stopped the runtime. An
      // expired decision before admission must not touch the driver at all.
      if (error?.code === 'EXPIRED' || error?.code === 'USER_STOPPED') ended = true;
      if (error?.code !== 'EXPIRED' && error?.code !== 'WORKER_ERROR' && owner.runtime.safety.stopState.stopped())
        throw browserError('USER_STOPPED');
      throw browserError(error?.code ?? 'WORKER_ERROR');
    }
  }
  function transport(policy) {
    return { input, output, allowForbidden: () => false,
      async policy(bundleId, ...args) {
        const verdict = await policy(bundleId, ...args);
        if (!verdict?.allow || bundleId === selected) return verdict;
        return { allow: false, code: 'APP_POLICY_REFUSED', message: 'Selected browser required.' };
      },
      directHost, directBrowser: directHost ? createV3Frontend(directHost) : undefined,
      relayOptions: { confirmPayments: 'always', idleTurnEndMs: 0 },
    };
  }
  async function close() {
    closed = true;
    if (active) stop();
    try {
      try { await scope.end?.(); } finally { await owner.close(); }
    } finally {
      lines.close();
      active?.reject(browserError('WORKER_ERROR'));
      input.destroy();
      output.destroy();
    }
  }
  return { transport, attach(runtimeOwner) {
    owner = runtimeOwner;
    return { run, runtime: owner.runtime, close };
  }, initialize: () => request('initialize', { clientInfo: { name: 'sleight-browser', version: '1' }, capabilities: {} }) };
}
