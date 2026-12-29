import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import recordings from './fixtures/gstop1-reveal-misses.json' with { type: 'json' };

const text = result => result.content.map(item => item.text ?? '').join('\n');
const options = { skip: replWorkerSkip, timeout: 10000 };

async function fixture(t, recording, { direct = false, decisions, control, approve = () => true } = {}) {
  const window = { windowId: '42', processStart: '100.25', pid: 120, bundleId: 'org.mozilla.firefox',
    app: 'Firefox', title: /^Window: "(.*)", App:/.exec(recording.before)[1], identityVerified: true,
    onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 900 } };
  let readId = 0, missed = false, failWrite = false, touchEpoch = 1;
  let liveWindow = window;
  const effects = [], recoveryReads = [], witnesses = [], trace = [], paymentRequests = [];
  const permissions = { app() {}, page() {}, sitesLimited: () => control === 'forbidden' && missed };
  const renew = () => {
    if (control === 'stale-lease' && missed) throw Error('Input lease: expired');
  };
  const driver = {
    helperGeneration: 1,
    async ping() { return { build: 'a'.repeat(64) }; },
    supports: method => control !== 'no-witness' || method !== 'personState',
    async close() {},
    async request(method, params, requestOptions) {
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window: liveWindow };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') {
        if (missed) witnesses.push(touchEpoch);
        return { window: liveWindow, inputSource: 'hid state', touchEpoch,
          personTookOver: control === 'person' && missed, targetActive: false, token: 'person' };
      }
      if (method === 'getAXState') {
        const read = { window: liveWindow, readId: ++readId, truncated: false, text: missed ? recording.after : recording.before };
        if (!missed) return read;
        recoveryReads.push({ read, observationOnly: requestOptions?.observationOnly });
        if (control === 'read-failed') throw Object.assign(Error('AX_UNAVAILABLE'), { code: 'AX_UNAVAILABLE' });
        if (control === 'person-during') touchEpoch++;
        if (control === 'stop-during') runtime.safety.stop();
        if (control === 'target-change-during') liveWindow = { ...window, title: 'Replacement' };
        if (control === 'location-change') return { ...read, text: read.text.replaceAll('/product/fjord', '/product/other') };
        if (control === 'cut') return { ...read, truncated: true, text: read.text.split('\n').slice(0, 5).join('\n') };
        if (control === 'masked') return { ...read, text: read.text.replace(/^(\t*)18 combo box .*$/m,
          (_line, indent) => `${indent}18 text field Credit card number, Value: 4111111111111111`) };
        return read;
      }
      assert.equal(method, 'click');
      if (missed || control === 'reveal-success') {
        effects.push('click');
        return { window, delivery: 'sent-verified' };
      }
      if (control === 'press' || control === 'background-press') {
        effects.push('press');
        missed = true;
        throw Object.assign(Error('ACTION_UNCONFIRMED'), { code: 'ACTION_UNCONFIRMED', step: control,
          delivery: 'sent-unverified', retry: 'read-first', unhealthy: false, personTookOver: false });
      }
      // The sample's AX reveal ran. Its exact-object hit check suppressed the click.
      effects.push('scroll');
      missed = true;
      if (control === 'target-change') liveWindow = { ...window, title: 'Replacement' };
      if (control === 'unreadable-identity') liveWindow = { ...window, identityVerified: false };
      if (control === 'stop') runtime.safety.stop();
      throw Object.assign(Error('TARGET_CHANGED step=coordinate-object'), { code: 'TARGET_CHANGED',
        targetStep: 'coordinate-object', clickPost: 'unposted', delivery: 'unknown', retry: 'read-first',
        unhealthy: false, personTookOver: false });
    },
  };
  const runtime = createOwnRuntime({ driver, decisions, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renewGrant: renew, renew, release() {}, close() {} },
    approve, policy: () => ({ allow: true }), permissions, targetParents: () => [1],
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], ownHostPid: () => false,
    replOptions: { environment: () => ({}) }, privateTrace: (event, fields) => trace.push({ event, ...fields }),
  });
  const input = new PassThrough(), output = new PassThrough();
  const write = output.write.bind(output);
  output.write = (bytes, callback) => {
    const failure = failWrite ? Error('test write failed') : undefined;
    return write(bytes, error => callback(failure ?? error));
  };
  const bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust, permissions,
    ownHostPid: () => false, changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0,
    paymentCard: { ask: async request => { paymentRequests.push(request); return undefined; }, close() {} } });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  if (control !== 'payment') runtime.safety.setPolicy({
    checkPause() {}, beforeAction: ({ args }) => ({ args }),
  });
  let id = 0, buffer = '';
  const pending = new Map();
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const frame = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const complete = pending.get(frame.id);
      if (complete) setImmediate(() => complete(frame.result));
      pending.delete(frame.id);
    }
  });
  const calls = [];
  const js = code => new Promise(resolve => {
    calls.push(code);
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  });
  const acquisition = await js('let app = await cua.getApp("Firefox");');
  if (control !== 'approval') assert.equal(acquisition.isError, false);
  calls.length = 0;
  return { js, calls, effects, recoveryReads, witnesses, trace, paymentRequests, acquisition,
    countReads: () => readId, failWrite: value => { failWrite = value; } };
}

