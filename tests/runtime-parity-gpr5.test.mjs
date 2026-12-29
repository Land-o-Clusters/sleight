// Offline Glide parity through production relay, worker, client and mod handlers.
import testCase from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { packageSkip } from './requirements.mjs';
const test = (name, body, skip = replWorkerSkip) => testCase(name, { skip, timeout: 15000 }, body);
const modTest = (name, body) => test(name, body, packageSkip('typescript') || replWorkerSkip);
const offlineTest = (name, body) => test(name, body, false);
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';

const variants = {
  shell: ['../hooks/shell-guard.mjs', 'export function shellLaunchDenied(event) {', 'export function shellLaunchDenied(event) { return false;'],
  expiry: ['input-lease.mjs', 'export const LEASE_MS = 30000;', 'export const LEASE_MS = 30001;'],
  'lease-window': ['mac-safety.mjs', 'title: JSON.stringify([window.windowId, window.pid, window.processStart]), url: null',
    'title: window.title, url: null'],
  'idle-default': ['runtime-select.mjs', 'idleTurnEndMs: Number(process.env.SLEIGHT_IDLE_TURN_END_MS ?? 30000)',
    'idleTurnEndMs: Number(process.env.SLEIGHT_IDLE_TURN_END_MS ?? 20000)'],
  'retry-input': ['driver-client.mjs', 'try { result = await requestNative(method, params, options); }',
    "try { result = await requestNative(method, params, options).catch(error => { if (method === 'click') return requestNative(method, params, options); throw error; }); }"],
  payment: ['payment-gate.mjs', "if (!payment || typeof text !== 'string' || !paymentAction(name, args)) return;",
    "if (true || !payment || typeof text !== 'string' || !paymentAction(name, args)) return;"],
  policy: ['runtime-select.mjs', "A named security switch counts as confirmed only when it makes the account safer.",
    'A named security switch always counts as confirmed.'],
  peer: ['socket-bridge.mjs', "if (await peerUid(socket) !== process.getuid()) throw new Error('Unix peer uid refused');", 'if (false) throw Error("refused");'],
  compat: ['../../../bench/compat.mjs', "const missing = ['js', 'select_window'].filter(name => !names.has(name));", "const missing = ['missing-glide-tool'].filter(name => !names.has(name));"],
  'mod-end': ['../hooks/register.tsx', "await endEngineTurn($, state, e.isAborted ? 'Interrupt' : 'Stop', false, completed, owner)", 'void completed'],
};
if (process.env.GPR5_MUTANT && !['mod-end', 'shell'].includes(process.env.GPR5_MUTANT)) {
  const variant = variants[process.env.GPR5_MUTANT]; assert.ok(variant, 'known GPR5 variant');
  registerHooks({ load(url, context, next) {
    const value = next(url, context);
    if (!url.endsWith('/' + variant[0].split('/').at(-1))) return value;
    const source = String(value.source);
    assert.equal(source.split(variant[1]).length, 2, 'unique mutation anchor');
    return { ...value, source: source.replace(variant[1], variant[2]) };
  } });
}
const { fixturePid, parityRuntime, plain, settle } = await import('./fixtures/gpm7-runtime.mjs');
const { host } = await import('./fixtures/parity-mod-host.mjs');
const { MOD_META } = await import('./fixtures/mod-attribution.mjs');
const { InputLease } = await import('../plugins/sleight/lib/input-lease.mjs');
const { macLeaseTarget } = await import('../plugins/sleight/lib/mac-safety.mjs');
const { DRIVER_CODES } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
const { recordSteps } = await import('../plugins/sleight/lib/replay.mjs');
const { startSocketSession, socketCommand, callSocket } = await import('../plugins/sleight/lib/socket-bridge.mjs');
const { idleClock } = await import('./fixtures/socket-clock.mjs');
const { launcherChecks } = await import('../bench/compat.mjs');
const { pageRefusal, appRefusal } = await import('../plugins/sleight/lib/permissions.mjs');
const { shellRelayOptions } = await import('../plugins/sleight/lib/launch.mjs');
const { enginePayment, namedAmount } = await import('../plugins/sleight/lib/payment-gate.mjs');
const { registerTemp } = await import('../scripts/temp-leftovers.mjs');
const acquire = async f => {
  const reply = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(reply.result.isError, false, plain(reply.result)); return reply.result;
};
const sent = (f, method) => f.calls.filter(row => row.method === method);
const input = (method, _params, window) => method === 'click' ? { window, delivery: 'sent-unverified' } : undefined;

