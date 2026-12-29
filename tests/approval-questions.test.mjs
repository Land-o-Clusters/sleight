import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { parityRuntime } from './fixtures/gpm7-runtime.mjs';
import { card, session, tick, consent, catalog } from './fixtures/approval-session.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { prepareOpenFile, callLocalTool } from '../plugins/sleight/lib/launch.mjs';

const app = { app: 'com.apple.TextEdit', name: 'TextEdit' };
const action = { ...app, message: 'Confirm this action?' };
const payment = { ...app, message: 'Confirm this payment?' };
const offline = { remoteApprovals: undefined, idleSeconds: 0 };
const cancel = (h, requestId) => h.engine({ method: 'notifications/cancelled', params: { requestId } });
const flow = h => h.client.flatMap(row => row.method === 'notifications/cancelled' ? ['cancel ' + row.params.requestId]
  : row.method === 'elicitation/create' ? ['form ' + row.id] : []);

test('a high-risk app yes cannot confirm a low-risk action, with remote approvals off or on', async t => {
  for (const remote of [offline, { idleSeconds: 0 }]) {
    const h = session(t, { panel: true, ...remote });
    h.js(10); await tick();
    h.engine(card('a', { ...app, risk: 'high' })); await tick(); await h.answer(0);
    assert.equal(h.action('a'), 'accept');
    h.engine(card('b', action)); await tick();
    assert.deepEqual([h.cards.length, h.action('b')], [2, undefined]);
    await h.answer(1, 'decline');
    assert.equal(h.action('b'), 'decline');
    h.engine(card('c', app)); await tick();
    assert.equal(h.action('c'), 'accept');
  }
});

for (const remote of [false, true]) test('an action uses the approved document and cannot switch apps, remote = ' + remote, async t => {
  const h = session(t, { ...remote ? { idleSeconds: 0 } : offline, approvalScope: 'document', panel: true });
  h.tool(10, 'js', { code: 'let app = await cua.getApp("TextEdit")' }); await tick();
  h.engine(card('read', app)); await tick(); await h.answer(0);
  h.engine({ id: 10, result: { content: [{ type: 'text', text: 'Window: "a.txt", App: TextEdit\nURL: file:///fixture/a.txt\n1 text area' }] } });
  await tick(); h.tool(11, 'document_scope'); await tick(); await h.answer(1);
  h.tool(12, 'js', { code: 'await app.typeText("hello")' }); await tick();
  h.engine(card('action', action)); await tick();
  assert.equal(h.action('action'), 'accept');
  assert.equal(h.server.find(m => m.id === 'action').result._meta?.persist, undefined);
  h.engine(card('other', { ...action, app: 'one.twin' })); await tick();
  assert.equal(h.action('other'), 'decline');
  assert.equal(h.cards.length, 2);
});

test('a payment queued behind app access has its own answer and never offers Always', async t => {
  const h = session(t, { ...offline, panel: true, alwaysAllow: () => assert.fail() });
  h.engine(card('a', app)); h.engine(card('b', payment)); await tick();
  await h.answer(0);
  assert.equal(h.cards.length, 2);
  assert.equal(h.cards[1].args[1], false);
  assert.ok(!h.cards[1].args[2]?.always);
  await h.answer(1);
  assert.deepEqual(h.server.find(m => m.id === 'b').result, { action: 'accept', content: {} });
});

for (const panel of [true, false]) test('a one-time yes cannot answer app access, panel = ' + panel, async t => {
  const h = session(t, { ...offline, panel });
  h.engine(card('a', action)); await tick(); await h.answer(0);
  assert.equal(h.action('a'), 'accept');
  assert.equal(h.server.find(m => m.id === 'a').result._meta?.persist, undefined);
  h.engine(card('b', app)); await tick();
  assert.equal(h.action('b'), undefined);
  assert.equal(h.cards.length + h.forms().length, 2);
});

test('a saved app row cannot answer an action with no persistence options', async t => {
  const h = session(t, { ...offline, panel: true, preapproved: { allows: () => true, list: () => [], onRemoved() {} } });
  h.engine(card('a', { ...action, persist: [] })); await tick();
  assert.deepEqual([h.cards.length, h.action('a')], [1, undefined]);
});

