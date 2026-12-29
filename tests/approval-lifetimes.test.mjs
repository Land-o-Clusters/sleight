// How long an answer lasts and which requests it reaches (LAWS D210, Astra's review of db48f575e, 2026-12-23).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { card, codexMessage, consent, idleTurn, modMessage, offered, session, tick } from './fixtures/approval-session.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { FlowRules } from '../plugins/sleight/lib/flow-rules.mjs';
import { declinedNotice } from '../plugins/sleight/lib/remote-approvals.mjs';
import { PreapprovedApps } from '../plugins/sleight/lib/preapproved.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const LISTED = [{ id: 'com.apple.TextEdit', name: 'TextEdit' }];
const TEXTEDIT = { app: 'com.apple.TextEdit', name: 'TextEdit' }, T3 = { hostShowsForms: true };
const withdrawn = h => h.client.filter(row => row.method === 'notifications/cancelled').map(row => row.params.requestId);
// Two calls that Claude's subagents run at once, each with its own request from the engine.
const overlap = async (t, options, shapes = [TEXTEDIT, TEXTEDIT]) => {
  const h = session(t, options);
  h.js(10); h.js(11); await tick();
  h.engine(card('a', shapes[0])); h.engine(card('b', shapes[1])); await tick();
  return h;
};

for (const [name, options] of [["T3's form", T3], ["sleight's own card", { panel: true, idleSeconds: 0 }]]) for (const [action, ...wanted] of [['accept', 'accept'], ['decline', 'decline']])
  test(`${name}: one question for two requests about an app, and both get the ${action === 'accept' ? 'yes' : 'no'}`, async t => {
    const h = await overlap(t, options);
    assert.equal(offered(h), 1);
    await h.answer(0, action);
    assert.deepEqual([h.action('a'), h.action('b')], [wanted[0], wanted[0]]); assert.equal(offered(h), 1);
    h.engine(card('c', TEXTEDIT)); await tick();
    assert.deepEqual([h.action('c'), offered(h)], [wanted[0], 1], 'and so does the next one, with no card');
  });
test('another app and another risk get their own question', async t => {
  for (const other of [{ app: 'one.twin', name: 'Twin' }, { ...TEXTEDIT, risk: 'high' }]) {
    const h = await overlap(t, T3, [TEXTEDIT, other]);
    assert.equal(offered(h), 2); await h.answer(0); assert.equal(h.action('b'), undefined);
  }
});
test('a request the engine withdraws leaves the question to the others, and the last one closes it', async t => {
  for (const [gone, left] of [['a', 'b'], ['b', 'a']]) {
    const h = await overlap(t, T3), cancel = requestId => h.engine({ method: 'notifications/cancelled', params: { requestId } });
    cancel(gone); await tick();
    assert.deepEqual(withdrawn(h), [], gone + ' is gone, and the form stays');
    await h.answer(0);
    assert.equal(h.action(left), 'accept'); assert.equal(h.action(gone), undefined);
    const both = await overlap(t, T3);
    for (const requestId of [gone, left]) both.engine({ method: 'notifications/cancelled', params: { requestId } }); await tick();
    assert.deepEqual(withdrawn(both), ['a'], 'the form had the first request\'s id');
    both.engine(card('c', TEXTEDIT)); await tick(); assert.equal(offered(both), 2);
  }
});
test('a Stop ends the wait of every request, and the next question is a new one', async t => {
  const until = async (done, what) => { for (let n = 0; !done(); n++) { assert.ok(n < 600, what); await new Promise(resolve => setTimeout(resolve, 5)); } };
  const replied = (h, id) => h.client.some(row => row.id === id && (row.result || row.error));
  for (const answered of [true, false]) {
    const h = await overlap(t, { idleSeconds: 0 }), frame = (id, args) => h.send({ id, method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: args } });
    frame('stop', { sleight_stop: true }); await until(() => replied(h, 'stop'), 'the Stop is done');
    if (answered) await h.answer(0);
    assert.deepEqual([h.action('a'), h.action('b')].filter(action => action === 'accept'), []);
    frame('resume', { sleight_resume: true }); await until(() => replied(h, 'resume'), 'sleight resumes');
    h.js(20); await tick(); h.engine(card('c', TEXTEDIT)); await until(() => offered(h) > 1 || h.action('c'), 'the new question');
    assert.equal(offered(h), 2, 'it is a question of its own');
  }
});
test('an engine that outlives the Stop hears that every request was cancelled, whatever the form says later', async t => {
  const h = await overlap(t, { ...T3, stopEngine: async () => ({ collected: false }), stopGraceMs: 5 });
  h.tool('stop', 'turn_ended', { sleight_stop: true });
  for (let n = 0; n < 200 && !h.client.some(row => row.id === 'stop'); n++) await new Promise(resolve => setTimeout(resolve, 5));
  await h.answer(0);
  assert.deepEqual([h.action('a'), h.action('b')], ['cancel', 'cancel']);
});
test("a tool's session question: a yes or a no answers the equal calls behind it", async t => {
  const drag = [['drag', 'com.apple.TextEdit'], 'Allow drag?'];
  for (const [action, text] of [['accept', 'sent'], ['decline', 'declined']]) {
    const h = session(t, { idleSeconds: 0, localTools: consent(drag) });
    h.tool(10); h.tool(11); await tick(); assert.equal(offered(h), 1);
    await h.answer(0, action);
    assert.deepEqual([h.text(10), h.text(11)], [text, text]); assert.equal(offered(h), 1);
    h.tool(12); await tick(); assert.deepEqual([h.text(12), offered(h)], [text, 1], 'and the next one');
  }
});