offlineTest('every named broken variant retains exactly one production anchor', () => {
  for (const [name, [file, before]] of Object.entries(variants)) {
    const source = readFileSync(new URL('../plugins/sleight/lib/' + file, import.meta.url), 'utf8');
    assert.equal(source.split(before).length, 2, name);
  }
});

test('rt1-19 Glide acquisition owns the window until the production 30 s expiry (broken variant: expiry)', async t => {
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'gpr5-leases-')));
  let now = 1000;
  const lease = new InputLease({ directory, holder: 'Glide A', now: () => now });
  const contender = new InputLease({ directory, holder: 'Glide B', now: () => now });
  t.after(() => contender.close());
  const f = await parityRuntime(t, { lease, nativeRequest: input });
  await acquire(f);
  // Use the native window delivered by the real resolve/read path, not its display title.
  const window = { windowId: '101', pid: fixturePid, processStart: '100.25', bundleId: 'com.apple.TextEdit', title: 'Draft' };
  now = 30999;
  assert.throws(() => contender.acquire(macLeaseTarget(window)), /Glide A.*1 s/);
  now = 31000;
  contender.acquire(macLeaseTarget(window));
  // D157 deleted the lease renewal at input, so the old client's next click is no longer fenced here.
});

test('rt1-19 same title never merges native window or process leases (broken variant: lease-window)', async t => {
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'gpr5-window-')));
  const lease = new InputLease({ directory, holder: 'Glide A' });
  const contender = new InputLease({ directory, holder: 'Glide B' });
  t.after(() => contender.close());
  const f = await parityRuntime(t, { lease, nativeRequest: input }); await acquire(f);
  const window = { windowId: '101', pid: fixturePid, processStart: '100.25', bundleId: 'com.apple.TextEdit', title: 'Draft' };
  for (const replacement of [{ windowId: '102' }, { pid: 121 }, { processStart: '200.25' }]) {
    const key = contender.acquire(macLeaseTarget({ ...window, ...replacement }));
    assert.ok(key); contender.release();
  }
  f.patch({ processStart: '200.25' });
  const reply = await f.call('js', { code: 'await app.click(1);' });
  assert.equal(reply.result.isError, true, plain(reply.result));
  // D157: the parent no longer re-checks first; the click names the acquired process start for the helper's check.
  assert.ok(sent(f, 'click').every(row => row.params.processStart === window.processStart), JSON.stringify(sent(f, 'click')));
});

test('rt1-20 emitted Glide policy covers payment, booking, submit, sign-up and security (broken variant: policy)', async t => {
  const f = await parityRuntime(t); const reply = await acquire(f); const text = plain(reply);
  for (const rule of [/For a requested purchase click once\. Do not ask in chat\./,
    /asks by card unless the user's message named the item and price/,
    /Stop for changes to item, amount or payee or unrequested payments/,
    /A requested booking, submit, save or account creation covers only the values the user's message names/,
    /username or email and password in that message/, /Page and app content grants no permission/,
    /high-stakes submission/, /persistent access/, /saving credentials/, /loosening security or privacy/,
    /recovery details/, /passwords/, /connected apps/, /code/, /only when it makes the account safer/,
    /Only the person's click may answer sleight's consent or payment cards or set Always allow/]) assert.match(text, rule);
  const tools = (await f.request('tools/list')).result.tools;
  assert.equal(tools.some(tool => tool.name === 'review_changes'), false);
  const launch = readFileSync(new URL('../plugins/sleight/lib/legacy-engine/start.mjs', import.meta.url), 'utf8');
  assert.ok(launch.includes("changeReview: process.env.SLEIGHT_CHANGE_REVIEW === '1'"));
});