test('an open_file question follows the resolved app, even across a change of presence', async t => {
  for (const same of [false, true]) {
    let id = 'one.twin';
    const grants = [];
    const h = session(t, { localTools: consent(() => {
      const grant = {};
      grants.push(grant);
      return [['open_file', 'Twin'], 'Allow opening files in Twin?', { appId: Promise.resolve(id), grant }];
    }) });
    h.tool(10); await tick();
    assert.equal(h.forms().length, 1);
    assert.notEqual(h.text(10), 'sent');
    h.state.idleSeconds = 0;
    if (!same) id = 'two.twin';
    h.tool(11); await tick();
    await h.answer(0);
    assert.equal(h.relay.access.may('one.twin', { what: 'open_file', risk: 'high' }).yes, true);
    assert.equal(h.relay.access.may('two.twin', { what: 'open_file', risk: 'high' }).yes, undefined);
    if (!same) {
      assert.deepEqual([h.text(11), grants[1].appId], [undefined, undefined]);
      await h.answer(1);
    }
    assert.equal(h.forms().length, same ? 1 : 2);
    assert.deepEqual([h.text(11), grants[1].appId], ['sent', id]);
  }
});

test('open_file starts only the bundle that got its own yes, even if the name changes again', async t => {
  let id = 'one.twin';
  const sent = [], blocked = () => undefined;
  const h = session(t, { openFast: true,
    inputLease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
    localTools: { tools: [{ name: 'open_file', inputSchema: { type: 'object' } }],
      target: async () => { throw Error('launch it first'); },
      prepareOpen: (args, approve) => prepareOpenFile(args, approve, { resolve: async () => id, blocked }),
      call: (name, args, approve, run, target, prepared, opts) => callLocalTool(name, args, approve, run, target,
        { ...prepared, hasDocument: async () => false, exec: async (_, argv) => { sent.push(argv[2]); } }, { ...opts, blocked })
    } });
  const open = n => h.tool(n, 'open_file', { app: 'Twin', path: resolve('README.md') });
  open(10); await tick();
  assert.equal(h.forms().length, 1);
  assert.ok(h.text(10)); assert.deepEqual(sent, []);
  id = 'two.twin'; h.state.idleSeconds = 0;
  open(11); await tick();
  await h.answer(0);
  assert.deepEqual(sent, []);
  assert.equal(h.forms().length, 2);
  id = 'three.twin';
  await h.answer(1);
  assert.deepEqual(sent, ['two.twin']);
});

test('Glide opens with the inspected bundle when a second lookup by name would pick its twin', async t => {
  const sent = [];
  const f = await parityRuntime(t, {
    nativeRequest(method, params, window) {
      if (method !== 'resolveApp') return;
      const other = params.appsOnly || params.selector === 'two.twin';
      const id = other ? 'two.twin' : 'one.twin', path = '/Applications/' + id + '/Twin.app';
      return { app: { id, name: 'Twin', pid: window.pid, processStart: window.processStart, path, running: true,
        identity: { bundleId: id, path, codeIdentifier: id, executablePath: path + '/Contents/MacOS/Twin',
          teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } },
        windows: [{ ...window, app: 'Twin', bundleId: id }] };
    },
    localReply([script, request]) {
      if (script === 'open-file-window.js' && request.op === 'open') sent.push(request.appId);
      return { ok: false, error: 'fixture stops at dispatch' };
    },
  });
  await f.call('open_file', { app: 'Twin', path: resolve('README.md') });
  assert.equal(f.cards.length, 1);
  assert.deepEqual(sent, ['one.twin']);
});