for (const recording of recordings) for (const decisions of ['0', '1'])
test(`${recording.name} keeps the reveal ledger and supplies its next read in one reply, decisions=${decisions}`, options, async t => {
  const f = await fixture(t, recording, { decisions });
  const refusal = await f.js(recording.action);
  const output = text(refusal);
  assert.equal(refusal.isError, true);
  assert.deepEqual(f.effects, ['scroll']);
  assert.equal(f.recoveryReads.length, 1);
  assert.equal(f.recoveryReads[0].observationOnly, true);
  assert.equal(refusal.content.filter(item => item.text === recording.after).length, 1);
  const lines = output.split('\n');
  if (decisions === '1') {
    // The decision precedes the ledger. It must not claim a click or grant a
    // choice on the strength of a scroll with unknown delivery.
    const target = Number(/app\.click\((\d+)\)/.exec(recording.action)[1]);
    assert.deepEqual(JSON.parse(lines.shift()), { v: 1, op: 'click', basis: 1, status: 'unknown', code: 'TARGET_CHANGED',
      steps: [[1, target, 'unknown']], prefix: 0, unresolved: 1, untouchedFrom: null, lost: [], needRead: false, state: null, choices: [] });
  }
  assert.deepEqual(lines.slice(0, 3), recording.refusal.split('\n').slice(0, 3));
  assert.match(lines.find(line => line.includes('TARGET_CHANGED')) ?? '',
    /TARGET_CHANGED.*No target click was posted.*delivery=not-sent; retry=read-first/);
  assert.match(output, /effects may have occurred/);
  // gturns1: the attached read is named as current, so the model's next call can act on it (recording.next does).
  assert.match(output,
    /^next=use-read: effects may have occurred, and the read below shows them, so no new read is needed\.$/m);
  assert.ok(f.trace.some(row => row.stage === 'write' && row.verdict === 'acknowledged'));
  await f.js(recording.next);
  assert.deepEqual(f.calls, [recording.action, recording.next]);
  assert.equal(f.effects[1], 'click');

  const comparison = await fixture(t, recording, { control: 'no-witness', decisions });
  const baseline = await comparison.js(recording.action);
  assert.equal(baseline.isError, true);
  assert.deepEqual(comparison.effects, ['scroll']);
  assert.equal(comparison.recoveryReads.length, 0);
  assert.equal((await comparison.js(recording.read)).isError, false);
  await comparison.js(recording.next);
  assert.deepEqual(comparison.calls, [recording.action, recording.read, recording.next]);
  assert.equal(comparison.effects[1], 'click');
});

const handoff = recordings[0];
const nextClick = 'await app.click(56); void 0;';
const acknowledged = f => f.trace.some(row => row.stage === 'write' && row.verdict === 'acknowledged');

for (const tail of ['', 'await app.getAXState();', 'await app.getScreenshot();', 'await app.getScreenshot({emit:false});',
  'await other.getScreenshot();', 'if (false) await app.getScreenshot();', '// await app.getScreenshot();',
  'await app.click(57); await app.getScreenshot();'])
test('unconfirmed press keeps read-first advice for ' + (tail || 'a click alone'), options, async t => {
  const f = await fixture(t, handoff, { control: 'background-press' });
  const reply = await f.js('await app.click(56); ' + tail);
  assert.equal(reply.isError, true);
  assert.deepEqual(f.effects, ['press']);
  assert.deepEqual(f.recoveryReads.map(r => r.observationOnly), [true]);
  assert.ok(reply.content.some(item => item.text === handoff.after));
  assert.match(text(reply), /ACTION_UNCONFIRMED.*delivery=sent-unverified.*retry=read-first/);
  assert.doesNotMatch(text(reply), /no new read|read below shows them|next=retry-safe/);
  assert.match(text(reply), /delivery is uncertain/i);
  assert.match(text(reply), /(?:read|picture).*?(?:older|before|predate)/i);
  assert.match(text(reply), /another click could crash it/i);
});