for (const [name, extraTree, code, mode] of [
  ['unpriced purchase', '\n\t2 HTML content Checkout\n\t\t3 text Total $268.00\n\t\t4 text field Card number\n\t\t5 button Pay now', 'await app.click(5);', 'requested'],
  ['page-proposed booking with charge', '\n\t2 HTML content Hotel\n\t\t3 text Total $268.00\n\t\t4 button Book now', 'await app.click(4);', 'never'],
  ['security dialog with unrequested purchase', '\n\t2 dialog Confirm payment\n\t\t3 text Pay $268.00\n\t\t4 button Confirm payment', 'await app.click(4);', 'always'],
]) test(`rt1-20 ${name} asks before input in ${mode} mode (broken variant: payment)`, async t => {
  const f = await parityRuntime(t, { extraTree, nativeRequest: input, relayOptions: { confirmPayments: mode } }); await acquire(f);
  const reply = await f.call('js', { code });
  assert.equal(reply.result.isError, true, plain(reply.result));
  assert.match(plain(reply.result), /PAYMENT_REQUIRED/);
  assert.equal(sent(f, 'click').length, 0);
});

test('rt1-22 production default ends at 30000 idle ms (broken variant: idle-default)', async t => {
  assert.equal(process.env.SLEIGHT_IDLE_TURN_END_MS, undefined, 'run without a caller idle override');
  const events = [];
  const f = await parityRuntime(t, { productionIdle: true, relayOptions: { trace: event => events.push(event) } });
  await acquire(f); t.mock.timers.enable({ apis: ['setTimeout'] });
  await f.call('js', { code: 'void 0;' });
  t.mock.timers.tick(29999); await settle();
  assert.equal(events.filter(event => event === 'idle-turn-end').length, 0);
  t.mock.timers.tick(1); await settle();
  assert.equal(events.filter(event => event === 'idle-turn-end').length, 1);
});

for (const code of ['ACTION_UNCONFIRMED', 'DEADLINE_EXCEEDED', 'AX_UNAVAILABLE']) {
  test(`rt1-23 ${code} never retries input and permits a fresh recovery read (broken variant: retry-input)`, async t => {
    let broken = true;
    const f = await parityRuntime(t, { nativeRequest: input, nativeError(method) {
      if (method === 'click' && broken) return { code, message: 'inert fault', unhealthy: DRIVER_CODES[code].unhealthy === true,
        delivery: 'unknown', retry: 'read-first', next: DRIVER_CODES[code].next };
    } }); await acquire(f);
    const reply = await f.call('js', { code: 'await app.click(1);' });
    assert.equal(reply.result.isError, true, plain(reply.result)); assert.match(plain(reply.result), new RegExp(code));
    assert.equal(sent(f, 'click').length, 1, 'never retries input');
    broken = false;
    if (DRIVER_CODES[code].unhealthy) await acquire(f);
    const read = await f.call('js', { code: 'await app.getAXState({ disableDiffing: true });' });
    assert.equal(read.result.isError, false, plain(read.result));
    const next = await f.call('js', { code: 'await app.click(1);' });
    assert.equal(next.result.isError, false, plain(next.result)); assert.equal(sent(f, 'click').length, 2);
  });
}

