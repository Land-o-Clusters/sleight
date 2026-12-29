// A Stop is never lost, never claims more than the helper confirmed, and ends with /sleight resume or two messages.
// The real launcher, relay, runtime and driver client over an in-memory helper. tests/stopcheck.test.mjs tries every
// short order of events; these name the ones that went wrong, and what it doesn't reach.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { run } from '../plugins/sleight/lib/launch.mjs';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { createGlideStopSession } from '../plugins/sleight/lib/mac-driver/stop.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { loadMod, stopTexts } from './fixtures/mod-stop-text.mjs';
import { packageSkip } from './requirements.mjs';
import { stopText } from '../plugins/sleight/lib/checked-stop.mjs';
import { createV3Bridge, createV3Frontend, serveV3Worker } from '../plugins/sleight/lib/direct-browser/worker.mjs';
import { installClock, createDriverWorld } from './fixtures/stopcheck-world.mjs';

const flush = async () => { for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve)); };
const ticketsIn = result => [...plain(result).matchAll(/\{"sleightStopRetry":"([a-f0-9]{32})"\}/g)].map(match => match[1]);
const refusal = { posted: { code: 'USER_STOPPED', stopRelease: 'posted' }, unconfirmed: { code: 'USER_STOPPED', stopRelease: 'unconfirmed' },
  missing: { code: 'USER_STOPPED' }, refused: { code: 'ACTION_UNCONFIRMED' } };

async function session(t, { env = {}, panel } = {}) {
  const before = { ...process.env };
  for (const key of Object.keys(process.env)) if (key.startsWith('SLEIGHT_')) delete process.env[key];
  Object.assign(process.env, { HOME: registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-stopfirst-')))),
    SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', SLEIGHT_HAND: '0', ...env });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(before, key)) delete process.env[key];
    Object.assign(process.env, before);
  });
  const releases = [];
  let answer = 'posted', selected = 0, released, key;
  const reply = ({ frame, child }, kind) => child.stdout.write(JSON.stringify({ protocol: frame.protocol, platform: 'darwin',
    nonce: frame.nonce, id: frame.id, ok: false, ...frame.context ? { context: frame.context } : {}, error: { message: 'stopped',
      next: DRIVER_CODES[refusal[kind].code].next, unhealthy: false, delivery: 'not-sent', retry: 'read-first', ...refusal[kind] } }) + '\n');
  const f = await parityRuntime(t, { launch: run, preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'low' }],
    ...panel ? { relayOptions: { runtimeHandClient: { enabled: false, close() {}, showPersonInput: async () => () => {}, beginGlideStop: panel } } } : {},
    nativeRequest(method, params, window, frame) {
      // The key goes down and its call waits, until a Stop or an Escape makes the helper let go.
      if (method === 'pressKey') return new Promise(() => { key = frame; });
      if (method !== 'localTool') return;
      selected++;
      return { ok: true, target: { app: window.app, appId: window.bundleId, title: window.title },
        identity: { pid: window.pid, processStart: window.processStart, windowNumber: Number(window.windowId) } };
    },
    control(frame, child) {
      if (key && ['release', 'cancel'].includes(frame.control)) {
        const held = key; key = undefined;
        child.stdout.write(JSON.stringify({ protocol: held.protocol, platform: 'darwin', nonce: held.nonce, id: held.id, ok: false,
          ...held.context ? { context: held.context } : {}, error: { message: 'stopped', next: DRIVER_CODES.USER_STOPPED.next, unhealthy: false,
            delivery: 'sent-unverified', retry: 'read-first', ...refusal[answer] } }) + '\n');
      }
      if (['release', 'prompt', 'cancel'].includes(frame.control)) return true;
      if (frame.control !== 'cancel-before-input') return false;
      if (answer === 'hold') releases.push({ frame, child }); else reply({ frame, child }, answer);
      const next = released; released = undefined; next?.();
      return true;
    } });
  const mod = args => f.call('turn_ended', args, MOD_META).then(({ result }) => result);
  return { ...f, mod, releases, answerWith(kind) { answer = kind; }, afterRelease(run) { released = run; }, release(kind) { reply(releases.shift(), kind); },
    get selected() { return selected; }, get keyDown() { return !!key; },
    use: () => f.call('select_window', { app: 'TextEdit', title: 'Draft' }).then(({ result }) => result),
    stop: () => mod({ hook_event_name: 'Interrupt', sleight_stop: true }), escape: () => mod({ hook_event_name: 'Interrupt' }),
    resume: (origin = 'composer') => mod({ sleight_person_resume: origin }),
    message: retries => mod({ sleight_person_prompt: retries?.length ? { origin: 'composer', retries } : 'composer' }) };
}
const works = async (f, label) => assert.notEqual((await f.use()).isError, true, label);
const refuses = async (f, label) => {
  const sent = f.selected;
  assert.equal((await f.use()).isError, true, label);
  assert.equal(f.selected, sent, label + ': nothing reached the helper');
};

