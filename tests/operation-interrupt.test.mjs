import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { PassThrough, Writable } from 'node:stream';
import { createEvaluator } from '../plugins/sleight/lib/repl/worker.mjs';
import { createMacDriverClient, operationChannel } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { DRIVER_CODES, DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const wire = { id: 2, protocol: 'sleight.driver/1', nonce: 'b'.repeat(64) };
const steps = [{ method: 'typeText', args: ['https://example.test/'] }, { method: 'pressKey', args: ['Return'] }];
const binding = { windowId: '101', processStart: '101.12' };
const plan = { ...binding, pid: 120, bundleId: 'com.apple.Safari', verb: 'open', readId: 1,
  url: steps[0].args[0], newTab: false, personToken: 'witness', steps };
const params = n => ({ ...binding, args: steps[n].args, readId: 1, personToken: 'quiet',
  openStep: { token: '45a33f23-df5f-4d16-9797-2d81c1a06a51', verb: 2, stage: n ? 'submit' : 'write' } });
const reply = (request, result) => ({ protocol: request.protocol, platform: 'darwin', nonce: request.nonce, id: request.id, ok: true, result });

test('even a caught Stop discards a queued action observation', async () => {
  const exercise = async (factory, stop) => {
    const calls = [];
    const evaluator = factory({ platform: 'darwin', request: async method => {
      calls.push(method);
      if (method === 'pressKey' && stop) throw Object.assign(Error('stopped'), { code: 'USER_STOPPED', delivery: 'not-sent' });
      const window = { ...binding, app: 'Safari', title: 'Test', pid: 120, bundleId: 'com.apple.Safari', identityVerified: true };
      if (method === 'getApp' || method === 'getAXState')
        return { window, readId: calls.length, text: 'Window: "Test", App: Safari.\\n0 standard window Test', truncated: false };
      return { window, delivery: 'sent-verified' };
    } });
    try {
      await evaluator.evaluate('let app = await cua.getApp("Safari"); await app.click(1); try { await app.pressKey("Tab"); } catch {}');
      assert.deepEqual(calls.slice(0, 3), ['getApp', 'click', 'pressKey']);
      return calls.slice(3);
    } finally { evaluator.close(); }
  };
  assert.deepEqual(await exercise(createEvaluator, false), ['getAXState']);
  assert.deepEqual(await exercise(createEvaluator, true), []);
  const file = new URL('../plugins/sleight/lib/repl/worker.mjs', import.meta.url);
  const source = readFileSync(file, 'utf8'), anchor = 'cell.interrupted = true;\n        cancelCell();';
  assert.equal(source.split(anchor).length, 2);
  const mutated = source.replace(anchor, '').replaceAll('import.meta.url', JSON.stringify(file.href))
    .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) => "from '" + new URL(path, file).href + "'");
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(mutated).toString('base64'));
  assert.deepEqual(await exercise(mutant.createEvaluator, true), ['getAXState']);
});

function instrument(factory = operationChannel) {
  let revoked = false, time = 1;
  const owner = factory({ ...plan, deadline: 300 }, { now: () => time, checkActive() {
    if (revoked) throw Error('LEASE_REFUSED');
  } });
  owner.attach(wire, frame => frame);
  const progress = (cursor, previous = null, patch = {}) => owner.progress({ ...wire, platform: 'darwin',
    token: owner.token, checkpoint: 'operation', cursor, previous, ...patch });
  const post = (n, patch) => owner.frame({ ...wire, platform: 'darwin', id: 3 + n, method: steps[n].method,
    params: { ...params(n), ...patch }, deadline: 500 }, () => {});
  progress(0);
  return { owner, progress, post, revoke() { revoked = true; }, expire() { time = 300; } };
}