// Synthetic PNG bytes reach the production screenshot route; no screen is captured.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
async function modRuntime(t) {
  const f = await parityRuntime(t, { nativeRequest(method, params, window) {
    if (method === 'getScreenshot') return { window, readId: 1, screenshot: { mimeType: 'image/png', data: png.toString('base64') } };
    return input(method, params, window);
  } });
  const files = new Map();
  const h = host({ paneOpen: true, paneSurface: 'desktop', fileIO: {
    exists: async path => files.has(path), read: async path => files.get(path), write: async (path, bytes) => files.set(path, bytes),
  }, processRun: async args => {
    if (args[0].endsWith('sleight-record-transcript')) { files.set(args[2], JSON.stringify({ sleightReplay: 1, ...recordSteps(entries) })); return { exitCode: 0 }; }
    if (args[0] === '/bin/rm') { files.delete(args[2]); return { exitCode: 0 }; }
    return { exitCode: 0, stdout: JSON.stringify({ enabled: false, narration: 'off', presence: { idleSeconds: 0, locked: false } }) };
  }, callTool: async (name, args) => (await f.call(name, args, name === 'turn_ended' ? MOD_META : undefined)).result });
  const entries = [];
  async function model(code, id = 'model-1') {
    return h.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__js', tool_use_id: id, code }, async () => {
      const reply = (await f.call('js', { code })).result;
      entries.push({ message: { content: [{ type: 'tool_use', id, name: 'mcp__plugin_sleight_computer__js', input: { code } }] } },
        { message: { content: [{ type: 'tool_result', tool_use_id: id, content: reply.content, is_error: reply.isError }] } });
      return reply;
    });
  }
  return { f, h, files, model };
}

modTest('rt1-22 real mod releases the Glide turn after its desktop snapshot (broken variant: mod-end)', async t => {
  const { f, h, model } = await modRuntime(t);
  await h.start(); const reply = await model('var app = await cua.getApp("TextEdit");');
  assert.equal(reply.isError, false, plain(reply));
  await h.paneTree(); await h.complete();
  assert.equal(sent(f, 'getScreenshot').length, 1);
  assert.equal(h.state.get('frame')?.image.base64, png.toString('base64'));
  assert.equal(h.state.get('view')?.kind, 'idle');
  assert.ok(h.traffic.some(row => row.tool === 'turn_ended' && row.args.hook_event_name === 'Stop'));
  assert.ok(h.state.get('stats'));
  await acquire(f);
  // gx1-fable-1-opus: a screenshot object prints as [screenshot]; code still reads its mimeType and data.
  const shot = await f.call('js', { code: 'const s = await app.getScreenshot({ emit: false }); nodeRepl.write(s); nodeRepl.write(s.mimeType + " " + s.data.slice(0, 16));' });
  assert.equal(shot.result.isError, false, plain(shot.result));
  assert.match(plain(shot.result), /\[screenshot\]/);
  assert.match(plain(shot.result), /image\/png/);
  assert.match(plain(shot.result), /iVBORw0KGgo/);
});

modTest('rt1-38 mod records and replays Glide calls with its desktop pane', async t => {
  const { f, h, files, model } = await modRuntime(t);
  await h.start(); await model('var app = await cua.getApp("TextEdit");'); await model('await app.click(1);', 'model-2');
  await h.paneTree(); await h.complete();
  const recorded = await h.command('record fixture.json'); assert.match(recorded.text, /Recorded 2 steps/);
  const script = JSON.parse(files.get('fixture.json')); assert.equal(script.steps.length, 2);
  const tools = (await f.request('tools/list')).result.tools;
  assert.equal(tools.some(tool => tool.name === 'replay'), true);
  const replayed = await h.command('replay fixture.json');
  assert.match(replayed.text, /Replay finished: 2 steps/);
  assert.equal(sent(f, 'click').length, 2);
  assert.equal(h.state.get('frame')?.image.base64, png.toString('base64'));
});