test('a Stop pressed while an Escape is still releasing holds, and its reply says so', async t => {
  const f = await session(t);
  await works(f, 'before');
  f.answerWith('hold');
  const escaped = f.escape();
  await flush();
  assert.equal(f.releases.length, 1, 'the Escape is releasing');
  const stopping = f.stop();
  await flush();
  f.answerWith('posted');
  while (f.releases.length) { f.release('posted'); await flush(); }
  await escaped;
  const reply = plain(await stopping);
  await refuses(f, 'after the Stop');
  assert.match(reply, /^sleight stop: .*Claude is stopped/s);
  assert.doesNotMatch(reply, /already pending/);
  assert.equal(plain(await f.resume()), 'sleight resumed.');
  await works(f, 'after the resume');
});

test('a Stop during an Escape reports its own unconfirmed release', async t => {
  const f = await session(t);
  await works(f, 'before');
  f.answerWith('hold');
  const escaped = f.escape();
  await flush();
  const stopping = f.stop();
  await flush();
  f.release('posted'); await flush();
  while (f.releases.length) { f.release('unconfirmed'); await flush(); }
  await escaped;
  const reply = await stopping;
  assert.equal(reply.isError, true);
  assert.match(plain(reply), /Input cleanup unconfirmed/);
});

test('a Stop pressed once the Escape has released, while its helper is being restarted, has nothing to warn about', async t => {
  const f = await session(t);
  await works(f, 'before');
  let stopping;
  // From here the helper answers no release: the Escape's cleanup restarts it first.
  f.afterRelease(() => { f.answerWith('hold'); stopping = f.stop(); });
  await f.escape();
  const reply = await stopping;
  assert.equal(reply.isError, false, plain(reply));
  assert.match(plain(reply), /Glide confirmed it posted releases/, 'the release the Escape got');
  await refuses(f, 'after the Stop');
});

// The same helper lives on here. The relay restarts it after an Escape, which would hide a stale answer.
test('input sent after a confirmed release has to be released again', async () => {
  const clock = installClock();
  try {
    const world = await createDriverWorld({ clock });
    for (const event of ['interrupt', 'answer:stopped', 'hold', 'answer:ok']) await world.apply(event);
    assert.equal(world.calls[0].done, true, 'Shift is down');
    assert.equal(world.helpers.helpers.length, 1, 'on the helper that confirmed the earlier release');
    await world.apply('stop');
    assert.equal(world.releases().length, 1, 'the Stop waits for a new receipt');
    await world.apply('answer:unconfirmed');
    assert.deepEqual(world.violations, [], 'and claims nothing without one');
    await world.dispose();
  } finally { clock.restore(); }
});

for (const kind of ['unconfirmed', 'missing']) test(`after a release that came back ${kind}, no Stop claims nothing was held until the person resumes`, async t => {
  const f = await session(t);
  await works(f, 'before');
  f.answerWith(kind);
  await f.escape();
  for (let press = 1; press <= 2; press++) {
    const reply = plain(await f.stop());
    if (press === 1) {
      assert.match(reply, /Input cleanup unconfirmed/);
      assert.doesNotMatch(reply, /no held input|confirmed it posted/);
    }
  }
  assert.equal(plain(await f.resume()), 'sleight resumed.');
  f.answerWith('posted');
  await works(f, 'after the resume');
  assert.doesNotMatch(plain(await f.stop()), /unconfirmed/, 'the resume acknowledged the warning');
});

async function twoMessages(f) {
  const first = await f.message();
  assert.equal(first.isError, true, 'the first message does not lift Stop');
  await refuses(f, 'after the first message');
  assert.notEqual((await f.message(ticketsIn(first))).isError, true);
}

// Five events, one past stopcheck's depth: the Stop panel is still opening when Escape cuts the call off.
test('a call cut off before it was sent can still report input nobody released', async () => {
  const clock = installClock();
  try {
    const world = await createDriverWorld({ clock });
    for (const event of ['key:slow-open', 'interrupt', 'opened', 'answer:unconfirmed', 'stop']) await world.apply(event);
    assert.equal(world.calls[0].answer, 'unconfirmed');
    assert.deepEqual(world.violations, []);
    await world.dispose();
  } finally { clock.restore(); }
});

test('a helper that dies before it answers a release leaves that release unconfirmed', async t => {
  const f = await session(t);
  await works(f, 'before');
  f.answerWith('hold');
  const escaped = f.escape();
  await flush();
  f.releases.shift().child.emit('close', 1);
  await escaped;
  f.answerWith('posted');
  const reply = plain(await f.stop());
  assert.match(reply, /Input cleanup unconfirmed/);
  assert.doesNotMatch(reply, /no held input/);
});

