// A yes a person gives is always used, or its card is never offered (hot200, 2026-12-23). In T3 the form was approved four
// times for Safari and every yes was dropped, because sleight had already refused the call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { card, codexMessage, consent, idleTurn, modMessage, offered, session, tick } from './fixtures/approval-session.mjs';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { callLocalTool, prepareOpenFile } from '../plugins/sleight/lib/launch.mjs';
import { FlowRules } from '../plugins/sleight/lib/flow-rules.mjs';
import { physicalApprovalNotice, noPromptNotice, notOfferedNotice, unansweredNotice } from '../plugins/sleight/lib/remote-approvals.mjs';

for (const [name, shape] of [['an app that is not in the list', {}], ['a name that does not match the card', { app: 'com.apple.TextEdit', name: 'Mail' }]])
  test(`away: a late yes in the terminal's form counts once for the same request, ${name}`, async t => {
    const h = session(t);
    h.js(10); await tick(); h.engine(card('first', shape)); await tick();
    assert.equal(h.action('first'), 'decline'); assert.equal(h.text(10), physicalApprovalNotice);
    await h.answer(0);
    h.engine(card('retry', shape)); await tick();
    assert.equal(h.action('retry'), 'accept', 'the yes is used');
    assert.equal(offered(h), 1);
    h.engine(card('third', shape)); await tick();
    assert.notEqual(h.action('third'), 'accept', 'and used up');
    assert.equal(offered(h), 2);
  });
