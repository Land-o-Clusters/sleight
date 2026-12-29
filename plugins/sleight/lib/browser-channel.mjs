import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preapprovedWriteDenied } from '../hooks/preapproved-write-guard.mjs';
import { shellLaunchDenied } from '../hooks/shell-guard.mjs';

const client = fileURLToPath(new URL('../bin/sleight-browser', import.meta.url));
const clientHash = 'a6cebb7b15ac923c371804cd4996810f0a1c8ba01eec916f5df983e7b47e52d3';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const reasons = Object.freeze({
  PLAN_REFUSED: 'Browser request refused.',
  PAYMENT_REFUSED: 'Payment not approved. Earlier steps may have run. Stop and tell the user.',
  INVALID_PLAN: 'Invalid browser plan.',
  TURBO_UNAVAILABLE: 'Selected turbo browser required.',
  USER_STOPPED: 'Glide input stopped. Stop and tell the user.',
  HAND_HOST_UNAVAILABLE: 'Stop control unavailable. Earlier steps may have run. Stop and tell the user.',
  EXPIRED: 'Browser authorization expired. Stop and tell the user.',
  WORKER_ERROR: 'Browser worker failed. Stop and tell the user.',
  HOST_OPTIONS_REFUSED: 'Use the installed Glide host and consent settings.',
});
export function browserError(code = 'PLAN_REFUSED') {
  if (typeof code !== 'string' || !Object.hasOwn(reasons, code)) code = 'WORKER_ERROR';
  return Object.assign(Error(reasons[code]), { code, next: 'stop-tell-user' });
}
const refused = () => browserError();
export function browserFailure(error) {
  const { code } = browserError(error?.code ?? 'WORKER_ERROR');
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, next: 'stop-tell-user', message: reasons[code] }) }] };
}
const identity = value => typeof value === 'string' && value.trim().length > 0;

// Host-only entry. The decision, session and cancellation signal never cross
// the channel. The sole request on this child must match the approved bytes.
export function browserChannel({ session, caller, authorize }, parse, dispatch, stop) {
  if (!identity(session) || !identity(caller) || typeof authorize !== 'function') throw refused();
  let busy = false;
  const spent = new WeakSet();
  return async function run(plan, command = 'sleight-browser') {
    if (busy || typeof plan !== 'string' || !plan || Buffer.byteLength(plan) > 65536 ||
        typeof command !== 'string' || command.length > 4096) throw refused();
    busy = true;
    try {
      const event = { tool: 'Bash', command, platform: 'darwin', cwd: process.cwd() };
      if (shellLaunchDenied(event) || await preapprovedWriteDenied(event, event) || command !== 'sleight-browser') throw refused();
      const parsed = parse(plan);
      const operation = Object.freeze({ session, caller, id: randomUUID(), command, stdin: plan, digest: digest(plan) });
      const decision = await authorize(operation);
      const { turn, signal, expiresAt } = decision || {};
      if (!identity(turn) || spent.has(decision) || !(signal instanceof AbortSignal) || !Number.isSafeInteger(expiresAt)) throw refused();
      if (signal.aborted) throw browserError('USER_STOPPED');
      if (expiresAt <= Date.now()) throw browserError('EXPIRED');
      spent.add(decision);
      const binding = Object.freeze({ ...operation, turn, expiresAt, signal });
      return await exchange(binding, (bound, current) => dispatch(parsed, bound, current), stop);
    } finally { busy = false; }
  };
}

async function exchange(binding, dispatch, stop) {
  const { signal, expiresAt, stdin } = binding;
  // Execute only the verified bytes. No second path lookup and no plan, grant
  // or other user data in argv. Electron's executable may open an app.
  if (process.versions.electron || process.release.name !== 'node') throw refused();
  const source = readFileSync(client);
  if (digest(source) !== clientHash) throw refused();
  const child = spawn(process.execPath, ['--eval', source.toString('utf8'), client],
    { env: {}, stdio: ['pipe', 'pipe', 'inherit', 'ipc'] });
  let used = false, active = true, work, reply, output = '', failure;
  const current = () => active && !signal.aborted && Date.now() < expiresAt;
  function cancel() {
    if (!active) return;
    active = false;
    if (used && !reply) stop();
    child.kill();
  }
  const timer = setTimeout(cancel, Math.min(2147483647, expiresAt - Date.now()));
  signal.addEventListener('abort', cancel, { once: true });
  child.on('error', cancel);
  child.stdin.on('error', cancel);
  child.stdout.setEncoding('utf8').on('data', chunk => {
    output += chunk;
    if (output.length > 2000000) cancel();
  });
  child.on('message', request => {
    if (!current() || used || request !== stdin || digest(request) !== binding.digest) return cancel();
    used = true;
    work = (async () => {
      try {
        const result = await dispatch(binding, current);
        if (!current()) return cancel();
        // No internal metadata, approval frames or automatic images on stdout.
        const content = result.content.filter(row => row.type === 'text').map(({ text }) => ({ type: 'text', text }));
        reply = JSON.stringify({ isError: !!result.isError, content });
        child.send(reply, error => { if (error) cancel(); });
      } catch (error) {
        failure = error;
        if (child.connected) child.send(JSON.stringify(browserFailure(error)), () => {});
      }
    })();
  });
  try {
    const closed = new Promise(resolve => child.once('close', resolve));
    child.stdin.end(stdin);
    const status = await closed;
    if (!reply && !failure) cancel();
    await work;
    if (signal.aborted) throw browserError('USER_STOPPED');
    if (Date.now() >= expiresAt) throw browserError('EXPIRED');
    if (failure) throw failure;
    if (!current() || status !== 0 || !reply || output !== reply + '\n') throw refused();
    return JSON.parse(reply);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