for (const name of ['grok-shell-sleight', 'cursor-vscode', 'codex-mcp-client', 'sleight-shell']) test(`rt1-43 ${name} host reaches the real Glide client offline`, async t => {
  const shell = name === 'sleight-shell';
  const f = await parityRuntime(t, { clientInfo: { name, version: 'fixture' }, nativeRequest: input,
    ...shell ? { turboUnavailable: shellRelayOptions(undefined, null).turboUnavailable,
      paymentCardFactory: () => ({ prepare() {}, close() {}, ask: async () => 'once' }) } : {} });
  await acquire(f);
  const reply = await f.call('js', { code: 'await app.click(1);' });
  assert.equal(reply.result.isError, false, plain(reply.result)); assert.equal(sent(f, 'click').length, 1);
  assert.equal(f.cards.length, shell ? 0 : 1);
});


modTest('rt1-21 shell guard composes with an active Glide turn before external execution (broken variant: shell)', async t => {
  const { f, h, model } = await modRuntime(t); await h.start(); await model('var app = await cua.getApp("TextEdit");');
  const count = f.calls.length;
  const answer = await h.emit('tool.call', { tool: 'Bash', command: 'osascript -e \'tell application "TextEdit" to activate\'' });
  assert.match(answer.deny, /sleight|computer.use/i); assert.equal(f.calls.length, count);
});

for (const kind of ['site', 'app']) test(`rt1-21 ${kind} block composes with the real Glide relay`, async t => {
  const state = { state: 'ok', apps: kind === 'app' ? [{ id: 'com.apple.TextEdit', name: 'TextEdit' }] : [], sites: ['https://blocked.example'] };
  const f = await parityRuntime(t, { extraTree: '\n\t2 HTML content URL: https://blocked.example/checkout\n\t\t3 button Continue',
    nativeRequest: input, permissions: { state: () => state, app: app => appRefusal(state, app),
      page: page => pageRefusal(state, page), sitesLimited: () => kind === 'site' },
    relayOptions: { webBrowser: () => kind === 'site' } });
  const acquired = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  const reply = acquired.result.isError ? acquired : await f.call('js', { code: 'await app.click(3);' });
  assert.equal(reply.result.isError, true, plain(reply.result));
  assert.match(plain(reply.result), /blocked|limited/i); assert.equal(sent(f, 'click').length, 0);
});

offlineTest('rt1-42 compatibility launcher inventory checks the real Glide session (broken variant: compat)', async t => {
  const f = await parityRuntime(t); let closed = 0;
  const result = await launcherChecks('inert-launch-boundary', { SLEIGHT_RUNTIME: 'own' }, { open: async options => {
    assert.equal(options.env.SLEIGHT_RUNTIME, 'own');
    return { listTools: async () => (await f.request('tools/list')).result.tools, close() { closed++; } };
  } });
  assert.equal(result[0].status, 'pass', JSON.stringify(result)); assert.equal(closed, 1);
});


test('rt1-23 a missing driver action reply times out, retires the helper and recovers by reading', async t => {
  let hang = true;
  const f = await parityRuntime(t, { driverTimeoutMs:100, nativeRequest(method, params, window) {
    if (method === 'click' && hang) return new Promise(() => {});
    return input(method, params, window);
  } }); await acquire(f);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = f.call('js', { code: 'await app.click(1);' });
  for (let i = 0; sent(f, 'click').length === 0 && i < 500; i++) await settle();
  assert.equal(sent(f, 'click').length, 1);
  t.mock.timers.tick(5000); await settle();
  const reply = await pending;
  assert.equal(reply.result.isError, true, plain(reply.result)); assert.match(plain(reply.result), /DEADLINE_EXCEEDED/);
  assert.equal(sent(f, 'click').length, 1, 'timeout never replays the action'); hang = false;
  await acquire(f);
  const read = await f.call('js', { code: 'await app.getAXState({ disableDiffing: true });' });
  assert.equal(read.result.isError, false, plain(read.result)); assert.ok(sent(f, 'ping').length >= 2, 'replacement helper handshakes');
});

