import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeLaunchWaitMs, spawn } from '../helpers/native-launch.mjs';

// Keep the fixture handshake off stdout (driver JSON) and stderr (refusal evidence).
// FDs 3 and 4 belong to the driver's optional event channels.
export const signalReady = 'FileHandle(fileDescriptor: 5).write(Data([1]))';

let launchDelay = Number(process.env.TF2_LAUNCH_DELAY_MS ?? 0);
export async function readyDriver(binary, args, { env, setup, client = false }) {
  const started = performance.now(), queued = nativeLaunchWaitMs();
  if (launchDelay) { const ms = launchDelay; launchDelay = 0; await delay(ms); }
  const child = spawn(binary, args, { env, stdio: ['pipe', 'pipe', 'pipe', 'ignore', 'ignore', 'pipe', client ? 'pipe' : 'ignore'] });
  let failure;
  const fail = error => { failure ??= error; child.kill('SIGKILL'); };
  child.once('error', fail);
  const closed = new Promise(resolve => {
    child.once('close', (status, signal) => resolve({ status, signal, failure }));
  });
  const ready = child.stdio[5];
  child.stdin.on('error', fail);
  if (client) child.stdio[6].on('error', fail);
  const timer = setTimeout(() => fail(Error('fixture readiness timeout')), 60000);
  try {
    if (setup) child.stdin.write(JSON.stringify(setup) + '\n');
    const [byte] = await Promise.race([once(ready, 'data'), closed.then(exit => {
      throw failure ?? Error('fixture closed before ready ' + JSON.stringify(exit));
    })]);
    assert.deepEqual(byte, Buffer.from([1]));
    const readyMs = Math.round(performance.now() - started);
    // The async limiter accounts for its wait on child exit or startup-window
    // expiry. Sample after close, before this test queues the next fixture.
    const timing = () => `queueMs=${Math.round(nativeLaunchWaitMs() - queued)} readyMs=${readyMs}`;
    return { child, closed, timing };
  } catch (error) {
    child.kill('SIGKILL');
    await closed;
    throw error;
  } finally { clearTimeout(timer); }
}

export async function runDriver(log, binary, args, requests, { budget, timeout, ...options }) {
  const { child, closed, timing } = await readyDriver(binary, args, options);
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
  child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
  try {
    // A scenario may reuse the same request templates on many launches.
    // An explicit deadline is a wire control and must never be refreshed.
    if (options.client) child.stdio[6].end(requests[0].nonce);
    const input = requests.map(request => ({ deadline: Date.now() + budget, ...request }));
    const remaining = input[0].deadline - Date.now();
    child.stdin.end(input.map(JSON.stringify).join('\n') + '\n');
    const { status, signal, failure } = await closed;
    if (failure) throw failure;
    const rows = stdout.trim() ? stdout.trim().split('\n').map(JSON.parse) : [];
    const detail = `${timing()} remainingMs=${remaining} status=${status} signal=${signal} codes=${rows.map(r => r.error?.code ?? 'ok')}`;
    log(detail);
    assert.equal(signal, null, detail + ' ' + stderr);
    return { status, rows, stderr, detail };
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await closed;
  }
}
