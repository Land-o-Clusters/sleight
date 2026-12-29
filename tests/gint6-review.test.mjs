// Offline review regressions through the production relay, mod and driver client.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { host } from './fixtures/parity-mod-host.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { paneFrame } from '../plugins/sleight/lib/pane-frame.mjs';
import { createV3Bridge, createV3Frontend, serveV3Worker } from '../plugins/sleight/lib/direct-browser/worker.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { packageSkip } from './requirements.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const { PNG } = createRequire(import.meta.url)('../plugins/sleight/vendor/playwright-core/lib/utilsBundle.js');
const nativeInput = (method, _params, window) => ['click', 'pressKey'].includes(method) ? { window, delivery: 'sent-unverified' } : undefined;
const sent = (f, method) => f.calls.filter(row => row.method === method);
const message = 'Pay $268.00 for the mug.';
const paymentTree = '\n\t2 HTML content Checkout, URL: https://shop.invalid/checkout\n\t\t3 text Mug total $268.00\n\t\t4 text field Card number\n\t\t5 button Pay now';
const menuTree = '\n2 menu bar\n\t3 TextEdit\n\t\t4 menu (collapsed)\n\t\t\t5 menu item Quit TextEdit';
async function bootstrap(f) {
  const reply = (await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META)).result;
  assert.equal(reply.isError, false, plain(reply));
  return JSON.parse(plain(reply)).sleightTurbo;
}
const begin = (f, envelope, overrides = {}) => f.call('turn_ended', { sleight_turbo: {
  ...envelope, event: 'begin', turn: 'gint6', text: message, origin: 'bridge', turbo: false, ...overrides,
} }, MOD_META);
async function acquire(f) {
  const reply = (await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' })).result;
  assert.equal(reply.isError, false, plain(reply));
}

test('SF1 a 10 MiB decoded capture reaches both pane surfaces through the real mod and driver client', { skip: packageSkip('typescript') || replWorkerSkip, timeout: 30000 }, async t => {
  const width = 2048, height = 1280, data = Buffer.alloc(width * height * 4);
  let seed = 42;
  for (let at = 0; at < data.length; at++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[at] = at % 4 === 3 ? 255 : (seed >>> 28) * 17;
  }
  const png = PNG.sync.write({ width, height, data }, { filterType: 0 });
  const base64 = png.toString('base64');
  assert.equal(data.length, 10 * 1024 * 1024);
  assert.ok(base64.length > 4_500_000, 'exceeds the old grouped regex stack limit');
  assert.ok(base64.length <= 8 * 1024 * 1024, 'retains the input encoding budget');
  t.diagnostic(`decoded=${data.length} PNG=${png.length} base64=${base64.length} bytes`);
  const direct = paneFrame({ content: [{ type: 'text', text: 'SLEIGHT_FRAME ' + 'a'.repeat(32) + ' ' +
    JSON.stringify({ imageBlock: true, terminal: true, width, height, columns: 80, rows: 25 }) },
  { type: 'image', mimeType: 'image/png', data: base64 }] });
  assert.equal(direct.isError === true, false, plain(direct));
  for (const paneSurface of ['desktop', 'terminal']) {
    const replies = [];
    const f = await parityRuntime(t, { nativeRequest(method, params, window) {
      if (method === 'getScreenshot') return { window, readId: 1, screenshot: { mimeType: 'image/png', data: base64 } };
      return nativeInput(method, params, window);
    } });
    const h = host({ paneOpen: true, paneSurface,
      processRun: async () => ({ exitCode: 0, stdout: JSON.stringify({ enabled: false, narration: 'off', presence: { idleSeconds: 0, locked: false } }) }),
      callTool: async (name, args) => {
        const result = (await f.call(name, args, name === 'turn_ended' ? MOD_META : undefined)).result;
        if (name === 'js') replies.push(result);
        return result;
      },
    });
    await h.start();
    await h.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__js', tool_use_id: 'gint6-pane', code: 'var app = await cua.getApp("TextEdit");' }, async () => {
      const reply = (await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' })).result;
      assert.equal(reply.isError, false, plain(reply)); return reply;
    });
    await h.paneTree(); await h.complete();
    assert.equal(sent(f, 'getScreenshot').length, 1);
    assert.ok(replies.some(reply => plain(reply).startsWith('SLEIGHT_FRAME ')), replies.map(plain).join('\n'));
    const frame = h.state.get('frame');
    assert.ok(frame, JSON.stringify(h.state.get('view')));
    assert.equal(frame.width, width); assert.equal(frame.height, height);
    assert.equal(sent(f, 'getScreenshot').length, 1);
    if (paneSurface === 'desktop') {
      assert.ok(frame.image.base64.length <= 16000);
      assert.equal(frame.cells, undefined);
    } else {
      assert.equal(Buffer.from(frame.cells, 'base64').length, frame.columns * frame.rows * 12);
      assert.equal(frame.image, undefined);
    }
  }
});

test('SF1 malformed base64 remains refused before pane decoding', () => {
  const marker = 'SLEIGHT_FRAME ' + 'a'.repeat(32) + ' ' + JSON.stringify({ imageBlock: true, terminal: true, width: 1, height: 1, columns: 1, rows: 1 });
  for (const data of ['AAA', 'AA=A', 'A===', 'AAAA====', 'AA-_', 'AAAA\n']) {
    const result = paneFrame({ content: [{ type: 'text', text: marker }, { type: 'image', mimeType: 'image/png', data }] });
    assert.equal(result.isError, true, data);
  }
});

