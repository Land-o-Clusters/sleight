// A Stop in T3 Code ends with a yes on the "Resume sleight?" card and nothing else (LAWS D209). tests/stopcheck.test.mjs
// tries every short order of events in its card and codex worlds; these name what a person and Claude are shown, the
// mod's side, and the ChatGPT engine. tests/resume-card-faults.test.mjs breaks each condition and expects one of these to fail.
import './fixtures/ordinary-user.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, promises, readdirSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { run } from '../plugins/sleight/lib/launch.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { ENGINE_RUNNING, INPUT_HELD, RESTARTED, RESUME_DECLINED, RESUME_READ_FIRST, RESUME_STILL_STOPPED, RESUME_UNFINISHED } from '../plugins/sleight/lib/resume-card.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { threadApprovals } from '../plugins/sleight/lib/thread-approvals.mjs';
import { threadsFolder } from '../plugins/sleight/lib/preapproved.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { loadMod, pressPane } from './fixtures/mod-stop-text.mjs';
import { packageSkip } from './requirements.mjs';


const flush = async () => { for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve)); };
const READ = 'await cua.getState()';
const YES = { action: 'accept', content: { decision: 'Allow' } };
let order = 0;
const frame = (turn, held) => ({ sleight_resume_turn: { turn, order: ++order, ...held ? { held } : {} } });
const says = result => JSON.parse(plain(result)).sleightStopped;
const isCard = row => row.method === 'elicitation/create' && row.params.message.startsWith('Resume sleight?');

// The shipped launcher, relay and runtime over an in-memory helper, with T3's environment unless told otherwise.
async function session(t, { env = {}, entrypoint = 't3-code', releases = 'posted', relay = {}, native, stopControl, ...options } = {}) {
  const before = { ...process.env };
  for (const key of Object.keys(process.env)) if (key.startsWith('SLEIGHT_') || key === 'CLAUDE_CODE_ENTRYPOINT') delete process.env[key];
  Object.assign(process.env, { HOME: registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-resume-')))),
    SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', SLEIGHT_HAND: '0', CLAUDE_CODE_ENTRYPOINT: entrypoint, ...env });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(before, key)) delete process.env[key];
    Object.assign(process.env, before);
  });
  let selected = 0, press;
  const state = { releases };
  const f = await parityRuntime(t, { launch: run, capabilities: { elicitation: {} }, preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'low' }],
    // Glide's app approval is a form too. The resume card stays open for the test to answer.
    elicit: message => isCard(message) ? undefined : YES,
    relayOptions: { ...relay, runtimeHandClient: { enabled: false, close() {}, showPersonInput: async () => () => {},
      setGlideSessionStop(value) { press = value; }, beginGlideStop: async (_window, pressed) => { stopControl?.(pressed); return () => {}; } } },
    nativeRequest(method, params, window) {
      const answered = native?.(method, params, window);
      if (answered) return answered;
      if (method !== 'localTool') return;
      selected++;
      return { ok: true, target: { app: window.app, appId: window.bundleId, title: window.title },
        identity: { pid: window.pid, processStart: window.processStart, windowNumber: Number(window.windowId) } };
    },
    control(frame, child) {
      if (['release', 'prompt', 'cancel'].includes(frame.control)) return true;
      if (frame.control !== 'cancel-before-input') return false;
      child.stdout.write(JSON.stringify({ protocol: frame.protocol, platform: 'darwin', nonce: frame.nonce, id: frame.id, ok: false,
        ...frame.context ? { context: frame.context } : {}, error: { message: 'stopped', code: 'USER_STOPPED', next: DRIVER_CODES.USER_STOPPED.next,
          unhealthy: false, delivery: 'not-sent', retry: 'read-first', stopRelease: state.releases } }) + '\n');
      return true;
    }, ...options });
  const mod = args => f.call('turn_ended', args, MOD_META).then(({ result }) => result);
  return { ...f, mod, state, get selected() { return selected; }, glove: () => press(),
    turn: (turn, held) => mod(frame(turn, held)),
    stop: () => mod({ hook_event_name: 'Interrupt', sleight_stop: true }),
    use: () => f.call('select_window', { app: 'TextEdit', title: 'Draft' }).then(({ result }) => result),
    cards: () => f.notices.filter(isCard),
    withdrawn: id => f.notices.some(row => row.method === 'notifications/cancelled' && row.params.requestId === id),
    answer: (card, result) => f.send({ jsonrpc: '2.0', id: card.id, result }) };
}
// T3's own rule for a form it can fill in from "Approve" (McpAppSnapshot in its app.asar, read 2026-12-23). A choice about
// a session would let T3 answer the next identical card by itself.
function t3Fills(schema) {
  return schema.required.every(name => schema.properties[name].enum.some(value =>
    /^(?:once|accept|approve|allow)(?:[_\s-]*(?:once(?:[_\s-]*only)?|this[_\s-]*time))?$/i.test(value))) &&
    !Object.values(schema.properties).some(field => field.enum.some(value => /session|always|permanent|forever|persistent/i.test(value)));
}

for (const how of ['stop', 'glove']) test(`after a Stop in T3 (${how}) the next call waits for the card, and a yes lets it go on`, async t => {
  const f = await session(t);
  await f.turn('one');
  assert.notEqual((await f.use()).isError, true);
  await f[how](); await flush();
  const before = f.selected, waiting = f.use();
  await flush();
  const [card] = f.cards();
  assert.ok(card, 'the card is in the thread');
  assert.ok(t3Fills(card.params.requestedSchema), 'T3 can show it, and asks every time');
  assert.match(card.params.message, /sleight was stopped.*Allow lets Claude keep using your Mac in this thread\. Any other answer keeps sleight stopped\./s);
  assert.equal(f.selected, before, 'nothing ran yet');
  const approvals = f.notices.filter(row => row.method === 'elicitation/create' && !isCard(row)).length;
  f.answer(card, YES);
  assert.notEqual((await waiting).isError, true, 'that same call went on');
  assert.notEqual((await f.use()).isError, true);
  assert.equal(f.cards().length, 1);
  assert.equal(f.notices.filter(row => row.method === 'elicitation/create' && !isCard(row)).length, approvals, 'the app stays approved');
});

test('/sleight stop says that the thread will ask', async t => {
  const f = await session(t);
  await f.turn('one');
  assert.match(plain(await f.stop()), /Claude is stopped\. The next time Claude needs sleight, this thread asks "Resume sleight\?"/);
});

test('a no is told once, brings no second card in that turn, and one in the next', async t => {
  for (const answer of [{ action: 'decline' }, { action: 'cancel' }, { action: 'accept', content: { decision: 'Keep it stopped' } }]) {
    const f = await session(t);
    await f.turn('one'); await f.stop();
    const waiting = f.use(); await flush();
    f.answer(f.cards()[0], answer);
    assert.equal(plain(await waiting), RESUME_DECLINED);
    assert.equal(plain(await f.use()), RESUME_STILL_STOPPED);
    assert.equal(f.cards().length, 1);
    assert.equal(f.selected, 0);
    await f.turn('two');
    const next = f.use(); await flush();
    assert.equal(f.cards().length, 2);
    f.answer(f.cards()[1], YES);
    assert.notEqual((await next).isError, true);
  }
});

test('an accept that names no choice lifts nothing', async t => {
  const f = await session(t);
  await f.turn('one'); await f.stop();
  const waiting = f.use(); await flush();
  f.answer(f.cards()[0], { action: 'accept', content: {} });
  assert.equal(plain(await waiting), RESUME_DECLINED);
});

