import test from 'node:test';
import assert from 'node:assert/strict';
import { createGlideAppWait } from '../plugins/sleight/lib/glide-app-wait.mjs';
import { parityRuntime, plain, settle } from './fixtures/gpm7-runtime.mjs';
import { MOD_META, MODEL_ID } from './fixtures/mod-attribution.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const options = { skip: replWorkerSkip, timeout: 10000 };
const app = 'com.apple.TextEdit';
const allow = { action: 'accept', content: { decision: 'Allow this session' } };
const forms = { elicitation: { form: {} } };
const read = async f => (await f.call('js', { code: 'var app = await cua.getApp("TextEdit");', timeout_ms: 4000 })).result;
const reads = f => f.calls.filter(row => row.method === 'getAXState').length;
const form = f => f.notices.find(row => row.method === 'elicitation/create');
const respond = (f, result) => f.send({ jsonrpc: '2.0', id: form(f).id, result });
// entrypoint: CLAUDE_CODE_ENTRYPOINT while the runtime starts, unset by default so a T3 shell runs the same tests.
async function fixture(t, { idleSeconds = 120, locked = false, entrypoint, ...overrides } = {}) {
  const mac = Promise.withResolvers(), before = process.env.CLAUDE_CODE_ENTRYPOINT;
  const set = value => { if (value === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT; else process.env.CLAUDE_CODE_ENTRYPOINT = value; };
  set(entrypoint);
  const remoteApprovals = { presence: async () => ({ idleSeconds, locked }),
    catalog: async () => ({ apps: [{ id: app, name: 'TextEdit' }], defaults: {} }) };
  const f = await parityRuntime(t, { relayOptions: { remoteApprovals }, ask: () => mac.promise, ...overrides }).finally(() => set(before));
  t.after(() => mac.resolve('decline'));
  return { ...f, mac };
}
async function bootstrap(f) {
  const reply = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  return JSON.parse(plain(reply.result)).sleightTurbo;
}
const begin = (f, envelope, text, turn = 'one') => f.call('turn_ended', { sleight_turbo: {
  ...envelope, event: 'begin', turn, origin: 'bridge', text, turbo: false,
} }, MOD_META);

for (const state of [{ idleSeconds: 120 }, { locked: true, idleSeconds: 1 }]) {
  test('away without forms returns immediately and keeps one Mac card ' + JSON.stringify(state), options, async t => {
    const f = await fixture(t, { ...state, capabilities: { elicitation: { url: {} } } });
    const start = performance.now();
    const result = await read(f);
    assert.ok(performance.now() - start < 2000, plain(result));
    assert.equal(result.isError, true);
    assert.match(plain(result), /TextEdit needs your OK\. Approve it on the Mac/);
    assert.doesNotMatch(plain(result), /reply: allow/);
    assert.equal(form(f), undefined);
    assert.equal(reads(f), 0);
    assert.equal((await read(f)).isError, true);
    assert.equal(f.cards.length, 1);
    assert.equal(f.cards[0][2].signal.aborted, false);
    f.mac.resolve('accept');
    await settle();
    assert.equal((await read(f)).isError, false);
    assert.equal(f.cards.length, 1);
    assert.deepEqual(f.writes, []);
  });
}

test('bridge origin overrides active Mac, only attributed typed approval withdraws the card', options, async t => {
  const f = await fixture(t, { idleSeconds: 1 });
  const envelope = await bootstrap(f);
  await begin(f, envelope, 'Open my draft');
  const result = await read(f);
  assert.match(plain(result), /TextEdit needs your OK\. On your phone, reply: allow TextEdit/);
  assert.equal(reads(f), 0);
  await begin(f, envelope, 'allow TextEdit', 'two');
  assert.equal(f.cards[0][2].signal.aborted, true);
  f.mac.resolve('always');
  assert.equal((await read(f)).isError, false);
  assert.equal(f.cards.length, 1);
  assert.deepEqual(f.writes, []);
});

// T3 Code (its code, 2026-12-23) answers a form by filling it in: a required field needs an option it reads as a plain yes, with
// no word about how long it lasts. A form it can't fill in is cancelled without being shown.
const fillAsT3 = ({ params: { requestedSchema: { properties, required } } }) => {
  const content = Object.fromEntries(Object.entries(properties).flatMap(([key, field]) => {
    const yes = field.enum?.find(value => /^(?:once|accept|approve|allow)$/i.test(value));
    return yes ? [[key, yes]] : [];
  }));
  return (required ?? []).every(key => content[key]) ? { action: 'accept', content } : { action: 'cancel' };
};
const T3 = 't3-code', codex = { name: 'codex-mcp-client', version: 'fixture' };
for (const idleSeconds of [1, 600]) test('a T3 Claude thread and the Mac both get the approval, one yes lasts, idle ' + idleSeconds, options, async t => {
  const f = await fixture(t, { entrypoint: T3, capabilities: forms, idleSeconds });
  const result = read(f);
  await pendingForm(f);
  assert.equal(f.cards.length, 1, 'the Mac card is up too');
  assert.match(form(f).params.message, /TextEdit[^]*Allow lasts for this session\./);
  respond(f, fillAsT3(form(f)));
  assert.equal((await result).isError, false);
  assert.equal((await read(f)).isError, false);
  assert.equal(f.notices.filter(row => row.method === 'elicitation/create').length, 1, 'one yes lasts for the session');
  assert.deepEqual(f.writes, [], 'and never becomes Always');
});
for (const [name, setup] of [['T3 Codex thread', { clientInfo: codex }], ['Codex started from a T3 shell', { entrypoint: T3, clientInfo: codex }],
  ['Claude Code outside T3', {}]]) test('a form that T3 could fill in by itself is never offered: ' + name, options, async t => {
  const f = await fixture(t, { ...setup, capabilities: forms, idleSeconds: 600 });
  const result = read(f);
  await pendingForm(f);
  assert.deepEqual(fillAsT3(form(f)), { action: 'cancel' }, 'T3 can only cancel it');
  assert.doesNotMatch(form(f).params.message, /Allow lasts/);
  respond(f, { action: 'accept', content: { decision: 'Allow' } });
  await f.request('ping'); await settle();
  assert.equal(reads(f), 0, 'a plain Allow is not this form\'s yes');
  f.mac.resolve('decline');
  assert.equal((await result).isError, true);
});

test('119 seconds still waits for the Mac', options, async t => {
  const f = await fixture(t, { idleSeconds: 119 });
  const result = read(f);
  while (!f.cards.length) await new Promise(resolve => setTimeout(resolve, 10));
  await settle();
  f.mac.resolve('accept');
  assert.equal((await result).isError, false);
});

for (const [label, response, granted] of [
  ['session', allow, true],
  ['deny', { action: 'accept', content: { decision: "Don\'t allow" } }, false],
]) test('form wins over late Mac Always, ' + label, options, async t => {
  const f = await fixture(t, { capabilities: forms, elicit: () => response });
  const result = await read(f);
  const request = form(f);
  assert.ok(request, plain(result));
  assert.match(request.params.message, /TextEdit/);
  assert.equal(request.params.mode, 'form');
  assert.deepEqual(request.params.requestedSchema.required, ['decision']);
  assert.deepEqual(request.params.requestedSchema.properties.decision.enum, ['Allow this session', "Don't allow"]);
  assert.equal(f.cards.length, 1);
  assert.equal(f.cards[0][2].signal.aborted, true);
  f.mac.resolve('always');
  assert.equal(result.isError, !granted, plain(result));
  assert.equal(reads(f), Number(granted));
  assert.equal((await read(f)).isError, !granted);
  assert.equal(f.cards.length, 1);
  assert.deepEqual(f.writes, []);
});

async function pendingForm(f) {
  for (let i = 0; !form(f) && i < 150; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(form(f));
}

// Moves the clock that tells a person's answer from a host's own.
function afterSeconds(t, seconds) {
  const now = performance.now.bind(performance);
  t.mock.method(performance, 'now', () => now() + seconds * 1000);
}
// VS Code's Claude extension 2.1.296 declines a form it has no handler for, at once (realuse1, 2026-12-23).
for (const entrypoint of [undefined, T3]) test('a decline too fast for a person leaves the Mac card open, entrypoint ' + entrypoint, options, async t => {
  const f = await fixture(t, { entrypoint, capabilities: forms, elicit: () => ({ action: 'decline' }) });
  const pending = read(f);
  await pendingForm(f);
  await f.request('ping'); await settle();
  assert.equal(f.cards[0][2].signal.aborted, false, 'the Mac card is still up');
  f.mac.resolve('accept');
  assert.equal((await pending).isError, false, 'and the app is not blocked for the session');
});

test('away timeout leaves no decision and retry starts a fresh card', options, async t => {
  const f = await fixture(t);
  assert.match(plain(await read(f)), /needs your OK/);
  f.mac.resolve('cancel');
  await settle();
  const retry = await read(f);
  assert.equal(f.cards.length, 2, plain(retry));
  assert.match(plain(retry), /needs your OK/);
});

for (const [label, reply] of [
  ['Always', { result: { action: 'accept', content: { decision: 'always' } } }],
  ['missing decision', { result: { action: 'accept', content: {} } }],
  ['cancel', { result: { action: 'cancel', content: allow.content } }],
  ['error', { error: { code: -32603, message: 'no form' } }],
  ['dismiss', { result: { action: 'cancel' } }],
  ['malformed', { result: {} }],
]) test('unanswered form leaves the Mac card open: ' + label, options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const pending = read(f);
  await pendingForm(f);
  f.send({ jsonrpc: '2.0', id: form(f).id, ...reply });
  await f.request('ping');
  await settle();
  assert.equal(f.cards[0][2].signal.aborted, false);
  assert.equal(reads(f), 0);
  f.mac.resolve('accept');
  assert.equal((await pending).isError, false);
  assert.deepEqual(f.writes, []);
});

test('D5 a 300 s form timeout leaves the Mac card open and ignores late Decline', options, async t => {
  const f = await fixture(t, { idleSeconds: 1, capabilities: forms });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let outcome = 'pending';
  const request = f.owner.runtime.safety.request('getApp', { selector: 'TextEdit' })
    .then(() => { outcome = 'granted'; }, error => { outcome = error.code; });
  for (let i = 0; !form(f) && i < 500; i++) await settle();
  assert.ok(form(f));
  const signal = f.cards[0][2].signal;
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(300000);
  await settle();
  assert.equal(outcome, 'pending');
  assert.equal(signal.aborted, false);
  respond(f, { action: 'decline' });
  await settle();
  assert.equal(signal.aborted, false);
  f.mac.resolve('accept');
  await request;
  assert.equal(outcome, 'granted');
  assert.deepEqual(f.writes, []);
});

test('phone Decline closes the Mac card and denies the session despite late Mac Always', options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const pending = read(f);
  await pendingForm(f);
  afterSeconds(t, 2.2);
  respond(f, { action: 'decline' });
  await f.request('ping');
  await settle();
  assert.equal(f.cards[0][2].signal.aborted, true);
  f.mac.resolve('always');
  assert.equal((await pending).isError, true);
  assert.equal((await read(f)).isError, true);
  assert.equal(f.cards.length, 1);
  assert.equal(f.notices.filter(row => row.method === 'elicitation/create').length, 1);
  assert.equal(reads(f), 0);
  assert.deepEqual(f.writes, []);
});

