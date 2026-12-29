import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { domainToASCII, domainToUnicode } from 'node:url';
import { openTarget, urlMatchTarget } from './repl/intent-verbs.mjs';
import { cardText } from './card-text.mjs';
import { createPaymentCard } from './payment-card.mjs';
import { prepareOwnRuntimeHost } from './runtime-select.mjs';
import { selectRuntime } from './runtime-choice.mjs';
import { prepareInstalledStartup } from './launch.mjs';
import { startBrowserWorker, parseBrowserPlan } from './browser-worker.mjs';
import { browserError, browserFailure } from './browser-channel.mjs';
import { shellLaunchDenied } from '../hooks/shell-guard.mjs';
import { preapprovedWriteDenied } from '../hooks/preapproved-write-guard.mjs';

// One person-launched process, one plan, one turn. No agent-provided method,
// session, answer, turn attribution, helper path or browser configuration.
const production = Object.freeze({ prepareInstalledStartup, prepareOwnRuntimeHost, startBrowserWorker });
export async function installed(browser, authority, signal, factories) {
  const turbo = ['chrome', 'helium'].includes(browser);
  const { directHost } = turbo ? await factories.prepareInstalledStartup(undefined, undefined, { signal }) : {};
  if (turbo && !directHost) throw browserError('TURBO_UNAVAILABLE');
  let host, worker;
  try {
    signal.throwIfAborted();
    host = await factories.prepareOwnRuntimeHost({ lazy: true });
    worker = await factories.startBrowserWorker({ ...host, directHost }, authority);
    return { run: worker.run, async close() {
      try { await worker.close(); } finally { await directHost?.detach(); }
    } };
  } catch (error) {
    try {
      if (host) {
        host.runtimeHost.startup.abort();
        try { await host.driver.close(); } finally { host.runtimeHost.actionEvents.close(); }
      }
    } finally { await directHost?.detach(); }
    throw error;
  }
}

const usage = 'usage: sleight-mcp agent -- /absolute/program [args]';
const stderr = message => process.stderr.write(message + '\n');
function usageError(args, warn) {
  const reason = !args.length ? 'no arguments supplied' : args[0] !== '--' ? 'missing -- before the program' :
    !args[1] ? 'missing program after --' : !isAbsolute(args[1]) ? 'use an absolute path to the program' : undefined;
  if (!reason) return false;
  warn('sleight: ' + reason + '.\n' + usage);
  return true;
}

export function agentCommand(args) {
  // No shell-provided setting may redirect the launcher's app card.
  delete process.env.SLEIGHT_APPROVAL_PROMPT;
  delete process.env.CLAUDE_CODE_ENTRYPOINT;
  if (usageError(args, stderr)) return 1;
  // An engine-mode bridge can recover or use the native clipboard.
  if (process.platform !== 'darwin' || process.versions.electron || selectRuntime() !== 'own') {
    process.stderr.write('sleight: agent requires Node and Glide on a Mac.\n');
    return 1;
  }
  return serveAgent(args, { card: createPaymentCard({ prepareTimeoutMs: 175000 }),
    start: (browser, authority, signal) => installed(browser, authority, signal, production) });
}

// Reject requests too large for the native approval. Never ask for the
// person's permission on the basis of a truncated command or plan.
async function approved(card, request, signal, subject, warn) {
  if (signal.aborted) return false;
  const reason = /\p{Bidi_Control}/u.test(request) ? 'contains a bidirectional control' :
    /[\u200b-\u200d\u2060\ufeff]/u.test(request) ? 'contains a zero-width character' :
    /[\u2028\u2029]/u.test(request) ? 'contains a line separator or paragraph separator' :
    cardText(request, { maxBytes: Infinity }) !== request ? 'contains a display control' :
    cardText(request) !== request ? 'is too long for the approval card' : undefined;
  if (reason) {
    warn('sleight: ' + subject + ' ' + reason + '.');
    return false;
  }
  const answer = await card.ask({ session: 'sleight-browser', site: 'this Mac', request });
  if (signal.aborted) return false;
  if (answer === 'once') return true;
  warn('sleight: ' + subject + (answer === 'cancel' ? ' declined or timed out at the Mac.' : ' approval unavailable at the Mac.'));
  return false;
}