test('operation input without a person token needs the action start from the trusted envelope', () => {
  const { owner } = instrument();
  const { personToken, ...input } = params(0);
  const request = { ...wire, platform: 'darwin', id: 3, method: steps[0].method, params: input, deadline: 300 };
  for (const personStart of [undefined, 0, -1, '1']) {
    assert.throws(() => owner.frame({ ...request, personStart }, () => {}));
  }
  assert.equal(owner.frame({ ...request, personStart: 1 }, () => {}).ordinal, 1);
});

test('exactly one permit per progress event, reply precedes the next permit', () => {
  const { owner, progress, post } = instrument();
  const first = post(0);
  assert.equal(first.request.deadline, 300);
  assert.equal(first.ordinal, 1);
  assert.throws(() => post(1));
  progress(1, reply(first.request, { delivery: 'sent-verified', charactersDelivered: steps[0].args[0].length }));
  assert.throws(() => post(0));
  const last = post(1);
  progress(2, reply(last.request, { delivery: 'sent-verified', keysDelivered: 1 }));
  const end = owner.finish();
  assert.equal(end.ordinal, 2);
  assert.deepEqual(owner.receipts.map(row => row.delivery), ['sent-verified', 'sent-verified']);
  owner.validate({ ...end, cleanup: 'confirmed' });
  assert.throws(() => owner.validate({ ...end, cleanup: 'unconfirmed' }));
  assert.throws(() => post(1));
});
test('duplicate, missing, reordered, changed and cross-helper frames have no new post', () => {
  for (const patch of [{ cursor: 2 }, { cursor: 0 }, { id: 99 }, { nonce: 'other' }, { token: 'old' }, { extra: true }]) {
    const { progress, post } = instrument(), first = post(0);
    assert.throws(() => progress(1, reply(first.request, { delivery: 'sent-verified' }), patch));
    assert.throws(() => post(1));
  }
  for (const patch of [{ args: ['wrong'] }, { processStart: '999' }, { windowId: '102' }, { personToken: '' }, { readId: 0 }])
    assert.throws(() => instrument().post(0, patch));
});
test('a read cannot carry a menu action between permits', () => {
  const { owner } = instrument();
  const request = { ...wire, id: 3, method: 'getAXState', deadline: 300, params: binding };
  assert.throws(() => owner.frame({ ...request, params: { ...binding, args: ['File'] } }, () => {}));
  const lease = { pid: plan.pid, bundleId: plan.bundleId, processStart: binding.processStart, token: 'owned' };
  const read = patch => ({ ...request, params: { ...binding, args: [{ renderer: true, lease: { ...lease, ...patch } }] } });
  assert.throws(() => owner.frame(read({ pid: 999 }), () => {}));
  assert.equal(owner.frame(read({}), () => {}).ordinal, 0);
});
test('between-frame takeover survives readiness, release and finalization', () => {
  const { owner, post } = instrument();
  const error = Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER', personTookOver: true });
  owner.fail(error);
  assert.throws(() => post(0), cause => cause === error);
  assert.throws(() => owner.finish(), cause => cause === error);
});
test('a proved reveal retains the click receipt and refuses the remaining input', () => {
  const controls = [167, 182].map(n => ({ method: 'click', args: [n] }));
  for (const proof of ['matched', 'changed', 'unproved']) {
    const owner = operationChannel({ ...plan, verb: 'fillBatch', steps: controls, deadline: 300 },
      { checkActive() {}, now: () => 1 });
    owner.attach(wire, () => {});
    const progress = (cursor, previous) => owner.progress({ ...wire, platform: 'darwin', token: owner.token,
      checkpoint: 'operation', cursor, previous });
    const post = i => owner.frame({ ...wire, id: 3 + i, method: 'click', deadline: 300,
      params: { ...binding, readId: 1, personToken: 'quiet', keptRead: true, args: controls[i].args } }, () => {});
    progress(0, null);
    const first = post(0);
    progress(1, reply(first.request, { delivery: 'sent-verified', operationProof: proof }));
    assert.equal(owner.receipts[0].proof, proof);
    if (proof === 'matched') assert.equal(post(1).ordinal, 2);
    else assert.throws(() => post(1), { code: 'DRIVER_PROTOCOL' });
  }
});
test('revocation, lease expiry, Stop and helper loss never admit the suffix', () => {
  for (const stop of ['expire', 'revoke']) {
    const fixture = instrument();
    fixture[stop]();
    assert.throws(() => fixture.post(0));
  }
  for (const result of [{ delivery: 'unknown' }, { delivery: 'sent-partial' }, { delivery: 'sent-verified', personTookOver: true },
    { delivery: 'sent-unverified', requiresRead: true }, { delivery: 'sent-verified', clipboardChanged: true }]) {
    const { post, progress } = instrument(), first = post(0);
    progress(1, reply(first.request, result));
    assert.throws(() => post(1));
  }
});
test('each single-anchor mutant loses its refusal', async () => {
  const file = new URL('../plugins/sleight/lib/mac-driver/client.mjs', import.meta.url);
  for (const [anchor, testRefusal, replacement] of [
    ['!waiting || outstanding || !wire || cursor >= 256', f => { f.post(0); f.post(1); }, '!wire || cursor >= 256'],
    ['checkActive();', f => { f.revoke(); f.post(0); }],
    ['now() >= deadline', f => { f.expire(); f.post(0); }],
    ['!input && params.args !== undefined', f => f.owner.frame({ ...wire, id: 3, method: 'getAXState',
      deadline: 300, params: { ...binding, args: ['File'] } }, () => {})],
    ['terminalError ??= error;', f => {
      const error = Error('PERSON_TOOK_OVER');
      f.owner.fail(error);
      try { f.owner.finish(); } catch (cause) { if (cause === error) throw cause; }
    }],
    ['!isDeepStrictEqual(step.args, params.args)', f => f.post(0, { args: ['other'] })],
    ['params.processStart !== processStart', f => f.post(0, { processStart: 'other' })],
    ['clipboardChanged ||', f => { const first = f.post(0); f.progress(1, reply(first.request,
      { delivery: 'sent-verified', clipboardChanged: true })); f.post(1); }],
  ]) {
    const source = readFileSync(file, 'utf8');
    assert.equal(source.split(anchor).length, 2, anchor);
    const mutated = source.replace(anchor, replacement ?? (anchor.endsWith(';') || anchor.endsWith('||') ? '' : 'false'))
      .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, name) => "from '" + new URL(name, file).href + "'");
    const mutant = await import('data:text/javascript;base64,' + Buffer.from(mutated).toString('base64'));
    assert.throws(() => testRefusal(instrument()), undefined, anchor);
    assert.doesNotThrow(() => testRefusal(instrument(mutant.operationChannel)), anchor);
  }
});
for (const lateStop of [false, true, 'fault', 'silent-stop']) test('inert wire carries two steps, one request and one terminal reply, late Stop=' + lateStop, async t => {
  const frames = [];
  let interrupt;
  let drains = 0;
  const client = createMacDriverClient({ platform: 'darwin', stopControl: { async begin(_, stop) {
    return Object.assign(() => {}, { async drain() {
      await assert.rejects(client.request('appModals', binding), { code: 'DRIVER_BUSY' });
      drains++;
      if (lateStop === 'silent-stop') throw Object.assign(Error(), { code: 'HAND_HOST_UNAVAILABLE' });
      if (lateStop) stop();
    } });
  } }, prepare: async () => ({
    status: 'ready', build: 'b'.repeat(64), spawn() {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => { queueMicrotask(() => child.emit('close', 0)); return true; };
      child.stdin = new Writable({ write(bytes, encoding, done) {
        const frame = JSON.parse(bytes); done(); frames.push(frame);
        const send = value => queueMicrotask(() => child.stdout.write(JSON.stringify(value) + '\n'));
        if (frame.method === 'ping') return send(reply(frame, { protocol: wire.protocol, apiVersion: 2, build: 'b'.repeat(64),
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'operation', 'appModals'] }));
        if (frame.control === 'operation-finish' && lateStop === 'fault') return interrupt();
        if (frame.control === 'operation-finish' && lateStop === 'silent-stop') return send({
          id: frame.id, nonce: frame.nonce, protocol: wire.protocol, platform: 'darwin', ok: false,
          error: { code: 'USER_STOPPED', next: 'stop-tell-user', message: 'stopped', unhealthy: false,
            delivery: 'unknown', retry: 'read-first', stopRelease: 'posted' } });
        if (frame.control === 'operation-finish') return send(reply(frame, { token: frame.token, cursor: frame.cursor,
          ordinal: frame.ordinal, cleanup: 'confirmed' }));
        if (frame.method === 'operation') interrupt = () => {
          const { id, nonce, protocol, platform } = frame;
          send({ id, nonce, protocol, platform, ok: false, error: { code: 'PERSON_TOOK_OVER',
            message: 'Person took over.', unhealthy: false, delivery: 'unknown', retry: 'read-first',
            personTookOver: true, next: DRIVER_CODES.PERSON_TOOK_OVER.next } });
        };
        const previous = frame.request ? reply(frame.request,
          { delivery: frames.filter(row => row.method === 'operation').length === 1 ? 'sent-verified' : 'unknown' }) : null;
        send({ id: frame.id, nonce: frame.nonce, protocol: wire.protocol, platform: 'darwin', checkpoint: 'operation',
          cursor: frame.request ? frame.cursor + 1 : 0, token: frame.token ?? frame.params.args[0].token, previous });
      } });
      return child;
    },
  }) });
  t.after(() => client.close());
  await client.request('ping');
  const channel = await client.beginOperation({ ...plan, deadline: Date.now() + 5000 }, () => {});
  await channel.run(async () => {
    for (const [index, step] of steps.entries()) {
      const result = await client.request(step.method, params(index), { checkActive() {}, beforeInput() {} });
      assert.equal(result.delivery, 'sent-verified');
    }
  });
  if (lateStop === 'silent-stop') {
    await assert.rejects(channel.finish(), { code: 'USER_STOPPED', stopHostUnavailable: true, retry: 'read-first', stopRelease: 'posted' });
    assert.equal(drains, 1);
    return;
  }
  if (lateStop === 'fault') await assert.rejects(channel.finish(), { code: 'USER_STOPPED' });
  else await channel.finish();
  assert.equal(drains, 1);
  if (lateStop) {
    await assert.rejects(client.beginOperation({ ...plan, deadline: Date.now() + 5000 }, () => {}), { code: 'USER_STOPPED' });
    return;
  }
  assert.deepEqual(frames.filter(f => f.method !== 'ping').map(f => f.control ?? f.method),
    ['operation', 'operation-step', 'operation-step', 'operation-finish']);
  await assert.rejects(client.beginOperation({ ...plan, steps: [steps[0]], deadline: Date.now() + 5000 }, () => {}),
    { delivery: 'not-sent', retry: 'safe' });
  const halted = await client.beginOperation({ ...plan, deadline: Date.now() + 5000 }, () => {});
  await halted.run(async () => {
    const result = await client.request('typeText', params(0), { checkActive() {}, beforeInput() {} });
    assert.equal(result.delivery, 'unknown');
    await assert.rejects(client.request('appModals', binding), { code: 'READ_FIRST_REQUIRED' });
  });
  await halted.finish();
  assert.deepEqual(frames.slice(-3).map(row => row.control ?? row.method), ['operation', 'operation-step', 'operation-finish']);
  const group = await client.beginOperation({ ...plan, deadline: Date.now() + 5000 }, () => {});
  interrupt();
  await new Promise(resolve => setImmediate(resolve));
  let sent = false;
  await assert.rejects(group.run(() => { sent = true; }), { code: 'PERSON_TOOK_OVER' });
  await assert.rejects(group.finish(), { code: 'PERSON_TOOK_OVER' });
  assert.equal(sent, false);
});