test('typed grant completes the pending call and survives its withdrawal', options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const envelope = await bootstrap(f);
  await begin(f, envelope, 'Open my draft');
  const pending = read(f);
  await pendingForm(f);
  await begin(f, envelope, 'allow TextEdit', 'two');
  const result = await pending;
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.cards[0][2].signal.aborted, true);
  assert.equal((await read(f)).isError, false);
  assert.equal(f.cards.length, 1);
});

test('a typed wakeup cannot approve without a fresh signer check', options, async t => {
  let unavailable = false;
  const f = await fixture(t, { capabilities: forms, nativeRequest(method, params, window) {
    if (unavailable && method === 'resolveApp' && params.inspectGrant)
      return { app: { id: app, name: 'TextEdit', running: true, pid: window.pid,
        processStart: window.processStart, path: '/System/Applications/TextEdit.app' }, windows: [window] };
  } });
  const envelope = await bootstrap(f);
  await begin(f, envelope, 'Open my draft');
  const pending = read(f);
  await pendingForm(f);
  unavailable = true;
  await begin(f, envelope, 'allow TextEdit', 'two');
  const result = await pending;
  assert.equal(result.isError, true);
  assert.doesNotMatch(plain(result), /declined/);
  assert.equal(reads(f), 0);
  assert.deepEqual(f.writes, []);
});

