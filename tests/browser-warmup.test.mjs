import { modCall } from './fixtures/mod-attribution.mjs';
import { fixtureDocumentation } from './helpers/canonical-docs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function relayFixture(t, options = {}) {
  const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
  const sent = [], received = [];
  for (const [stream, out] of [[serverIn, sent], [clientOut, received]]) stream.on('data', bytes => out.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
  const relay = createRelay({ documentationTrust: fixtureDocumentation('# Browser safety\nKeep approval and ownership checks.'), clientIn, clientOut, serverIn, serverOut, warmRepl: true,
    changeReview: false, firstCallRules: '', ...options });
  t.after(() => relay.close());
  const send = msg => clientIn.write(JSON.stringify(modCall(msg)) + '\n');
  const respond = msg => serverOut.write(JSON.stringify(modCall(msg)) + '\n');
  send({ id: 1, method: 'initialize' }); respond({ id: 1, result: { capabilities: {} } });
  send({ method: 'notifications/initialized' });
  return { sent, received, relay, send, respond, warm: sent.find(m => String(m.id).startsWith('sleight-warm-')) };
}
const call = id => ({ id, method: 'tools/call', params: { name: 'js', arguments: {
  code: 'let b = await cua.getBrowser({extensionInstanceId:"fixture"});',
} } });
const prompt = id => ({ id, method: 'elicitation/create', params: {
  message: 'Fixture permission', _meta: { connector_id: 'browser-use' },
} });

test('the first real call waits for setup, shares its turn and gets every docs block once', async t => {
  const h = relayFixture(t);
  await tick(); h.send(call(2));
  assert.equal(h.sent.some(m => m.id === 2), false);
  const docs = { type: 'text', text: '# Browser safety\nKeep approval and ownership checks.' };
  h.respond({ id: h.warm.id, result: { content: [docs] } }); await tick();
  const actual = h.sent.find(m => m.id === 2);
  assert.equal(actual.params._meta['x-codex-turn-metadata'], h.warm.params._meta['x-codex-turn-metadata']);
  h.respond({ id: 2, result: { content: [{ type: 'text', text: 'actual' }] } });
  assert.equal(h.received.find(m => m.id === 2).result.content.filter(c => c.text === docs.text).length, 1);
  h.send(call(3)); h.respond({ id: 3, result: { content: [] } });
  assert.equal(h.received.find(m => m.id === 3).result.content.filter(c => c.text === docs.text).length, 0);
});

test('warm-up permission requests are declined even after its relay deadline, without showing a prompt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [];
  const h = relayFixture(t, { ask: async message => { asked.push(message); return 'accept'; } });
  h.respond(prompt('permission-one')); await tick();
  assert.equal(h.sent.find(m => m.id === 'permission-one').result.action, 'decline');
  t.mock.timers.tick(6000); await tick();
  h.respond(prompt('permission-late')); await tick();
  assert.equal(h.sent.find(m => m.id === 'permission-late').result.action, 'decline');
  assert.deepEqual(asked, []);
  h.respond({ id: h.warm.id, result: { isError: true, content: [] } }); await tick();
  h.respond(prompt('permission-real')); await tick();
  assert.equal(asked.length, 1, 'ordinary requests keep the existing approval path after warm-up settles');
});

test('Closing during setup refuses the held caller', async t => {
  const h = relayFixture(t);
  await tick(); h.send(call(2));
  await h.relay.close();
  assert.equal(h.received.find(m => m.id === 2).result.isError, true);
  h.respond({ id: h.warm.id, result: { content: [] } }); await tick();
  assert.equal(h.sent.some(m => m.id === 2), false);
});

test('A late setup error preserves its safety docs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = relayFixture(t); h.send(call(2));
  t.mock.timers.tick(6000); await tick();
  assert.ok(h.sent.some(m => m.id === 2));
  const docs = { type: 'text', text: '# Browser safety\nKeep approval and ownership checks.' };
  h.respond({ id: h.warm.id, result: { isError: true, content: [docs] } }); await tick();
  h.respond({ id: 2, result: { content: [] } });
  assert.ok(h.received.find(m => m.id === 2).result.content.some(c => c.text === docs.text));
});

