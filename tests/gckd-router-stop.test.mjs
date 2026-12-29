// GCK-D (study GCK1 section 3.2, S2 to S6, G3 and B7): Stop and person state over the real runtime router and two real
// relays, one on the ChatGPT engine path and one on Glide with the real stop session. Only each relay's engine is a fake
// (it answers MCP the way tests/glide-stop-person-prompt.test.mjs's does); no app, helper, window or host runs.
// The mod's frames are its own shapes: sleight_stop on the Interrupt hook end (hooks/register.tsx:369) and
// sleight_person_prompt on prompt.submit (:680), stamped with the host's mod id (tests/fixtures/mod-attribution.mjs).
// Router refusals can mask a relay lift, so the relay-level Stop tests also exercise that boundary.
// GCKD_CANDIDATE_ROOT runs the same properties against another checkout (the gap-4 commits, GCK1 section 5), and
// GCKD_STRICT=1 runs G3 and B7 as ordinary tests there instead of skipping them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { MOD_META, MODEL_ID } from './fixtures/mod-attribution.mjs';
import { stopTexts } from './fixtures/mod-stop-text.mjs';
import { packageSkip } from './requirements.mjs';

const root = process.env.GCKD_CANDIDATE_ROOT ? pathToFileURL(process.env.GCKD_CANDIDATE_ROOT.replace(/\/?$/, '/')).href
  : new URL('../', import.meta.url).href;
const lib = path => new URL(`plugins/sleight/lib/${path}`, root).href;
const { createRuntimeRouter } = await import(lib('runtime-router.mjs'));
const { createRelay } = await import(lib('relay.mjs'));
const { createGlideStopSession } = await import(lib('mac-driver/stop.mjs'));
const { runtimePlan, RUNTIME_GROUP_IDS } = await import(lib('runtime-choice.mjs'));
const { createSessionPause } = await import(lib('session-pause.mjs'));

const tick = () => new Promise(resolve => setImmediate(resolve));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = reply => reply?.result?.content?.map(row => row.text ?? '').join('\n') ?? '';
const evidence = { source: 'bench/results/fixture/scoreboard.md', date: '2026-11-21', passes: { own: 12, engine: 12 }, timeRatio: 0.95 };
const table = { version: 1, groups: Object.fromEntries(RUNTIME_GROUP_IDS.map(id =>
  [id, id === 'safari' ? { runtime: 'own', evidence } : { runtime: 'engine' }])) };
const plan = runtimePlan({ CODEX_HOME: '/fixture/codex', SLEIGHT_CHATGPT_APP: '/fixture/ChatGPT.app' }, () => true, table);
const OTHER_HOST = { 'claudecode/toolUseId': MODEL_ID };