test('Mac timeout with a present user is unanswered and never cached', options, async t => {
  const f = await fixture(t, { idleSeconds: 1 });
  f.mac.resolve('cancel');
  for (let i = 0; i < 2; i++) {
    await assert.rejects(f.owner.runtime.safety.request('getApp', { selector: 'TextEdit' }),
      { code: 'APPROVAL_UNANSWERED' });
  }
  assert.equal(f.cards.length, 2);
});

for (const [cell, code] of [['one app', 'var app = await cua.getApp("TextEdit");'],
  ['asked again in the same call', 'try { await cua.getApp("TextEdit"); } catch {} var app = await cua.getApp("TextEdit");']])
  test('a call nobody answered says so once: ' + cell, options, async t => {
    const f = await fixture(t, { idleSeconds: 1 });
    f.mac.resolve('cancel');
    const text = plain((await f.call('js', { code, timeout_ms: 4000 })).result);
    assert.match(text, /^APPROVAL_UNANSWERED: TextEdit: This step needs the user/m);
    assert.equal(text.split('No answer came').length - 1, 1, text);
  });

const NOTES = 'com.apple.Notes';
const withNotes = (method, params, window) => {
  if (method !== 'resolveApp' || !/Notes/.test(JSON.stringify(params.selector))) return;
  const path = '/System/Applications/Notes.app', process = { pid: 777, processStart: '777.5' };
  return { app: { id: NOTES, name: 'Notes', path, running: true, ...process, ...params.inspectGrant ? { identity: { bundleId: NOTES, path,
    executablePath: path + '/Contents/MacOS/Notes', codeIdentifier: NOTES, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'b'.repeat(40) } } : {} },
  windows: [{ ...window, ...process, bundleId: NOTES, app: 'Notes', title: 'Groceries', windowId: '777' }] };
};
test('two apps nobody answered for are two reports, each with its name', options, async t => {
  const f = await fixture(t, { idleSeconds: 1, nativeRequest: withNotes });
  f.mac.resolve('cancel');
  const text = plain((await f.call('js', { code: 'try { await cua.getApp("TextEdit"); } catch {} var app = await cua.getApp("Notes");', timeout_ms: 4000 })).result);
  assert.deepEqual(text.match(/^APPROVAL_UNANSWERED: \w+: This step/gm), ['APPROVAL_UNANSWERED: TextEdit: This step', 'APPROVAL_UNANSWERED: Notes: This step'], text);
  assert.equal(f.cards.length, 2);
});
test('parallel getApp requests survive cancellation of the first caller on one form', options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const first = new AbortController();
  const acquire = signal => f.owner.runtime.safety.request('getApp', { selector: 'TextEdit' }, { signal });
  const one = assert.rejects(acquire(first.signal), { code: 'APPROVAL_UNANSWERED' });
  await pendingForm(f);
  const two = acquire();
  two.catch(() => {}); // The base can reject both calls before the first assertion finishes.
  first.abort();
  await one;
  await settle();
  assert.equal(f.cards[0][2].signal.aborted, false);
  respond(f, allow);
  await two;
  assert.equal(f.cards.length, 1);
});