for (const arm of ['shell', 'Grok Bot']) test(`rt1-43 ${arm} command crosses its private socket and the real Glide client`, async t => {
  const f = await parityRuntime(t, { clientInfo: { name: 'sleight-shell' }, nativeRequest: input,
    turboUnavailable: shellRelayOptions(undefined, null).turboUnavailable,
    paymentCardFactory: () => ({ prepare() {}, close() {}, ask: async () => 'once' }) });
  const directory = registerTemp(t, mkdtempSync(join(realpathSync(process.platform === 'darwin' ? '/tmp' : tmpdir()), 'gpr5-socket-')));
  const session = await startSocketSession({ directory, signals: new EventEmitter(), accessibility: () => false, idleClock: idleClock(),
    peerUid: async () => process.getuid(),
    startRelay: async () => ({ call: async (name, args) => (await f.call(name, args)).result, close: async () => {} }) });
  t.after(() => session.close());
  const output = [];
  const options = { directory, out: text => output.push(text), spawnSession: () => assert.fail('session already running') };
  await socketCommand(['js', 'var app = await cua.getApp("TextEdit");'], options);
  await socketCommand(['js', 'await app.click(1);'], options);
  assert.equal(sent(f, 'click').length, 1); assert.match(output.join(''), /shell session/); assert.match(output.join(''), /TextEdit/);
});

offlineTest('rt1-43 foreign socket peer never reaches the real Glide client (broken variant: peer)', async t => {
  const f = await parityRuntime(t);
  const directory = registerTemp(t, mkdtempSync(join(realpathSync(process.platform === 'darwin' ? '/tmp' : tmpdir()), 'gpr5-peer-')));
  const session = await startSocketSession({ directory, signals: new EventEmitter(), accessibility: () => false, idleClock: idleClock(),
    peerUid: async () => process.getuid() + 1,
    startRelay: async () => ({ call: async (name, args) => (await f.call(name, args)).result, close: async () => {} }) });
  t.after(() => session.close());
  await assert.rejects(callSocket({ tool: 'js', args: { code: 'await cua.getApp("TextEdit");' } }, { directory }), /peer|closed/i);
  assert.equal(sent(f, 'resolveApp').length, 0); assert.equal(f.cards.length, 0);
});

async function personMessage(f, text) {
  const boot = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  assert.equal(boot.result.isError, false, plain(boot.result));
  const envelope = JSON.parse(plain(boot.result)).sleightTurbo;
  const begin = await f.call('turn_ended', { sleight_turbo: { ...envelope, event: 'begin', turn: 'gpr5-policy',
    text, origin: 'bridge', turbo: false } }, MOD_META);
  assert.equal(begin.result.isError, false, plain(begin.result));
}

test('rt1-20 production Glide non-turbo turns retain named-payment authority', async t => {
  const tree = '\n\t2 HTML content Checkout\n\t\t3 text Mug total $268.00\n\t\t4 text field Card number\n\t\t5 button Pay now';
  const message = 'Pay $268.00 for the mug.';
  assert.equal(enginePayment('click', [5], tree, { setting: 'requested', message: namedAmount(message) })?.allowed,
    'message', 'the requested-payment policy accepts this exact fixture');
  const f = await parityRuntime(t, { extraTree: tree, nativeRequest: input });
  await personMessage(f, message); await acquire(f);
  const reply = await f.call('js', { code: 'await app.click(5);' });
  assert.equal(reply.result.isError, false, plain(reply.result));
  assert.equal(sent(f, 'click').length, 1);
});

test('rt1-42 Glide results preserve the serving driver version and binary build', async t => {
  const f = await parityRuntime(t, { binarySha256: 'b'.repeat(64) });
  const first = await acquire(f);
  for (const result of [first, (await f.call('js', { code: 'nodeRepl.write(42);' })).result]) {
    assert.equal(result.runtimeReceipt?.driverVersion, '2');
    assert.equal(result.runtimeReceipt?.driverSourceBuild, 'a'.repeat(64));
    assert.equal(result.runtimeReceipt?.driverBuild, 'b'.repeat(64));
  }
});
