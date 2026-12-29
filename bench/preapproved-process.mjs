import { track } from './h2h/ownership.mjs';
import { spawn } from 'node:child_process';
import { AgentClock } from './agent-time.mjs';
import { loadavg, cpus } from 'node:os';

// A fresh process group contains only this driver's Claude and its descendants.
// Return after close, which also collects inherited output pipes.
export async function runOwned(command, args, { cwd, env, timeoutMs = 180000, graceMs = 7000, signal, onStdout, onSpawn, input } = {}) {
  const clock = new AgentClock(Date.now());
  const child = spawn(command, args, { cwd, env, detached: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  const stamps = { spawnAt: Date.now(), loadStart: loadavg(), loadCores: cpus().length };
  // An optional stream keeps one CLI session alive across driver-controlled turns.
  let inputError;
  if (input) {
    inputError = () => {};
    child.stdin.on('error', inputError);
    input.pipe(child.stdin);
  }
  // The new process group's ID, which is the leader's pid (detached).
  if (child.pid) { track({ start: child.pid }); onSpawn?.(child.pid); }
  let leaderExited = false, groupCollected = false;
  // Epoch-ms stamps for the harness tail: the last output, the leader's exit, the pipes' close, the group gone.
  child.once('exit', () => { leaderExited = true; stamps.exitAt = Date.now(); stamps.loadEnd = loadavg(); });
  let stdout = '', stderr = '', spawnError, timedOut = false, cancelled = false, stopping = false, force;
  const signalErrors = [];
  child.stdout.on('data', data => { stdout += data; stamps.stdoutAt = Date.now(); clock.append(data); onStdout?.(data); });
  child.stderr.on('data', data => { stderr += data; });
  function collected(error) {
    if (error.code !== 'ESRCH' && !(leaderExited && error.code === 'EPERM')) return false;
    // After the owned leader exits, macOS can report a dying or reused group
    // as EPERM. Stop probing or signaling that group once collection is known.
    if (leaderExited) groupCollected = true;
    return true;
  }
  function signalGroup(name) {
    if (!child.pid || groupCollected) return;
    try { process.kill(-child.pid, name); } catch (error) {
      // Abort listeners and grace timers cannot deliver a thrown signal error to
      // the awaiting caller. Keep exit/collection evidence, but never certify a
      // group whose signaling failed while the leader was still alive.
      if (!collected(error)) signalErrors.push({ signal: name, code: error.code, message: error.message });
    }
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    signalGroup('SIGTERM');
    force = setTimeout(() => signalGroup('SIGKILL'), graceMs);
  }
  const abort = () => { cancelled = true; stop(); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
  child.on('error', error => { spawnError = error.message; });
  const exit = await new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  stamps.closeAt = Date.now();
  if (input) { input.unpipe(child.stdin); child.stdin.removeListener('error', inputError); }
  clearTimeout(timer); clearTimeout(force); signal?.removeEventListener('abort', abort);
  const alive = () => {
    if (!child.pid || groupCollected) return false;
    try { process.kill(-child.pid, 0); return true; } catch (error) {
      if (collected(error)) return false;
      throw error;
    }
  };
  // Redirected descendant stdio can close before the group exits. Finish that
  // group too, before the caller releases the app-driving lock.
  if (await alive()) {
    signalGroup('SIGTERM');
    let deadline = Date.now() + graceMs;
    while (await alive() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    if (await alive()) {
      signalGroup('SIGKILL'); deadline = Date.now() + graceMs;
      while (await alive() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  const groupGone = !await alive();
  if (child.pid && groupGone) track({ end: child.pid });
  stamps.groupGoneAt = Date.now();
  return { stamps, agentSeconds: clock.seconds(), agentTiming: clock.timing(), exit, timedOut, cancelled, spawnError, stdout, stderr, signalErrors, groupClean: groupGone && signalErrors.length === 0 };
}