async function turboHost(t) {
  const child = new EventEmitter(), endpoint = new EventEmitter();
  child.connected = endpoint.connected = true;
  child.send = value => queueMicrotask(() => endpoint.emit('message', structuredClone(value)));
  endpoint.send = value => queueMicrotask(() => child.emit('message', structuredClone(value)));
  child.unref = () => {};
  child.disconnect = () => { child.connected = endpoint.connected = false; endpoint.emit('disconnect'); child.emit('disconnect'); };
  const service = serveV3Worker({ channel: endpoint, browser: 'bfixture', async begin() {
    return { call: async () => ({ text: 'fixture', isError: false }), delivered: () => true, end: async () => ({ revoked: true, cleanup: [] }) };
  } });
  const bridge = await createV3Bridge({}, { readConfig: () => ({}), acceptPackage: () => ({ current: () => true }),
    forkWorker() { queueMicrotask(() => service.ready()); return child; } });
  t.after(() => bridge.detach());
  return { directHost: bridge, directBrowser: createV3Frontend(bridge) };
}

async function turboRuntime(t, options) { return parityRuntime(t, { ...options, ...await turboHost(t) }); }

test('open checkout authority follows authenticated composer and bridge frames only', { timeout: 10000 }, async t => {
  const [clientIn, clientOut, serverIn, serverOut] = Array.from({ length: 4 }, () => new PassThrough());
  let policy, id = 0;
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, ...await turboHost(t), nativeMac: true,
    nativeSession: { setPolicy(value) { policy = value; }, async endTurn() {} }, desktopTurns: true,
    changeReview: false, warmRepl: false, idleTurnEndMs: 0 });
  t.after(() => { relay.dispose(); for (const stream of [clientIn, clientOut, serverIn, serverOut]) stream.destroy(); });
  const call = frame => new Promise(resolve => {
    clientOut.once('data', bytes => resolve(JSON.parse(bytes).result));
    clientIn.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call',
      params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_turbo: frame } } }) + '\n');
  });
  const envelope = JSON.parse(plain(await call({ event: 'bootstrap' }))).sleightTurbo;
  const url = 'https://example.test/checkout';
  for (const origin of ['composer', undefined, 'bridge', 'desktop']) {
    const reply = await call({ ...envelope, event: 'begin', turn: origin ?? 'legacy', text: `Open ${url}`,
      ...(origin ? { origin, turbo: false } : {}) });
    assert.equal(reply.isError, false, origin ?? 'legacy');
    assert.equal(Number.isSafeInteger(policy.openCheckoutEpoch(url)), ['composer', 'bridge'].includes(origin), origin ?? 'legacy');
  }
});

for (const withHost of [false, true]) for (const action of ['quit-key', 'menu'])
  test(`SF3 turbo begin ${withHost ? 'with' : 'without'} a direct host sends ${action} authority`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const options = { extraTree: action === 'menu' ? menuTree : '', nativeRequest: nativeInput };
    const f = await (withHost ? turboRuntime(t, options) : parityRuntime(t, options));
    const reply = (await begin(f, await bootstrap(f), { text: 'Quit TextEdit', turbo: true })).result;
    assert.equal(reply.isError, false, plain(reply));
    assert.equal(JSON.parse(plain(reply)).sleightRemote.turboBound, withHost);
    await acquire(f);
    const result = (await f.call('js', { code: action === 'quit-key' ? 'await app.pressKey("cmd+q");' : 'await app.click(5);' })).result;
    assert.equal(result.isError, false, plain(result));
    assert.equal(sent(f, action === 'quit-key' ? 'pressKey' : 'click').length, 1);
  });

for (const validation of ['stale nonce', 'duplicate turn', 'unexpected arguments'])
  test(`SF4 an attributed begin refused for ${validation} retires the old payment message`, { skip: replWorkerSkip, timeout: 15000 }, async t => {
    const f = await parityRuntime(t, { extraTree: paymentTree, nativeRequest: nativeInput });
    const envelope = await bootstrap(f);
    assert.equal((await begin(f, envelope)).result.isError, false);
    // First prove that the old message actually authorizes this checkout.
    await acquire(f);
    const allowed = (await f.call('js', { code: 'await app.click(5);' })).result;
    assert.equal(allowed.isError, false, plain(allowed)); assert.equal(sent(f, 'click').length, 1);
    // Renew the message so the first click's spent marker cannot cause the refusal.
    assert.equal((await begin(f, envelope, { turn: 'current' })).result.isError, false);
    const refused = validation === 'unexpected arguments'
      ? (await f.call('turn_ended', { extra: true, sleight_turbo: { ...envelope, event: 'begin', turn: 'extra', text: message, origin: 'bridge', turbo: false } }, MOD_META)).result
      : (await begin(f, envelope, validation === 'stale nonce' ? { nonce: '0'.repeat(64), turn: 'stale' } : { turn: 'current' })).result;
    assert.equal(refused.isError, true, plain(refused));
    // gva1 (dc208a76f, 3e2ae350f): the first click was sent-unverified, so the next cell needs a delivered read
    // before input. Deliver it so the payment gate, not that latch, decides the click.
    const read = (await f.call('js', { code: 'await app.getAXState();' })).result;
    assert.equal(read.isError, false, plain(read));
    const denied = (await f.call('js', { code: 'await app.click(5);' })).result;
    assert.equal(denied.isError, true, plain(denied)); assert.match(plain(denied), /PAYMENT_REQUIRED/);
    assert.equal(sent(f, 'click').length, 1, 'the refused begin cannot reuse the first message');
  });