for (const stage of ['catalog', 'presence']) test('withdraw during ' + stage + ' lookup and retry', async t => {
  const wait = Promise.withResolvers();
  const h = session(t, { remoteApprovals: {
    presence: async () => { if (stage === 'presence') await wait.promise; return { idleSeconds: 0, locked: false }; },
    catalog: async () => { if (stage === 'catalog') await wait.promise; return { apps: catalog, defaults: {} }; } } });
  h.js(10); await tick(); h.engine(card('first', app)); await tick();
  cancel(h, 'first'); await tick();
  wait.resolve(); await tick();
  h.js(11); await tick(); h.engine(card('second', app)); await tick();
  assert.deepEqual(h.forms().map(f => f.id), ['second']);
  await h.answer(0);
  assert.deepEqual([h.action('first'), h.action('second')], [undefined, 'accept']);
});

test('Stop retires the forwarded form immediately, even when a late yes arrives', async t => {
  const h = session(t, { hostShowsForms: true });
  h.js(10); await tick(); h.engine(card('first', app)); await tick();
  h.send({ id: 'stop', method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { sleight_stop: true } } });
  for (let n = 0; n < 100 && !h.text('stop'); n++) await new Promise(r => setTimeout(r, 5));
  assert.ok(h.text('stop'));
  assert.deepEqual(flow(h), ['form first', 'cancel first']);
  await h.answer(0);
  assert.notEqual(h.action('first'), 'accept');
  assert.ok(!h.relay.access.may(app.app).yes);
});

test('the last withdrawal closes a shared form but a late yes still counts, in either order', async t => {
  for (const ids of [['a', 'b'], ['b', 'a']]) {
    const h = session(t, { hostShowsForms: true });
    h.js(10); await tick(); h.engine(card('a', app)); h.engine(card('b', app)); await tick();
    cancel(h, ids[0]); await tick();
    assert.deepEqual(flow(h), ['form a']);
    cancel(h, ids[1]); await tick();
    assert.deepEqual(flow(h), ['form a', 'cancel a']);
    await h.answer(0);
    assert.deepEqual([h.action('a'), h.action('b')], [undefined, undefined]);
    h.engine(card('retry', app)); await tick();
    assert.deepEqual([h.forms().length, h.action('retry')], [1, 'accept']);
  }
});

// A click can race the host closing a visible form. The engine stops waiting but the person's answer still counts.
for (const remote of [false, true]) for (const answer of ['accept', 'decline']) {
  test('a withdrawn form keeps the answer for the app, remote = ' + remote + ', ' + answer, async t => {
    const h = session(t, remote ? { hostShowsForms: true, idleSeconds: 0 } : offline);
    h.js(10); await tick(); h.engine(card('a', app)); await tick();
    cancel(h, 'a'); await tick(); await h.answer(0, answer);
    h.js(11); await tick(); h.engine(card('b', app)); await tick();
    assert.deepEqual([h.action('a'), h.action('b')], [undefined, answer]);
    assert.deepEqual(flow(h), ['form a', 'cancel a']);
    await h.answer(0, answer === 'accept' ? 'decline' : 'accept');
    h.engine(card('again', app)); await tick();
    assert.equal(h.action('again'), answer, 'the same form cannot answer twice');
    h.engine(card('higher', { ...app, risk: 'high' })); await tick();
    assert.equal(h.action('higher'), answer === 'accept' ? undefined : 'decline');
    h.engine(card('different', action)); await tick();
    assert.equal(h.action('different'), undefined);
  });
}

test('a reused engine ID cannot route a late form yes to a different app', async t => {
  const h = session(t, { hostShowsForms: true, idleSeconds: 0 });
  h.engine(card('a', app)); await tick(); cancel(h, 'a'); await tick();
  h.engine(card('a', { app: 'one.twin', name: 'Twin' })); await tick();
  assert.notEqual(h.forms()[0].id, h.forms()[1].id);
  await h.answer(0);
  assert.equal(h.action('a'), undefined);
  assert.equal(h.relay.access.may(app.app).yes, true);
  assert.ok(!h.relay.access.may('one.twin').yes);
  await h.answer(1, 'decline');
  assert.equal(h.action('a'), 'decline');
});