// Such a yes couldn't be kept, because equal words don't prove the same request (LAWS D210, and 1.6.8's d9f8368ac).
test("away: sleight's own card opens for the session only, and Claude is told to try again at the Mac", async t => {
  const app = { app: 'com.apple.TextEdit', name: 'TextEdit' };
  for (const [name, shape, options, opens] of [['app access', app, {}, true], ['an app that is not in the list', {}, {}, false], ['app access asked every time', app, { approvalScope: 'once' }, false],
    ['an action', { ...app, message: 'Confirm this action?' }, {}, false], ['a saved approval whose audit fails', app, { preapproved: { allows: () => true, list: () => [app.app] }, grantAudit() { throw Error('audit'); } }, false]]) {
    const h = session(t, { panel: true, ...options });
    h.js(10); await tick(); h.engine(card('q', shape)); await tick();
    assert.equal(offered(h), Number(opens), name); assert.equal(h.action('q'), 'decline', name);
    assert.equal(h.text(10), opens ? physicalApprovalNotice : notOfferedNotice, name);
    h.engine({ id: 10, result: { content: [] } }); await tick();
    h.state.idleSeconds = 0; h.engine(card('again', shape)); await tick();
    assert.equal(offered(h), 1, name + (opens ? ': the open question is still the one' : ': it asks once somebody is there'));
  }
});
// The card carries the app's ID, so another app with the same name doesn't make it unclear.
test('a yes for one of two apps with one name lasts for the session, and covers that one only', async t => {
  const asked = h => h.cards[0]?.args[0] ?? h.forms()[0].params.message;
  for (const idleSeconds of [0, 999]) for (const panel of [true, false]) {
    const h = session(t, { idleSeconds, panel }), shape = { app: 'one.twin', name: 'Twin' };
    h.engine(card('first', shape)); await tick();
    assert.equal(asked(h), 'Allow Computer Use to use "Twin (one.twin)"?', 'the question says which one');
    await h.answer(0);
    for (const id of ['second', 'third']) { h.engine(card(id, shape)); await tick(); assert.equal(h.action(id), 'accept', id); }
    assert.equal(offered(h), 1);
    h.engine(card('other', { app: 'two.twin', name: 'Twin' })); await tick();
    assert.notEqual(h.action('other'), 'accept', 'the other Twin asks');
  }
});
test('two installed copies with one ID keep a yes to one request', async t => {
  const h = session(t, { apps: [{ id: 'one.copy', name: 'Copy' }, { id: 'one.copy', name: 'Copy' }] }), shape = { app: 'one.copy', name: 'Copy' };
  h.engine(card('first', shape)); await tick(); await h.answer(0);
  h.engine(card('retry', shape)); await tick(); assert.equal(h.action('retry'), 'accept');
  h.engine(card('third', shape)); await tick(); assert.notEqual(h.action('third'), 'accept');
});
test('the form goes out before the call ends, because Claude Code cancels one that arrives after it', async t => {
  const h = session(t);
  h.js(10); await tick(); h.engine(card('first')); await tick();
  const at = found => h.client.findIndex(found);
  assert.ok(at(row => row.method === 'elicitation/create') < at(row => row.id === 10), 'form first');
});
test('a tool that cannot act on one exact app gets no saved approval by name', async t => {
  const preapproved = { allows: app => app === 'com.apple.TextEdit', list: () => ['com.apple.TextEdit'], onRemoved() {} }, audited = [];
  const h = session(t, { panel: true, idleSeconds: 0, preapproved, grantAudit: grant => audited.push(grant), localTools: consent([['drag', 'TextEdit'], 'Allow it?', { appId: 'com.apple.TextEdit' }]) });
  h.tool(10); await tick();
  assert.equal(h.cards.length, 1); assert.deepEqual(audited, []);
});
test('open_file asks about the app that macOS will open, saved under its ID', async t => {
  const seen = [], approve = async (...ask) => { seen.push(await ask[2]?.appId); return false; };
  await prepareOpenFile(file('/tmp/a.txt'), approve, { resolve: async () => 'com.apple.TextEdit' }).approval;
  await callLocalTool('open_file', file('/tmp/a.txt'), approve, async () => assert.fail('nothing may run'), undefined, undefined,
    { internal: true, blocked: () => undefined, resolve: async () => 'com.apple.TextEdit' });
  assert.deepEqual(seen, ['com.apple.TextEdit', 'com.apple.TextEdit']);
});
test('a late yes covers the same app ID, tool, target, risk and text, and nothing else', async t => {
  for (const change of [{ app: 'com.fixture.Other' }, { tool: 'press_key' }, { target: { key: 'Return' } }, { risk: 'high' }, { name: 'Other' }, { message: 'Allow Computer Use to use "Unlisted"? Pay $20.' }]) {
    const h = session(t);
    h.engine(card('first')); await tick(); await h.answer(0);
    h.engine(card('other', change)); await tick();
    assert.notEqual(h.action('other'), 'accept', JSON.stringify(change));
  }
});
test('a Stop voids a late yes', async t => {
  // On the Mac card too, for an app whose yes would last for the session. The Stop can't close that card.
  for (const [when, shape, panel] of [['before the yes'], ['before the yes', { app: 'com.apple.TextEdit', name: 'TextEdit' }, true], ['after the yes'], ['no Stop']]) {
    const h = session(t, { panel });
    h.js(10); await tick(); h.engine(card('first', shape)); await tick();
    h.engine({ id: 10, result: { content: [] } }); await tick();
    if (when !== 'before the yes') await h.answer(0);
    if (when !== 'no Stop') {
      h.tool('stop', 'turn_ended', { sleight_stop: true }); await tick();
      h.engine({ id: h.server.at(-1).id, result: { content: [] } }); await tick();
      assert.ok(h.text('stop') !== undefined || h.client.some(row => row.id === 'stop'), 'stopped');
      if (when === 'before the yes') await h.answer(0);
      h.send({ id: 'resume', method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_resume: true } } }); await tick();
    }
    h.js(20); await tick(); h.engine(card('retry', shape)); await tick();
    assert.equal(h.action('retry'), when === 'no Stop' ? 'accept' : 'decline', when);
  }
});
test('a late no, a cancel and a revoke leave nothing behind', async t => {
  let revoke;
  const preapproved = { allows: () => false, list: () => [], onRemoved: listener => { revoke = listener; } };
  for (const end of ['decline', 'cancel', 'revoke']) {
    const h = session(t, { preapproved });
    h.engine(card('first')); await tick(); await h.answer(0, end === 'revoke' ? 'accept' : end);
    if (end === 'revoke') revoke(['com.fixture.Unlisted']);
    h.engine(card('retry')); await tick();
    assert.notEqual(h.action('retry'), 'accept', end);
  }
});
test('identical pending cards share one form, so no second yes is lost', async t => {
  for (const shape of [{}, { app: 'com.apple.TextEdit', name: 'TextEdit' }]) {
    const h = session(t, {});
    h.engine(card('a', shape)); await tick(); h.engine(card('b', shape)); await tick();
    assert.equal(h.forms().length, 1);
    await h.answer(0, 'cancel');
    h.engine(card('c', shape)); await tick();
    assert.equal(h.forms().length, 2, 'a closed form is offered again');
  }
});
test('a warned app is asked about while away only where the yes would count', async t => {
  for (const [shape, form] of [[{ app: 'com.apple.Terminal', name: 'Terminal' }, true], [{ app: 'com.openai.fixture', name: 'Unlisted' }, false]])
    for (const panel of [true, false]) {
      const h = session(t, { panel, engineForbiddenTargets: true });
      h.js(10); await tick(); h.engine(card('first', shape)); await tick();
      assert.equal(offered(h), Number(form), shape.app);
      assert.equal(h.text(10), form ? physicalApprovalNotice : notOfferedNotice);
      if (!offered(h)) continue;
      await h.answer(0); h.engine(card('retry', shape)); await tick();
      assert.equal(h.action('retry'), 'accept', shape.app + ' panel=' + panel);
    }
});
test('scope once: nothing opens to an empty desk', async t => {
  for (const panel of [true, false]) {
    const h = session(t, { panel, approvalScope: 'once' });
    h.js(10); await tick(); h.engine(card('first', { app: 'com.apple.TextEdit', name: 'TextEdit' })); await tick();
    assert.equal(offered(h), 0); assert.equal(h.text(10), notOfferedNotice);
  }
});
test('an answer that comes after the engine\'s call has ended is kept for the retry', async t => {
  for (const panel of [false, true]) {
    const h = session(t, { panel, idleSeconds: 0 });
    h.js(10); await tick(); h.engine(card('first')); await tick();
    h.engine({ id: 10, result: { isError: true, content: [{ type: 'text', text: 'timed out' }] } }); await tick();
    await h.answer(0);
    h.js(11); await tick(); h.engine(card('retry')); await tick();
    assert.equal(h.action('retry'), 'accept', 'panel=' + panel);
    const live = session(t, { panel, idleSeconds: 0 });
    live.js(10); await tick(); live.engine(card('first')); await tick(); await live.answer(0);
    assert.equal(live.action('first'), 'accept');
    live.engine(card('second')); await tick();
    assert.equal(live.action('second'), undefined, 'a yes the engine got is not kept as well');
  }
});