function restartingFixture(t, collected = true) {
  const clientIn = new PassThrough(), clientOut = new PassThrough();
  const sent = [], received = [], asked = [];
  let epoch = 0, current;
  function fresh() {
    const serverIn = new PassThrough(), serverOut = new PassThrough(), generation = ++epoch;
    serverIn.on('data', bytes => {
      for (const line of bytes.toString().trim().split('\n')) {
        const msg = JSON.parse(line); sent.push({ epoch: generation, ...msg });
        if (msg.method === 'initialize' || msg.params?.name === 'turn_ended')
          queueMicrotask(() => serverOut.write(JSON.stringify({ id: msg.id, result: { capabilities: {}, content: [] } }) + '\n'));
      }
    });
    current = { serverIn, serverOut }; return current;
  }
  clientOut.on('data', bytes => received.push(...bytes.toString().trim().split('\n').map(JSON.parse)));
  const relay = createRelay({ documentationTrust: fixtureDocumentation('# Browser safety\nKeep approval and ownership checks.'), clientIn, clientOut, ...fresh(), warmRepl: true,
    changeReview: false, firstCallRules: '', stopEngine: async () => ({ collected }), restartEngine: async () => fresh(),
    inspectInput: async () => ({ ok: true }), ask: async message => { asked.push(message); return 'accept'; } });
  t.after(() => relay.close());
  const send = msg => clientIn.write(JSON.stringify(modCall(msg)) + '\n');
  const respond = msg => current.serverOut.write(JSON.stringify(modCall(msg)) + '\n');
  async function start() {
    send({ id: 1, method: 'initialize' }); await tick(); send({ method: 'notifications/initialized' }); await tick();
    assert.ok(sent.some(msg => String(msg.id).startsWith('sleight-warm-')));
  }
  async function resume() {
    send({ id: 'stop', method: 'tools/call', params: { name: 'turn_ended', arguments: { sleight_stop: true } } });
    for (let i = 0; i < 6; i++) await tick();
    assert.ok(received.some(msg => msg.id === 'stop'));
    send({ id: 'resume', method: 'tools/call', params: { name: 'turn_ended', arguments: { sleight_resume: true } } });
    send(call(2));
    for (let i = 0; i < 6; i++) await tick();
    assert.ok(sent.some(msg => msg.id === 2 && msg.epoch === epoch));
  }
  return { sent, received, asked, start, resume, respond, get epoch() { return epoch; } };
}

test('confirmed collection of an unanswered warm-up restores ordinary replacement approvals', async t => {
  const h = restartingFixture(t); await h.start(); await h.resume();
  assert.equal(h.epoch, 2);
  assert.ok(h.sent.some(msg => msg.epoch === 2 && msg.method === 'initialize'));
  h.respond(prompt('replacement-permission')); await tick();
  assert.equal(h.asked.length, 1, 'the replacement engine uses the ordinary approval callback');
  assert.equal(h.sent.find(msg => msg.id === 'replacement-permission').result.action, 'accept');
});

test('unconfirmed collection keeps declining private permissions until the late reply settles', async t => {
  const h = restartingFixture(t, false); await h.start(); await h.resume();
  assert.equal(h.epoch, 1);
  h.respond(prompt('private-late')); await tick();
  assert.equal(h.asked.length, 0);
  assert.equal(h.sent.find(msg => msg.id === 'private-late').result.action, 'decline');
  const warm = h.sent.find(msg => String(msg.id).startsWith('sleight-warm-'));
  h.respond({ id: warm.id, result: { isError: true, content: [] } }); await tick();
  h.respond(prompt('ordinary-after-late')); await tick();
  assert.equal(h.asked.length, 1);
  assert.equal(h.sent.find(msg => msg.id === 'ordinary-after-late').result.action, 'accept');
});

test('collecting one warm-up leaves another session private until its own reply settles', async t => {
  const a = restartingFixture(t), b = restartingFixture(t);
  await a.start(); await b.start(); await a.resume();
  b.respond(prompt('other-private')); await tick();
  assert.equal(b.asked.length, 0);
  assert.equal(b.sent.find(msg => msg.id === 'other-private').result.action, 'decline');
  a.respond(prompt('collected-ordinary')); await tick();
  assert.equal(a.asked.length, 1);
  assert.equal(a.sent.find(msg => msg.id === 'collected-ordinary').result.action, 'accept');
  const warm = b.sent.find(msg => String(msg.id).startsWith('sleight-warm-'));
  b.respond({ id: warm.id, result: { isError: true, content: [] } }); await tick();
  b.respond(prompt('other-ordinary')); await tick();
  assert.equal(b.asked.length, 1);
  assert.equal(b.sent.find(msg => msg.id === 'other-ordinary').result.action, 'accept');
});
