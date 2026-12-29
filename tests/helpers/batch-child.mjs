// One fixture process serves many independent cases, so a file pays one AppKit launch instead of one per case (TN1).
// The fixture reads one case, writes its reply, then ends the case with CASE_END on stdout and on stderr. A case that
// exits, times out or overflows ends that process, and the next case starts a fresh one. Each case answers like
// spawnSync: { status, signal, stdout, stderr, error }, with status 0 for a case that reached CASE_END.
// SLEIGHT_TEST_BATCH=0 runs every case in its own process, for A/B checks. SLEIGHT_TEST_BATCH_TRACE=<file> appends
// one JSON line per case, so the two modes can be compared case by case.
// A case's `env` is the fixture's whole environment, as in spawnSync. A case with other args or env starts another
// process. runAsync gives the same answer to async tests without blocking their thread, so a test's own async AppKit
// launch can still end its lease while a case runs (TN2). One instance uses run and close, or runAsync and closeAsync.
import { once } from 'node:events';
import { appendFileSync } from 'node:fs';
import { basename } from 'node:path';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { spawn, spawnSync } from './native-launch.mjs';

export const CASE_END = '\u001eSLEIGHT-CASE-END';
const ending = new RegExp(CASE_END + '\\n$');
// The worker waits up to 900 s for the shared launch lock before a respawn, as spawnSync does.
const lockAllowanceMs = 960_000;

export function batchEnabled(env = process.env) {
  return env.SLEIGHT_TEST_BATCH !== '0';
}

function strip(text) {
  return typeof text === 'string' ? text.replace(ending, '') : text;
}

function record(file, args, input, reply, mode) {
  const trace = process.env.SLEIGHT_TEST_BATCH_TRACE;
  if (!trace) return;
  appendFileSync(trace, JSON.stringify({ mode, file: basename(file), args, input, status: reply.status,
    signal: reply.signal ?? null, error: reply.error?.code ?? null, stdout: reply.stdout, stderr: reply.stderr }) + '\n');
}

// The fresh async case: spawnSync's answer from spawn.
function spawnAsync(file, args, input, { timeout, maxBuffer, env }) {
  return new Promise(resolve => {
    const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
    let stdout = '', stderr = '', error;
    const kill = (code, message) => { error ??= Object.assign(Error(message), { code }); child.kill('SIGKILL'); };
    const timer = setTimeout(() => kill('ETIMEDOUT', 'fixture case timed out'), timeout);
    const take = stream => text => {
      if (stream === 'out') stdout += text; else stderr += text;
      if (stdout.length > maxBuffer || stderr.length > maxBuffer) kill('ENOBUFS', 'fixture output exceeded maxBuffer');
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', take('out')); child.stderr.on('data', take('err'));
    child.stdin.on('error', () => {});
    child.once('error', failure => { error ??= failure; });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ status: error ? null : status, signal, error, pid: child.pid, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

// `file` is the fixture binary, or a function that returns it (built on first use).
export function batchChild(file, { batch = batchEnabled() } = {}) {
  let worker, port, flag, launches = 0, cases = 0;
  const path = () => typeof file === 'function' ? file() : file;

  function fresh(args, input, options) {
    const r = spawnSync(path(), args, { input, encoding: 'utf8', killSignal: 'SIGKILL', ...options });
    launches++;
    return { status: r.status, signal: r.signal, error: r.error, pid: r.pid, stdout: strip(r.stdout), stderr: strip(r.stderr) };
  }

  async function freshAsync(args, input, options) {
    const r = await spawnAsync(path(), args, input, options);
    launches++;
    return { ...r, stdout: strip(r.stdout), stderr: strip(r.stderr) };
  }

  function open() {
    if (worker) return;
    const channel = new MessageChannel();
    flag = new Int32Array(new SharedArrayBuffer(4));
    port = channel.port1;
    worker = new Worker(new URL('./batch-child-worker.mjs', import.meta.url),
      { workerData: { port: channel.port2, flag }, transferList: [channel.port2] });
    worker.unref();
    port.unref();
  }

  function call(message, waitMs) {
    open();
    Atomics.store(flag, 0, 0);
    port.postMessage(message);
    const deadline = Date.now() + waitMs;
    while (Atomics.load(flag, 0) === 0) {
      if (Date.now() > deadline) throw Error('batch fixture worker did not answer: ' + JSON.stringify(message.op));
      Atomics.wait(flag, 0, 0, 1000);
    }
    return receiveMessageOnPort(port).message;
  }

  // The worker posts every answer on the port, so an async caller awaits it there.
  async function callAsync(message, waitMs) {
    open();
    let timer;
    port.ref();
    try {
      const answer = once(port, 'message');
      Atomics.store(flag, 0, 0);
      port.postMessage(message);
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('batch fixture worker did not answer: ' + JSON.stringify(message.op))), waitMs);
      });
      return (await Promise.race([answer, late]))[0];
    } finally {
      clearTimeout(timer);
      port.unref();
    }
  }

  function settle(reply, logical) {
    if (reply.launched) launches++;
    if (reply.error) reply.error = Object.assign(Error(reply.error.message), { code: reply.error.code });
    record(path(), logical.args, logical.input, reply, 'batch');
    return reply;
  }

  return {
    get launches() { return launches; },
    get cases() { return cases; },
    get batch() { return batch; },
    // spawnSync-shaped: run(args, input, { timeout, maxBuffer, env }). `logical` names the case in the trace when a
    // batch entry wraps it.
    run(args, input, { timeout = 60000, maxBuffer = 1024 * 1024, env } = {}, logical = { args, input }) {
      cases++;
      if (!batch) {
        const reply = fresh(args, input, { timeout, maxBuffer, env });
        record(path(), logical.args, logical.input, reply, 'fresh');
        return reply;
      }
      return settle(call({ op: 'case', file: path(), args, input, timeout, maxBuffer, env }, timeout + lockAllowanceMs), logical);
    },
    // run's answer as a promise, for async tests.
    async runAsync(args, input, { timeout = 60000, maxBuffer = 1024 * 1024, env } = {}, logical = { args, input }) {
      cases++;
      if (!batch) {
        const reply = await freshAsync(args, input, { timeout, maxBuffer, env });
        record(path(), logical.args, logical.input, reply, 'fresh');
        return reply;
      }
      const message = { op: 'case', file: path(), args, input, timeout, maxBuffer, env };
      return settle(await callAsync(message, timeout + lockAllowanceMs), logical);
    },
    // Ends the fixture process. A file calls this from after(); process exit closes its stdin too.
    close() {
      if (worker) {
        call({ op: 'close' }, 30000);
        worker.terminate();
        worker = undefined;
      }
    },
    async closeAsync() {
      if (worker) {
        await callAsync({ op: 'close' }, 30000);
        await worker.terminate();
        worker = undefined;
      }
    },
  };
}