const perApp = (tool, options = {}) => [[tool, 'com.apple.TextEdit'], `Allow Claude to use ${tool} in TextEdit?`, options];
for (const tool of ['open_file', 'drag', 'menu_bar']) test('away: a late yes to the session ask of ' + tool + ' lasts for the session', async t => {
  const h = session(t, { localTools: consent(perApp(tool)) });
  h.tool(10); await tick();
  assert.equal(h.text(10), physicalApprovalNotice);
  await h.answer(0);
  for (const id of [11, 12]) { h.tool(id); await tick(); assert.equal(h.text(id), 'sent'); }
  assert.equal(h.forms().length, 1);
});
test('away: what only a press at the Mac may answer is not sent to the host', async t => {
  for (const [name, args] of [['notifications', [['notifications'], 'Allow Claude to read and use your notifications?', {}]],
    ['hover', perApp('hover')], ['a warned app', perApp('open_file', { appWarning: 'This app could be dangerous.' })]]) {
    for (const hostShowsForms of [false, true]) {
      const h = session(t, { hostShowsForms, localTools: consent(args) });
      h.tool(10); await tick();
      assert.equal(h.forms().length, 0, name);
      assert.equal(h.text(10), notOfferedNotice, name);
    }
    const mac = session(t, { panel: true, localTools: consent(args) });
    mac.tool(10); await tick();
    assert.equal(mac.text(10), physicalApprovalNotice, name + ': sleight\'s own card is up on the Mac');
    await mac.answer(0); mac.tool(11); await tick();
    assert.equal(mac.text(11), 'sent', name + ': and its answer counts');
  }
  const none = session(t, { capabilities: {}, localTools: consent(perApp('drag')) });
  none.tool(10); await tick();
  assert.equal(none.text(10), noPromptNotice);
});
test('a one-time question sends no form away from the Mac, and asks there', async t => {
  for (const hostShowsForms of [true, false]) {
    const h = session(t, { hostShowsForms, localTools: consent([['fixture'], 'Send A?', { once: true }]) });
    h.tool(10); await tick();
    assert.equal(offered(h), 0); assert.equal(h.text(10), notOfferedNotice);
    h.state.idleSeconds = 0; h.tool(11); await tick(); await h.answer(0);
    assert.equal(h.text(11), 'sent');
  }
});

test('a form that times out is withdrawn from the host', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = session(t, { idleSeconds: 0, localTools: consent(perApp('drag')) });
  h.tool(10); await tick();
  const { id } = h.forms()[0];
  t.mock.timers.tick(300000); await tick();
  assert.ok(h.client.some(row => row.method === 'notifications/cancelled' && row.params.requestId === id));
  assert.equal(h.text(10), unansweredNotice, 'nobody answered, so nobody refused');
  h.tool(11); await tick(); await h.answer(1, 'decline');
  assert.equal(h.text(11), 'declined', 'a no is still called one');
});