test('cancel one caller while another waits for the same card', async () => {
  const wait = createGlideAppWait();
  const mac = Promise.withResolvers(), cards = [];
  const request = { card: { app }, relay: { glideAppRoute: async () => ({}) },
    askMac(signal) { cards.push(signal); return mac.promise; } };
  const first = new AbortController();
  const one = wait.wait({ ...request, signal: first.signal });
  await settle();
  const two = wait.wait(request);
  await settle();
  first.abort();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].aborted, false);
  mac.resolve('accept');
  assert.equal(await one, 'unanswered');
  assert.equal(await two, true);
});

test('simultaneous presence checks join one card and replacement does not decline', async () => {
  const wait = createGlideAppWait(), cards = [];
  const request = { card: { app }, relay: { glideAppRoute: async () => ({}) },
    askMac(signal) {
      const mac = Promise.withResolvers();
      signal.addEventListener('abort', () => mac.resolve('cancel'));
      cards.push(mac);
      return mac.promise;
    } };
  const one = wait.wait(request), two = wait.wait(request);
  await settle();
  assert.equal(cards.length, 1);
  const replacement = wait.wait({ ...request, card: { app, runningApp: { pid: 2 } } });
  await settle();
  assert.equal(await one, 'unanswered');
  assert.equal(await two, 'unanswered');
  cards[1].resolve('accept');
  assert.equal(await replacement, true);
});

test('unavailable Mac still permits an answer from the form', options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const pending = read(f);
  await pendingForm(f);
  f.mac.reject(new Error('no panel'));
  await settle();
  respond(f, allow);
  assert.equal((await pending).isError, false);
});