test('two calls at once share one card', async t => {
  const f = await session(t);
  await f.turn('one');
  await f.use();
  // Two calls at once use the Mac one at a time with no Stop either, so the yes gives what they would have got.
  const usual = (await Promise.all([f.use(), f.use()])).map(plain);
  await f.stop();
  const both = [f.use(), f.use()]; await flush();
  assert.equal(f.cards().length, 1);
  f.answer(f.cards()[0], YES);
  assert.deepEqual((await Promise.all(both)).map(plain), usual);
  await f.stop();
  const again = [f.use(), f.use()]; await flush();
  f.answer(f.cards()[1], { action: 'decline' });
  assert.deepEqual((await Promise.all(again)).map(plain), [RESUME_DECLINED, RESUME_STILL_STOPPED]);
});

for (const how of ['stop', 'glove']) test(`a Stop pressed while the card is open wins (${how})`, async t => {
  const f = await session(t);
  await f.turn('one');
  await f.use();
  await f.stop();
  const waiting = f.use(); await flush();
  const [card] = f.cards(), before = f.selected;
  await f[how]();
  assert.equal(plain(await waiting), RESUME_DECLINED);
  assert.ok(f.withdrawn(card.id), 'the form is gone from the thread');
  f.answer(card, YES); await flush();
  assert.equal((await f.use()).isError, true, 'a late yes lifts nothing');
  assert.equal(f.selected, before);
  assert.equal(f.cards().length, 1);
});

test('a card whose call was cancelled goes away', async t => {
  const f = await session(t);
  await f.turn('one'); await f.stop();
  f.send({ jsonrpc: '2.0', id: 'gone', method: 'tools/call', params: { name: 'select_window', arguments: { app: 'TextEdit', title: 'Draft' } } });
  await flush();
  const [card] = f.cards();
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'gone' } });
  await flush();
  assert.ok(f.withdrawn(card.id));
});

test("the pane's own read brings no card", async t => {
  const f = await session(t);
  await f.turn('one'); await f.stop();
  let settled;
  f.call('js', { code: 'await cua.getApp("TextEdit")' }, MOD_META).then(({ result }) => { settled = result; });
  await flush();
  assert.equal(f.cards().length, 0);
  assert.equal(settled?.isError, true);
});

