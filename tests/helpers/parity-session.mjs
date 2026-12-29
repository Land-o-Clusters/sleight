import { once } from 'node:events';

export async function boundedPhase(phase, operation, ms) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(`RT19B ${phase} timed out after ${ms} ms`)), ms);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

// Keep the failure tied to its row even when several sessions are reading concurrently.
export function paritySession({ label, runtime, bridge, clientIn, clientOut, children, deliver,
  signal, replyMs = 30000, closeMs = 10000 }) {
  const pending = new Map();
  let next = 0, buffer = '', lost, closing;

  function disconnect(error) {
    lost ??= error;
    if (pending.size) console.error(`RT19B ${label}: pending replies ${[...pending.keys()].join(', ')}`);
    for (const { reject, phase } of pending.values()) reject(Error(`${phase}: ${lost.message}`, { cause: lost }));
    pending.clear();
  }
  signal?.addEventListener('abort', () => disconnect(Error('test aborted')), { once: true });
  for (const stream of new Set([clientIn, clientOut, runtime.serverIn, runtime.serverOut])) {
    stream.on('error', disconnect);
    for (const event of ['end', 'finish', 'close']) stream.once(event, () => disconnect(Error('stream ' + event)));
  }
  clientOut.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    try {
      for (let end; (end = buffer.indexOf('\n')) >= 0;) {
        const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
        const result = deliver(message);
        pending.get(message.id)?.resolve(result);
        pending.delete(message.id);
      }
    } catch (error) {
      if (!pending.size) throw error;
      disconnect(error);
    }
  });

  async function call(name, args = {}) {
    const id = ++next, phase = `${label} reply ${id} (${name})`;
    if (lost) throw Error(`${phase}: ${lost.message}`, { cause: lost });
    const result = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, phase });
      clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args } }) + '\n');
    });
    try { return await boundedPhase(phase, result, replyMs); }
    finally { pending.delete(id); }
  }

  async function shutdown() {
    console.error(`RT19B ${label}: closing after request ${next}`);
    disconnect(Error('session closing'));
    try {
      try {
        if (bridge) await boundedPhase(label + ' bridge close', bridge.close(), closeMs);
      } finally {
        await boundedPhase(label + ' runtime close', runtime.close(), closeMs);
      }
    } finally {
      clientIn.destroy();
      clientOut.destroy();
      const owned = children();
      const exits = owned.map(async child => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      });
      await boundedPhase(label + ' child exit', Promise.all(exits), 3000);
      console.error(`RT19B ${label}: exits ${owned.map(c => c.pid + '=' + (c.signalCode ?? c.exitCode)).join(' ')}`);
    }
  }
  return { call, close: () => closing ??= shutdown() };
}
