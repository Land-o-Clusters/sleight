import { createRuntimeActionEvents } from './mac-driver/action-events.mjs';
import { createMacDriverClient } from './mac-driver/client.mjs';
import { prepareMacDriver, macDriverBuildInfo } from './mac-driver/build.mjs';
import { deferMacInputRegistrar, startMacInputPreparation } from './mac-driver/input-registrar.mjs';

export function createOwnRuntimeHost({ driverOptions = {}, actionEvents = createRuntimeActionEvents(),
  rendererLog = message => process.stderr.write(message + '\n') } = {}) {
  const startup = new AbortController(), children = new Set();
  let stopInput, preparationFailure;
  const preparation = { phase: 'helper', compileMs: 0 };
  let compileStart;
  const progress = event => {
    if (compileStart !== undefined) preparation.compileMs += performance.now() - compileStart;
    compileStart = event.stage === 'compile' && !event.status ? performance.now() : undefined;
    if (['cache', 'lock', 'compile', 'publish'].includes(event.stage)) preparation.phase = event.stage;
    if (Number.isFinite(event.expectedCompileMs) && event.expectedCompileMs > 0 && event.expectedCompileMs <= 600000)
      preparation.expectedCompileMs = event.expectedCompileMs;
  };
  const ownChild = child => {
    children.add(child); child.once('close', () => children.delete(child)); return child;
  };
  const driver = createMacDriverClient({ ...driverOptions,
    actionEvents,
    stopControl: { begin: (params, stop) => {
      if (!stopInput) throw Object.assign(Error('HAND_HOST_UNAVAILABLE'), { code: 'HAND_HOST_UNAVAILABLE' });
      return stopInput(params, stop);
    } },
    hostOptions: { ...driverOptions.hostOptions, signal: startup.signal },
    diagnostics: driverOptions.diagnostics ?? rendererLog,
    async prepare(options) {
      let host;
      preparationFailure = undefined;
      try {
        host = await (driverOptions.prepare ?? prepareMacDriver)({ ...options, onProgress: event => {
          progress(event); options.onProgress?.(event);
        } });
        preparation.origin = host.origin;
        if (host.status !== 'ready') preparationFailure = { code: host.detail?.stage === 'compile' ? 'HOST_COMPILE_FAILED' : host.code,
          retryAfterMs: host.detail?.retryAfterMs };
      } catch (error) { preparationFailure = error; throw error; }
      finally { progress({ stage: 'complete' }); }
      return { ...host, spawn(options) {
        startup.signal.throwIfAborted();
        return ownChild(host.spawn(options));
      } };
    },
  });
  return { driver, startup, children, actionEvents, preparationFailure: () => preparationFailure,
    preparationTiming: () => {
      const compileMs = preparation.compileMs + (compileStart === undefined ? 0 : performance.now() - compileStart);
      return { ...preparation, compileMs, ...preparation.phase === 'compile' && preparation.expectedCompileMs !== undefined
        ? { remainingMs: Math.max(0, preparation.expectedCompileMs - compileMs) } : {} };
    },
    setStopInput: callback => { stopInput = callback; } };
}

export function lazyHost(options, idle = false) {
  const runtimeHost = createOwnRuntimeHost(options), { driver } = runtimeHost;
  const inputRegistrar = deferMacInputRegistrar(driver, macDriverBuildInfo().build, runtimeHost.preparationFailure);
  if (!idle) startMacInputPreparation(inputRegistrar, driver);
  return { driver, runtimeHost, inputRegistrar };
}

export async function discardHost({ runtimeHost, driver }) {
  runtimeHost.startup.abort();
  try { await driver.close(); } finally { runtimeHost.actionEvents.close(); }
}