test('T3: only a Claude Code client waits on the form', async t => {
  const shape = { app: 'com.apple.TextEdit', name: 'TextEdit' };
  for (const [client, waits] of [['claude-code', true], ['codex-mcp-client', false], ['claude-code-lookalike', false]]) {
    const h = session(t, { hostShowsForms: true, client });
    h.js(10); await tick(); h.engine(card('first', shape)); await tick();
    assert.equal(h.text(10) === undefined, waits, client);
  }
});
test('T3: nobody is told to type allow <app>, in the refusal or up front', async t => {
  for (const hostShowsForms of [true, false]) {
    const h = session(t, { hostShowsForms, panel: true }), shape = { app: 'com.apple.TextEdit', name: 'TextEdit' };
    const turn = (id, sleight_turbo) => h.send({ id, method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_turbo } } });
    turn('boot', { event: 'bootstrap' }); await tick();
    const envelope = JSON.parse(h.text('boot')).sleightTurbo;
    turn('begin', { ...envelope, event: 'begin', turn: 'one', text: 'open TextEdit', origin: 'bridge', turbo: false }); await tick();
    assert.equal(/reply: allow/.test(h.text('begin')), !hostShowsForms);
    h.js(10); await tick(); h.engine(card('first', shape)); await tick();
    assert.equal(/reply: allow/.test(h.text(10)), !hostShowsForms);
  }
});

// The launcher asks the same question for every file and menu choice in an app (Astra, 2026-12-23). So its own questions and
// arguments run here, and only the operation itself is left out.
const launcherTools = { tools: ['open_file', 'drag', 'menu_bar', 'notifications'].map(name => ({ name, inputSchema: { type: 'object' } })),
  call: async (name, args, approve) => {
    let allowed;
    await callLocalTool(name, args, async (...ask) => { allowed = await approve(...ask); return false; }, async () => assert.fail('nothing may run'),
      undefined, undefined, { internal: true });
    return { content: [{ type: 'text', text: allowed ? 'sent' : 'declined' }] };
  } };
