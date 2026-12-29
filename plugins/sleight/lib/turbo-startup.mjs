import { withLauncher } from './launcher-command.mjs';

// Typed v3 unavailability is handled by installed startup, which keeps the
// engine route available. Retired factories never get a second connection.
// detail: the stage the worker's startup stopped at and its code (worker.mjs unavailableFrame), when it said.
const startupDetail = detail => detail?.stage ? ` at ${detail.stage}${detail.reason && detail.reason !== detail.code ? `: ${detail.reason}` : ''}` : '';
function installedUnavailable(code, detail) {
  process.stderr.write(withLauncher(`sleight: turbo unavailable (${code}${startupDetail({ ...detail, code })}); using the engine. Check turbo settings and run sleight-mcp --doctor before retrying turbo.\n`));
}
export async function createInstalledBrowserBridge(factories, options) {
  return (factories?.v3 ?? (await import('./direct-browser/worker.mjs')).createV3Bridge)(options);
}

// Turbo is on by default: before the bridge is built, write turbo.json when it is absent or no longer matches this
// install (a plugin update or a new node version). An opted-out or unsafe file is left alone. Any failure keeps the
// engine path and logs one line. Only the launcher's own entry asks for this (run's ensureTurbo), so a test or tool
// that imports run() or supplies a factory never writes the user's file.
export async function ensureInstalledTurbo(log = text => process.stderr.write(text), options = {}) {
  try {
    const result = (await import('./direct-browser/turbo-setup.mjs')).ensureTurboConfig(options);
    if (result.message) log(`sleight: ${result.message}\n`);
    return result;
  } catch { return undefined; }
}

// SLEIGHT_TURBO=0 keeps this server on the engine path: no turbo.json write, no bridge and no browser_* tools. It can only
// turn turbo off, so an environment that sets it never gains anything (the Firefox and Safari benchmark arms set it).
export const turboOff = (env = process.env) => env.SLEIGHT_TURBO === '0';
// The bridge's startup forks the worker and selects the browser connection; it sends the browser nothing. A failure
// that can pass on a second try (worker.mjs transientStartup: the worker died or hung, or Chrome changed an entry
// between two reads) starts once more after retryDelayMs, instead of leaving turbo off for the whole session. Each
// failed attempt goes to the trace (SLEIGHT_TRACE) with its stage and code.
export async function prepareInstalledStartup(factory, unavailable = installedUnavailable, { ensure, log = text => process.stderr.write(text), env = process.env,
  retryDelayMs = 300, trace, defer = false, deferredDependencies, throwFailure = false, signal } = {}) {
  if (turboOff(env)) return { directBrowser: undefined, directHost: undefined };
  const { createV3Frontend, createDeferredV3Bridge, transientStartup, traceStartupFailure } = await import('./direct-browser/worker.mjs');
  trace ??= traceStartupFailure;
  try { await ensure?.(log); } catch { /* Setup never blocks startup. */ }
  for (let attempt = 1; ; attempt++) {
    try {
      signal?.throwIfAborted();
      const bridge = defer ? createDeferredV3Bridge(async options => (await prepareInstalledStartup(factory, unavailable,
        { log, env, retryDelayMs, trace, throwFailure: true, ...options })).directHost, deferredDependencies)
        : await (factory ?? (options => createInstalledBrowserBridge(undefined, options)))({ signal });
      if (!bridge) return { directBrowser: undefined, directHost: undefined };
      return { directBrowser: createV3Frontend(bridge), directHost: bridge, turnHook: { close: () => bridge.detach() } };
    } catch (error) {
      if (signal?.aborted) throw error;
      const code = /^[A-Z][A-Z0-9_]{0,127}$/.test(error?.message) ? error.message : 'TURBO_STARTUP_FAILED';
      const detail = typeof error?.stage === 'string' ? { stage: error.stage, reason: error.reason } : undefined;
      const retrying = !signal?.aborted && attempt === 1 && transientStartup(error);
      if (detail) try { trace({ code, ...detail, attempt, retrying }); } catch {}
      if (retrying) {
        log(`sleight: turbo startup failed (${code}${startupDetail({ ...detail, code })}); starting it once more.\n`);
        await new Promise(resolve => setTimeout(resolve, retryDelayMs));
        continue;
      }
      if (detail) unavailable(code, detail); else unavailable(code);
      if (throwFailure) throw Object.assign(Error(code), detail);
      return { directBrowser: undefined, directHost: undefined, turboUnavailable: code };
    }
  }
}

export function turboState(readConfig, env = process.env) {
  if (turboOff(env)) return { enabled: false };
  try { return { enabled: !!readConfig() }; } catch { return { enabled: false }; }
}


export const sessionTurbo = ({ browserFactory, ensureTurbo, directBrowser }) => directBrowser === undefined
  ? prepareInstalledStartup(browserFactory, undefined, { ensure: ensureTurbo ? ensureInstalledTurbo : undefined, defer: true })
  : { directBrowser };