// Coming back to the Mac, or leaving it, doesn't open a second copy of a question.
const DRAG = consent([['drag', 'com.apple.TextEdit'], 'Allow drag?']);
for (const [name, ask, said] of [['an app', (h, id) => { h.js(id); h.engine(card('c' + id, TEXTEDIT)); }, (h, id) => h.action('c' + id)], ['a tool', (h, id) => h.tool(id), (h, id) => h.text(id)]])
  test(`${name}: a retry joins the question that is open, whichever side of the Mac it was asked from`, async t => {
    for (const action of ['accept', 'decline', 'cancel']) for (const back of [true, false]) for (const panel of [true, false]) {
      const label = `${action}, ${back ? 'back at' : 'away from'} the Mac, ${panel ? 'card' : 'form'}`;
      const h = session(t, { panel, idleSeconds: back ? 999 : 0, localTools: DRAG });
      ask(h, 10); await tick(); assert.equal(offered(h), 1, label);
      h.state.idleSeconds = back ? 0 : 999;
      ask(h, 11); await tick(); assert.equal(offered(h), 1, label + ': one question');
      await h.answer(0, action);
      const waited = back ? 11 : 10, yes = name === 'an app' ? 'accept' : 'sent';
      assert.equal(said(h, waited) === yes, action === 'accept', label + ': the answer reaches the one that waits');
      assert.notEqual(said(h, waited), undefined, label);
      h.state.idleSeconds = 0; ask(h, 12); await tick();
      assert.equal(offered(h), action === 'cancel' ? 2 : 1, label + ': one answer is enough');
      assert.equal(said(h, 12) === yes, action === 'accept', label);
    }
  });