test('a release answered with another error warns, and two messages still lift Stop', async t => {
  const f = await session(t);
  await works(f, 'before');
  f.answerWith('refused');
  assert.match(plain(await f.stop()), /Input cleanup unconfirmed/);
  await refuses(f, 'while stopped');
  await twoMessages(f);
  f.answerWith('posted');
  await works(f, 'after the messages');
});

test('the second message lifts a Stop, and one older message never does', async t => {
  const f = await session(t);
  await works(f, 'before');
  await f.stop();
  const first = await f.message();
  assert.equal(first.isError, true);
  await refuses(f, 'after the first message');
  assert.notEqual((await f.message(ticketsIn(first))).isError, true);
  await works(f, 'after the second message');
  await f.stop();
  assert.equal((await f.message(ticketsIn(first))).isError, true, "sent before this Stop, with the last one's value");
  await refuses(f, 'after the older message');
});

for (const pressed of [false, true]) test(`a resume waits for a running release${pressed ? ', and a newer Stop outlasts it' : ''}`, async t => {
  const f = await session(t);
  await works(f, 'before');
  f.answerWith('hold');
  const stopping = f.stop();
  await flush();
  let said;
  const resuming = f.resume().then(result => { said = plain(result); });
  await flush();
  assert.equal(said, undefined, 'no answer while the release runs');
  await refuses(f, 'while the release runs');
  const again = pressed ? f.stop() : undefined;
  await flush();
  f.answerWith('posted');
  while (f.releases.length) { f.release('posted'); await flush(); }
  await Promise.all([stopping, again, resuming]);
  assert.equal(said, pressed ? 'Stop still holds. Type /sleight resume again.' : 'sleight resumed.');
  await (pressed ? refuses : works)(f, 'after the release');
});

test('a resume with nothing stopped says so and changes nothing', async t => {
  const f = await session(t);
  await works(f, 'before');
  f.answerWith('unconfirmed');
  await f.escape();
  assert.equal(plain(await f.resume()), 'sleight is not stopped. Nothing changed.');
  f.answerWith('posted');
  assert.match(plain(await f.stop()), /Input cleanup unconfirmed/, 'the warning is still owed');
});

test('only a command the mod vouches for resumes', async t => {
  const f = await session(t);
  await works(f, 'before');
  await f.stop();
  for (const origin of ['sdk', 'plugin', 'scheduled-trigger', 'desktop', { kind: 'composer' }, true, null])
    assert.equal((await f.resume(origin)).isError, true, JSON.stringify(origin));
  assert.equal((await f.mod({ sleight_person_resume: 'composer', hook_event_name: 'Stop' })).isError, true, 'with another key');
  assert.equal((await f.call('turn_ended', { sleight_person_resume: 'composer' })).result.isError, true, "without the mod's stamp");
  await refuses(f, 'after all of those');
  assert.equal(plain(await f.resume('bridge')), 'sleight resumed.', 'from the phone');
});

test('the Stop report and the refusal say how to go on, once the relay has heard from the person', async t => {
  const f = await session(t);
  await works(f, 'before');
  const early = plain(await f.stop());
  assert.match(early, /In a terminal, type \/sleight resume or send two messages\. In any other app, start a new session\./);
  assert.doesNotMatch(early, /next user message/, 'one message is not enough');
  await f.resume();
  assert.match(plain(await f.stop()), /Claude is stopped\. Type \/sleight resume, or send two messages\./);
  await flush();
  assert.match(plain(await f.use()), /Stop holds until the person's \/sleight resume or two messages\./);
});

for (const how of ['resume', 'two messages']) test(`a Stop panel lost during a call stops sleight until ${how}, not for the session`, async t => {
  let lose = true;
  const f = await session(t, { panel: async () => Object.assign(() => {}, { drain: async () => {
    if (lose) throw Object.assign(Error('HAND_HOST_UNAVAILABLE'), { code: 'HAND_HOST_UNAVAILABLE' });
  } }) });
  assert.equal((await f.use()).isError, true);
  lose = false;
  await refuses(f, 'after the loss');
  if (how === 'resume') assert.equal(plain(await f.resume()), 'sleight resumed.');
  else await twoMessages(f);
  await works(f, 'after ' + how);
});

function plainRelay(t, options = {}) {
  const streams = Array.from({ length: 4 }, () => new PassThrough()), replies = new Map();
  const [clientIn, clientOut, serverIn, serverOut] = streams;
  clientOut.on('data', bytes => { for (const line of String(bytes).trim().split('\n')) { const row = JSON.parse(line); replies.set(row.id, row.result); } });
  serverIn.on('data', bytes => { for (const line of String(bytes).trim().split('\n')) {
    const { id, params } = JSON.parse(line), reply = options.engineReply ? options.engineReply(params) : { content: [] };
    if (id !== undefined && reply) serverOut.write(JSON.stringify({ id, result: reply }) + '\n');
  } });
  const stop = createGlideStopSession({ control: {} });
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, nativeMac: true, modHost: () => true, changeReview: false,
    nativeSession: { ...stop, setPolicy() {} }, idleTurnEndMs: 0, stderr: { write() {} }, stopEngine: async () => ({ collected: true }),
    restartEngine: async () => ({ serverIn, serverOut }), inputLease: { releaseChecked() {}, close() {}, release() {} }, ...options });
  t.after(() => { relay.dispose(); for (const stream of streams) stream.destroy(); });
  let serial = 0;
  const send = async (args, name = 'turn_ended') => {
    const id = ++serial;
    clientIn.write(JSON.stringify({ id, method: 'tools/call', params: { name, arguments: args, ...name === 'turn_ended' ? { _meta: MOD_META } : {} } }) + '\n');
    await flush();
    return id;
  };
  return { stop, replies, send, mod: async args => replies.get(await send(args)), call: async (name, args) => replies.get(await send(args, name)) };
}