for (const mode of ['remote off', 'remote on', 'retry while open']) for (const answer of ['accept', 'decline']) {
  test('after withdrawal the visible panel counts and a queued panel stays hidden, ' + mode + ', ' + answer, async t => {
    const h = session(t, { panel: true, ...mode === 'remote on' ? { idleSeconds: 0 } : offline });
    h.js(10); await tick(); h.engine(card('a', app)); await tick();
    h.engine(card('queued', action)); await tick();
    cancel(h, 'queued'); cancel(h, 'a'); await tick();
    if (mode !== 'retry while open') await h.answer(0, answer);
    h.js(11); await tick(); h.engine(card('b', app)); await tick();
    if (mode === 'retry while open') await h.answer(0, answer);
    assert.equal(h.action('a'), undefined);
    assert.equal(h.action('queued'), undefined);
    assert.deepEqual([h.cards.length, h.action('b')], [1, answer]);
  });
}

for (const queued of [false, true]) test('one shell panel answers a repeated pending ID, queued = ' + queued, async t => {
  const h = session(t, { panel: true, panelOnly: true, ...offline });
  h.js(10); await tick();
  if (queued) { h.engine(card('prior', action)); await tick(); }
  h.engine(card('a', app)); await tick(); h.engine(card('a', app)); await tick();
  if (queued) await h.answer(0);
  assert.equal(h.cards.length, queued ? 2 : 1);
  await h.answer(queued ? 1 : 0);
  assert.deepEqual(h.server.filter(m => m.id === 'a').map(m => m.result.action), ['accept']);
});

for (const panel of [false, true]) test('a withdrawn one-use yes covers only the asking turn, panel = ' + panel, async t => {
  for (const ended of [true, false]) {
    const h = session(t, { panel, idleSeconds: 0 });
    h.js(10); await tick(); h.engine(card('first')); await tick();
    cancel(h, 'first');
    h.engine({ id: 10, result: { isError: true, content: [{ type: 'text', text: 'timed out' }] } }); await tick();
    if (ended) {
      h.send({ id: 'end', method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { hook_event_name: 'Stop' } } });
      await tick();
    }
    await h.answer(0);
    h.js(11); await tick(); h.engine(card('retry')); await tick();
    assert.deepEqual([h.action('first'), h.action('retry')], [undefined, ended ? undefined : 'accept']);
    if (!ended) { h.engine(card('again')); await tick(); assert.equal(h.action('again'), undefined); }
    assert.equal(h.cards.length + h.forms().length, 2);
  }
});

test('a late yes on a withdrawn session form still covers its app after the turn', async t => {
  const h = session(t, { hostShowsForms: true, idleSeconds: 0 });
  h.js(10); await tick(); h.engine(card('first', app)); await tick();
  cancel(h, 'first');
  h.engine({ id: 10, result: { isError: true, content: [{ type: 'text', text: 'timed out' }] } }); await tick();
  h.send({ id: 'end', method: 'tools/call', params: { name: 'turn_ended', _meta: MOD_META, arguments: { hook_event_name: 'Stop' } } });
  await tick();
  await h.answer(0);
  h.js(11); await tick(); h.engine(card('retry', app)); await tick();
  assert.deepEqual([h.action('first'), h.action('retry'), h.forms().length], [undefined, 'accept', 1]);
});

test('a no on a withdrawn one-use form still declines the app', async t => {
  const h = session(t, { idleSeconds: 0 });
  h.engine(card('a', { ...app, persist: [] })); await tick();
  cancel(h, 'a'); await tick(); await h.answer(0, 'decline');
  h.engine(card('b', app)); await tick();
  assert.deepEqual(flow(h), ['form a', 'cancel a']);
  assert.deepEqual([h.action('a'), h.action('b')], [undefined, 'decline']);
});

test('the host cannot add session persistence to a payment', async t => {
  for (const client of ['claude-code', 'grok-shell-computer']) {
    const h = session(t, { ...offline, client });
    h.engine(card('a', payment)); await tick();
    assert.equal(h.forms().length, 1);
    h.send({ id: 'a', result: { action: 'accept', content: {}, _meta: { persist: 'session' } } }); await tick();
    assert.equal(h.action('a'), 'accept');
    assert.equal(h.server.find(m => m.id === 'a').result._meta?.persist, undefined);
    assert.ok(!h.relay.access.may(app.app).yes);
  }
});