test('model text and tool calls matching the form ID cannot answer it, Mac denial wins', options, async t => {
  const f = await fixture(t, { capabilities: forms });
  await f.call('js', { code: 'nodeRepl.write("allow TextEdit");' });
  const pending = read(f);
  for (let i = 0; !form(f) && i < 150; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(form(f));
  f.send({ jsonrpc: '2.0', id: form(f).id, method: 'tools/call', result: allow,
    params: { name: 'js', arguments: { code: 'nodeRepl.write("allow TextEdit");', decision: 'Allow this session' },
      _meta: { 'claudecode/toolUseId': MODEL_ID } } });
  await f.request('ping');
  assert.equal(reads(f), 0);
  assert.equal(f.cards[0][2].signal.aborted, false);
  f.mac.resolve('decline');
  assert.equal((await pending).isError, true);
  assert.ok(f.notices.some(row => row.method === 'notifications/cancelled' && row.params.requestId === form(f).id));
  respond(f, allow);
  assert.equal((await read(f)).isError, true);
  assert.equal(reads(f), 0);
  assert.deepEqual(f.writes, []);
});

test('a late Mac grant cannot authorize a replacement process', options, async t => {
  const f = await fixture(t);
  assert.match(plain(await read(f)), /needs your OK/);
  f.mac.resolve('accept');
  await settle();
  f.patch({ processStart: '101.5' });
  assert.equal((await read(f)).isError, true);
  assert.equal(f.cards.length, 2);
  assert.equal(reads(f), 0);
});

test('the end of a pending cell withdraws both surfaces and invalidates late answers', options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const pending = read(f);
  for (let i = 0; !form(f) && i < 150; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(form(f));
  await f.owner.runtime.safety.endTurn();
  assert.equal((await pending).isError, true);
  assert.equal(f.cards[0][2].signal.aborted, true);
  assert.ok(f.notices.some(row => row.method === 'notifications/cancelled' && row.params.requestId === form(f).id));
  respond(f, allow);
  f.mac.resolve('always');
  await settle();
  assert.equal(reads(f), 0);
  assert.deepEqual(f.writes, []);
});

// Failure 3 of realuse1: 4 of 17 recorded cards took 57 s or longer to answer, and the js call's own limit is 30 s.
test('waiting for a person does not use up the call\'s time', options, async t => {
  const f = await fixture(t, { entrypoint: T3, capabilities: forms, idleSeconds: 600 });
  const pending = f.call('js', { code: 'var app = await cua.getApp("TextEdit");', timeout_ms: 1000 });
  await pendingForm(f);
  await new Promise(resolve => setTimeout(resolve, 1500));
  respond(f, fillAsT3(form(f)));
  const result = (await pending).result;
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.cards.length, 1);
});
test('the call\'s clock runs again after the answer', options, async t => {
  const f = await fixture(t, { capabilities: forms, elicit: () => allow });
  const started = performance.now();
  const result = (await f.call('js', { code: 'var app = await cua.getApp("TextEdit"); await new Promise(() => {});', timeout_ms: 1500 })).result;
  assert.match(plain(result), /REPL_TIMEOUT: JavaScript timed out\. The cell ended\./, 'no approval was open, so none is named');
  assert.ok(performance.now() - started < 5000);
});
test('a prompt that ends with its call says so', options, async t => {
  process.env.SLEIGHT_APPROVAL_PROMPT = 'dialog';
  t.after(() => { delete process.env.SLEIGHT_APPROVAL_PROMPT; });
  const f = await fixture(t);
  const result = (await f.call('js', { code: 'var app = await cua.getApp("TextEdit");', timeout_ms: 1000 })).result;
  assert.match(plain(result), /REPL_TIMEOUT.*waiting for the user to answer an approval.*withdrawn/);
});