// Neither way out depends on what latched the Stop, so a kind added later gets both.
for (const by of ['control-lost', 'clipboard', 'a later kind']) test(`resume and two messages each lift a Stop latched by ${by} without the relay`, async t => {
  const { stop, mod } = plainRelay(t);
  stop.stop({ by });
  assert.equal(plain(await mod({ sleight_person_resume: 'composer' })), 'sleight resumed.');
  assert.equal(stop.stopState.stopped(), false);
  stop.stop({ by });
  const first = await mod({ sleight_person_prompt: 'composer' });
  assert.equal(stop.stopState.stopped(), true);
  await mod({ sleight_person_prompt: { origin: 'composer', retries: ticketsIn(first) } });
  assert.equal(stop.stopState.stopped(), false);
});

test('a Stop pressed after the Escape was inspected gets its own inspection', async t => {
  const first = Promise.withResolvers();
  let inspections = 0;
  const f = plainRelay(t, { inspectInput: async () => ++inspections === 1 ? first.promise
    : { ok: false, glideRelease: 'unconfirmed', error: 'not confirmed' } });
  await f.send({ hook_event_name: 'Interrupt' });
  assert.equal(inspections, 1);
  const id = await f.send({ hook_event_name: 'Interrupt', sleight_stop: true });
  first.resolve({ ok: true, glideRelease: 'idle' });
  await flush();
  assert.match(plain(f.replies.get(id)), /Input cleanup unconfirmed.*Detail: not confirmed/);
});

test('a resume lifts Stop once the stopped call has ended, not just its release', async t => {
  const drained = Promise.withResolvers();
  let opens = 0;
  const f = await session(t, { panel: async () => { const last = ++opens === 1;
    return Object.assign(() => {}, { drain: async () => { if (last) await drained.promise; } }); } });
  const call = f.use();
  await flush();
  const stopping = f.stop();
  await flush();
  await stopping;
  let accepted;
  const resuming = f.resume().then(result => { accepted = plain(result); });
  await flush();
  assert.equal(accepted, undefined, 'the stopped call still holds its Stop panel');
  drained.resolve();
  await Promise.all([call, resuming]);
  assert.equal(accepted, 'sleight resumed.');
  await works(f, 'after the resume');
});

for (const recovers of [true, false]) test(`after a failed collection, a resume ${recovers ? 'finishes it and gets a fresh engine' : 'that cannot finish it says to start a new session'}`, async t => {
  let collections = 0, fresh = 0;
  const f = plainRelay(t, { stopEngine: async () => ({ collected: recovers && ++collections > 1 }),
    restartEngine: async () => { fresh++; throw Error('fixture'); } });
  const report = plain(await f.mod({ hook_event_name: 'Interrupt', sleight_stop: true }));
  assert.match(report, /type \/sleight resume.*Engine unconfirmed/);
  const reply = await f.mod({ sleight_person_resume: 'composer' });
  assert.equal(reply.isError === true, !recovers);
  assert.equal(f.stop.stopState.stopped(), !recovers);
  const next = plain(await f.call('js', { code: '1' }));
  if (recovers) assert.equal(fresh, 1);
  else for (const text of [plain(reply), next]) assert.match(text, /start a new session/);
});

test('on Glide, a resume finishes an Escape whose collection failed, and leaves a running one alone', async t => {
  const gate = Promise.withResolvers();
  let collections = 0;
  const f = plainRelay(t, { stopEngine: async () => ({ collected: ++collections === 1 ? await gate.promise : true }), restartEngine: async () => { throw Error('fixture restart'); } });
  await f.send({ hook_event_name: 'Interrupt' });
  assert.equal(plain(await f.mod({ sleight_person_resume: 'composer' })), 'sleight is not stopped. Nothing changed.');
  gate.resolve(false);
  await flush();
  assert.match(plain(await f.call('js', { code: '1' })), /session is closing/);
  assert.equal(plain(await f.mod({ sleight_person_resume: 'composer' })), 'sleight resumed.');
  assert.match(plain(await f.call('js', { code: '1' })), /fixture restart/, 'the call reached a fresh engine');
});