// Use the same URL parser as open, including bare hosts. The ASCII host
// comes first, outside any user-supplied path, credentials or query.
function planHosts(steps) {
  let summary = '';
  for (const step of steps) {
    if (step.ifVisible !== undefined) {
      summary += planHosts(step.then) + planHosts(step.else ?? []);
      continue;
    }
    const wait = Array.isArray(step.waitFor) ? step.waitFor[0] : step.waitFor;
    const url = step.open ?? wait?.url;
    if (!url) continue;
    const raw = Array.isArray(url) ? url[0] : url;
    const target = step.open ? openTarget(raw) : urlMatchTarget(raw).address;
    const hostname = target && URL.parse(target)?.hostname;
    if (!hostname) continue; // Path-only waits, malformed waits and about:blank.
    // Preserve the spelling in the plan, including case and Unicode that
    // IDNA normalizes. Only pair it with the host if both resolve identically.
    const authority = target.trim().replace(/^https?:[\\/]+/i, '').split(/[\\/?#]/, 1)[0];
    const original = authority.slice(authority.lastIndexOf('@') + 1).replace(/:\d*$/, '');
    const label = original !== hostname && domainToASCII(original) === hostname ? original : domainToUnicode(hostname);
    summary += (step.open ? 'Open host ' : 'Wait for host ') + hostname +
      (label && label !== hostname ? ' (' + label + ')' : '') + '\n';
  }
  return summary;
}

// Re-encode parsed values, preserving step order and whitespace inside data.
// This same string goes to the native card, authorization and worker stdin.
function displayPlan({ browser, steps, options }) {
  const lines = steps.map(step => JSON.stringify(step)).join(',\n');
  const settings = options === undefined ? '' : ',"options":' + JSON.stringify(options);
  return '{"browser":' + JSON.stringify(browser) + ',"steps":[\n' + lines + '\n]' + settings + '}';
}

async function readPlan(stream) {
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length > 2048) throw browserError('INVALID_PLAN');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.includes('\ufffd')) throw browserError('INVALID_PLAN');
  return raw;
}

export async function serveAgent(commandLine, { card, start, spawnAgent = spawn, warn = stderr }) {
  const controller = new AbortController(), { signal } = controller;
  const abort = () => controller.abort();
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const deadline = setTimeout(abort, 600000);
  for (const name of signals) process.on(name, abort);
  let child, exited, worker, force;
  function terminate() {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.kill();
      force = setTimeout(() => child.kill('SIGKILL'), 1500);
    }
    child?.stdio[3]?.destroy();
    child?.stdio[4]?.destroy();
    void card.close();
  }
  signal.addEventListener('abort', terminate, { once: true });
  try {
    if (usageError(commandLine, warn)) return 1;
    if (typeof start !== 'function') throw browserError('HOST_OPTIONS_REFUSED');
    const [, executable, ...args] = commandLine;
    const argv = [executable, ...args];
    const command = argv.map(part => "'" + part.replaceAll("'", "'\\''") + "'").join(' ');
    const event = { tool: 'Bash', command, platform: 'darwin', cwd: process.cwd() };
    if (command.length > 2048) { warn('sleight: agent command is too long.'); return 1; }
    if (shellLaunchDenied(event) || await preapprovedWriteDenied(event, event)) {
      warn('sleight: the launch or protected-write guard refused this command.');
      return 1;
    }
    if (!await approved(card, 'Run this local program with your account? Only run a program you trust.\n' +
        JSON.stringify(argv), signal, 'Launch', warn)) return 1;
    child = spawnAgent(executable, args, { shell: false, stdio: ['inherit', 'inherit', 'inherit', 'pipe', 'pipe'] });
    exited = new Promise(resolve => {
      child.once('exit', code => { resolve(code); abort(); });
      child.once('error', () => { warn('sleight: could not run the agent program. Check its path and permissions.'); resolve(1); abort(); });
    });
    const [, , , input, output] = child.stdio;
    output.on('error', abort);
    let result;
    try {
      const plan = parseBrowserPlan(await readPlan(input));
      const canonical = displayPlan(plan);
      const request = 'Allow this one browser plan from ' + JSON.stringify(executable) + '?\n' + planHosts(plan.steps) + canonical;
      if (!await approved(card, request, signal, 'Browser plan', warn)) throw browserError();
      const expiresAt = Date.now() + 300000;
      const authority = { session: randomUUID(), caller: executable, authorize: operation =>
        operation.stdin === canonical && !signal.aborted && { turn: operation.id, signal, expiresAt } };
      worker = await start(plan.browser, authority, signal);
      signal.throwIfAborted();
      result = await worker.run(canonical);
    } catch (error) {
      result = browserFailure(error);
      if (!signal.aborted && error?.code !== 'PLAN_REFUSED') warn('sleight: ' + browserError(error?.code ?? 'WORKER_ERROR').message);
    }
    if (!signal.aborted) {
      // fd 4 is a duplex socket. On macOS a script reading to EOF can still
      // be blocked after finish. Close our end once flushed, before waiting
      // for that same script to exit.
      output.once('finish', () => output.destroy());
      output.end(JSON.stringify(result) + '\n');
    }
    // The agent may continue to process its answer. It no longer needs
    // browser authority, the turn's tabs or an active input lease.
    const finished = worker;
    worker = undefined;
    await finished?.close();
    const code = await exited;
    return code === 0 && !result.isError ? 0 : 1;
  } catch {
    warn('sleight: the agent session failed. Stop and check the result before continuing.');
    return 1;
  } finally {
    abort();
    try { await worker?.close(); }
    finally {
      await exited;
      clearTimeout(force);
      clearTimeout(deadline);
      for (const name of signals) process.off(name, abort);
      await card.close();
    }
  }
}