// One real relay as a router child. Its engine records every tools/call it receives; `hold` keeps a js reply back.
function relayChild(runtime, { hold, holdList, holdPrompt, routedStopNotice = true, stopGraceMs = 1, inspect = { ok: true }, mute } = {}) {
  const [clientIn, clientOut, serverIn, serverOut] = Array.from({ length: 4 }, () => new PassThrough());
  const engine = [], held = [], lists = [], prompts = [], states = new Map();
  const stdout = new PassThrough();
  createInterface({ input: clientOut }).on('line', line => {
    const row = JSON.parse(line);
    const state = row.result?._meta?.['sleight/stop-state'];
    if (state) states.set(row.id, state);
    if (mute?.(row)) return;
    if (holdPrompt && state === 'running' && row.result.content.length === 0) {
      prompts.push(() => stdout.write(line + '\n'));
    } else stdout.write(line + '\n');
  });
  clientOut.once('end', () => stdout.end());
  let click, exit, reported, reports = 0;
  const exited = new Promise(resolve => { exit = resolve; });
  const answer = (row, result) => serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: row.id, result }) + '\n');
  createInterface({ input: serverIn }).on('line', line => {
    const row = JSON.parse(line);
    if (row.id === undefined) return;
    if (row.method === 'initialize') return answer(row, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: runtime } });
    if (row.method === 'tools/list') {
      const list = () => answer(row, { tools: ['js', 'js_reset', 'turn_ended', 'drag'].map(name => ({ name, inputSchema: { type: 'object' } })) });
      if (holdList) lists.push(list); else list();
      return;
    }
    if (row.method === 'tools/call') {
      engine.push(row);
      if (hold?.(row)) return held.push(() => answer(row, { content: [{ type: 'text', text: `${runtime}:${row.params.name}` }] }));
      return answer(row, { content: [{ type: 'text', text: `${runtime}:${row.params.name}` }] });
    }
    answer(row, {});
  });
  const glide = runtime === 'own', pause = createSessionPause();
  const session = glide ? createGlideStopSession({ control: { async beginGlideStop(_, stop) { click = stop; return () => {}; } },
    resetHelper: () => true }) : undefined;
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, nativeMac: glide, modHost: () => true,
    ...glide ? { nativeSession: { ...session, setPolicy() {} } } : {},
    changeReview: false, idleTurnEndMs: 0, stopGraceMs, stderr: { write() {} }, routedStopNotice, pause,
    stopEngine: async () => { await session?.settled(); return { collected: true }; },
    restartEngine: async () => ({ serverIn, serverOut }), inspectInput: async () => inspect,
    onStopReported: () => { reports++; reported?.(); } });
  clientIn.on('end', () => { relay.dispose(); clientOut.end(); exit(0); });
  return { runtime, stdin: clientIn, stdout, exited, engine, held, lists, prompts, states, session, pause, reports: () => reports,
    inputs: marker => engine.filter(row => row.params?.name === 'js' && String(row.params.arguments?.code ?? '').includes(marker)).length,
    // The Glide Stop control: a press while an action holds the control (relay.mjs setStopHandler).
    async press() {
      const before = reports, end = await session.begin({}, () => {});
      // A second Stop can wait for stopGraceMs. A fixed number of immediate
      // callbacks can finish before the first timer tick on a fast runner.
      const receipt = new Promise(resolve => { reported = resolve; });
      let timer;
      try {
        click();
        await Promise.race([Promise.all([end(), receipt]), new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Glide stop collection exceeded 500 ms')), 500);
        })]);
        assert.equal(reports, before + 1, 'the Glide stop collection finished');
      } finally { clearTimeout(timer); reported = undefined; }
    },
    crash() { clientIn.end(); } };
}

