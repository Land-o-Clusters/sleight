import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { emptyApprovalStorage } from './fixtures/preapproved-storage.mjs';

const lib = new URL('../plugins/sleight/lib/', import.meta.url);
const entry = new URL('mcp-front.mjs', lib);

test('installed Glide keeps the card, helper, sweep and browser probe asleep until the first call', { timeout: 15000 }, async t => {
  const prior = process.env.SLEIGHT_RUNTIME;
  process.env.SLEIGHT_RUNTIME = 'own';
  t.after(() => { if (prior === undefined) delete process.env.SLEIGHT_RUNTIME; else process.env.SLEIGHT_RUNTIME = prior; });
  const input = new PassThrough(), output = new PassThrough(), events = [];
  const lines = createInterface({ input: output })[Symbol.asyncIterator]();
  const send = (id, method, params) => input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  const receive = async () => JSON.parse((await lines.next()).value);
  const launch = existsSync(entry) ? await import('../plugins/sleight/lib/mcp-front.mjs') : await import('../plugins/sleight/lib/launch.mjs');
  const start = launch.serve ?? launch.run;
  const owner = await start({ sweepClipboard: () => events.push('sweep'), ensureTurbo: false,
    directBrowser: null, ownRuntimeOptions: { input, output, signals: new EventEmitter(), directBrowser: undefined,
      approvalStorage: emptyApprovalStorage, policy: () => ({ allow: true }),
      driverOptions: { platform: 'darwin', prepare: async () => {
        events.push('helper'); return { status: 'unavailable', code: 'HOST_COMPILE_FAILED' };
      } },
      paymentCardFactory: () => ({ prepare: () => events.push('card'), close() {} }),
      browserLookup: async () => { events.push('browser'); return { ok: true, ids: [] }; },
      relayOptions: { idleTurnEndMs: 0, runtimeHandClient: { enabled: false, close() {} } },
    } });
  t.after(async () => { input.end(); await owner.close(); output.destroy(); });
  send(1, 'server/discover'); send(2, 'initialize', { clientInfo: { name: 'cursor' } }); send(3, 'ping'); send(4, 'tools/list');
  assert.equal((await receive()).error.code, -32601);
  assert.equal((await receive()).result.serverInfo.name, 'sleight');
  assert.deepEqual((await receive()).result, {});
  assert.ok((await receive()).result.tools.some(tool => tool.name === 'js'));
  assert.deepEqual(events, []);
  for (const id of [5, 6]) send(id, 'tools/call', { name: 'js', arguments: { code: 'nodeRepl.write(1)' } });
  const replies = [await receive(), await receive()];
  assert.deepEqual(replies.map(reply => reply.id).sort(), [5, 6]);
  assert.ok(replies.every(reply => reply.result?.isError));
  assert.deepEqual(events.sort(), ['browser', 'card', 'helper', 'sweep']);
});