test("back at the Mac, Glide's one-request card is replaced, so there is still one", async t => {
  const h = session(t), ask = () => h.relay.clientAppApproval(TEXTEDIT.app, 'Allow TextEdit?', { identity: 'one' });
  assert.equal(await ask(), 'away'); h.state.idleSeconds = 0;
  const second = ask(); await tick();
  assert.deepEqual([offered(h), withdrawn(h)], [2, [h.forms()[0].id]]);
  await h.answer(1); assert.equal(await second, true);
});
test('a call that ends while it waits its turn leaves the open question alone', async t => {
  const h = session(t, { idleSeconds: 0 }), stop = new AbortController();
  const ask = signal => h.relay.clientAppApproval(TEXTEDIT.app, 'Allow TextEdit?', { identity: 'one', signal });
  const first = ask(), second = ask(stop.signal); await tick();
  stop.abort(); await tick();
  assert.equal(await second, false); assert.deepEqual([offered(h), withdrawn(h)], [1, []]);
  await h.answer(0); assert.equal(await first, true);
});
// The answer comes while the retry still reads whether anyone is at the Mac (Astra, 2026-12-24).
test('an answer that comes during the presence read counts for the retry, and one question is asked', async t => {
  for (const panel of [true, false]) for (const action of ['accept', 'decline', 'cancel']) {
    const label = `${panel ? 'card' : 'form'}, ${action}`; let read = () => ({ idleSeconds: 999, locked: false });
    const h = session(t, { panel, remoteApprovals: { presence: async () => read(), catalog: async () => ({ apps: LISTED, defaults: {} }) } });
    h.js(10); await tick(); h.engine(card('a', TEXTEDIT)); await tick(); h.engine({ id: 10, result: { content: [] } }); await tick();
    let back; const held = new Promise(resolve => { back = () => resolve({ idleSeconds: 0, locked: false }); }); read = () => held;
    h.js(11); await tick(); h.engine(card('b', TEXTEDIT)); await tick(); assert.equal(h.action('b'), undefined, label);
    await h.answer(0, action); back(); await tick();
    assert.deepEqual([h.action('b'), offered(h)], action === 'cancel' ? [undefined, 2] : [action, 1], label);
  }
});
test('an approved app is answered without a look at who is there', async t => {
  let read = async () => ({ idleSeconds: 0, locked: false });
  const h = session(t, { remoteApprovals: { presence: () => read(), catalog: async () => ({ apps: LISTED, defaults: {} }) } });
  h.engine(card('a', TEXTEDIT)); await tick(); await h.answer(0);
  read = () => new Promise(() => {}); h.engine(card('b', TEXTEDIT)); await tick(); assert.equal(h.action('b'), 'accept');
});
test('a queued card asks again whether there was a no when its turn comes', async t => {
  const twice = [{ id: TEXTEDIT.app, name: 'TextEdit' }, { id: TEXTEDIT.app, name: 'TextEdit' }];
  for (const options of [{ approvalScope: 'once' }, { apps: twice }]) {
    const h = await overlap(t, { panel: true, idleSeconds: 0, ...options });
    assert.equal(offered(h), 1); await h.answer(0, 'decline');
    assert.deepEqual([h.action('a'), h.action('b'), offered(h)], ['decline', 'decline', 1]);
  }
});
test("a yes to a card whose name isn't the listed app's covers that one request", async t => {
  const other = { app: TEXTEDIT.app, name: 'Other' };
  for (const [name, apps, shape] of [['another name', LISTED, other], ['no list', [], TEXTEDIT], ['two copies with one ID', [...LISTED, ...LISTED], TEXTEDIT]]) for (const panel of [true, false]) {
    const h = session(t, { panel, idleSeconds: 0, apps }), label = `${name}, ${panel ? 'card' : 'form'}`;
    h.js(10); await tick(); h.engine(card('a', shape)); await tick();
    if (panel) assert.equal(h.cards[0].args[1], false, label + ': the card says once');
    await h.answer(0);
    const reply = h.server.find(row => row.id === 'a').result;
    assert.deepEqual([reply.action, reply._meta], ['accept', undefined], label);
    h.engine(card('b', TEXTEDIT)); await tick(); h.engine(card('c', { app: TEXTEDIT.app, name: TEXTEDIT.app })); await tick();
    assert.deepEqual([h.action('b'), h.action('c')], [undefined, undefined], label + ': later cards ask');
  }
});
test('a revoke closes a question asked while away, and the next request gets its own', async t => {
  let revoke;
  const h = session(t, { panel: true, preapproved: { allows: () => false, list: () => [], onRemoved: listener => { revoke = listener; } } });
  h.js(10); await tick(); h.engine(card('a', TEXTEDIT)); await tick();
  h.state.idleSeconds = 0; h.js(11); await tick(); h.engine(card('b', TEXTEDIT)); await tick(); assert.equal(offered(h), 1);
  revoke([TEXTEDIT.app]); await tick(); assert.equal(h.action('b'), 'cancel');
  h.engine(card('c', TEXTEDIT)); await tick(); assert.equal(offered(h), 2);
  await h.answer(0); assert.equal(h.action('c'), undefined, 'the closed one answers nothing');
});
test('the engine can withdraw the request that joined, and the question stays', async t => {
  const h = session(t, { panel: true });
  h.js(10); await tick(); h.engine(card('a', TEXTEDIT)); await tick();
  h.state.idleSeconds = 0; h.js(11); await tick(); h.engine(card('b', TEXTEDIT)); await tick();
  h.engine({ method: 'notifications/cancelled', params: { requestId: 'b' } }); await tick();
  h.engine(card('c', TEXTEDIT)); await tick(); assert.equal(offered(h), 1);
  await h.answer(0); assert.equal(h.action('c'), 'accept'); assert.equal(h.action('b'), undefined);
});

