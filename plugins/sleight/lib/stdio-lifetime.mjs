import { randomUUID } from 'node:crypto';

const probes = new WeakMap();

// An exec launcher keeps its PID, but a wrapper may fork and leave
// the pipes with the actual client. If already reparented at startup
// there's no host PID to watch. In that case EOF owns the lifetime.
export function watchStdioParent(input, output, host = process) {
  const parent = host.ppid;
  if (parent <= 1) return;
  const watch = setInterval(() => {
    if (host.ppid === parent) return;
    clearInterval(watch);
    if (input.destroyed || input.readableEnded) return;
    // Only a broken pipe proves loss. Silence can be a busy client, so
    // a duplicated writer AND reader can leave an idle server until EOF.
    const id = 'sleight-parent-' + randomUUID();
    probes.set(input, id);
    // If only stdin survived, a write can also tell us the peer is gone.
    const lost = () => input.destroy();
    output.once('error', lost);
    output.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }) + '\n', error => {
      if (!error) output.off('error', lost);
      else lost();
    });
  }, 250);
  watch.unref();
  input.once('close', () => {
    clearInterval(watch);
    probes.delete(input);
  });
}

// At the outer transport only. Never forward the ping reply to the
// engine or match it against a pending approval.
export function parentPingReply(input, line) {
  const probe = probes.get(input);
  if (!probe || (!line.includes(probe) && !line.includes('\\u'))) return false;
  let message;
  try { message = JSON.parse(line); } catch { return false; }
  if (message?.method !== undefined || message?.id !== probe) return false;
  probes.delete(input);
  return true;
}

export function sessionSignals(signals, stop) {
  const listeners = [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]].map(([signal, number]) => {
    const handler = () => stop(number);
    signals.on(signal, handler);
    return () => signals.off(signal, handler);
  });
  return () => listeners.forEach(remove => remove());
}

// Keep delimiters too: readline would replace CRLF with LF in an otherwise untouched message.
export function messageLines(input, receive) {
  let pending = '';
  input.setEncoding('utf8');
  const data = chunk => {
    pending += chunk;
    let end;
    while ((end = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, end + 1);
      pending = pending.slice(end + 1);
      receive(line);
    }
  };
  const end = () => { if (pending) receive(pending); };
  input.on('data', data).once('end', end);
  return () => { input.off('data', data).off('end', end).pause(); };
}