// The ChatGPT engine: no native session, so nothing latches and Stop is the relay's closing gate.
function engineRelay(t, { collect = () => true, ...options } = {}) {
  const counts = { collections: 0, fresh: 0 };
  const f = plainRelay(t, { nativeMac: false, nativeSession: undefined, inspectInput: async () => ({ ok: true }), stopEngine: async () => ({ collected: await collect(++counts.collections) }),
    restartEngine: async () => { counts.fresh++; throw Error('fixture'); }, ...options });
  return Object.assign(f, { counts, press: () => f.send({ hook_event_name: 'Interrupt', sleight_stop: true }) });
}
const engineRefuses = async f => {
  assert.match(plain(await f.call('js', { code: '1' })), /session is closing/);
  assert.equal(f.counts.fresh, 0, 'no engine started');
};

test('on the ChatGPT engine, a resume waits for the collection that is running', async t => {
  const gate = Promise.withResolvers();
  const f = engineRelay(t, { collect: () => gate.promise });
  await f.press();
  const resume = await f.send({ sleight_person_resume: 'composer' });
  assert.equal(f.replies.get(resume), undefined, 'no answer while the collection runs');
  await engineRefuses(f);
  gate.resolve(true);
  await flush();
  assert.equal(plain(f.replies.get(resume)), 'sleight resumed.');
  assert.equal(f.counts.collections, 1);
  await f.call('js', { code: '1' });
  assert.equal(f.counts.fresh, 1);
});

for (const [what, options] of [['collection', { collect: n => n > 1 }],
  ['lease release', () => { let tries = 0; return { inputLease: { releaseChecked() { if (++tries === 1) throw Error('busy'); }, close() {}, release() {} } }; }]])
test(`on the ChatGPT engine, a resume retries a failed ${what} and then gets a fresh engine`, async t => {
  const f = engineRelay(t, typeof options === 'function' ? options() : options);
  await f.press();
  await engineRefuses(f);
  assert.equal(plain(await f.mod({ sleight_person_resume: 'composer' })), 'sleight resumed.');
  assert.equal(f.counts.collections, 2);
  await f.call('js', { code: '1' });
  assert.equal(f.counts.fresh, 1);
});

test('on the ChatGPT engine, a resume that cannot finish the collection says so and keeps Stop', async t => {
  const f = engineRelay(t, { collect: () => false });
  await f.press();
  const reply = await f.mod({ sleight_person_resume: 'composer' });
  assert.equal(reply.isError, true);
  assert.equal(plain(reply), 'sleight could not finish stopping, so Stop still holds. Start a new session to be safe.');
  assert.equal(f.counts.collections, 2, 'one retry');
  await engineRefuses(f);
});

test('on the ChatGPT engine, a Stop pressed while a resume waits outlasts it', async t => {
  const gate = Promise.withResolvers();
  const f = engineRelay(t, { collect: () => gate.promise });
  await f.press();
  const resume = await f.send({ sleight_person_resume: 'composer' });
  await f.press();
  gate.resolve(true);
  await flush();
  assert.equal(plain(f.replies.get(resume)), 'Stop still holds. Type /sleight resume again.');
  await engineRefuses(f);
  assert.equal(plain(await f.mod({ sleight_person_resume: 'composer' })), 'sleight resumed.');
});

test('on the ChatGPT engine, an input check that found nothing out does not hold a resume back', async t => {
  const f = engineRelay(t, { inspectInput: async () => ({ ok: false }) });
  await f.press();
  assert.equal(plain(await f.mod({ sleight_person_resume: 'composer' })), 'sleight resumed.');
  assert.equal(f.counts.collections, 1);
});

test('on the ChatGPT engine, a resume with nothing stopped says so, and the Stop report keeps its true promise', async t => {
  const f = engineRelay(t);
  assert.equal(plain(await f.mod({ sleight_person_resume: 'composer' })), 'sleight is not stopped. Nothing changed.');
  assert.equal(f.counts.collections, 0);
  assert.match(plain(f.replies.get(await f.press())), /After the next user message, the next call starts a fresh engine; acquire the app again\. Session approvals are retained\./);
  assert.notEqual((await f.mod({ sleight_person_prompt: 'composer' })).isError, true);
  await f.mod({ sleight_resume: true });
  await f.call('js', { code: '1' });
  assert.equal(f.counts.fresh, 1, 'one message was enough');
});

for (const first of [{ hook_event_name: 'Interrupt' }, { hook_event_name: 'Interrupt', sleight_stop: true }]) test(`a Stop after a finished ${first.sleight_stop ? 'Stop and resume' : 'Escape'} answers at once`, async t => {
  const f = await session(t);
  await works(f, 'before');
  await f.mod(first);
  if (first.sleight_stop) await f.resume();
  const started = performance.now(), report = plain(await f.stop()), took = performance.now() - started;
  assert.match(report, /Engine exited and collected; turn finished\./, 'the turn ended with its engine');
  assert.ok(took < 1000, `answered in ${Math.round(took)} ms`);
  await refuses(f, 'after the Stop');
});