// The Mac's list of apps can take longer than the 1.5 s other parts wait for it. A question about an app waits it out.
const slow = async (t, apps) => {
  let arrive; const list = new Promise(resolve => { arrive = () => { resolve({ apps, defaults: {} }); return tick(); }; });
  const h = session(t, { ...T3, remoteApprovals: { presence: async () => ({ idleSeconds: 600, locked: false }), catalog: () => list } });
  h.js(10); h.js(11); await tick(); h.engine(card('a', TEXTEDIT)); h.engine(card('b', TEXTEDIT));
  await new Promise(resolve => setTimeout(resolve, 1700));
  assert.equal(offered(h), 0, 'nobody is asked before the app is known');
  await arrive();
  return h;
};
test('a slow list of apps: one question once it is in, and its answer lasts', async t => {
  await Promise.all(['accept', 'decline'].map(async action => {
    const h = await slow(t, LISTED); assert.equal(offered(h), 1);
    await h.answer(0, action); h.engine(card('c', TEXTEDIT)); await tick();
    assert.deepEqual([h.action('a'), h.action('b'), h.action('c'), offered(h)], [action, action, action, 1]);
  }));
});
test('two copies with one ID, or another name, get a question for each request', async t => {
  await Promise.all([[...LISTED, ...LISTED], [{ id: TEXTEDIT.app, name: 'Other' }]].map(async apps => {
    const h = await slow(t, apps); assert.equal(offered(h), 2);
    await h.answer(0); assert.deepEqual([h.action('a'), h.action('b')], ['accept', undefined]);
    h.engine(card('c', TEXTEDIT)); await tick(); assert.equal(offered(h), 3);
  }));
});

// D210 (3): a "Don't allow" lasts until the person's next message, on the ChatGPT engine and for sleight's own tools.
const prompt = async h => { h.send({ id: 'message-' + h.client.length, method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_person_prompt: 'composer' } } }); await tick(); };
const engineAsk = (shape = TEXTEDIT) => [(h, id) => { h.js(id); h.engine(card('c' + id, shape)); }, (h, id) => h.action('c' + id), 'decline'];
const toolAsk = localTools => [(h, id) => h.tool(id), (h, id) => h.text(id), 'declined', { localTools }];
for (const [name, [ask, said, no, more]] of [['an app', engineAsk()], ['an app asked about every time', [...engineAsk().slice(0, 3), { approvalScope: 'once' }]], ['an app the list does not have', engineAsk({})],
  ['a tool in an app', toolAsk(DRAG)], ['notifications', toolAsk(consent([['notifications'], 'Allow notifications?']))], ['a one-time question', toolAsk(consent([['fixture'], 'Send this?', { once: true }]))]])
  for (const [host, options] of [["sleight's card", { panel: true, idleSeconds: 0 }], ['a form', { idleSeconds: 0 }]])
    test(`${name}, ${host}: a no holds until the next message, and a dismissal is no answer`, async t => {
      const h = session(t, { ...options, ...more });
      await prompt(h);
      ask(h, 10); await tick(); await h.answer(0, 'cancel');
      ask(h, 11); await tick(); assert.equal(offered(h), 2, 'a dismissed question is asked again'); await h.answer(1, 'decline');
      assert.equal(said(h, 11), no);
      ask(h, 12); await tick(); assert.deepEqual([said(h, 12), offered(h)], [no, 2], 'the same turn');
      h.tool('end', 'turn_ended', { hook_event_name: 'Stop' }); await tick();
      h.engine({ id: h.server.findLast(row => row.method === 'tools/call')?.id, result: { content: [] } }); await tick();
      ask(h, 13); await tick(); assert.deepEqual([said(h, 13), offered(h)], [no, 2], 'and a turn that no message started');
      await prompt(h); ask(h, 14); await tick(); assert.equal(offered(h), 3, 'the message lets it ask');
    });