const once = (t, options) => session(t, { panel: true, approvalScope: 'once', localTools: launcherTools, ...options });
// The launcher looks the app up in a process of its own, which took over a second on a busy Mac.
const answered = async (h, id) => { for (let n = 0; h.text(id) === undefined && n < 2000; n++) await new Promise(resolve => setTimeout(resolve, 5)); return h.text(id); };
const file = path => ({ app: 'TextEdit', path }), endTurn = { hook_event_name: 'Stop' };
test("Glide's app card: a late yes is for the same question about the same process", async t => {
  const h = session(t), ask = (message, identity) => h.relay.clientAppApproval('com.apple.TextEdit', message, { identity });
  assert.equal(await ask('Open a.txt in TextEdit?', 'one'), 'away'); await h.answer(0);
  assert.equal(await ask('Open b.txt in TextEdit?', 'one'), 'away', 'another file');
  assert.equal(await ask('Open a.txt in TextEdit?', 'two'), 'away', 'another process');
  assert.equal(await ask('Open a.txt in TextEdit?', 'one'), true);
  assert.equal(await ask('Open a.txt in TextEdit?', 'one'), 'away', 'one time');
});
test('Allow once: no card opens for any of the launcher\'s questions while nobody is there', async t => {
  for (const [tool, args] of [['open_file', file('/tmp/a.txt')], ['menu_bar', { app: 'Clock', op: 'choose', path: ['Start'] }], ['drag', { app: 'TextEdit', from: [1, 2], to: [3, 4] }], ['menu_bar', { app: 'Clock', op: 'press', element: 3 }],
    ['notifications', { op: 'press', banner: 0, button: 'Close' }]]) {
    const h = once(t);
    h.tool(10, tool, args);
    assert.equal(await answered(h, 10), notOfferedNotice, tool); assert.equal(offered(h), 0, tool);
    h.state.idleSeconds = 0; h.tool(11, tool, args);
    for (let n = 0; !h.cards.length && h.text(11) === undefined && n < 2000; n++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(h.cards.length, 1, `${tool} asks at the Mac: ${h.text(11)}`);
    await h.answer(0);
    assert.equal(await answered(h, 11), 'sent', tool + ' at the Mac still works');
  }
});
// The one answer sleight keeps for a single request: Glide's app card, which stands for one process and signer.
const glide = h => h.relay.clientAppApproval('com.apple.TextEdit', 'Allow TextEdit?', { identity: 'one' });
const closed = h => h.client.some(row => row.method === 'notifications/cancelled' && row.params.requestId === h.forms()[0].id);
test("a late yes to Glide's app card ends with the turn, a Stop and a revoke, before or after the tap", async t => {
  let revoke;
  const preapproved = { allows: () => false, list: () => [], onRemoved: listener => { revoke = listener; } };
  const ends = { turn: async h => { h.tool('end', 'turn_ended', endTurn); await tick(); }, revoke: async () => { revoke(['com.fixture.Other']); await tick(); },
    Stop: async h => { h.tool('stop', 'turn_ended', { sleight_stop: true }); await tick(); h.engine({ id: h.server.at(-1).id, result: { content: [] } }); await tick();
      h.send({ id: 'resume', method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_resume: true } } }); await tick(); } };
  for (const [name, end] of Object.entries(ends)) for (const tapped of [true, false]) {
    const h = session(t, { preapproved });
    assert.equal(await glide(h), 'away'); assert.equal(closed(h), false);
    if (tapped) await h.answer(0);
    await end(h);
    if (!tapped) { assert.equal(closed(h), true, name + ' closes the open form'); await h.answer(0); }
    assert.notEqual(await glide(h), true, `${name}, tapped first: ${tapped}`);
  }
});
test('a session answer outlives the turn, and a revoke closes its open form', async t => {
  let revoke;
  const preapproved = { allows: () => false, list: () => [], onRemoved: listener => { revoke = listener; } };
  const h = session(t, { localTools: launcherTools, preapproved });
  h.tool(10, 'open_file', file('/tmp/a.txt')); await tick(); h.tool('end', 'turn_ended', endTurn); await tick();
  await h.answer(0); h.tool(11, 'open_file', file('/tmp/b.txt')); await tick();
  assert.equal(h.text(11), 'sent');
  const r = session(t, { localTools: launcherTools, preapproved });
  r.tool(10, 'open_file', file('/tmp/a.txt')); await tick(); revoke(['com.fixture.Other']); await tick();
  assert.ok(r.client.some(row => row.method === 'notifications/cancelled' && row.params.requestId === r.forms()[0].id));
  await r.answer(0); r.tool(11, 'open_file', file('/tmp/a.txt')); await tick();
  assert.notEqual(r.text(11), 'sent');
});

// The answers sleight keeps itself, outside the app approvals.
const reading = (h, id, header, code = 'let app = await cua.getApp("TextEdit")') => {
  h.send({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } });
  h.engine({ id, result: { content: [{ type: 'text', text: header }] } });
};
const reached = (h, id) => h.server.some(row => row.id === id && row.method === 'tools/call');
test('a flow exception opens nothing while nobody is there, and allows one retry at the Mac', async t => {
  for (const panel of [true, false]) for (const other of [false, true]) {
    const h = session(t, { panel, flowRules: new FlowRules({ version: 1, rules: [{ id: 'private', kind: 'pattern', pattern: 'SECRET', destinations: ['*'] }] }) });
    const type = (id, text = 'SECRET') => h.tool(id, 'js', { code: `await app.typeText("${text}")` });
    type(1); h.tool(2, 'flow_exception'); await tick();
    assert.equal(offered(h), 0); assert.equal(h.text(2), notOfferedNotice);
    h.state.idleSeconds = 0; h.tool(3, 'flow_exception'); await tick(); await h.answer(0);
    assert.match(h.text(3), /allowed one identical retry/);
    if (other) { type(5, 'SECRET too'); await tick(); }
    type(4); await tick();
    assert.equal(reached(h, 4), !other, 'another call in between cancels it, as the card says');
    if (!reached(h, 4)) continue;
    h.engine({ id: 4, result: { content: [{ type: 'text', text: 'Window: "T", App: TextEdit\n0 standard window T' }] } }); await tick();
    type(6); await tick(); assert.equal(reached(h, 6), false, 'one retry');
  }
});
test('document scope: the Mac card\'s late yes counts, and a host is sent no form', async t => {
  for (const panel of [true, false]) {
    const h = session(t, { panel, approvalScope: 'document' });
    reading(h, 1, 'Window: "a.txt", App: TextEdit\nURL: file:///fixture/a.txt\n1 text area'); await tick();
    h.tool(2, 'document_scope'); await tick();
    assert.equal(h.text(2), panel ? physicalApprovalNotice : notOfferedNotice);
    assert.equal(offered(h), Number(panel));
    if (panel) await h.answer(0);
    h.tool(3, 'js', { code: 'await app.typeText("hello")' }); await tick();
    assert.equal(reached(h, 3), panel);
    // The engine's card during the read that identifies the document covers that one read.
    const read = session(t, { panel, approvalScope: 'document' });
    read.js(11); await tick(); read.engine(card('c1', { app: 'com.apple.TextEdit', name: 'TextEdit' })); await tick();
    assert.notEqual(read.action('c1'), 'accept'); assert.equal(offered(read), 0);
  }
});
test('a change review is not offered to an empty desk', async t => {
  const folder = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-late-review-')))), path = join(folder, 'a.txt');
  const header = `Window: "a.txt", App: TextEdit\nURL: ${pathToFileURL(path).href}\n1 text area`;
  const h = session(t, { changeReview: true });
  writeFileSync(path, 'before\n');
  reading(h, 1, header); await tick();
  h.tool(2, 'js', { code: 'await app.typeText("hello")' }); await tick();
  writeFileSync(path, 'after\n'); h.engine({ id: 2, result: { content: [{ type: 'text', text: header }] } }); await tick();
  h.tool(3, 'review_changes', { op: 'review' }); await tick();
  assert.equal(h.forms().length, 0); assert.equal(h.text(3), notOfferedNotice);
  h.state.idleSeconds = 0;
  h.tool(4, 'review_changes', { op: 'review' }); await tick();
  assert.equal(h.forms().length, 1, 'and it is offered once somebody is there');
});