test('only the mod gets the value: no tool result, no trace and no unattributed request shows it', async t => {
  const f = await session(t, { env: { SLEIGHT_TRACE: '1' } });
  await works(f, 'before');
  const seen = [plain(await f.stop())], values = ticketsIn(await f.message());
  seen.push(plain(await f.use()));
  for (const args of [{ sleight_person_resume: 'composer' }, { sleight_person_prompt: 'composer' }]) {
    const { result } = await f.call('turn_ended', args);
    assert.equal(result.isError, true);
    seen.push(plain(result));
  }
  assert.equal(values.length, 1, 'the mod has a value');
  await f.owner.close();
  seen.push(readFileSync(join(process.env.HOME, 'Library/Logs/sleight', 'trace-' + process.pid + '.jsonl'), 'utf8'));
  for (const value of values) for (const text of seen) assert.ok(!text.includes(value), 'the value showed up in: ' + text.slice(0, 200));
});

// What the person reads, whatever is pending. Each report comes from a real relay and is read through the real mod.
const LONG = 'R'.repeat(80), REASSURING = 'Input leases released and checked. No pressed pointer button was found.';
const HINT = ' If Claude keeps working, press Esc to end its turn.';
// The whole notice each path owes the person, so that losing its tail shows.
const LATCHED = 'In a terminal, type /sleight resume or send two messages. In any other app, start a new session.';
const WAYS = { 'Glide during a restart': LATCHED, 'the ChatGPT engine beside Glide': LATCHED,
  'the ChatGPT engine': 'After the next user message, the next call starts a fresh engine; acquire the app again.' };
