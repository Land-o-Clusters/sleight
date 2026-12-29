// The harness owns the other end of the server's stdin. Even a dead host
// can leave another writer open, so EOF alone can't prove its lifetime.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { isolateUser } from './isolated-user.mjs';

const mode = process.argv[2];
if (mode === 'server') {
  isolateUser(process.env.HOME);
  const { run } = await import('../../plugins/sleight/lib/launch.mjs');
  const { createHandClient, shareConsent } = await import('../../plugins/sleight/lib/hand/client.mjs');
  let closed;
  const hand = createHandClient({ setting: () => ({ enabled: false, style: 'glove' }), watch: () => {},
    permissions: null, usage: null, built: () => true, prepare: async () => ({ status: 'ready', spawn() {
      const helper = spawn(process.argv[3], ['--channels-selftest', '--hand', '--consent'],
        { stdio: ['pipe', 'pipe', 'inherit', 'pipe', 'pipe'] });
      closed = once(helper, 'close');
      return helper;
    } }) });
  // Exercise cold replay of the in-flight count and the authenticated hand
  // and worker pipes. The reset acknowledgement proves a live shared host.
  hand.menuBusy?.(true);
  const first = await shareConsent();
  first.detached();
  if ((await shareConsent())?.pid !== first.pid) throw Error('shared host lost');
  hand.menuBusy?.(false);
  await run({ directBrowser: null, sweepClipboard: async () => {}, ownRuntimeOptions: {
    directBrowser: undefined, logging: () => ({}), driverOptions: { prepare: async () => { throw Error('offline'); } },
    approvalStorage: { load: () => ({}), live: () => ({ list: () => [], allows: () => false }) },
    relayOptions: { runtimeHandClient: hand },
  } });
  process.send('ready');
  process.disconnect();
  const [code] = await closed;
  if (code !== 0) throw Error('helper exit ' + code);
  console.error('helper closed');
  process.on('exit', () => console.error('server exited'));
} else {
  const stream = createConnection(Number(process.argv[3]), '127.0.0.1');
  await once(stream, 'connect');
  // The killed host owns the only stdout reader. A wrapper leaves it with the client.
  const output = ['killed', 'crash'].includes(mode) ? 'pipe' : 'inherit';
  const server = spawn(process.execPath, [process.argv[1], 'server', process.argv[4]], { stdio: [stream, output, 'inherit', 'ipc'] });
  stream.destroy();
  await once(server, 'message');
  console.log('ready');
  if (mode.startsWith('wrapper')) server.unref();
  else {
    if (mode === 'killed') process.kill(process.pid, 'SIGKILL');
    if (mode === 'crash') throw Error('fixture host crash');
    await once(server, 'exit');
  }
}