test('a no while away holds too, and Claude is told that the person declined', async t => {
  const h = session(t, { panel: true });
  h.js(10); await tick(); h.engine(card('a', TEXTEDIT)); await tick(); await h.answer(0, 'decline');
  h.engine({ id: 10, result: { content: [] } }); await tick();
  for (const idleSeconds of [999, 0]) {
    h.state.idleSeconds = idleSeconds; const id = 20 + idleSeconds;
    h.js(id); await tick(); h.engine(card('b' + id, TEXTEDIT)); await tick();
    assert.deepEqual([h.action('b' + id), h.text(id), offered(h)], ['decline', declinedNotice('TextEdit'), 1]);
    h.engine({ id, result: { content: [] } }); await tick();
  }
});
test('a no covers the app at any risk until the next message, over a later Always too, and not another app', async t => {
  const h = session(t, { panel: true, idleSeconds: 0, preapproved: { allows: app => app === 'com.apple.TextEdit' && saved, list: () => [], onRemoved() {} } }); let saved = false;
  h.engine(card('a', TEXTEDIT)); await tick(); await h.answer(0, 'decline');
  h.engine(card('b', { ...TEXTEDIT, risk: 'high' })); await tick(); assert.deepEqual([h.action('b'), offered(h)], ['decline', 1]);
  h.engine(card('c', { app: 'one.twin', name: 'Twin' })); await tick(); assert.equal(offered(h), 2);
  h.engine(card('d', { ...TEXTEDIT, message: 'Confirm this action?' })); await h.answer(1); await tick(); assert.equal(offered(h), 3, "an action's question isn't about the app");
  saved = true; h.engine(card('e', TEXTEDIT)); await tick(); assert.equal(h.action('e'), 'decline', 'D210 (3): until the next message');
});
test("a no holds for a document, a flow exception and sleight's own notification card", async t => {
  const secret = new FlowRules({ version: 1, rules: [{ id: 'private', kind: 'pattern', pattern: 'SECRET', destinations: ['*'] }] });
  let banners = 0;
  const banner = { saved: () => false, save: () => assert.fail('nothing is saved'), present: async () => { banners++; return 'decline'; } };
  const cases = {
    document: [{ approvalScope: 'document' }, h => { h.js(1); h.engine({ id: 1, result: { content: [{ type: 'text', text: 'Window: "a.txt", App: TextEdit\nURL: file:///fixture/a.txt\n1 text area' }] } }); }, 'document_scope', /did not approve this document/],
    'a flow exception': [{ flowRules: secret }, h => h.tool(1, 'js', { code: 'await app.typeText("SECRET")' }), 'flow_exception', /did not allow this transfer/],
    notifications: [{ notificationApproval: banner, localTools: consent([['notifications'], 'Allow notifications?']) }, () => {}, 'fixture', /declined/],
  };
  for (const [name, [options, before, tool, said]] of Object.entries(cases)) {
    const h = session(t, { panel: true, idleSeconds: 0, ...options }), asked = () => name === 'notifications' ? banners : offered(h);
    await prompt(h); before(h); await tick();
    for (const id of [10, 11]) {
      h.tool(id, tool); await tick(); if (h.cards.length && id === 10) await h.answer(0, 'decline');
      assert.match(h.text(id), said, name); assert.equal(asked(), 1, name);
    }
    await prompt(h); h.tool(12, tool); await tick(); assert.equal(asked(), 2, name + ': after a message');
  }
});
test('typed text that waits for the app list is older than a removal', async t => {
  let rows = ['com.apple.TextEdit'], tell;
  const saved = { allows: () => false, onRemoved(listener) { tell = listener; }, list() { if (rows.gone) { rows = []; tell(['com.apple.TextEdit']); } return rows; } };
  const list = Promise.withResolvers(), h = session(t, { panel: true, preapproved: saved, remoteApprovals: { presence: async () => ({ idleSeconds: 0, locked: false }), catalog: () => list.promise } });
  const turn = sleight_turbo => h.send({ id: sleight_turbo.event, method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_turbo } } });
  turn({ event: 'bootstrap' }); await tick();
  turn({ ...JSON.parse(h.text('bootstrap')).sleightTurbo, event: 'begin', turn: 'one', text: 'allow TextEdit', origin: 'composer', turbo: false }); await tick();
  rows.gone = true; // another process took it off the list
  list.resolve({ apps: LISTED, defaults: {} }); await tick();
  assert.deepEqual(h.relay.access.may('com.apple.TextEdit', { risk: 'low' }), {});
});
test('where each action asks, a no still holds until the next message, for the app and its tools', async t => {
  const h = session(t, { panel: true, idleSeconds: 0, approvalScope: 'once', localTools: consent([['select_window', 'TextEdit'], 'Allow it?', { appId: 'com.apple.TextEdit' }]) });
  h.tool(10); await tick(); await h.answer(0, 'decline'); assert.equal(h.text(10), 'declined');
  h.tool(11); await tick(); h.engine(card('a', TEXTEDIT)); await tick(); assert.deepEqual([h.text(11), h.action('a'), offered(h)], ['declined', 'decline', 1]);
  await (await modMessage(h))(); h.engine(card('b', TEXTEDIT)); await tick(); assert.equal(offered(h), 2);
});
test('with the phone\'s rules off the engine keeps a no as well', async t => {
  for (const panel of [true, false]) {
    const h = session(t, { panel, idleSeconds: 0, remoteApprovals: undefined }), shape = { app: 'com.apple.TextEdit', name: 'com.apple.TextEdit' };
    await prompt(h); h.engine(card('a', shape)); await tick(); await h.answer(0, 'decline');
    h.engine(card('b', shape)); await tick(); assert.deepEqual([h.action('b'), offered(h)], ['decline', 1]);
    await prompt(h); h.engine(card('c', shape)); await tick(); assert.equal(offered(h), 2);
  }
});
test("with the phone's rules off there is no list to check a name against, so a yes lasts for the session as before", async t => {
  const h = session(t, { panel: true, remoteApprovals: undefined });
  h.engine(card('a', TEXTEDIT)); await tick(); await h.answer(0);
  h.engine(card('b', TEXTEDIT)); await tick(); assert.deepEqual([h.action('b'), offered(h)], ['accept', 1]);
});
test("a host's own instant no while away is not the person's", async t => {
  const h = session(t, { client: 'codex-mcp-client', answersForms: () => true, panelAsk: () => assert.fail('no panel here') });
  h.engine(card('a', TEXTEDIT)); await tick(); await h.answer(0, 'decline'); h.engine(card('b', TEXTEDIT)); await tick();
  assert.equal(offered(h), 2);
});