const reads = title => ({ title, code: 'await cua.getApp("TextEdit")' });
const enginePaths = {
  // Calls sent while the helper restarts after an Escape all wait, past the usual one at a time.
  async 'Glide during a restart'(t, { count, title, warns }) {
    const f = await session(t);
    await works(f, 'before');
    if (warns) f.answerWith('unconfirmed');
    await f.escape();
    const waiting = Array.from({ length: count }, () => f.call('js', reads(title)));
    const report = await f.stop();
    await Promise.all(waiting);
    return report;
  },
  'the ChatGPT engine': (t, options) => engineStop(t, options),
  'the ChatGPT engine beside Glide': (t, options) => engineStop(t, options, { routedStopNotice: true }),
};
async function engineStop(t, { count, title, warns, error = 'A pointer button is down; its owner is unknown' }, options) {
  let acquired = false;
  const f = plainRelay(t, { nativeMac: false, nativeSession: undefined, inputLease: undefined, stopGraceMs: 1, ...options,
    // The engine answers the acquisition and hangs on the reads.
    engineReply(params) {
      if (params?.name !== 'js') return { content: [] };
      if (acquired) return;
      acquired = true;
      return { content: [{ type: 'text', text: 'Window: "a", App: TextEdit' }], _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.TextEdit' } } } };
    },
    stopEngine: async () => ({ collected: true, cutOff: true }), inspectInput: async () => warns ? { ok: false, error } : { ok: true } });
  await f.send({ code: 'let app = await cua.getApp("TextEdit")' }, 'js');
  for (let i = 0; i < count; i++) await f.send({ title, code: 'await app.getAXState()' }, 'js');
  const id = await f.send({ hook_event_name: 'Interrupt', sleight_stop: true });
  for (let i = 0; i < 100 && !f.replies.has(id); i++) await new Promise(done => setTimeout(done, 5));
  return f.replies.get(id);
}
const calls = count => count > 1 ? `js ×${count}` : 'js';
const visible = { skip: packageSkip('typescript') };
async function shown(result) {
  const { command, pane } = await stopTexts(result);
  assert.ok(command.endsWith(HINT), 'the Escape hint ends the command');
  assert.equal(command.slice(0, -HINT.length), pane, 'the pane says the same');
  assert.ok(pane.length <= 400);
  return pane;
}
for (const [path, stopWith] of Object.entries(enginePaths)) {
  for (const count of [1, 4, 8]) for (const [kind, title] of [['long', LONG], ['reassuring', REASSURING]]) {
    test(`on ${path}, ${count} pending with a ${kind} title: the warning and the way out come first`, visible, async t => {
      const text = await shown(await stopWith(t, { count, title, warns: true }));
      assert.match(text, /^sleight stop: Input cleanup unconfirmed\. Claude is stopped\. /);
      assert.ok(text.includes(WAYS[path]) && text.indexOf(WAYS[path]) < text.indexOf('In flight'), 'then how to resume, then the details');
      assert.ok(text.includes(`In flight: ${calls(count)}. Engine `), 'the calls are counted');
      assert.ok(!text.includes(title.slice(-30)), 'no title');
      assert.match(text, /Detail: [^.]+\.$/, 'and nothing is cut off');
    });
  }
  for (const count of [1, 4, 8]) test(`on ${path}, ${count} pending: a clean Stop still shows its verdict and the way out`, visible, async t => {
    const text = await shown(await stopWith(t, { count, title: LONG }));
    const verdict = path.startsWith('Glide') ? /Glide (?:had no held input|confirmed it posted releases for its held input)\./
      : /Checked: owned helpers exited, no pressed pointer button or keyboard filter tap was found\./;
    assert.match(text, verdict);
    assert.ok(text.includes(WAYS[path]), 'the whole notice: ' + text);
    assert.ok(text.startsWith(`sleight stop: in flight: ${count === 1 ? 'js: ' + LONG.slice(2) : calls(count)}`), 'one call keeps its title');
  });
}
for (const [kind, name] of [["sleight's own marker", 'Sample sleight-receipt: {demo}'], ['a reassuring text', REASSURING], ['a very long name', 'N'.repeat(500)]])
  test(`a keyboard tap named with ${kind} stays in the last sentence`, visible, async t => {
    const text = await shown(await enginePaths['the ChatGPT engine'](t, { count: 4, title: LONG, warns: true, error: 'Keyboard filter taps remain: ' + name }));
    assert.match(text, /^sleight stop: Input cleanup unconfirmed\. Claude is stopped\. .*In flight: js ×4\..*Detail: Keyboard filter taps remain: /);
    assert.ok(text.includes(WAYS['the ChatGPT engine']) && text.indexOf(WAYS['the ChatGPT engine']) < text.indexOf('Detail:'));
    assert.ok(text.endsWith('.'), 'nothing is cut off');
    if (name.startsWith('Sample')) assert.match(text, /Sample sleight-receipt: +demo\.$/, 'the marker cuts nothing');
  });
test('many tools with long names still leave room for the verdict and the way out', () => {
  const inFlight = Array.from({ length: 8 }, (_, i) => String(i).repeat(80));
  const text = stopText({ inFlight, engine: 'cut off and collected', turn: 'unconfirmed', leases: 'released and checked', resources: 'clear' }, LATCHED);
  assert.ok(text.indexOf('Checked:') > 0 && text.indexOf(LATCHED) + LATCHED.length <= 400);
});

// Escape in Claude Code ends the turn as aborted, and the mod alone hears how the release went. A real mod, relay and
// driver client, with Shift+A down when the turn ends.
const HELD = 'Input cleanup unconfirmed. A key or button may still be held.';
async function endsTurn(t, { answer, end = {}, hold = true, before = () => {} }) {
  const f = await session(t), mod = await loadMod(async (tool, args) => (await f.call(tool, args, MOD_META)).result);
  const js = code => mod.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__js', tool_use_id: code, code }, async () => (await f.call('js', { code })).result);
  await mod.emit('turn.start', { turnId: 'one' });
  await js('let app = await cua.getApp("TextEdit")');
  const pressed = hold ? js('await app.pressKey("shift+a")') : undefined;
  for (let i = 0; hold && i < 200 && !f.keyDown; i++) await new Promise(done => setTimeout(done, 5));
  assert.equal(f.keyDown, hold, 'the key is down when the turn ends');
  f.answerWith(answer);
  await before(f, mod);
  const stop = end === 'stop' ? await mod.emit('command.run', { command: 'sleight', args: 'stop' }) : undefined;
  await mod.emit('turn.complete', { turnId: 'one', isAborted: true, ...end === 'stop' ? {} : end });
  await pressed;
  return { f, mod, toasts: mod.toasts, stop };
}
for (const [what, options] of [['with a key down', { answer: 'unconfirmed' }], ['with nothing pending', { answer: 'unconfirmed', hold: false }],
  ['with no release receipt', { answer: 'missing' }]])
  test(`an Escape ${what} whose release is unconfirmed tells the person once`, visible, async t => {
    const { toasts, f } = await endsTurn(t, options);
    assert.deepEqual(toasts, [HELD]);
    await works(f, 'nothing holds, so the warning names no way out');
  });
test('an Escape whose release is confirmed says nothing', visible, async t => {
  assert.deepEqual((await endsTurn(t, { answer: 'posted' })).toasts, []);
});
test('an ordinary turn end says nothing about a release', visible, async t => {
  assert.deepEqual((await endsTurn(t, { answer: 'unconfirmed', hold: false, end: { isAborted: false } })).toasts, []);
  // Even if a relay answered it with a Stop report.
  const report = stopText({ inFlight: [], engine: 'exited and collected', leases: 'released and checked', resources: 'unconfirmed', error: 'fixture' });
  for (const [isAborted, count] of [[false, 0], [true, 1]]) {
    const mod = await loadMod(async () => ({ isError: true, content: [{ type: 'text', text: report }] }));
    await mod.emit('turn.start', { turnId: 'one' });
    await mod.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__js', tool_use_id: '1', code: '1' }, async () => ({ content: [] }));
    await mod.emit('turn.complete', { turnId: 'one', isAborted });
    assert.equal(mod.toasts.length, count);
  }
});
test('/sleight stop shows its own warning, and the end of its turn adds none', visible, async t => {
  const { toasts, stop } = await endsTurn(t, { answer: 'unconfirmed', end: 'stop' });
  assert.match(stop.text, /^sleight stop: Input cleanup unconfirmed\. .*press Esc to end its turn\.$/);
  assert.deepEqual(toasts, []);
});
// The relay's other answers to an Escape, through the same mod.
async function escapeToasts(t, options, before = () => {}) {
  const f = plainRelay(t, options), mod = await loadMod(async (_tool, args) => f.mod(args));
  await mod.emit('turn.start', { turnId: 'one' });
  await mod.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__js', tool_use_id: '1', code: '1' }, async () => ({ content: [] }));
  await before(f);
  await mod.emit('turn.complete', { turnId: 'one', isAborted: true });
  return { f, toasts: mod.toasts };
}
// A real browser route over an in-memory worker that leaves its page open.
async function openPage(t) {
  const child = new EventEmitter(), endpoint = new EventEmitter();
  child.connected = endpoint.connected = true;
  child.send = value => { queueMicrotask(() => endpoint.emit('message', structuredClone(value))); };
  endpoint.send = value => { queueMicrotask(() => child.emit('message', structuredClone(value))); };
  child.disconnect = () => { child.connected = endpoint.connected = false; endpoint.emit('disconnect'); child.emit('disconnect'); };
  child.unref = () => {};
  const worker = serveV3Worker({ channel: endpoint, browser: 'bfixture', begin: async () => ({ call: async () => ({ text: '', isError: false }), delivered: () => true,
    end: async () => ({ revoked: true, cleanup: [{ kind: 'tab', status: 'failed' }] }) }) });
  const bridge = await createV3Bridge({}, { readConfig: () => ({}), acceptPackage: () => ({ current: () => true }),
    forkWorker() { queueMicrotask(() => worker.ready()); return child; } });
  t.after(() => bridge.detach());
  assert.equal(await bridge.bind({ ...bridge.bootstrapEnvelope(), event: 'begin', turn: 'turn1', text: 'read the page' }), true);
  return createV3Frontend(bridge);
}
test('an Escape that fails over a browser page, with its release confirmed, says nothing about a key', visible, async t => {
  const { f, toasts } = await escapeToasts(t, { inspectInput: async () => ({ ok: true, glideRelease: 'posted' }), directBrowser: await openPage(t) });
  const reply = [...f.replies.values()].at(-1);
  assert.equal(reply.isError, true);
  assert.match(plain(reply), /^sleight stop: Input cleanup unconfirmed\./, 'the relay does report a failure');
  assert.deepEqual(toasts, []);
});
test('an Escape refused because a Stop already holds says nothing about a key', visible, async t => {
  const { toasts } = await escapeToasts(t, { inspectInput: async () => ({ ok: true }) }, f => f.mod({ hook_event_name: 'Interrupt', sleight_stop: true }));
  assert.deepEqual(toasts, []);
});
test('when Stop holds, the Escape warning says how to resume', visible, async t => {
  const { toasts } = await escapeToasts(t, { inspectInput: async () => ({ ok: false, glideRelease: 'unconfirmed', error: 'Glide could not confirm release of its held input' }) },
    f => { f.stop.stop({ by: 'control-lost' }); });
  assert.deepEqual(toasts, [HELD + ' Claude is stopped. ' + LATCHED]);
});
test('an Escape that could not end its engine says to reconnect', visible, async t => {
  const { f, toasts } = await escapeToasts(t, { stopEngine: async () => ({ collected: false }) });
  assert.deepEqual(toasts, [HELD + ' Claude is stopped. Reconnect sleight for a fresh engine.']);
  assert.match(plain(await f.call('js', { code: '1' })), /session is closing/, 'and it is true');
});

test('on the ChatGPT engine, a Stop that could not end its engine promises no fresh one', visible, async t => {
  const f = engineRelay(t, { collect: () => false }), result = f.replies.get(await f.press());
  const { command, pane } = await stopTexts(result);
  for (const text of [command, pane]) {
    assert.match(text, /^sleight stop: Input cleanup unconfirmed\. Claude is stopped\. Reconnect sleight for a fresh engine\. In flight: none\. Engine unconfirmed; /);
    assert.doesNotMatch(text, /next call|user message/);
  }
  await f.mod({ sleight_person_prompt: 'composer' });
  await f.mod({ sleight_resume: true });
  await f.call('js', { code: '1' });
  assert.equal(f.counts.fresh, 0, 'a message brings no fresh engine');
});