// A host that sends no hook ends its turn some other way (security review, 2026-12-23).
test("a late yes to Glide's app card ends where the next turn starts, in every kind of host", async t => {
  for (const [name, setup, options] of [['a new message in Claude Code', modMessage, {}], ['a new message in Codex', codexMessage, { client: 'codex-mcp-client', version: '0.160.0', modHost: () => false }],
    ['30 idle seconds elsewhere', idleTurn, { client: 'plain-client', modHost: () => false, idleTurnEndMs: 40 }]]) for (const tapped of [true, false]) {
    const h = session(t, { localTools: launcherTools, ...options }), next = await setup(h);
    h.tool(10, 'open_file', file('/tmp/none.txt')); await answered(h, 10); // a used turn, so that its idle end comes
    const form = h.forms().length;
    assert.equal(await glide(h), 'away');
    const { id } = h.forms()[form], gone = () => h.client.some(row => row.method === 'notifications/cancelled' && row.params.requestId === id);
    if (tapped) await h.answer(form);
    await next();
    if (!tapped) assert.equal(gone(), true, name + ' closes the open form');
    assert.notEqual(await glide(h), true, `${name}, tapped first: ${tapped}`);
  }
});

const HOST = { client: 'codex-mcp-client', answersForms: () => true, panelAsk: () => assert.fail('no question here is for the panel') };
test('a host that answers by itself: its yes is used at once, and its no leaves no card to go to', async t => {
  const answer = async (h, action) => { for (let n = 0; !h.forms().length && n < 50; n++) await tick(); await h.answer(h.forms().length - 1, action); };
  const listed = session(t, HOST), shape = { app: 'com.apple.TextEdit', name: 'TextEdit' };
  listed.js(10); await tick(); listed.engine(card('a', shape)); await answer(listed);
  assert.equal(listed.action('a'), 'accept'); assert.equal(listed.text(10), undefined, 'the call goes on');
  const unlisted = session(t, HOST);
  unlisted.js(10); await tick(); unlisted.engine(card('a')); await tick();
  assert.equal(unlisted.forms().length, 0, 'a yes to it could not be kept'); assert.equal(unlisted.text(10), notOfferedNotice);
  const tool = session(t, { ...HOST, localTools: consent(perApp('drag')) });
  tool.tool(10); await answer(tool); assert.equal(tool.text(10), 'sent');
  for (const action of ['decline', 'cancel']) {
    const h = session(t, { ...HOST, localTools: consent(perApp('drag')) });
    h.js(10); await tick(); h.engine(card('a', shape)); await answer(h, action);
    assert.equal(h.text(10), unansweredNotice, action);
    h.tool(11); await tick(); await h.answer(1, action); assert.equal(h.text(11), unansweredNotice, action);
  }
});
