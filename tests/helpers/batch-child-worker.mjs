// Worker for batch-child.mjs. It owns the fixture process and its pipes, so the test thread can block for each reply.
// Launches go through the same AppKit launch limiter as every test spawn: one lease per process start.
import cp from 'node:child_process';
import { workerData } from 'node:worker_threads';
import { installNativeLaunchLimiter } from './native-launch.mjs';
import { CASE_END } from './batch-child.mjs';

installNativeLaunchLimiter();
const { port, flag } = workerData;
const marker = CASE_END + '\n';
let child, key, pending, out = '', err = '';

function answer(reply) {
  port.postMessage(reply);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
}

// Leftover output after a case end belongs to no case. Report it with the next case's output.
function finishCase() {
  const o = out.indexOf(marker), e = err.indexOf(marker);
  if (!pending || o < 0 || e < 0) return;
  const reply = { status: 0, signal: null, stdout: out.slice(0, o), stderr: err.slice(0, e), launched: pending.launched };
  out = out.slice(o + marker.length); err = err.slice(e + marker.length);
  clearTimeout(pending.timer);
  pending = undefined;
  answer(reply);
}

function start(file, args, env) {
  const spawned = cp.spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
  const state = { exit: null, closed: false };
  spawned.stdout.setEncoding('utf8');
  spawned.stderr.setEncoding('utf8');
  spawned.stdin.on('error', () => {});
  spawned.stdout.on('data', text => { if (child === spawned) { out += text; overflow(); finishCase(); } });
  spawned.stderr.on('data', text => { if (child === spawned) { err += text; overflow(); finishCase(); } });
  spawned.on('error', error => { state.error = error; });
  spawned.on('exit', (status, signal) => { state.exit = { status, signal }; });
  spawned.on('close', (status, signal) => {
    if (child !== spawned) return;
    child = undefined; key = undefined;
    if (!pending) { out = ''; err = ''; return; }
    clearTimeout(pending.timer);
    const reason = pending.reason ?? (state.error && { code: state.error.code, message: state.error.message });
    const reply = { status: reason?.code === 'ETIMEDOUT' || reason?.code === 'ENOBUFS' ? null : status,
      signal: state.exit?.signal ?? signal, stdout: out, stderr: err, launched: pending.launched,
      ...reason ? { error: reason } : {} };
    out = ''; err = ''; pending = undefined;
    answer(reply);
  });
  return spawned;
}

function overflow() {
  if (pending && !pending.reason && (out.length > pending.maxBuffer || err.length > pending.maxBuffer)) {
    pending.reason = { code: 'ENOBUFS', message: 'batch fixture output exceeded maxBuffer' };
    child.kill('SIGKILL');
  }
}

function stop(done) {
  if (!child) return done();
  const ending = child;
  ending.once('close', () => done());
  ending.stdin.end();
  setTimeout(() => ending.kill('SIGKILL'), 10000).unref();
}

port.on('message', message => {
  if (message.op === 'close') return stop(() => answer({ closed: true }));
  const wanted = JSON.stringify([message.file, message.args, message.env ?? null]);
  const run = () => {
    let launched = false;
    if (!child) { child = start(message.file, message.args, message.env); key = wanted; launched = true; out = ''; err = ''; }
    pending = { launched, maxBuffer: message.maxBuffer };
    pending.timer = setTimeout(() => {
      pending.reason = { code: 'ETIMEDOUT', message: 'batch fixture case timed out' };
      child?.kill('SIGKILL');
    }, message.timeout);
    if (!child.pid) return;
    child.stdin.write(message.input);
    finishCase();
  };
  if (child && key !== wanted) stop(run);
  else run();
});