test('an unconfirmed cleanup is on the card', async t => {
  const f = await session(t, { releases: 'unconfirmed' });
  await f.turn('one');
  await f.use();
  await f.stop();
  const waiting = f.use(); await flush();
  assert.match(f.cards()[0].params.message, /couldn't confirm that every key and mouse button was released/);
  f.answer(f.cards()[0], YES);
  const result = await waiting;
  // Glide lets a person's yes stand for a release whose receipt is missing, once its engine and leases are accounted for.
  assert.notEqual(result.isError, true, plain(result));
});
// Each part of the proof fails by itself, on each engine.
const collection = { broken: true }, lease = { broken: true };
const PROOFS = [['collection of the old engine', ENGINE_RUNNING, collection], ['release of its windows', INPUT_HELD, lease]];
const engineProof = { stopEngine: async () => ({ collected: !collection.broken }),
  inputLease: { owned: new Map(), acquire: () => 'window', renew() {}, release() {}, releaseAll() {}, releaseChecked() { if (lease.broken) throw Error('fixture release failure'); } } };
for (const [name, why, part] of PROOFS) test(`on the ChatGPT engine a yes without the ${name} keeps the Stop and says why`, async t => {
  collection.broken = lease.broken = false; part.broken = true;
  const f = engineSession(t, engineProof);
  await f.turn('one'); await f.stop();
  const result = await f.call('js', { code: READ });
  f.send({ id: f.cards()[0].id, result: YES }); await flush();
  assert.equal(plain(result()), RESUME_UNFINISHED(why));
  assert.equal(f.starts(), 0);
  assert.equal(plain((await f.call('js', { code: READ }))()), RESUME_STILL_STOPPED);
  part.broken = false;
  await f.turn('two');
  const next = await f.call('js', { code: READ });
  f.send({ id: f.cards()[1].id, result: YES }); await flush();
  assert.match(plain(next()), /ok/);
  assert.equal(f.starts(), 1);
});
test('on Glide a yes without the collection of the old engine keeps the Stop and says why', async t => {
  const f = await session(t, { relay: { stopEngine: async () => ({ collected: false }) } });
  await f.turn('one'); await f.use(); await f.stop();
  const before = f.selected, waiting = f.use(); await flush();
  f.answer(f.cards()[0], YES);
  assert.equal(plain(await waiting), RESUME_UNFINISHED(ENGINE_RUNNING));
  assert.equal(f.selected, before);
});
test('on Glide a yes without the release of its windows keeps the Stop and says why', async t => {
  const lease = new InputLease({ directory: registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-resume-lease-'))) });
  lease.releaseChecked = () => { throw Error('fixture release failure'); };
  const f = await session(t, { lease });
  await f.turn('one'); await f.use();
  await f.stop();
  const before = f.selected, waiting = f.use(); await flush();
  f.answer(f.cards()[0], YES);
  assert.equal(plain(await waiting), RESUME_UNFINISHED(INPUT_HELD));
  assert.equal(f.selected, before);
});
test('a Stop from before a relay restart still holds, and one card ends it', async t => {
  const f = await session(t);
  assert.equal(says(await f.turn('one', 'stop-a')), true);
  const waiting = f.use(); await flush();
  assert.equal(f.cards().length, 1);
  f.answer(f.cards()[0], YES);
  assert.notEqual((await waiting).isError, true);
  assert.equal(says(await f.turn('one', 'stop-a')), false, 'the same Stop is not pressed again');
  assert.notEqual((await f.use()).isError, true);
});

test('a Stop the relay first hears of during an Escape holds once the Escape is over', async t => {
  const f = await session(t);
  await f.turn('one');
  await f.use();
  const escaped = f.mod({ hook_event_name: 'Interrupt' });
  await f.turn('one', 'stop-a');
  await escaped; await flush();
  const before = f.selected, waiting = f.use(); await flush();
  assert.equal(f.cards().length, 1);
  assert.equal(f.selected, before);
  f.answer(f.cards()[0], YES);
  assert.notEqual((await waiting).isError, true);
});

// What runs after the yes. Claude read "Draft" before the Stop, and the card then waited.
const ACTS = 'let app = await cua.getApp("TextEdit"); await app.click(1)';
const REREAD = 'let app = await cua.getApp("TextEdit")';
async function readThenStop(t, options = {}) {
  const sent = [];
  const f = await session(t, { ...options, native(method, params, window) {
    if (['click', 'pressKey', 'typeText'].includes(method)) { sent.push(method); return { window, delivery: 'sent-verified' }; }
    return options.native?.(method, params, window);
  } });
  const js = code => f.call('js', { code }).then(({ result }) => result);
  await f.turn('one');
  assert.notEqual((await js(REREAD)).isError, true);
  await f.stop();
  return Object.assign(f, { js, sent });
}
for (const [name, change] of [
  ['another window is selected', f => f.patch({ windowId: '202', title: 'Other' })],
  ['its read is no longer valid', f => f.patch({ pid: 121, processStart: '200.5' })],
  ['the page changed', f => { f.tree.text = 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n\t1 button Delete everything'; }],
]) for (const code of ['await app.click(1)', ACTS]) test(`after a yes, when ${name}, nothing acts on the old read: ${code}`, { skip: replWorkerSkip }, async t => {
  const tree = {}, f = Object.assign(await readThenStop(t, { native(method, _params, window) {
    if (method === 'getAXState' && tree.text) return { window, readId: 99, truncated: false, text: tree.text };
  } }), { tree });
  const waiting = f.js(code); await flush();
  change(f);
  f.answer(f.cards()[0], YES);
  assert.equal(plain(await waiting), RESUME_READ_FIRST);
  assert.deepEqual(f.sent, []);
  // A waiting read goes on, and shows what is there now.
  await f.stop();
  const reading = f.js(REREAD); await flush();
  f.answer(f.cards()[1], YES);
  const read = plain(await reading);
  if (tree.text) assert.match(read, /Delete everything/); else assert.notEqual(read, RESUME_READ_FIRST);
});
test('after a yes, an approval withdrawn during the wait is asked for again, and a no sends nothing', { skip: replWorkerSkip }, async t => {
  let allowed = true, told = false;
  // Like the live list, which reads its file again on each use and then tells its listeners what is gone.
  const cards = [], listeners = [], read = () => {
    if (!allowed && !told) { told = true; for (const listener of listeners) listener(['com.apple.TextEdit']); }
    return allowed ? [{ app: 'com.apple.TextEdit', riskLevel: 'low' }] : [];
  };
  const list = { list: read, allows: () => read().length > 0, onRemoved: listener => listeners.push(listener), add() {}, launchTeam: () => 'apple', unbound: () => false };
  const f = await readThenStop(t, { approvalStorage: { load: () => list, live: () => list, add() {} },
    ask: async () => 'cancel', // the Mac's own dialog, which is asked beside the form
    elicit(message) { if (isCard(message)) return undefined; cards.push(message); return { action: 'decline' }; } });
  const waiting = [f.js(ACTS), f.use()]; await flush();
  const before = f.selected;
  assert.equal(cards.length, 0, 'the list had allowed it');
  allowed = false;
  f.answer(f.cards()[0], YES);
  const [acted, selected] = await Promise.all(waiting);
  assert.equal(plain(acted), RESUME_READ_FIRST);
  assert.deepEqual(f.sent, []);
  assert.equal(selected.isError, true, 'the withdrawal ends the call that was waiting');
  assert.equal((await f.use()).isError, true, 'the next one asks, and gets a no');
  assert.equal(cards.length, 1);
  assert.equal(f.selected, before);
});

test('in T3 no message, resume or old resume frame ends a Stop, whatever stamp it carries', async t => {
  const f = await session(t);
  await f.turn('one'); await f.stop();
  for (const origin of ['composer', 'bridge']) {
    const first = plain(await f.mod({ sleight_person_prompt: origin })), ticket = /"sleightStopRetry":"([a-f0-9]{32})"/.exec(first)?.[1];
    assert.match(first, /Only a yes on the "Resume sleight\?" card/);
    assert.equal(ticket, undefined, 'and no value that a second message could carry');
    assert.match(plain(await f.mod({ sleight_person_resume: origin })), /Only a yes on the "Resume sleight\?" card/);
  }
  assert.equal(says(await f.turn('one')), true);
  const g = engineSession(t);
  await g.turn('one'); await g.stop();
  for (const args of [{ sleight_person_prompt: 'composer' }, { sleight_person_resume: 'bridge' }, { sleight_resume: true }]) await g.call('turn_ended', args, MOD_META);
  assert.equal(says((await g.turn('one'))()), true);
  const result = await g.call('js', { code: READ });
  assert.equal(result(), undefined);
  assert.equal(g.cards().length, 1);
});

test('frames that arrive late, from an older turn, change nothing', async t => {
  const f = await session(t);
  const [first, second] = [frame('one', 'stop-a'), frame('two')];
  await f.mod(second);
  await f.mod(first);
  assert.equal(says(await f.mod(first)), false, 'an old name for a Stop is no new Stop');
  await f.stop();
  const waiting = f.use(); await flush();
  f.answer(f.cards()[0], { action: 'decline' }); await waiting;
  await f.mod(frame('three'));
  const next = f.use(); await flush();
  f.answer(f.cards()[1], { action: 'decline' }); await next;
  await f.mod(second);
  assert.equal(plain(await f.use()), RESUME_STILL_STOPPED, "the older turn's frame doesn't reopen the question");
  assert.equal(f.cards().length, 2);
});

test('a Stop is not pressed twice, however its names arrive', async t => {
  const f = await session(t);
  const stop = name => f.mod({ hook_event_name: 'Interrupt', sleight_stop: true, sleight_stop_id: name });
  await stop('stop-a'); await stop('stop-b');
  await f.turn('one', 'stop-a');
  const waiting = f.use(); await flush();
  f.answer(f.cards()[0], YES);
  assert.notEqual((await waiting).isError, true);
  assert.equal(says(await f.turn('one', 'stop-c')), true, 'a Stop it never heard of does stop it');
  const again = f.use(); await flush();
  f.answer(f.cards()[1], YES); await again;
  for (const name of ['stop-b', 'stop-a', 'stop-c']) assert.equal(says(await f.turn('one', name)), false, name);
});
test('a Stop that no cleanup followed is cleaned up before a yes lifts it', async t => {
  let cleanups = 0;
  const f = await session(t, { relay: { stopEngine: async () => { cleanups++; return { collected: true }; } } });
  await f.turn('one'); await f.use(); await f.stop();
  const first = f.use(); await flush();
  f.answer(f.cards()[0], YES); await first;
  const before = cleanups;
  f.owner.runtime.safety.stopState.stop({ by: 'control-lost' }); // a lost Stop panel tells no one else
  await f.turn('two');
  const waiting = f.use(); await flush();
  assert.equal(cleanups, before);
  f.answer(f.cards()[1], YES);
  assert.notEqual((await waiting).isError, true);
  assert.equal(cleanups, before + 1, "the first Stop's proof is not this one's");
});

const refused = async (f, way) => {
  await f.use();
  f.glove(); await flush();
  const result = await f.use();
  assert.equal(f.cards().length, 0);
  assert.equal(result.isError, true);
  assert.match(plain(result), way);
};
test("without sleight's mod no card comes", async t => { await refused(await session(t), /Stop lasts for this session/); });
test('a client that is not Claude Code gets no card, whatever frame it sends', async t => {
  // The launcher takes a client with no name for Claude Code when its environment says so.
  const f = await session(t, { clientInfo: {} });
  assert.equal((await f.turn('one')).isError, true);
  await refused(f, /Stop lasts for this session/);
});
test('T3 without form support says to start a new session', async t => {
  const f = await session(t, { capabilities: {} });
  assert.equal((await f.turn('one')).isError, true);
  await refused(f, /Stop lasts for this session/);
});
test('a routed session keeps its older way', async t => {
  const f = await session(t, { env: { SLEIGHT_RUNTIME_ROUTED: '1' } });
  assert.equal((await f.turn('one')).isError, true);
  await refused(f, /Stop lasts for this session/);
});
test('every other host is as before: no card, and two messages lift the Stop', async t => {
  for (const entrypoint of ['cli', 'claude-vscode', 'claude-desktop']) {
    const f = await session(t, { entrypoint });
    assert.equal((await f.turn('one')).isError, true);
    await f.stop();
    assert.equal((await f.use()).isError, true);
    const first = await f.mod({ sleight_person_prompt: 'composer' });
    const [, ticket] = /"sleightStopRetry":"([a-f0-9]{32})"/.exec(plain(first));
    await f.mod({ sleight_person_prompt: { origin: 'composer', retries: [ticket] } });
    assert.notEqual((await f.use()).isError, true);
    assert.equal(f.cards().length, 0);
  }
});
test('Codex and Cursor are told that a new thread is the way out', async t => {
  for (const name of ['codex-mcp-client', 'cursor-vscode']) await refused(await session(t, { clientInfo: { name, version: '1' } }), /start a new session \(a new thread or chat\) to continue\./);
});

// The ChatGPT engine has no latch: its Stop is the relay's closed gate, which only a frame of the person's opened.
function engineSession(t, { restart = () => {}, ...options } = {}) {
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const [clientIn, clientOut, serverIn, serverOut] = streams, client = [], ran = [];
  let starts = 0;
  const lines = (stream, use) => stream.on('data', d => String(d).trim().split('\n').map(JSON.parse).forEach(use));
  lines(clientOut, row => client.push(row));
  lines(serverIn, row => {
    if (row.id === undefined || row.method === undefined) return;
    if (row.params?.name === 'js') ran.push(row.params.arguments.code);
    serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: row.id, result: row.method === 'initialize' ? { capabilities: {} } : { content: [{ type: 'text', text: 'ok' }] } }) + '\n');
  });
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false, stderr: { write() {} }, guardLightReturn: false,
    hostShowsForms: true, stopEngine: async () => ({ collected: true }), restartEngine: async () => { await restart(); starts++; return { serverIn, serverOut }; },
    inspectInput: async () => ({ ok: true }), routedStopNotice: false, ...options });
  t.after(() => { relay.dispose(); streams.forEach(s => s.destroy()); });
  let serial = 0;
  const send = message => clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const call = async (name, args, _meta) => {
    const id = ++serial;
    send({ id, method: 'tools/call', params: { name, arguments: args, ..._meta ? { _meta } : {} } });
    await flush();
    return () => client.find(row => row.id === id && row.result)?.result;
  };
  send({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'claude-code', version: '1' } } });
  return { relay, call, send, ran, starts: () => starts, cards: () => client.filter(isCard),
    fail: () => serverIn.emit('error', Error('fixture fault')), exit: () => relay.engineEnded('Engine exited (0).'),
    turn: (turn, held) => call('turn_ended', frame(turn, held), MOD_META),
    stop: () => call('turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }, MOD_META) };
}
test('on the ChatGPT engine a yes starts a fresh engine and the call goes on', async t => {
  const f = engineSession(t);
  await f.turn('one');
  assert.match(plain((await f.stop())()), /this thread asks "Resume sleight\?"/);
  const result = await f.call('js', { code: READ });
  assert.equal(result(), undefined, 'it waits');
  assert.equal(f.cards().length, 1);
  f.send({ id: f.cards()[0].id, result: YES }); await flush();
  assert.equal(plain(result()).includes('ok'), true);
  assert.equal(f.starts(), 1);
  assert.equal(f.ran.some(code => code.includes(READ)), true);
});
test('on the ChatGPT engine a Stop pressed while the card is open wins', async t => {
  const f = engineSession(t);
  await f.turn('one'); await f.stop();
  const result = await f.call('js', { code: READ });
  await f.stop();
  assert.equal(plain(result()), RESUME_DECLINED);
  f.send({ id: f.cards()[0].id, result: YES }); await flush();
  assert.equal(plain((await f.call('js', { code: READ }))()), RESUME_STILL_STOPPED);
  assert.equal(f.starts(), 0);
});
// A fault on the engine's connection closes the relay's gate by itself, and the engine's exit opens it again.
test('a Stop pressed while the engine is failing still holds after it exits', async t => {
  const f = engineSession(t);
  await f.turn('one');
  f.fail(); await f.stop(); f.exit();
  const result = await f.call('js', { code: READ });
  assert.equal(result(), undefined, 'it waits');
  assert.equal(f.cards().length, 1);
  assert.equal(says((await f.turn('one', 'stop-a'))()), true, 'the mod keeps its Stop too');
  f.send({ id: f.cards()[0].id, result: YES }); await flush();
  assert.match(plain(result()), /ok/);
});
test('a fault after a resume is no Stop and brings no card', async t => {
  const f = engineSession(t);
  await f.turn('one'); await f.stop();
  const result = await f.call('js', { code: READ });
  f.send({ id: f.cards()[0].id, result: YES }); await flush();
  assert.match(plain(result()), /ok/);
  await f.turn('two');
  f.fail();
  assert.equal(says((await f.turn('two'))()), false);
  assert.equal(plain((await f.call('js', { code: READ }))()), 'Input lease: this session is closing.');
  assert.equal(f.cards().length, 1);
  f.exit();
  assert.match(plain((await f.call('js', { code: READ }))()), /ok/);
});
for (const during of ['restart', 'cleanup']) test(`a Stop pressed during the ${during} after a yes wins`, async t => {
  const gate = Promise.withResolvers();
  let stops = 0;
  const f = engineSession(t, during === 'restart' ? { restart: () => gate.promise }
    : { stopEngine: async () => { if (++stops === 2) await gate.promise; return { collected: stops > 1 }; } });
  await f.turn('one'); await f.stop();
  const result = await f.call('js', { code: READ });
  f.send({ id: f.cards()[0].id, result: YES }); await flush();
  assert.equal(result(), undefined, 'still working on the yes');
  const sent = f.ran.length;
  await f.stop();
  gate.resolve(); await flush();
  assert.equal(result()?.isError, true, 'the waiting call is answered');
  assert.equal(f.ran.length, sent, 'and nothing was dispatched');
  assert.equal(says((await f.turn('one'))()), true);
});
test('a restart that failed after a yes asks again in the next turn', async t => {
  let broken = true;
  const f = engineSession(t, { restart: () => { if (broken) throw Error('fixture restart failure'); } });
  await f.turn('one'); await f.stop();
  const result = await f.call('js', { code: READ });
  f.send({ id: f.cards()[0].id, result: YES }); await flush();
  assert.match(plain(result()), /fixture restart failure/);
  assert.equal(plain((await f.call('js', { code: READ }))()), RESUME_STILL_STOPPED);
  broken = false;
  await f.turn('two');
  const next = await f.call('js', { code: READ });
  f.send({ id: f.cards()[1].id, result: YES }); await flush();
  assert.match(plain(next()), /ok/);
});

// T3 closes an idle thread's Claude process after 2 minutes and starts another with the same session ID for the next
// message. Each relay here is such a process: only the ID and the thread's folder carry over.
const THREAD = '019a0000-0000-7000-8000-00000000000a', OTHER = '019a0000-0000-7000-8000-00000000000b';
const homeOf = t => registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-stopkeep-'))));
const folderOf = (home, id = THREAD) => join(threadsFolder(home), id);
const marks = (home, id) => { try { return readdirSync(folderOf(home, id)).filter(name => name.startsWith('stopped')); } catch { return []; } };
const approvals = (home, id = THREAD, options = {}) => threadApprovals({ env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', CLAUDE_CODE_SESSION_ID: id }, home, signer: async () => 'apple', ...options });
const nextProcess = async (t, home, { id, io, ...options } = {}) => { const f = await session(t, { threadApprovals: approvals(home, id, io && { io }), ...options }); await f.turn('one'); return f; };
const nextEngine = async (t, home, { io, ...options } = {}) => { const f = engineSession(t, { threadApprovals: approvals(home, THREAD, io && { io }), ...options }); await f.turn('one'); return f; };
const stopped = async (t, home) => { await (await nextProcess(t, home)).stop(); };
const locked = async (folder, mode, run) => { chmodSync(folder, mode); try { await run(); } finally { chmodSync(folder, 0o700); } };
const until = async done => { for (let n = 0; n < 400 && !done(); n++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(done()); };
// With the Stop's write held open, a card that doesn't wait for it has half a second to show up, also on a busy Mac.
const heldBack = async f => {
  for (let n = 0; n < 100 && !f.cards().length; n++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(f.cards().length, 0, 'the card waits for the write');
};
const works = async f => { const cards = f.cards().length; assert.notEqual((await f.use()).isError, true); assert.equal(f.cards().length, cards, 'and nobody is asked'); };
// The next call waits for the card.
const waitsFor = async f => { const before = f.selected, cards = f.cards().length, result = f.use(); await until(() => f.cards().length > cards); assert.equal(f.selected, before); return { result, card: f.cards().at(-1) }; };
const engineWaits = async f => { const cards = f.cards().length, result = await f.call('js', { code: READ }); await until(() => f.cards().length > cards); assert.equal(result(), undefined); return { result, card: f.cards().at(-1) }; };
const UNSAVED = /this thread asks "Resume sleight\?"\. This Stop couldn't be saved: it ends when T3 closes the thread\./;
const NEWER = RESUME_UNFINISHED('sleight was stopped again in this thread');
for (const how of ['stop', 'glove']) test(`a Stop (${how}) outlives the process that T3 closes, and one yes ends it in every later one`, async t => {
  const home = homeOf(t), first = await nextProcess(t, home);
  await works(first);
  await first[how](); await until(() => marks(home).length === 1);
  assert.equal(lstatSync(join(folderOf(home), marks(home)[0])).mode & 0o777, 0o600);
  assert.equal(lstatSync(folderOf(home)).mode & 0o777, 0o700);
  const next = await nextProcess(t, home), { result, card } = await waitsFor(next);
  next.answer(card, YES);
  assert.notEqual((await result).isError, true);
  await until(() => !marks(home).length);
  await works(await nextProcess(t, home));
});
test('a decline, a dismissed card, a card nobody answers and a restart leave the Stop for the next process', async t => {
  const home = homeOf(t); await stopped(t, home);
  for (const action of ['decline', 'cancel', undefined]) {
    const f = await nextProcess(t, home), { result, card } = await waitsFor(f);
    if (action) { f.answer(card, { action }); assert.equal(plain(await result), RESUME_DECLINED); }
  }
  assert.equal(marks(home).length, 1, 'and starting stopped is no new Stop');
});
test('a Stop pressed while the card is up is there for the next process', async t => {
  const home = homeOf(t); await stopped(t, home);
  const f = await nextProcess(t, home), { result, card } = await waitsFor(f);
  f.glove();
  assert.equal(plain(await result), RESUME_DECLINED);
  f.answer(card, YES); await flush();
  await waitsFor(await nextProcess(t, home));
});
// Two processes of one thread. B's card is open, or its yes is being carried out, when C stops.
for (const at of ['while the card is open', 'while the old engine is collected', 'while the fresh engine starts']) test(`a yes doesn't end a Stop from another process ${at}`, async t => {
  const home = homeOf(t); await stopped(t, home);
  const gate = Promise.withResolvers();
  const b = await nextEngine(t, home, at.includes('collected') ? { stopEngine: async () => { await gate.promise; return { collected: true }; } }
    : at.includes('fresh') ? { restart: () => gate.promise } : {});
  const { result, card } = await engineWaits(b), sent = b.ran.length;
  if (!at.includes('card')) { b.send({ id: card.id, result: YES }); await new Promise(resolve => setTimeout(resolve, 30)); }
  await stopped(t, home);
  if (at.includes('card')) b.send({ id: card.id, result: YES });
  gate.resolve();
  await until(() => result());
  assert.equal(plain(result()), at.includes('fresh') ? 'Input lease: this call was stopped.' : NEWER);
  assert.equal(b.ran.length, sent, 'nothing went on');
  await b.turn('two');
  await engineWaits(b);
  await waitsFor(await nextProcess(t, home));
});
test('on Glide too a yes leaves a Stop from another process, and the next card can end both', async t => {
  const home = homeOf(t); await stopped(t, home);
  const b = await nextProcess(t, home), before = b.selected, first = await waitsFor(b);
  await stopped(t, home);
  b.answer(first.card, YES);
  assert.equal(plain(await first.result), NEWER);
  assert.equal(b.selected, before);
  assert.equal(marks(home).length, 2);
  await b.turn('two');
  const second = await waitsFor(b);
  b.answer(second.card, YES);
  assert.notEqual((await second.result).isError, true);
  await until(() => !marks(home).length);
});
test('the files go only once sleight runs again, so a yes that comes to nothing leaves the Stop', async t => {
  const home = homeOf(t), disk = Promise.withResolvers(); await stopped(t, home);
  const failing = await nextEngine(t, home, { stopEngine: async () => ({ collected: false }) }), { result, card } = await engineWaits(failing);
  failing.send({ id: card.id, result: YES }); await until(() => result());
  assert.equal(plain(result()), RESUME_UNFINISHED(ENGINE_RUNNING));
  assert.equal(marks(home).length, 1);
  let stoppedThen;
  const f = await nextProcess(t, home, { io: { ...promises, rm: async (...args) => { stoppedThen = f.owner.runtime.safety.stopState.stopped(); await disk.promise; return promises.rm(...args); } } });
  const next = await waitsFor(f);
  f.answer(next.card, YES);
  assert.notEqual((await next.result).isError, true, 'no call waits for the disk');
  assert.equal(stoppedThen, false);
  assert.equal(marks(home).length, 1);
  disk.resolve(); await until(() => !marks(home).length);
});
test('a folder that becomes unreadable while a process runs asks once, not at every call', async t => {
  const home = homeOf(t), f = await nextProcess(t, home);
  await works(f);
  mkdirSync(folderOf(home), { recursive: true, mode: 0o700 });
  await locked(folderOf(home), 0, async () => {
    const { result, card } = await waitsFor(f);
    f.answer(card, YES);
    assert.notEqual((await result).isError, true);
    await works(f);
  });
  await stopped(t, home);
  await waitsFor(f);
});
test('a process that was already running asks too, for a call and for a replay', async t => {
  const home = homeOf(t), f = await nextProcess(t, home);
  await works(f);
  await stopped(t, home);
  assert.equal(says(await f.turn('two')), true, 'which refuses a replay');
  const { result, card } = await waitsFor(f);
  f.answer(card, YES);
  assert.notEqual((await result).isError, true);
  await works(f);
  await stopped(t, home);
  await waitsFor(f); // without a frame first
});
test("a Stop in one thread doesn't stop another", async t => {
  const home = homeOf(t); await stopped(t, home);
  await works(await nextProcess(t, home, { id: OTHER }));
});
test('a mark that cannot be read counts as a Stop', async t => {
  const home = homeOf(t);
  mkdirSync(folderOf(home), { recursive: true, mode: 0o700 });
  await locked(folderOf(home), 0, async () => { await waitsFor(await nextProcess(t, home)); await engineWaits(await nextEngine(t, home)); });
});
test('a Stop that cannot be saved still stops and says so, also when the folder cannot be read, and the next Stop tries again', async t => {
  for (const mode of [0o500, 0]) {
    const home = homeOf(t), f = await nextProcess(t, home);
    await works(f);
    mkdirSync(folderOf(home), { recursive: true, mode: 0o700 });
    await locked(folderOf(home), mode, async () => {
      assert.match(plain(await f.stop()), UNSAVED);
      assert.match(plain(await f.stop()), UNSAVED, 'the same for a Stop on a stopped sleight');
    });
    assert.deepEqual(marks(home), []);
    assert.doesNotMatch(plain(await f.stop()), /couldn't be saved/);
    assert.equal(marks(home).length, 1);
    await waitsFor(await nextProcess(t, home));
  }
});
test("a Stop goes out, and its engine is collected on time, however slow the disk is. Only the Stop's reply waits", async t => {
  const home = homeOf(t), disk = Promise.withResolvers(), seen = [];
  const io = { ...promises, writeFile: async (...args) => { seen.push('write'); await disk.promise; return promises.writeFile(...args); } };
  const f = await nextEngine(t, home, { io, beginStop: () => seen.push('stop'), stopEngine: async () => { seen.push('collected'); return { collected: true }; } });
  const reply = await f.stop();
  await until(() => seen.includes('collected'));
  assert.equal(seen[0], 'stop');
  assert.equal(reply(), undefined);
  disk.resolve();
  await until(() => reply());
  assert.doesNotMatch(plain(reply()), /couldn't be saved/);
  const source = readFileSync(new URL('../plugins/sleight/lib/thread-approvals.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source.slice(source.indexOf('keepStop:'), source.indexOf('endStops:')), /Sync\(/);
});
test("a card that opens before its own Stop's file is written still stands for that Stop", async t => {
  const home = homeOf(t), disk = Promise.withResolvers();
  const f = await nextEngine(t, home, { io: { ...promises, writeFile: async (...args) => { await disk.promise; return promises.writeFile(...args); } } });
  await f.stop();
  const result = await f.call('js', { code: READ });
  await heldBack(f); disk.resolve();
  await until(() => f.cards().length === 1);
  f.send({ id: f.cards()[0].id, result: YES }); await until(() => result());
  assert.match(plain(result()), /ok/);
  await new Promise(resolve => setTimeout(resolve, 60)); // past the write, also if the card didn't wait for it
  await until(() => !marks(home).length);
});
test('a mark that a yes cannot remove lets the call go on, and the person hears that the card comes once more', async t => {
  const home = homeOf(t); await stopped(t, home);
  // The relay does not wait for disk. Give it three replies after the real removal
  // settles so a repeated notice cannot first appear on the final reply.
  let settled = false;
  const f = await nextProcess(t, home, { io: { ...promises, rm: (...args) =>
    promises.rm(...args).finally(() => { settled = true; }) } });
  const { result, card } = await waitsFor(f);
  await locked(folderOf(home), 0o500, async () => {
    f.answer(card, YES);
    const said = [await result];
    await until(() => settled);
    for (let i = 0; i < 3; i++) { await flush(); said.push(await f.use()); }
    assert.ok(said.every(reply => reply.isError !== true));
    const told = /Tell the user that their Stop's file couldn't be removed, so this thread asks "Resume sleight\?" again after T3 restarts it/;
    assert.equal(said.filter(reply => told.test(plain(reply))).length, 1, 'once');
    assert.equal(f.cards().length, 1);
  });
  await waitsFor(await nextProcess(t, home));
});
test('30 days count from the last Stop, also one pressed on a stopped sleight, and an old list takes no Stop with it', async t => {
  const home = homeOf(t), day = 24 * 60 * 60 * 1000, list = join(folderOf(home), 'preapproved.json'), old = new Date(Date.now() - 31 * day);
  await stopped(t, home);
  writeFileSync(list, '{"version":1,"apps":[]}', { mode: 0o600 });
  for (const name of readdirSync(folderOf(home))) utimesSync(join(folderOf(home), name), old, old);
  const f = await nextProcess(t, home);
  await f.stop();
  approvals(home, OTHER);
  await waitsFor(await nextProcess(t, home));
  approvals(home, OTHER, { now: () => Date.now() + 31 * day });
  assert.equal(existsSync(folderOf(home)), false);
});
test('clearing an old thread takes only the files it looked at, so a Stop pressed meanwhile stays', async t => {
  const home = homeOf(t), day = 24 * 60 * 60 * 1000, old = new Date(Date.now() - 31 * day);
  await stopped(t, home);
  const [before] = marks(home), fresh = 'stopped-' + OTHER;
  utimesSync(join(folderOf(home), before), old, old);
  const elsewhere = join(home, 'elsewhere'), kept = join(elsewhere, 'kept');
  mkdirSync(elsewhere); writeFileSync(kept, ''); utimesSync(kept, old, old);
  symlinkSync(elsewhere, folderOf(home, '019a0000-0000-7000-8000-00000000000c'));
  // The clock is read between the look and the removal.
  approvals(home, OTHER, { now: () => { writeFileSync(join(folderOf(home), fresh), '', { mode: 0o600 }); return Date.now(); } });
  assert.deepEqual(marks(home), [fresh]);
  assert.equal(existsSync(kept), true, 'a link is left alone');
  await waitsFor(await nextProcess(t, home));
});
// The first of two presses reaches the disk last.
const slowFirst = () => {
  // begun: the first press's write has started. A second press before that could reach the disk first and be the slow one.
  const disk = Promise.withResolvers(), begun = Promise.withResolvers(); let writes = 0;
  return { disk, begun: begun.promise, io: { ...promises, writeFile: async (...args) => {
    if (!writes++) { begun.resolve(); await disk.promise; }
    return promises.writeFile(...args);
  } } };
};
for (const [engine, start] of [['Glide', nextProcess], ['the ChatGPT engine', nextEngine]]) for (const how of ['shutdown', 'close'])
  test(`${how} on ${engine} waits until every Stop is on the disk, not only the last one`, async t => {
    const home = homeOf(t), { disk, begun, io } = slowFirst(), f = await start(t, home, { io }), relay = f.relay ?? f.owner.relay;
    void f.stop(); await begun; void f.stop();
    await until(() => marks(home).length === 1);
    let ended = false;
    const ending = relay[how]().then(() => { ended = true; });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(ended, false);
    disk.resolve(); await ending;
    assert.equal(marks(home).length, 2);
  });
test('a card after two presses stands for both, also when the first is saved last', async t => {
  const home = homeOf(t), { disk, begun, io } = slowFirst();
  const written = Promise.withResolvers(), reported = Promise.withResolvers();
  const write = io.writeFile;
  io.writeFile = async (...args) => {
    await write(...args);
    written.resolve();
  };
  const f = await nextEngine(t, home, { io, onStopReported: reported.resolve });
  await f.stop(); await begun; await f.stop();
  // The first write is still blocked. Wait for the other file to close, then
  // drain the relay after collection so a last-write-only card would appear.
  await Promise.all([written.promise, reported.promise]);
  const result = await f.call('js', { code: READ });
  assert.equal(marks(home).length, 1);
  assert.equal(f.cards().length, 0, 'the card waits for both writes');
  disk.resolve();
  await until(() => f.cards().length === 1);
  f.send({ id: f.cards()[0].id, result: YES }); await until(() => result());
  assert.match(plain(result()), /ok/);
  await until(() => !marks(home).length);
  await works(await nextProcess(t, home));
});
test('a T3 session that finds a Stop and cannot show the card stays stopped, and says what to do', async t => {
  for (const env of [{ CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: THREAD }, { CLAUDE_CODE_ENTRYPOINT: 't3-code' }])
    assert.equal(threadApprovals({ env, home: homeOf(t) }), undefined);
  const home = homeOf(t), WAY = 'Input lease: Stop lasts for this thread; start a new thread to continue.'; await stopped(t, home);
  for (const [name, options] of [['no form support', { capabilities: {} }], ['no mod', {}]]) {
    const glide = await session(t, { threadApprovals: approvals(home), ...options });
    assert.equal(plain(await glide.use()), WAY, name);
    assert.equal(glide.selected, 0);
    const engine = engineSession(t, { threadApprovals: approvals(home), ...options });
    assert.equal(plain((await engine.call('js', { code: READ }))()), WAY, name);
    assert.equal(engine.ran.length, 0);
    assert.equal(glide.cards().length + engine.cards().length, 0);
  }
  await works(await session(t, { threadApprovals: approvals(home), clientInfo: { name: 'codex-mcp-client', version: '1' } }));
  const later = homeOf(t), running = await session(t, { threadApprovals: approvals(later), capabilities: {} });
  await works(running);
  await stopped(t, later);
  assert.equal(plain(await running.use()), WAY, 'also when it was running before the Stop');
});
test('on the ChatGPT engine a Stop outlives its process too', async t => {
  const home = homeOf(t), first = await nextEngine(t, home), reply = await first.stop();
  await until(() => reply());
  const next = await nextEngine(t, home), { result, card } = await engineWaits(next);
  next.send({ id: card.id, result: YES }); await until(() => result() && !marks(home).length);
  assert.match(plain(result()), /ok/);
  assert.match(plain((await (await nextEngine(t, home)).call('js', { code: READ }))()), /ok/);
});
test('a Stop only the mod knew is kept, and so is a lost Stop panel', async t => {
  const home = homeOf(t), engine = engineSession(t, { threadApprovals: approvals(home) });
  await engine.turn('one', 'stop-a'); await until(() => marks(home).length === 1);
  const other = homeOf(t), f = await nextProcess(t, other);
  f.owner.runtime.safety.stopState.stop({ by: 'control-lost' }); await until(() => marks(other).length === 1);
});

// The mod (hooks/register.tsx).
const JS = 'mcp__plugin_sleight_computer__js';
async function modIn(host, relay, options) {
  const frames = [];
  const mod = await loadMod(async (tool, args) => { frames.push(args); return await relay(args) ?? { content: [] }; }, { env: { CLAUDE_CODE_ENTRYPOINT: host }, ...options });
  return { ...mod, frames, command: async args => (await mod.emit('command.run', { command: 'sleight', args, origin: { kind: 'sdk' } })).text,
    js: () => mod.emit('tool.call', { tool: JS, tool_use_id: 'toolu_1', code: '1' }, Object.assign(async () => ({ text: 'ran' }), { origin: undefined })) };
}
const modSkip = packageSkip('typescript');
test('the mod lets a stopped call through to the card in T3, and denies it elsewhere', { skip: modSkip }, async () => {
  for (const [host, passes] of [['t3-code', true], ['cli', false], ['claude-vscode', false]]) {
    let running = false;
    const mod = await modIn(host, args => args.sleight_resume_turn && { content: [{ type: 'text', text: JSON.stringify({ sleightStopped: !running, relay: 'a' }) }] });
    await mod.command('stop');
    const ran = await mod.js();
    assert.equal(ran.deny === undefined, passes, host);
    const told = () => mod.frames.filter(args => args.sleight_resume_turn).map(args => args.sleight_resume_turn);
    assert.equal(told().length, passes ? 1 : 0, host);
    if (!passes) continue;
    assert.ok(told()[0].held);
    // The yes reached only the relay. The mod learns of it at the next call and drops its Stop.
    running = true;
    await mod.js(); await mod.js();
    assert.deepEqual(told().map(args => !!args.held), [true, true, false]);
    assert.ok(told().every((args, i) => !i || args.order > told()[i - 1].order));
  }
});
test("a Stop the relay can't be told about still holds in the mod", { skip: modSkip }, async () => {
  const mod = await modIn('t3-code', args => { if (args.sleight_resume_turn) throw Error('gone'); });
  await mod.command('stop');
  for (let i = 0; i < 2; i++) assert.match((await mod.js()).deny, /didn't answer, so this call didn't run/);
  assert.ok(mod.frames.filter(args => args.sleight_resume_turn).every(args => args.sleight_resume_turn.held));
});
const useThrough = (mod, relay) => mod.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__select_window', tool_use_id: 'toolu_1' },
  Object.assign(async () => { const result = await relay().use(); return { text: plain(result), isError: result.isError }; }, { origin: undefined }));
const SILENT = /didn't answer, so this call didn't run\. Send it once more\./;
// One mod over two real relays. gone() makes the relay stop answering, and replaced() puts the second in its place.
// A replay runs in the real relay, and typed counts the typing that each one's helper was asked for.
const TYPES = JSON.stringify({ sleightReplay: 1, steps: [{ tool: 'js', args: { code: 'let app = await cua.getApp("TextEdit"); await app.typeText("hello");' } }] });
async function twoRelays(t) {
  const typed = [0, 0], relays = [];
  let at = 0, silent = false, press = false;
  for (const n of typed.keys()) relays.push(await session(t, {
    stopControl(pressed) { if (press && n === 0) { press = false; pressed(); } },
    native(method, _params, window) { if (method === 'typeText') { typed[n]++; return { window, delivery: 'sent-verified' }; } },
  }));
  const mod = await modIn('t3-code', args => {
    if (silent) throw Error('gone');
    return args.script ? relays[at].call('replay', args, MOD_META).then(({ result }) => result) : relays[at].mod(args);
  }, { files: { '/fixture/r.json': TYPES } });
  return { mod, relays, typed, use: () => useThrough(mod, () => relays[at]), gone: value => { silent = value; }, replaced: () => { at = 1; },
    replay: () => mod.command('replay /fixture/r.json'), paneReplay: () => pressPane(mod, 'replay'),
    pressDuringAction: () => { press = true; } }; // the glove's Stop, as the first relay's next action begins
}
async function asksOnce({ relays, use }) {
  const waiting = use(); await flush();
  const [card] = relays[1].cards();
  assert.ok(card?.params.message.includes(RESTARTED), 'it asks, and says why');
  assert.equal(relays[1].selected, 0);
  relays[1].answer(card, YES);
  assert.notEqual((await waiting).isError, true);
  assert.notEqual((await use()).isError, true);
  assert.equal(relays[1].cards().length, 1);
}
test('one mod, two relays: a glove Stop lost with the first relay still holds in the second', { skip: modSkip }, async t => {
  const w = await twoRelays(t);
  assert.notEqual((await w.use()).isError, true);
  w.relays[0].glove(); await flush();
  w.replaced(); // the first relay is gone, and took the glove's Stop with it
  w.gone(true);
  assert.match((await w.use()).deny, SILENT);
  w.gone(false);
  await asksOnce(w);
});
test('a slow start asks nothing: a first check that fails sends no call, and the next good one just goes on', { skip: modSkip }, async t => {
  const w = await twoRelays(t);
  w.gone(true);
  for (const agentId of [undefined, 'child']) {
    const result = await w.mod.emit('tool.call', { tool: JS, tool_use_id: 'toolu_1', code: '1', agentId }, Object.assign(async () => assert.fail('forwarded'), { origin: undefined }));
    assert.match(result.deny, SILENT);
  }
  assert.match((await w.use()).deny, SILENT);
  assert.equal(w.relays[0].selected, 0);
  w.gone(false);
  assert.notEqual((await w.use()).isError, true);
  assert.equal(w.relays[0].cards().length, 0);
});
// A replay the person starts runs outside a turn, so it can't bring the card itself.
const REFUSED = /^sleight is stopped, so the replay didn't start: ask Claude to use an app, then answer the "Resume sleight\?" card in this thread\.$/;
for (const first of ['replay', 'call']) test(`a glove Stop at a ${first}, then a replaced relay: no replay sends anything until the card gets a yes`, { skip: modSkip }, async t => {
  const w = await twoRelays(t);
  if (first === 'replay') { w.pressDuringAction(); assert.match(await w.replay(), /^Replay stopped at step 1/); }
  else { assert.notEqual((await w.use()).isError, true); w.relays[0].glove(); }
  await flush();
  w.replaced();
  for (const replay of [w.replay, w.replay, w.paneReplay]) assert.match(await replay(), REFUSED);
  assert.deepEqual(w.typed, [0, 0]);
  assert.equal(w.relays[1].cards().length, 0);
  await asksOnce(w);
  assert.match(await w.replay(), /^Replay finished: 1 steps/);
  assert.deepEqual(w.typed, [0, 1]);
});
test('a replay runs on a running relay, and is refused by a stopped one until the card gets a yes', { skip: modSkip }, async t => {
  const w = await twoRelays(t), [relay] = w.relays;
  assert.match(await w.replay(), /^Replay finished/);
  relay.glove(); await flush();
  assert.match(await w.replay(), REFUSED);
  await w.mod.command('stop');
  assert.match(await w.replay(), REFUSED);
  assert.deepEqual([w.typed[0], relay.cards().length], [1, 0]);
  const waiting = w.use(); await flush();
  relay.answer(relay.cards()[0], YES); await waiting;
  assert.match(await w.replay(), /^Replay finished/, 'the mod drops its own Stop too');
  assert.equal(w.typed[0], 2);
});
test('a replay whose check gets no reply sends nothing, and after a slow start it runs', { skip: modSkip }, async t => {
  const w = await twoRelays(t);
  w.gone(true);
  assert.match(await w.replay(), SILENT);
  w.gone(false);
  assert.match(await w.replay(), /^Replay finished/);
  assert.deepEqual([w.typed[0], w.relays[0].cards().length], [1, 0]);
});
test('in other hosts a replay is as before: no check, and only the Stop this mod holds refuses it', { skip: modSkip }, async () => {
  const mod = await modIn('cli', args => args.script && { content: [{ type: 'text', text: JSON.stringify({ ok: true, steps: 1, waits: [] }) }] }, { files: { '/fixture/r.json': TYPES } });
  assert.match(await mod.command('replay /fixture/r.json'), /^Replay finished/);
  await mod.command('stop');
  assert.match(await mod.command('replay /fixture/r.json'), /^The user stopped sleight\./);
  assert.equal(mod.frames.some(args => args.sleight_resume_turn), false);
});
test('a malformed reply to the check is no reply', { skip: modSkip }, async t => {
  const f = await session(t);
  let text;
  const mod = await modIn('t3-code', args => text === undefined ? f.mod(args) : { content: [{ type: 'text', text }] });
  for (text of ['', 'null', '7', '[]', '{}', '{"sleightStopped":false}', '{"relay":"a"}', '{"sleightStopped":"false","relay":"a"}', '{"sleightStopped":false,"relay":7}', '{"sleightStopped":false,"relay":""}'])
    assert.match((await useThrough(mod, () => f)).deny ?? 'it ran', SILENT, text);
  assert.equal(f.selected, 0);
  text = undefined;
  assert.notEqual((await useThrough(mod, () => f)).isError, true);
  assert.equal(f.cards().length, 0);
});
test('a check that never gets a reply ends after the 2 s the other private calls have', { skip: modSkip }, async t => {
  const f = await session(t), waits = [];
  const mod = await modIn('t3-code', () => new Promise(() => {}), { after: (ms, run) => waits.push([ms, run]) });
  let ended;
  useThrough(mod, () => f).then(result => { ended = result; }); await flush();
  assert.equal(ended, undefined);
  assert.deepEqual(waits.map(([ms]) => ms), [2000]);
  waits[0][1](); await flush();
  assert.match(ended.deny, SILENT);
  assert.equal(f.selected, 0);
});
test('a check that throws refuses the call', { skip: modSkip }, async t => {
  const f = await session(t), mod = await modIn('t3-code', args => f.mod(args), { after() { throw Error('fixture'); } });
  assert.match((await useThrough(mod, () => f)).deny, SILENT);
  assert.equal(f.selected, 0);
});
test("a T3 session that can't show the card goes on as before", { skip: modSkip }, async t => {
  const f = await session(t, { capabilities: {} });
  const mod = await modIn('t3-code', args => f.mod(args));
  assert.notEqual((await useThrough(mod, () => f)).isError, true);
  await mod.command('stop');
  assert.match((await useThrough(mod, () => f)).deny, /The user stopped sleight/);
});
test('js_reset and the optional tools ask in T3, and only there', { skip: modSkip }, async () => {
  for (const [host, expected] of [['t3-code', 4], ['cli', 0]]) {
    const mod = await modIn(host, () => ({ content: [{ type: 'text', text: '{"sleightStopped":false,"relay":"a"}' }] }));
    // Elsewhere the relay answers these during a Stop, as before.
    if (host === 'cli') await mod.command('stop');
    for (const name of ['js_reset', 'document_scope', 'review_changes', 'flow_exception'])
      assert.equal((await mod.emit('tool.call', { tool: `mcp__plugin_sleight_computer__${name}` }, Object.assign(async () => ({ text: 'ran' }), { origin: undefined }))).text, 'ran');
    assert.equal(mod.frames.filter(args => args.sleight_resume_turn).length, expected, host);
    await mod.emit('turn.complete', { turnId: 'one' });
    assert.equal(mod.frames.some(args => args.hook_event_name === 'Stop'), host === 't3-code', 'and the turn ends');
  }
});
test('in T3 the mod reports no message as the person, and elsewhere it does', { skip: modSkip }, async () => {
  for (const [host, expected] of [['t3-code', 0], ['cli', 2]]) {
    const mod = await modIn(host, () => {});
    for (const kind of ['composer', 'bridge']) await mod.emit('prompt.submit', { text: 'go on', origin: { kind } });
    assert.equal(mod.frames.filter(args => args.sleight_person_prompt).length, expected, host);
  }
});
test('in T3 a turn that used only an app tool still ends, which withdraws the card', { skip: modSkip }, async t => {
  const f = await session(t);
  const mod = await modIn('t3-code', args => f.mod(args));
  const waiting = mod.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__select_window', tool_use_id: 'toolu_1' },
    Object.assign(async () => ({ text: plain(await f.use()) }), { origin: undefined }));
  await waiting;
  await mod.command('stop');
  const stopped = mod.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__select_window', tool_use_id: 'toolu_2' },
    Object.assign(async () => ({ text: plain(await f.use()) }), { origin: undefined }));
  await flush();
  const [card] = f.cards();
  await mod.emit('turn.complete', { turnId: 'one', isAborted: true });
  assert.equal((await stopped).text, RESUME_DECLINED);
  assert.ok(f.withdrawn(card.id));
});
test('/sleight resume names the way out that works in each host', { skip: modSkip }, async () => {
  assert.match(await (await modIn('t3-code', () => {})).command('resume'), /Only a yes on the "Resume sleight\?" card ends a Stop here/);
  assert.match(await (await modIn('claude-vscode', () => {})).command('resume'), /Start a new session to continue/);
});