// The listed app offers session access. The unlisted app offers a single use, which ends at turn end or revoke.
for (const when of ['turn', 'revoke']) test('only a session form can grant app access after ' + when, async t => {
  for (const shape of [TEXTEDIT, {}]) {
    let revoke; const saved = [];
    const h = session(t, { ...T3, alwaysAllow: (...entry) => saved.push(entry), preapproved: { allows: () => false, list: () => [], onRemoved: listener => { revoke = listener; } } });
    h.js(10); await tick(); h.engine(card('first', shape)); await tick();
    h.engine({ id: 10, result: { isError: true, content: [{ type: 'text', text: 'timed out' }] } }); await tick();
    if (when === 'turn') h.tool('end', 'turn_ended', { hook_event_name: 'Stop' }); else revoke([shape.app ?? 'com.fixture.Unlisted']);
    await tick(); await h.answer(0);
    h.js(20); await tick();
    for (const [id, change] of [['app', { app: 'one.twin', name: 'Twin' }], ['risk', { ...shape, risk: 'high' }], ['action', { ...shape, message: 'Confirm this action?' }], ['connector', { ...shape, message: 'Pay $20?' }]]) {
      h.engine(card(id, change)); await tick();
      assert.notEqual(h.action(id), 'accept', `${when}: ${id}`);
    }
    h.engine(card('same', shape)); await tick();
    if (shape === TEXTEDIT) assert.equal(h.action('same'), 'accept');
    else {
      assert.equal(h.action('same'), undefined);
      assert.equal(h.forms().at(-1).id, 'same');
    }
    assert.deepEqual(saved, []);
  }
});