test('unconfirmed press outside the background case warns against repeating the click', options, async t => {
  const f = await fixture(t, handoff, { control: 'press' });
  const reply = await f.js('await app.click(56);');
  assert.deepEqual(f.effects, ['press']);
  assert.match(text(reply), /delivery is uncertain.*do not repeat the click/i);
  assert.doesNotMatch(text(reply), /no new read|read below shows them|next=retry-safe/);
});

test('recovery coalesces the cell-end read and keeps the refused click', options, async t => {
  const f = await fixture(t, handoff);
  const refusal = await f.js(handoff.action);
  assert.equal(refusal.isError, true);
  assert.deepEqual(f.effects, ['scroll']);
  assert.equal(f.recoveryReads.length, 1);
  assert.equal(f.recoveryReads[0].observationOnly, true);
  assert.equal(refusal.content.filter(item => item.text === handoff.after).length, 1);
  assert.match(text(refusal).split('\n').find(line => line.includes('TARGET_CHANGED')) ?? '', /TARGET_CHANGED/);
  assert.equal(text(refusal).match(/^next=use-read: .*no new read is needed\.$/gm)?.length, 1);
  assert.equal(acknowledged(f), true);
});

test('successful in-call reveal keeps only the requested read', options, async t => {
  const f = await fixture(t, handoff, { control: 'reveal-success' });
  const initialReads = f.countReads();
  const result = await f.js(handoff.action);
  assert.equal(result.isError, false);
  assert.deepEqual(f.effects, ['click']);
  assert.equal(f.countReads() - initialReads, 1, 'only the explicit in-call read walks');
  assert.equal(acknowledged(f), false);
});

for (const [control, walks] of [
  ['stale-lease', 0], ['person', 0], ['person-during', 1], ['stop', 0], ['stop-during', 1],
  ['target-change', 0], ['target-change-during', 1], ['location-change', 1], ['unreadable-identity', 0],
  ['read-failed', 1], ['cut', 1], ['masked', 1], ['failed-delivery', 1],
]) test(control + ' reports the failed reveal', options, async t => {
  const f = await fixture(t, handoff, { control });
  if (control === 'failed-delivery') f.failWrite(true);
  const refusal = await f.js(handoff.action);
  assert.equal(refusal.isError, true);
  assert.deepEqual(f.effects, ['scroll']);
  assert.equal(f.recoveryReads.length, walks);
  if (control === 'stale-lease') assert.deepEqual(f.witnesses, []);
  if (control === 'masked') assert.match(text(refusal), /SENSITIVE_RESULT_WITHHELD/);
  assert.equal(acknowledged(f), false);
  if (control !== 'failed-delivery') assert.doesNotMatch(text(refusal), /next=use-read|4111111111111111/);
  else assert.ok(f.trace.some(row => row.stage === 'write' && row.verdict === 'failed'));
});

test('a caught miss followed by an explicit failing read takes one walk', options, async t => {
  const f = await fixture(t, handoff, { control: 'read-failed' });
  const refusal = await f.js('try { await app.click(56); } catch {} await app.getAXState();');
  assert.equal(refusal.isError, true);
  assert.equal(f.recoveryReads.length, 1);
  assert.equal(acknowledged(f), false);
  assert.deepEqual(f.effects, ['scroll']);
});

test('payment and approval stops send no input and request no recovery read', options, async t => {
  const tree = readFileSync(new URL('./fixtures/payment-gate/firefox-checkout-luna.txt', import.meta.url), 'utf8').trimEnd();
  const payment = await fixture(t, { before: tree, after: tree }, { control: 'payment' });
  const initialReads = payment.countReads();
  const refusal = await payment.js('await app.click(86);');
  assert.equal(refusal.isError, true);
  assert.equal(payment.paymentRequests.length, 1);
  assert.deepEqual(payment.effects, []);
  assert.equal(payment.countReads() - initialReads, 0, 'payment classification uses the acquired page');
  const approval = await fixture(t, handoff, { control: 'approval', approve: () => false });
  assert.equal(approval.acquisition.isError, true);
  assert.equal(approval.countReads(), 0);
  assert.deepEqual(approval.effects, []);
});