function routedSession(t, options = {}) {
  const clientIn = new PassThrough(), clientOut = new PassThrough(), replies = new Map(), arrived = new Map(), notices = [];
  createInterface({ input: clientOut }).on('line', line => {
    const message = JSON.parse(line);
    if (message.method) notices.push(message);
    else {
      replies.set(message.id, message);
      arrived.set(message.id, performance.now());
    }
  });
  const children = { engine: [], own: [] };
  const router = createRuntimeRouter({ clientIn, clientOut, plan: options.plan ?? plan, turnEndWaitMs: options.turnEndWaitMs ?? 300,
    spawn: runtime => { const child = options[runtime]?.child ?? relayChild(runtime, options[runtime]); children[runtime].push(child); return child; } });
  t.after(async () => { clientIn.end(); await router.done; });
  let id = 0;
  const send = message => clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  const wait = async (request, ms = 3000) => {
    for (const started = Date.now(); !replies.has(request) && Date.now() - started < ms;) await sleep(2);
    return replies.get(request);
  };
  const start = (name, args = {}, meta) => {
    const request = `c${++id}`;
    send({ id: request, method: 'tools/call', params: { name, arguments: args, ...meta ? { _meta: meta } : {} } });
    return request;
  };
  const call = async (name, args, meta) => {
    const reply = await wait(start(name, args, meta));
    assert.ok(reply, `router answered ${name}`);
    return reply;
  };
  let marks = 0;
  // One input on each runtime: TextEdit is the engine's (native group), Safari is Glide's (safari group).
  const inputs = async () => {
    const mark = `MARK${++marks}`;
    const engineReply = await call('js', { code: `let app = await cua.getApp("TextEdit"); await app.click(1) // ${mark}` });
    const ownReply = await call('js', { code: `let tab = await cua.getApp("Safari"); await tab.click(1) // ${mark}` });
    const engine = children.engine.at(-1), own = children.own.at(-1);
    return { engineReply, ownReply, mark, sent: (engine?.inputs(mark) ?? 0) + (own?.inputs(mark) ?? 0) };
  };
  return { router, children, send, start, wait, call, inputs, replies, arrived, notices,
    async initialize() {
      send({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.309' } } });
      assert.ok(await wait('init'));
      send({ method: 'notifications/initialized' });
    } };
}

async function served(session, label) {
  const { engineReply, ownReply, sent } = await session.inputs();
  assert.notEqual(engineReply.result?.isError, true, `${label}: the engine runtime serves (${text(engineReply)})`);
  assert.notEqual(ownReply.result?.isError, true, `${label}: the Glide runtime serves (${text(ownReply)})`);
  assert.equal(sent, 2, `${label}: both inputs reached their engines`);
}
async function refused(session, label) {
  const { engineReply, ownReply, sent } = await session.inputs();
  assert.equal(sent, 0, `${label}: zero inputs reached either engine`);
  // The refusal's wording is ST1's (the GCK-A suite); here a refusal is an error result with nothing sent.
  for (const [side, reply] of [['engine', engineReply], ['Glide', ownReply]])
    assert.equal(reply.result?.isError, true, `${label}: the ${side} call is refused (${text(reply)})`);
}

// Mirror the mod: each stopped child returns a ticket, possibly in a prefixed router receipt.
function nextPrompt(result, origin = 'composer') {
  assert.equal(result.isError, true);
  const retries = result.content.flatMap(item => /\{"sleightStopRetry":"([a-f0-9]{32})"\}$/.exec(item.text ?? '')?.slice(1) ?? []);
  assert.ok(retries.length);
  return { sleight_person_prompt: { origin, retries } };
}
async function retryPrompt(session, origin = 'composer') {
  const first = await session.call('turn_ended', { sleight_person_prompt: origin }, MOD_META);
  return nextPrompt(first.result, origin);
}

// Each way a person Stop reaches a routed session.
const STOPS = {
  'Glide Stop control': async session => session.children.own.at(-1).press(),
  'Esc in Claude Code': async session => {
    const reply = await session.call('turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }, MOD_META);
    assert.ok(reply.result?._meta?.['sleight/stop'] || reply.result?._meta?.['sleight/runtime-own'], 'the stop receipts return');
  },
};
// S2: everything a model or a host can cause without a person.
const NO_PERSON = {
  'js_reset': s => s.call('js_reset', {}),
  'bare turn end': s => s.call('turn_ended', {}),
  "the mod's ordinary hook end (Stop)": s => s.call('turn_ended', { hook_event_name: 'Stop' }, MOD_META),
  "the mod's ordinary hook end (Interrupt)": s => s.call('turn_ended', { hook_event_name: 'Interrupt' }, MOD_META),
  'an unattributed hook end': s => s.call('turn_ended', { hook_event_name: 'Stop' }),
  "another host's hook end": s => s.call('turn_ended', { hook_event_name: 'Stop' }, OTHER_HOST),
  'any _meta on a person prompt': s => s.call('turn_ended', { sleight_person_prompt: 'composer' }, { 'claudecode/toolUseId': 'toolu_plugin_' + 'A'.repeat(32), extra: true }),
  "another host's person prompt": s => s.call('turn_ended', { sleight_person_prompt: 'composer' }, OTHER_HOST),
  'a desktop-origin prompt': s => s.call('turn_ended', { sleight_person_prompt: 'desktop' }, MOD_META),
  'a person prompt with extra arguments': s => s.call('turn_ended', { sleight_person_prompt: 'composer', hook_event_name: 'Stop' }, MOD_META),
  'turn_started': s => s.call('turn_started', {}),
  'sleight_resume': s => s.call('turn_ended', { sleight_resume: true }, MOD_META),
  'a repeated Esc': s => s.call('turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }, MOD_META),
  'a new initialize': async s => { s.send({ id: `init-${Date.now()}`, method: 'initialize', params: { clientInfo: { name: 'claude-code' } } }); await sleep(20); },
  'a cancel': async s => { const id = s.start('js', { code: 'await cua.getApp("Safari") // cancelled' }); s.send({ method: 'notifications/cancelled', params: { requestId: id } }); await sleep(20); },
  'a Glide child exit': async s => { s.children.own.at(-1)?.crash(); await sleep(30); },
};

for (const [stopName, stop] of Object.entries(STOPS)) {
  test(`S2/S3 (${stopName}; gap-4 1, gap-4b 1): nothing a model or host can send lifts the stop on either runtime`, async t => {
    const session = routedSession(t);
    await session.initialize();
    await served(session, 'before the stop');
    await stop(session);
    // Every step runs and every leak is named, so a failure points at the finding it reproduces.
    const leaks = [];
    const check = async label => { try { await refused(session, label); } catch (error) { leaks.push(error.message.split('\n')[0]); } };
    await check('after the stop');
    for (const [name, step] of Object.entries(NO_PERSON)) {
      await step(session);
      await check(`after ${name}`);
    }
    assert.deepEqual(leaks, []);
  });

  test(`S6 (${stopName}; gap-4 2): the mod's attributed person prompt lifts both runtimes, and an old prompt cannot lift a later stop`, async t => {
    const session = routedSession(t);
    await session.initialize();
    await served(session, 'before the stop');
    await stop(session);
    await refused(session, 'after the stop');
    const next = await retryPrompt(session);
    await refused(session, 'before the retry');
    const lifted = await session.call('turn_ended', next, MOD_META);
    assert.notEqual(lifted.result?.isError, true, text(lifted));
    await served(session, 'after the person prompt');
    // A second stop needs a second person message; ordinary ends of the earlier turn leave it.
    await stop(session);
    await session.call('turn_ended', { hook_event_name: 'Stop' }, MOD_META);
    await refused(session, 'after the second stop and its turn end');
    const stale = await session.call('turn_ended', next, MOD_META);
    await refused(session, 'after replaying the previous tickets');
    await session.call('turn_ended', nextPrompt(stale.result, 'bridge'), MOD_META);
    await served(session, 'after the second person prompt');
  });
}

for (const [kind, own, detail] of [['did not confirm its release', { inspect: { ok: false, error: 'fixture' } }, /Detail: fixture\.$/],
  ['never answered', { mute: row => !!row.result?._meta?.['sleight/stop'] }, /Detail: Glide engine: no reply\.$/]])
  test(`one runtime's clean Stop never hides that the other ${kind}`, { skip: packageSkip('typescript') }, async t => {
    const session = routedSession(t, { own });
    await session.initialize();
    await served(session, 'before the stop');
    const { result } = await session.call('turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }, MOD_META);
    const { command, pane } = await stopTexts(result);
    for (const text of [command, pane]) assert.match(text, /^sleight stop: Input cleanup unconfirmed\. Claude is stopped\. .*type \/sleight resume/);
    assert.match(pane, detail);
  });

test('two runtimes that both stopped clean give one clean report', { skip: packageSkip('typescript') }, async t => {
  const session = routedSession(t);
  await session.initialize();
  await served(session, 'before the stop');
  const { result } = await session.call('turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }, MOD_META);
  const reports = result.content.filter(block => block.text.includes('sleight stop:'));
  assert.equal(reports.length, 1);
  assert.match(reports[0].text, /^sleight stop: in flight: none\. .*Checked: owned helpers exited/, "the client-facing runtime's own");
  assert.equal((await stopTexts(result)).pane, reports[0].text);
});

test("the person's resume lifts both runtimes and the router's own stop", async t => {
  const session = routedSession(t);
  await session.initialize();
  await served(session, 'before the stop');
  await session.children.own.at(-1).press();
  await refused(session, 'after the stop');
  await session.call('turn_ended', { sleight_person_resume: 'composer' }, OTHER_HOST);
  await refused(session, "after another host's resume");
  assert.equal(text(await session.call('turn_ended', { sleight_person_resume: 'composer' }, MOD_META)), 'sleight resumed.');
  await served(session, 'after the resume');
});

test('S2/S6: a Glide child that exits after a stop does not come back running before the person prompt', async t => {
  const session = routedSession(t);
  await session.initialize();
  await served(session, 'before the stop');
  await session.children.own.at(-1).press();
  session.children.own.at(-1).crash();
  await sleep(30);
  await refused(session, 'after the exit');
  assert.equal(session.children.own.length, 1, 'no fresh Glide child starts while stopped');
  await session.call('turn_ended', await retryPrompt(session), MOD_META);
  await served(session, 'after the person prompt');
  assert.equal(session.children.own.length, 2);
});

test('S4: a stop answers a call waiting on its Glide engine within 500 ms', async t => {
  const session = routedSession(t, { own: { hold: row => String(row.params.arguments?.code ?? '').includes('SLOW') } });
  await session.initialize();
  await served(session, 'before the stop');
  const own = session.children.own.at(-1);
  const waiting = session.start('js', { code: 'let tab = await cua.getApp("Safari"); await tab.click(2) // SLOW' });
  for (let n = 0; n < 200 && !own.held.length; n++) await tick();
  assert.equal(own.held.length, 1, 'the call reached the Glide engine and waits there');
  const started = Date.now();
  await session.call('turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }, MOD_META);
  const reply = await session.wait(waiting, 500);
  assert.ok(reply, `the waiting call is answered within 500 ms of the Stop (${Date.now() - started} ms)`);
  await refused(session, 'after the stop');
  own.held.splice(0).forEach(release => release());
  await sleep(20);
  assert.equal(own.inputs('SLOW'), 1, 'nothing more was sent for the waiting call');
});

for (const [name, stop] of Object.entries(STOPS)) {
  test(`S6: gckd2 keeps a newer Stop (${name}) when an earlier prompt reply arrives late`, async t => {
    const session = routedSession(t, { engine: { holdPrompt: true } });
    await session.initialize();
    await served(session, 'before the first Stop');
    const own = session.children.own[0], engine = session.children.engine[0];
    await own.press();
    const prompt = session.start('turn_ended', await retryPrompt(session), MOD_META);
    for (let n = 0; n < 200 && (!engine.prompts.length || own.session.stopState.stopped()); n++) await tick();
    assert.equal(engine.prompts.length, 1);
    assert.equal(own.session.stopState.stopped(), false, 'Glide has processed the prompt');
    assert.ok([...own.states.values()].includes('running'), 'Glide has sent its running reply');
    await stop(session);
    engine.prompts.shift()();
    assert.ok(await session.wait(prompt), 'the late prompt was merged');
    const reply = await session.call('js', { code: 'await cua.getApp("TextEdit") // NEWER_STOP' });
    assert.match(text(reply), /(?:Glide|ChatGPT) engine stopped this turn/, 'the router itself still refuses');
    assert.equal(engine.inputs('NEWER_STOP'), 0);
  });
}

test('S6: a missing child prompt reply leaves the router stopped', async t => {
  const session = routedSession(t, { own: { holdPrompt: true } });
  await session.initialize();
  await served(session, 'before the Stop');
  const own = session.children.own[0];
  await own.press();
  const reply = await session.call('turn_ended', await retryPrompt(session), MOD_META);
  assert.equal(own.prompts.length, 1);
  assert.match(text(reply), /Glide engine turn end: no reply/);
  own.prompts.shift()();
  await refused(session, 'after the timed-out prompt and late child reply');
});

test('S4: gckd2 refuses a queued call before it reaches a starting child', async t => {
  const session = routedSession(t, { plan: { ...plan, primary: 'own' }, engine: { holdList: true } });
  await session.initialize();
  await session.call('js', { code: 'await cua.getApp("Safari")' });
  const waiting = session.start('js', { code: 'await cua.getApp("TextEdit") // STARTING' });
  for (let n = 0; n < 200 && !session.children.engine[0]?.lists.length; n++) await tick();
  const engine = session.children.engine[0];
  assert.equal(engine?.lists.length, 1, 'the new runtime is still discovering tools');
  await session.children.own[0].press();
  const reply = await session.wait(waiting, 500);
  engine.lists.shift()();
  await session.router.children.get('engine').ready;
  await tick();
  assert.equal(engine.inputs('STARTING'), 0, 'startup did not forward the stopped call');
  assert.match(text(reply), /Glide engine stopped this turn/);
});

test('S4: gckd2 Glide Stop collects a waiting peer engine call within 500 ms', async t => {
  const session = routedSession(t, { engine: { hold: row => row.params.arguments?.code?.includes('PEER_WAIT'), stopGraceMs: 3000 } });
  await session.initialize();
  await served(session, 'before the Stop');
  const engine = session.children.engine[0];
  const waiting = session.start('js', { code: 'await cua.getApp("TextEdit") // PEER_WAIT' });
  for (let n = 0; n < 200 && !engine.held.length; n++) await tick();
  assert.equal(engine.held.length, 1);
  const stoppedAt = performance.now();
  await session.children.own[0].press();
  const reply = await session.wait(waiting, Math.max(0, 500 - (performance.now() - stoppedAt)));
  assert.ok(reply && session.arrived.get(waiting) - stoppedAt <= 500, 'the call answers within 500 ms of the Stop');
  assert.match(text(reply), /stopped while in flight/);
  for (let n = 0; n < 200 && !engine.reports(); n++) await tick();
  assert.equal(engine.reports(), 1);
  engine.held.shift()();
  await refused(session, 'after the peer Stop');
  assert.equal(session.replies.get(waiting), reply, 'the late engine result does not replace the Stop reply');
  assert.equal(engine.inputs('PEER_WAIT'), 1);
});

test('the routed client cannot send the private peer Stop notification', async t => {
  const session = routedSession(t);
  await session.initialize();
  await served(session, 'before the client notification');
  session.send({ method: 'notifications/sleight/peer-stop' });
  await served(session, 'after the client notification');
  assert.deepEqual([session.children.engine[0].reports(), session.children.own[0].reports()], [0, 0]);
});

for (const runtime of ['engine', 'own']) {
  test(`gckd2 plain ${runtime} Stop and prompt preserve the unrouted result shape`, async t => {
    const child = relayChild(runtime, { routedStopNotice: false });
    t.after(() => { child.crash(); return child.exited; });
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const call = async (id, name, args, meta) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call',
        params: { name, arguments: args, _meta: meta } }) + '\n');
      const { value } = await replies.next();
      return JSON.parse(value).result;
    };
    const stop = await call(1, 'turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }, MOD_META);
    assert.ok(stop._meta['sleight/stop']);
    const ticket = await call(2, 'turn_ended', { sleight_person_prompt: 'composer' }, MOD_META);
    const prompt = runtime === 'own' ? await call(4, 'turn_ended', nextPrompt(ticket), MOD_META) : ticket;
    child.pause.set(true);
    const paused = await call(3, 'js', { code: 'await cua.getApp("TextEdit") // PLAIN_PAUSE' });
    assert.equal(paused.isError, true);
    assert.equal(child.inputs('PLAIN_PAUSE'), 0);
    assert.deepEqual({ prompt, stopStateKey: Object.hasOwn(stop._meta, 'sleight/stop-state') },
      { prompt: { content: [] }, stopStateKey: false });
  });
}

test('S5: gckd2 a local pause reply after collection finishes the call before writing', () => {
  // The fake relays also cover delivery of the refusal below. Pin teardown on the direct branch because
  // a normal engine response taking the existing observer path already performs this cleanup.
  const source = readFileSync(new URL(lib('relay.mjs')), 'utf8');
  const pauseReply = source.slice(source.indexOf('  function pauseReply('), source.indexOf('  const localCursor'));
  assert.match(pauseReply, /if \(stopCollected.*?\) \{\s*finishedCall\(msg.id\);\s*toClient\(response\);/s);
});

test('S5: pause refuses Glide input until the control resumes it; model and host frames do not resume', async t => {
  const session = routedSession(t);
  await session.initialize();
  await served(session, 'before the pause');
  const own = session.children.own.at(-1);
  // The menu bar control's state (session-pause.mjs). Nothing a client sends reaches it.
  own.pause.set(true);
  let marks = 0;
  const ownPaused = async label => {
    const mark = `PAUSE${++marks}`;
    const id = session.start('js', { code: `let tab = await cua.getApp("Safari"); await tab.click(1) // ${mark}` });
    const reply = await session.wait(id, 15000);
    assert.ok(reply, `${label}: a paused call is answered (${JSON.stringify([...session.replies.values()].slice(-2))})`);
    assert.equal(reply.result?.isError, true, `${label}: paused Glide input is refused (${text(reply)})`);
    assert.equal(own.inputs(mark), 0, `${label}: zero Glide inputs while paused`);
  };
  await ownPaused('after the pause');
  for (const [name, step] of Object.entries(NO_PERSON)) {
    if (name === 'a Glide child exit' || name === 'a repeated Esc') continue;
    await step(session);
    await ownPaused(`after ${name}`);
  }
  await session.call('turn_ended', { sleight_person_prompt: 'composer' }, MOD_META);
  await ownPaused('after a person prompt (only the control resumes)');
  own.pause.set(false);
  await served(session, 'after the control resumes');
});

// G3 and B7 are gap-4c's to make green (GCK1 section 5: "S3, G3, B7 green over two real relays"). On this base the router
// forwards calls to two runtimes at once and resolves a js handle by the last app a call named. 2.0 ships with every group
// on one runtime (ROADMAP 2026-11-22 14:25Z), so both skip; gap-4c turns them back on with the router.
const GAP_4C = process.env.GCKD_STRICT === '1' ? undefined : '2.0 ships unrouted; gap-4c finishes the router in 2.1';
test('G3 (gap-4 9, gap-4b 3): input intervals never overlap across runtimes, with and without a cancel of the first', { skip: GAP_4C }, async t => {
  const session = routedSession(t, { own: { hold: row => String(row.params.arguments?.code ?? '').includes('LONG') } });
  await session.initialize();
  const own = () => session.children.own.at(-1);
  const first = session.start('js', { code: 'let tab = await cua.getApp("Safari"); await tab.click(2) // LONG' });
  for (let n = 0; n < 200 && !own()?.held.length; n++) await tick();
  session.send({ method: 'notifications/cancelled', params: { requestId: first } });
  const second = session.start('js', { code: 'let app = await cua.getApp("TextEdit"); await app.click(1) // OVERLAP' });
  await sleep(50);
  const engine = session.children.engine.at(-1);
  assert.equal(engine.inputs('OVERLAP'), 0, 'the engine input waits while the Glide input is unanswered');
  own().held.splice(0).forEach(release => release());
  assert.ok(await session.wait(second));
});

test('B7 (gap-4 6): a handle runs on the runtime that issued it, or the call refuses', { skip: GAP_4C }, async t => {
  const session = routedSession(t);
  await session.initialize();
  await session.call('js', { code: 'let app = await cua.getApp("Safari")' });
  await session.call('js', { code: 'let app = await cua.getApp("TextEdit")' });
  // `app` names a handle on both runtimes. A call that uses it without naming an app must not pick one by recency.
  const reply = await session.call('js', { code: 'await app.click(3) // B7' });
  const engine = session.children.engine.at(-1), own = session.children.own.at(-1);
  assert.ok(reply.result?.isError === true && engine.inputs('B7') + own.inputs('B7') === 0,
    `an ambiguous handle refuses (${text(reply)})`);
});

test('a peer Stop queued before secondary Glide discovery reaches the idle front before the next prompt', { timeout: 15000 }, async t => {
  const env = { ...process.env };
  Object.assign(process.env, { SLEIGHT_RUNTIME: 'own', SLEIGHT_TURBO: '0', SLEIGHT_RUNTIME_ROUTED: '1' });
  t.after(() => { process.env = env; });
  const { serve } = await import(lib('mcp-front.mjs'));
  const { emptyApprovalStorage } = await import('./fixtures/preapproved-storage.mjs');
  const input = new PassThrough(), output = new PassThrough(), stdout = new PassThrough();
  const list = Promise.withResolvers();
  createInterface({ input: output }).on('line', line => {
    const send = () => stdout.write(line + '\n');
    if (JSON.parse(line).result?.tools) list.resolve(send); else send();
  });
  const owner = await serve({ sweepClipboard() {}, ownRuntimeOptions: { input, output, approvalStorage: emptyApprovalStorage,
    policy: () => ({ allow: true }), browserLookup: async () => ({ ok: true, ids: [] }),
    driverOptions: { platform: 'darwin', prepare: async () => ({ status: 'unavailable', code: 'PLATFORM' }) },
    paymentCardFactory: () => ({ close() {} }), relayOptions: { idleTurnEndMs: 0, runtimeHandClient: { enabled: false, close() {} } },
  } });
  const session = routedSession(t, { turnEndWaitMs: 5000, own: { child: { stdin: input, stdout, exited: owner.done } } });
  await session.initialize();
  const waiting = session.start('js', { code: 'await cua.getApp("Safari")' });
  const release = await list.promise;
  session.children.engine[0].stdout.write(JSON.stringify({ method: 'notifications/sleight/stop-state', params: { state: 'stopped' } }) + '\n');
  assert.equal((await session.wait(waiting)).result.isError, true);
  release();
  await session.router.children.get('own').ready;
  const prompt = await session.call('turn_ended', { sleight_person_prompt: 'composer' }, MOD_META);
  assert.equal(prompt.result._meta['sleight/runtime-own']['sleight/stop-state'], 'stopped');
  assert.match(text(prompt), /sleightStopRetry/);
});