// Glide keeps its own answers. A "Don't allow" lasts until the person's next message, and a yes for the session.
const glide = { skip: replWorkerSkip, timeout: 20000 };
const open = async f => plain((await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' })).result);
const message = f => f.call('turn_ended', { sleight_person_prompt: 'composer' }, MOD_META);
const endTurn = f => f.call('turn_ended', { hook_event_name: 'Stop' }, MOD_META);
test("Glide: a no lasts until the person's next message", glide, async t => {
  const answers = ['decline', 'accept'], f = await parityRuntime(t, { ask: async () => answers.shift() ?? 'decline' });
  await message(f);
  assert.match(await open(f), /app access was declined\. Stop/); assert.equal(f.cards.length, 1);
  assert.match(await open(f), /app access was declined/); assert.equal(f.cards.length, 1, 'the same turn does not ask again');
  await endTurn(f);
  assert.match(await open(f), /app access was declined/); assert.equal(f.cards.length, 1, 'nor one that no message started');
  await message(f);
  assert.match(await open(f), /standard window/); assert.equal(f.cards.length, 2, 'the message lets it ask');
  await message(f); await endTurn(f); await message(f);
  assert.match(await open(f), /standard window/); assert.equal(f.cards.length, 2, 'and a yes stays for the session');
});
test('Glide: where the host never says that the person wrote, the end of the turn counts', glide, async t => {
  const f = await parityRuntime(t, { ask: async () => 'decline' });
  await open(f); await open(f); assert.equal(f.cards.length, 1);
  await endTurn(f); await open(f); assert.equal(f.cards.length, 2);
});
test("every host's sign of a new message, or else its turn's end, ends a no", async t => {
  for (const [name, setup, options] of [['Claude Code', modMessage, {}], ['Codex', codexMessage, { client: 'codex-mcp-client', version: '0.160.0', modHost: () => false }],
    ['30 idle seconds', idleTurn, { client: 'plain-client', modHost: () => false, idleTurnEndMs: 40 }]]) {
    const h = session(t, { ...options, localTools: consent([['drag', 'com.apple.TextEdit'], 'Allow drag?']) }), next = await setup(h);
    h.relay.access.no('one.twin'); h.tool(10); await tick(); assert.equal(h.relay.access.may('one.twin').no, true, name);
    await next(); assert.equal(h.relay.access.may('one.twin').no, undefined, name);
  }
});
test("a model's own turn_ended doesn't clear a no, and the host's hook does", async t => {
  const codex = { client: 'codex-mcp-client', version: '0.160.0', modHost: () => false }, thread = { threadId: '019a0000-0000-7000-8000-000000000001' };
  for (const [name, options, _meta, clears] of [["Codex's Stop hook", codex, thread, 1], ['a model in Codex', codex, { ...thread, callId: 'call-1' }, 0], ['a model in Codex, no data', codex, undefined, 0],
    ['a model in another host', { client: 'cursor-vscode', modHost: () => false }, thread, 0], ['the mod', {}, MOD_META, 1], ['a call past the mod', {}, undefined, 0]]) {
    const h = session(t, options); h.relay.access.no('one.twin');
    h.send({ id: 'end', method: 'tools/call', params: { name: 'turn_ended', arguments: { hook_event_name: 'Stop' }, ..._meta ? { _meta } : {} } }); await tick();
    assert.equal(h.relay.access.may('one.twin').no, clears ? undefined : true, name);
  }
});
test('Glide: an app saved with Always after a no opens at the next message', glide, async t => {
  const list = new PreapprovedApps({ version: 1, apps: [] });
  const f = await parityRuntime(t, { ask: async () => 'decline', approvalStorage: { load: () => list, live: () => list, add: () => assert.fail('nothing is saved') } });
  await message(f); await open(f); assert.equal(f.cards.length, 1);
  list.add('com.apple.TextEdit', 'high', { launchTeam: 'apple' });
  await message(f);
  assert.match(await open(f), /standard window/); assert.equal(f.cards.length, 1);
});