const acquire = (f, context) => f.owner.runtime.safety.request('getApp', { selector: 'TextEdit' }, context);
for (const surface of ['form', 'Mac']) test('a yes after the call ended counts for the session, from the ' + surface, options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const cell = new AbortController();
  const ended = assert.rejects(acquire(f, { signal: cell.signal }), { code: 'APPROVAL_UNANSWERED' });
  await pendingForm(f);
  cell.abort();
  await ended;
  assert.equal(f.cards[0][2].signal.aborted, false, 'the card stays');
  if (surface === 'form') respond(f, allow); else f.mac.resolve('accept');
  await f.request('ping'); await settle(); await settle();
  await acquire(f);
  assert.equal(f.cards.length, 1, 'nobody is asked twice');
});
test('a late yes covers only the process it was given for', options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const cell = new AbortController();
  const ended = assert.rejects(acquire(f, { signal: cell.signal }), { code: 'APPROVAL_UNANSWERED' });
  await pendingForm(f);
  cell.abort(); await ended;
  respond(f, allow);
  await f.request('ping'); await settle(); await settle();
  f.patch({ processStart: '101.5' });
  void acquire(f).catch(() => {});
  for (let i = 0; f.cards.length < 2 && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.cards.length, 2, 'a replaced process asks again');
});
test('the turn\'s end withdraws a card whose call already ended', options, async t => {
  const f = await fixture(t, { capabilities: forms });
  const cell = new AbortController();
  const ended = assert.rejects(acquire(f, { signal: cell.signal }), { code: 'APPROVAL_UNANSWERED' });
  await pendingForm(f);
  cell.abort(); await ended;
  await f.owner.runtime.safety.endTurn();
  await settle();
  assert.equal(f.cards[0][2].signal.aborted, true);
  respond(f, allow); f.mac.resolve('accept');
  await f.request('ping'); await settle();
  void acquire(f).catch(() => {});
  for (let i = 0; f.cards.length < 2 && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.cards.length, 2, 'an answer after that grants nothing');
});

const at = path => ({ nativeRequest(method, params, window) {
  if (method === 'resolveApp') return { app: { id: app, name: 'TextEdit', path, running: true, pid: window.pid, processStart: window.processStart,
    ...params.inspectGrant ? { identity: { bundleId: app, path, executablePath: path + '/Contents/MacOS/TextEdit', codeIdentifier: app,
      teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } } : {} }, windows: [window] };
} });
for (const [path, offered] of [['/System/Applications/TextEdit.app', true], ['/private/fixture/TextEdit.app', false]])
  test('the away message offers Always allow only where the card does: ' + path, options, async t => {
    const f = await fixture(t, at(path));
    const text = plain(await read(f));
    assert.match(text, /TextEdit needs your OK\. Approve it on the Mac/);
    assert.equal(f.cards[0][2].always, offered);
    assert.equal(/turn on Always allow/.test(text), offered, text);
  });

test('SLEIGHT_APPROVAL_PROMPT=client: a late yes counts once, for the same process', options, async t => {
  for (const replaced of [false, true]) {
    process.env.SLEIGHT_APPROVAL_PROMPT = 'client';
    const f = await fixture(t, { capabilities: forms }).finally(() => { delete process.env.SLEIGHT_APPROVAL_PROMPT; });
    assert.match(plain(await read(f)), /needs the user at the Mac/);
    assert.equal(reads(f), 0);
    respond(f, { action: 'accept', content: {} });
    await f.request('ping'); await settle();
    if (replaced) f.patch({ processStart: '101.5' });
    assert.equal((await read(f)).isError, replaced);
    assert.equal(f.cards.length, 0, 'no Mac panel on this setting');
  }
});

test('client setting in Codex: the app is a form, and an app with a warning asks on the panel for the session', options, async t => {
  for (const warning of [undefined, 'App policy warning']) {
    process.env.SLEIGHT_APPROVAL_PROMPT = 'client';
    const f = await fixture(t, { capabilities: forms, idleSeconds: 1, clientInfo: codex, policy: () => ({ allow: true, ...warning ? { warning } : {} }),
      elicit: () => ({ action: 'accept', content: {} }), ask: () => 'accept' }).finally(() => { delete process.env.SLEIGHT_APPROVAL_PROMPT; });
    for (let i = 0; i < 2; i++) assert.equal((await read(f)).isError, false);
    assert.equal(f.notices.filter(row => row.method === 'elicitation/create').length, warning ? 0 : 1);
    assert.equal(f.cards.length, warning ? 1 : 0);
    if (warning) { assert.equal(f.cards[0][1], true, 'the panel says this session, which is what Glide remembers'); assert.equal(f.cards[0][2].appWarning, warning); }
  }
});

test("the Claude desktop app's Code tab gets no form: approvals there belong on sleight's own card", options, async t => {
  for (const entrypoint of ['claude-desktop', 'cli']) {
    const f = await fixture(t, { idleSeconds: 1, capabilities: forms, entrypoint }), done = read(f);
    for (let n = 0; !f.cards.length && n < 100; n++) await new Promise(resolve => setTimeout(resolve, 10));
    await settle();
    assert.equal(f.cards.length, 1); assert.equal(form(f) === undefined, entrypoint === 'claude-desktop', entrypoint);
    f.mac.resolve('accept'); assert.equal((await done).isError, false);
  }
});
