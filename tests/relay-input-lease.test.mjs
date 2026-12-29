import { modCall } from './fixtures/mod-attribution.mjs';
import { test } from './macos-only.mjs';
import { test as engineTest } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { InputLease } from '../plugins/sleight/lib/input-lease.mjs';
import { SELECT_WINDOW_TOOL } from '../plugins/sleight/lib/select-window.mjs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
const header = 'Window: "a.txt", App: TextEdit\nURL: file:///tmp/a.txt';
const rpc = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const result = (id, text = header) => ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }],
  _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.TextEdit' } } } } });
const windowContent = msg => msg.result.content.filter(item => !/^sleight: (?:UI|call failed|saved:)/.test(item.text ?? ''));
const duplicateTree = '[sleight:windows]' + JSON.stringify([{ id: 'com.apple.TextEdit', windows: [{ title: 'Untitled' }, { title: 'Untitled' }] }]) +
  '\nWindow: "Untitled", App: TextEdit.\n0 standard window Untitled';

test('engine exit settles split acquisitions and drops their leases and late results', async t => {
  const { harness } = setup(t);
  const h = harness('split exit', { fresh: true, changeReview: false,
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  h.send(rpc('parent', 'js', { code: 'let app = await cua.getApp("TextEdit"); await app.typeText("never replay");' }));
  const child = h.forwarded.at(-1);
  assert.match(child.id, /^sleight-acquire-/);
  h.relay.engineEnded('Engine exited (0).');
  assert.equal(h.received.filter(msg => msg.id === 'parent').length, 1);
  assert.equal(h.received.find(msg => msg.id === 'parent').result.isError, true);
  assert.equal(h.received.some(msg => msg.id === child.id), false);
  assert.equal(h.inputLease.owned.size, 0);
  h.send(rpc('fresh', 'js', { code: 'let fresh = await cua.getApp("TextEdit")' }));
  await new Promise(resolve => setImmediate(resolve));
  h.reply(result(child.id));
  assert.equal(h.forwarded.some(msg => msg.id === 'parent'), false, 'the dead split never forwards its input');
  h.reply(result('fresh'));
  h.send(rpc('action', 'js', { code: 'await fresh.typeText("recovered")' }));
  assert.equal(h.forwarded.at(-1).id, 'action');
  h.reply(result('action'));
  assert.equal(h.received.filter(msg => msg.id === 'parent').length, 1);
});

test('engine exit cancels native admission even after a replacement engine is ready', async t => {
  const { harness } = setup(t);
  let finishIdentity, delay = false;
  const observed = target => ({ ...target, status: 'ok', matches: 1, epoch: 'fixture', window: 1, pid: 7, processStart: 1 });
  const h = harness('admission exit', { fresh: true, changeReview: false,
    windowIdentity: target => delay ? new Promise(resolve => { finishIdentity = () => resolve(observed(target)); }) : observed(target),
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result('read', duplicateTree));
  await new Promise(resolve => setImmediate(resolve));
  delay = true;
  h.send(rpc('old', 'js', { code: 'await app.typeText("never replay")' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finishIdentity, 'function');
  h.relay.engineEnded('Engine exited (0).');
  delay = false;
  h.send(rpc('fresh', 'js', { code: 'let fresh = await cua.getApp("TextEdit")' }));
  await new Promise(resolve => setImmediate(resolve));
  h.reply(result('fresh', duplicateTree));
  finishIdentity();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.some(msg => msg.id === 'old'), false);
  assert.equal(h.received.filter(msg => msg.id === 'old').length, 1);
  h.send(rpc('action', 'js', { code: 'await fresh.typeText("recovered")' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'action'); h.reply(result('action', duplicateTree));
});

test('js_reset refuses a live engine call and succeeds after it finishes', t => {
  const { a } = setup(t);
  a.send(rpc('pending', 'js', { code: 'await app.typeText("pending")' }));
  a.send(rpc('busy-reset', 'js_reset'));
  assert.equal(a.forwarded.some(msg => msg.id === 'busy-reset'), false);
  assert.match(a.received.at(-1).result.content[0].text, /another call in this session is pending/);
  assert.equal(a.inputLease.owned.size, 1, 'reset refusal preserves the live reservation');
  a.reply(result('pending'));
  a.send(rpc('reset', 'js_reset')); a.reply(result('reset', 'reset'));
  a.send(rpc('fresh', 'js', { code: 'let fresh = await cua.getApp("TextEdit")' })); a.reply(result('fresh'));
  a.send(rpc('action', 'js', { code: 'await fresh.typeText("recovered")' }));
  assert.equal(a.forwarded.at(-1).id, 'action'); a.reply(result('action'));
});

for (const streamFault of [false, true]) test(`engine exit releases an active input lease and js_reset recovers (stream fault: ${streamFault})`, async t => {
  const { harness, directory } = setup(t);
  const h = harness('active exit', { changeReview: false,
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  h.send(rpc('pending', 'js', { code: 'await app.typeText("unknown outcome")' }));
  assert.equal(h.inputLease.owned.size, 1);
  if (streamFault) h.serverIn.emit('error', new Error('stdin failed'));
  let renewed = 0;
  const renew = h.inputLease.renew.bind(h.inputLease);
  h.inputLease.renew = keys => { renewed++; return renew(keys); };
  h.relay.engineEnded('Engine exited (0).');
  assert.equal(renewed, 0, 'failure replies never renew a dead engine reservation');
  assert.equal(h.inputLease.owned.size, 0);
  assert.equal(readdirSync(directory).filter(name => name.endsWith('.json')).length, 0);
  h.send(rpc('reset', 'js_reset'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'reset'); h.reply(result('reset', 'reset'));
  h.reply(result('pending'));
  assert.equal(h.received.filter(msg => msg.id === 'pending').length, 1);
  h.send(rpc('fresh', 'js', { code: 'let fresh = await cua.getApp("TextEdit")' })); h.reply(result('fresh'));
  h.send(rpc('action', 'js', { code: 'await fresh.typeText("recovered")' }));
  assert.equal(h.forwarded.at(-1).id, 'action'); h.reply(result('action'));
});

test('same-title replacement refuses input before forwarding', async t => {
  for (const combined of [false]) {
    const { harness } = setup(t);
    let identity = 1, matches = 1;
    const h = harness('native', { fresh: true, changeReview: false, windowIdentity: async window => ({
      ...window, status: 'ok', epoch: 'helper', window: identity, pid: 123, processStart: 1, matches
    }) });
    const code = combined ? 'let app = await cua.getApp("TextEdit"); await app.typeText("x");'
      : 'let app = await cua.getApp("TextEdit");';
    h.send(rpc('read', 'js', { code }));
    const acquisition = h.forwarded.at(-1).id;
    matches = combined ? 2 : 1;
    h.reply(result(acquisition, duplicateTree));
    await new Promise(resolve => setImmediate(resolve));
    if (!combined) {
      identity = 2;
      h.send(rpc('act', 'js', { code: 'await app.typeText("x")' }));
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(h.forwarded.length, 1);
    assert.equal(h.received.at(-1).result.isError, true);
    assert.match(h.received.at(-1).result.content.map(c => c.text ?? '').join('\n'), /ambiguous|changed/);
  }
});
test('inconclusive native identity keeps the existing header guard and warns once', async t => {
  for (const observed of [{ status: 'unknown' }, { status: 'ok', matches: 2 }, { status: 'ok', matches: 0 }, { status: 'ok', matches: 1 }]) {
    const { harness } = setup(t);
    const h = harness('fallback', { fresh: true, changeReview: false, windowIdentity: async () => observed });
    for (const id of ['first', 'second']) {
      h.send(rpc(id, 'js', { code: 'let app = await cua.getApp("TextEdit"); await app.typeText("x");' }));
      h.reply(result(h.forwarded.at(-1).id, duplicateTree));
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.forwarded.at(-1).id, id);
      assert.match(h.forwarded.at(-1).params.arguments.code, /window or URL changed/);
      h.reply(result(id, duplicateTree));
    }
    assert.equal(h.received.filter(m => m.result.isError).length, 0);
    assert.equal(h.received.flatMap(m => m.result.content).filter(c => /sleight-warning:.*identity/.test(c.text)).length, 1);
  }
});
test('selection passes its window number into duplicate-title identity checks', async t => {
  const { harness } = setup(t), requests = [];
  const target = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'Untitled', url: null };
  const h = harness('number', { fresh: true, changeReview: false, localTools: {
    tools: [SELECT_WINDOW_TOOL], target: async () => target,
    call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target, identity: { pid: 123, windowNumber: 22 } }) }] }),
  }, windowIdentity: async window => { requests.push(window); return { ...window, status: 'ok', matches: 1,
    epoch: 'helper', window: 2, windowNumber: 22, pid: 123, processStart: 1 }; } });
  h.send(rpc('select', 'select_window', { app: 'TextEdit', title: 'Untitled', windowNumber: 22 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1, 'selection seeds the native baseline before acquisition');
  assert.equal(requests[0].windowNumber, 22);
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result('read', duplicateTree));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[0].windowNumber, 22);
  h.send(rpc('action', 'js', { code: 'await app.typeText("x")' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'action');
  assert.equal(requests.at(-1).nativeIdentity.windowNumber, 22);
  h.reply(result('action', duplicateTree));
});
test('multiple candidates hold admission while their native check is pending', async t => {
  const { harness } = setup(t);
  let resolveCheck;
  const observe = window => ({ ...window, status: 'ok', epoch: 'helper', window: 1, pid: 123, processStart: 1, matches: 1 });
  const h = harness('native', { fresh: true, changeReview: false, windowIdentity: window =>
    resolveCheck === undefined ? Promise.resolve(observe(window)) : new Promise(resolve => { resolveCheck = () => resolve(observe(window)); }) });
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit");' }));
  h.reply(result('read', duplicateTree));
  await new Promise(resolve => setImmediate(resolve));
  resolveCheck = true;
  h.send(rpc('act', 'js', { code: 'await app.typeText("x")' }));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('other', 'js', { code: 'await app.typeText("y")' }));
  assert.match(h.received.at(-1).result.content[0].text, /pending/);
  resolveCheck(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'act');
});
test('identity on and off retain the baseline refusal while an engine read is pending', async t => {
  for (const enabled of [false, true]) {
    const { harness } = setup(t); let checks = 0;
    const h = harness('pending baseline', { fresh: true, changeReview: false, ...(enabled ? { windowIdentity: async window => {
      checks++; return { ...window, status: 'ok', epoch: 'helper', window: 1, pid: 123, processStart: 1, matches: 1 };
    } } : {}) });
    h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result('read', duplicateTree));
    await new Promise(resolve => setImmediate(resolve));
    h.send(rpc('pending', 'js', { code: 'await app.getAXState()' }));
    const before = h.forwarded.length;
    h.send(rpc('action', 'js', { code: 'await app.typeText("x")' }));
    assert.equal(h.forwarded.length, before);
    assert.match(h.received.at(-1).result.content[0].text, /another call in this session is pending/);
    assert.equal(checks, enabled ? 1 : 0, 'no additional identity request for the refused action');
    h.reply(result('pending', duplicateTree)); await new Promise(resolve => setImmediate(resolve));
  }
});
test('metadata-free rereads after reset and through aliases establish a native baseline', async t => {
  for (const reset of [false, true]) {
    const { harness } = setup(t);
    let identity = 1, checks = 0;
    const h = harness('baseline', { fresh: true, changeReview: false, windowIdentity: async window => {
      checks++;
      return { ...window, status: 'ok', epoch: 'helper', window: identity, pid: 123, processStart: 1, matches: 1 };
    } });
    const tree = duplicateTree;
    h.send(rpc('first', 'js', { code: 'let te = await cua.getApp("TextEdit");' })); h.reply(result('first', tree));
    await new Promise(resolve => setImmediate(resolve));
    if (reset) { h.send(rpc('reset', 'js_reset')); h.reply(result('reset', 'reset')); }
    h.send(rpc('again', 'js', { code: reset ? 'let te = await cua.getApp("TextEdit");' : 'await te.getAXState();' }));
    const reply = result('again', tree); delete reply.result._meta; h.reply(reply);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 2, 'a read without independent window and process evidence samples its baseline');
    identity = 2;
    const before = h.forwarded.length;
    h.send(rpc('action', 'js', { code: 'await te.typeText("x");' }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.forwarded.length, before);
    assert.match(h.received.at(-1).result.content[0].text, /changed/);
  }
});
test('ambiguous native identity does not block browser-only candidates', async t => {
  const { harness } = setup(t);
  const h = harness('browser', { fresh: true, changeReview: false, windowIdentity: async window => ({ ...window, status: 'ok', matches: 2 }) });
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit");' }));
  h.reply(result('read', duplicateTree));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('browser', 'js', { code: 'let tab = await cua.createBrowserTab("chrome", "https://example.com");' }));
  assert.equal(h.forwarded.at(-1).id, 'browser');
  assert.equal(h.inputLease.owned.size, 0, 'browser input reserves no native lease');
});

test('explicit stop drains a pending call, ends its turn, collects then checks cleanup', async t => {
  const { harness } = setup(t);
  let h;
  const events = [];
  h = harness('checked stop', { stopGraceMs: 50, stopEngine: async () => {
    assert.equal(h.inputLease.owned.size, 1, 'the lease is held through engine collection');
    events.push('collect'); return { collected: true, cutOff: false };
  }, inspectInput: async () => {
    assert.equal(h.inputLease.owned.size, 0); events.push('inspect'); return { ok: true };
  } });
  h.send(rpc('pending', 'js', { code: 'await app.typeText("x")', title: 'Type x' }));
  h.send(rpc('stop', 'turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }));
  assert.equal(h.received.length, 0);
  h.reply(result('pending'));
  await new Promise(resolve => setImmediate(resolve));
  const end = h.forwarded.at(-1);
  assert.equal(end.params.name, 'turn_ended'); h.reply(result(end.id, 'ended'));
  await new Promise(resolve => setImmediate(resolve));
  const receipt = h.received.find(m => m.id === 'stop').result;
  assert.equal(receipt.isError, false);
  assert.deepEqual(events, ['collect', 'inspect']);
  assert.match(receipt.content[0].text, /in flight: js: Type x.*Engine exited and collected; turn finished.*Checked:/);
});
for (const [kind, title] of [['receipt', 'sleight-receipt: {"path":"/x"}'], ['statistics', 'sleight-turn-stats: {"calls":9}'],
  ['browser data', '{"directBrowser":{}}'], ['very long text', 'Type '.repeat(200)]])
  test(`a call titled as ${kind} can't cut a Stop's warning short`, async t => {
    const { harness } = setup(t);
    const h = harness('titled stop', { stopGraceMs: 5, stopEngine: async () => ({ collected: true, cutOff: true }),
      inspectInput: async () => ({ ok: false, error: 'fixture button is down' }) });
    h.send(rpc('pending', 'js', { code: 'await app.typeText("x")', title }));
    h.send(rpc('stop', 'turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }));
    for (let i = 0; i < 200 && !h.received.some(m => m.id === 'stop'); i++) await new Promise(resolve => setTimeout(resolve, 5));
    const { text } = h.received.find(m => m.id === 'stop').result.content[0];
    assert.match(text, /^sleight stop: Input cleanup unconfirmed\. .* In flight: js\. /);
    assert.doesNotMatch(text, /[{}]/, 'only the relay writes data into this reply');
    assert.ok(text.indexOf('fixture button is down') < 400, 'the warning is on screen');
  });
test('explicit stop cuts off hung calls and delayed local targeting cannot restart input', async t => {
  const { harness } = setup(t);
  let resolveTarget, localCalls = 0;
  const h = harness('local stop', { changeReview: false, stopGraceMs: 5,
    localTools: { tools: [{ name: 'drag', inputSchema: { type: 'object' } }], target: () => new Promise(resolve => { resolveTarget = resolve; }),
      call: async () => { localCalls++; return { content: [] }; } },
    stopEngine: async () => ({ collected: true, cutOff: true }), inspectInput: async () => ({ ok: true }) });
  h.send(rpc('pending', 'drag', { app: 'TextEdit', from: [0, 0], to: [1, 1] }));
  h.send(rpc('stop', 'turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  const receipt = h.received.find(m => m.id === 'stop').result;
  assert.match(receipt.content[0].text, /in flight: drag.*cut off and collected; turn unconfirmed/);
  resolveTarget({ appId: 'com.apple.TextEdit', app: 'TextEdit' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(localCalls, 0); assert.equal(h.inputLease.owned.size, 0);
  assert.equal(h.received.filter(m => m.id === 'pending').length, 1);
});
test('post-read identity completion cannot deliver a second reply after checked stop', async t => {
  const { harness } = setup(t);
  let resolveIdentity;
  const h = harness('late read', { fresh: true, changeReview: false, stopGraceMs: 5,
    windowIdentity: window => new Promise(resolve => { resolveIdentity = () => resolve({ ...window,
      status: 'ok', matches: 1, epoch: 'helper', window: 1, pid: 123, processStart: 1 }); }),
    stopEngine: async () => ({ collected: true, cutOff: false }), inspectInput: async () => ({ ok: true }) });
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit");' }));
  h.reply(result('read', duplicateTree));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('stop', 'turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.received.find(m => m.id === 'read').result.isError, true);
  assert.equal(h.received.find(m => m.id === 'stop').result.isError, false);
  resolveIdentity(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.filter(m => m.id === 'read').length, 1);
  h.send(rpc('later', 'js', { code: 'await app.typeText("x")' }));
  assert.match(h.received.at(-1).result.content[0].text, /closing/);
});
test('a late document approval cannot answer an already cancelled request after stop', async t => {
  const { harness } = setup(t);
  let decide;
  const h = harness('late consent', { approvalScope: 'document', ask: () => new Promise(resolve => { decide = resolve; }),
    stopGraceMs: 20, stopEngine: async () => ({ collected: true, cutOff: false }), inspectInput: async () => ({ ok: true }) });
  h.send(rpc('consent', 'document_scope'));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('stop', 'turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }));
  await new Promise(resolve => setImmediate(resolve));
  const end = h.forwarded.at(-1); h.reply(result(end.id, 'ended'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.find(m => m.id === 'consent').result.isError, true);
  decide('accept'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.filter(m => m.id === 'consent').length, 1);
});
test('an old split acquisition cannot send input after unconfirmed stop and resume', async t => {
  const { harness } = setup(t);
  let resolveIdentity, first = true;
  const observe = window => ({ ...window, status: 'ok', matches: 1, epoch: 'helper', window: 1, pid: 123, processStart: 1 });
  const h = harness('old split', { fresh: true, changeReview: false, stopGraceMs: 5,
    stopEngine: async () => ({ collected: false }), windowIdentity: window => first
      ? (first = false, new Promise(resolve => { resolveIdentity = () => resolve(observe(window)); })) : Promise.resolve(observe(window)) });
  h.send(rpc('old', 'js', { code: 'let app = await cua.getApp("TextEdit"); await app.typeText("OLD");' }));
  h.reply(result(h.forwarded.at(-1).id, duplicateTree));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(h.received.some(m => m.id === 'stop'));
  h.send(rpc('resume', 'turn_ended', { sleight_resume: true }));
  resolveIdentity(); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.some(m => m.id === 'old'), false);
  assert.equal(h.received.filter(m => m.id === 'old').length, 1);
  assert.equal(h.received.find(m => m.id === 'old').result.isError, true);
});
test('an old engine document approval cannot accept after unconfirmed stop and resume', async t => {
  const { harness } = setup(t);
  let decide;
  const h = harness('old engine consent', { fresh: true, approvalScope: 'document', stopGraceMs: 5,
    stopEngine: async () => ({ collected: false }), ask: () => new Promise(resolve => { decide = resolve; }) });
  h.send(rpc('old-read', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  h.reply({ jsonrpc: '2.0', id: 'old-approval', method: 'elicitation/create', params: { message: 'Allow Computer Use to use "TextEdit"?',
    _meta: { connector_id: 'computer-use', persist: ['session'], tool_params: { app: 'TextEdit' }, riskLevel: 'low' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof decide, 'function');
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  h.send(rpc('resume', 'turn_ended', { sleight_resume: true }));
  decide('accept'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.some(m => m.id === 'old-approval' && m.result?.action === 'accept'), false);
});
test('an old clipboard acquisition cannot dispatch after unconfirmed stop and resume', async t => {
  const { harness } = setup(t);
  let acquire, released = false;
  const h = harness('old clipboard', { changeReview: false, stopGraceMs: 5, stopEngine: async () => ({ collected: false }),
    clipboardMode: 'preserve', clipboardIO: async request => {
      if (request.op === 'acquire') await new Promise(resolve => { acquire = resolve; });
      if (request.op === 'read') return { count: 1, items: [] };
      if (request.op === 'release') released = true;
    } });
  h.send(rpc('old', 'js', { code: 'await app.pressKey("super+x")' }));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  h.send(rpc('resume', 'turn_ended', { sleight_resume: true }));
  acquire(); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.some(m => m.id === 'old'), false);
  assert.equal(released, true);
});
test('an old review cannot undo a file after unconfirmed stop and resume', async t => {
  const { harness, path } = setup(t);
  let decide;
  const h = harness('old review', { stopGraceMs: 5, stopEngine: async () => ({ collected: false }),
    ask: () => new Promise(resolve => { decide = resolve; }) });
  h.send(rpc('edit', 'js', { code: 'await app.typeText("edit")' }));
  writeFileSync(path, 'after\n'); h.reply(result('edit'));
  h.send(rpc('review', 'review_changes', { op: 'review' })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof decide, 'function');
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  h.send(rpc('resume', 'turn_ended', { sleight_resume: true }));
  decide('undo'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(readFileSync(path, 'utf8'), 'after\n');
});
test('a client approval from before stop is cancelled after resume without being remembered', async t => {
  const { harness } = setup(t);
  const h = harness('old client consent', { changeReview: false, stopGraceMs: 5, stopEngine: async () => ({ collected: false }) });
  const approval = id => ({ jsonrpc: '2.0', id, method: 'elicitation/create', params: { message: 'Allow Computer Use to use "TextEdit"?',
    _meta: { connector_id: 'computer-use', persist: ['session'], tool_params: { app: 'TextEdit' }, riskLevel: 'low' } } });
  h.send(rpc('old', 'js', { code: 'await app.typeText("x")' })); h.reply(approval('old-consent'));
  assert.ok(h.received.some(m => m.id === 'old-consent'));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  h.send(rpc('resume', 'turn_ended', { sleight_resume: true }));
  h.send({ jsonrpc: '2.0', id: 'old-consent', result: { action: 'accept' } });
  assert.equal(h.forwarded.find(m => m.id === 'old-consent').result.action, 'cancel');
  h.reply(approval('fresh-consent'));
  assert.ok(h.received.some(m => m.id === 'fresh-consent'));
});
test('discarding a stopped retry clears its pending app-health state without adopting its UI', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { harness } = setup(t);
  const h = harness('stopped retry', { changeReview: false, stopGraceMs: 5, stopEngine: async () => ({ collected: false }) });
  for (const id of ['timeout-1', 'timeout-2']) {
    h.send(rpc(id, 'js', { code: 'let calc = await cua.getApp("Calculator")' }));
    const failed = result(id, 'timeoutReached'); failed.result.isError = true; h.reply(failed);
  }
  h.send(rpc('busy', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  t.mock.timers.tick(20000); h.reply(result('busy'));
  h.send(rpc('old-retry', 'js', { code: 'let calc = await cua.getApp("Calculator")' }));
  assert.equal(h.forwarded.at(-1).id, 'old-retry');
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true }));
  t.mock.timers.tick(5); await new Promise(resolve => setImmediate(resolve));
  assert.ok(h.received.some(m => m.id === 'stop'));
  h.send(rpc('resume', 'turn_ended', { sleight_resume: true })); h.reply(result('old-retry'));
  h.send(rpc('busy-again', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  t.mock.timers.tick(20000); h.reply(result('busy-again'));
  h.send(rpc('fresh-read', 'js', { code: 'let calc = await cua.getApp("Calculator")' }));
  assert.equal(h.forwarded.at(-1).id, 'fresh-read');
});
test('launching an app uses the final health result to detect restored equal-title windows', async t => {
  const { harness } = setup(t);
  let probes = 0, identities = 0;
  const h = harness('restored windows', { fresh: true, changeReview: false,
    spaceProbe: async () => ++probes === 1 ? { status: 'absent' }
      : { status: 'responding', windows: 2, windowTitles: ['Untitled', 'Untitled'] },
    windowIdentity: async window => { identities++; return { ...window, status: 'ok', matches: 1, epoch: 'helper', window: 1, pid: 123, processStart: 1 }; } });
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  h.reply(result('read', 'Window: "Untitled", App: TextEdit.\n0 standard window Untitled'));
  await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes, 2); assert.equal(identities, 1);
});
test('single native windows and the recorded TextEdit Save sheet fall back when focus checking is unavailable', async t => {
  const trace = JSON.parse(readFileSync(new URL('../docs/benchmarks/2026-10-04-hover-discovery-2/results.json', import.meta.url), 'utf8'));
  const strings = [];
  const visit = value => { if (typeof value === 'string') strings.push(value); else if (value && typeof value === 'object') Object.values(value).forEach(visit); };
  visit(trace);
  const save = strings.find(text => text.startsWith('Window: "Save", App: TextEdit.'));
  assert.match(save, /0 sheet.*ID: save-panel/);
  for (const tree of ['Window: "Calculator", App: Calculator.\n0 standard window Calculator', save]) {
    const { harness } = setup(t);
    let checks = 0;
    const h = harness('one window', { fresh: true, changeReview: false, windowIdentity: async () => { checks++; throw new Error('helper not trusted'); } });
    h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit");' })); h.reply(result('read', tree));
    await new Promise(resolve => setImmediate(resolve));
    h.send(rpc('act', 'js', { code: 'await app.pressKey("Return")' }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.forwarded.at(-1).id, 'act'); h.reply(result('act', tree));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.received.at(-1).result.isError, undefined);
    // A standard window's read also asks once for the app's process (LW4 review 1).
    assert.equal(checks, tree === save ? 1 : 3);
  }
});
test('untrusted helper falls back for duplicate candidates and warns once per session', async t => {
  const { harness } = setup(t);
  const h = harness('untrusted', { fresh: true, changeReview: false, windowIdentity: async () => ({ status: 'denied' }) });
  for (const id of ['first', 'again']) {
    h.send(rpc(id, 'js', { code: 'let app = await cua.getApp("TextEdit");' })); h.reply(result(id, duplicateTree));
    await new Promise(resolve => setImmediate(resolve));
    h.send(rpc(id + '-act', 'js', { code: 'await app.typeText("x")' }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.forwarded.at(-1).id, id + '-act'); h.reply(result(id + '-act', 'Window: "Untitled", App: TextEdit.'));
  }
  assert.equal(h.received.flatMap(msg => msg.result.content).filter(c => /sleight-warning:.*[Ww]indow identity/.test(c.text)).length, 1);
});
test('Esc ends the turn without collecting the engine and keeps session approvals', async t => {
  const { harness } = setup(t);
  let collected = 0, asks = 0;
  const h = harness('Esc', { changeReview: false, stopEngine: async () => { collected++; return { collected: true }; }, ask: async () => { asks++; return 'accept'; } });
  const approval = id => ({ jsonrpc: '2.0', id, method: 'elicitation/create', params: { message: 'Allow Computer Use to use "TextEdit"?',
    _meta: { connector_id: 'computer-use', persist: ['session'], tool_params: { app: 'TextEdit' }, riskLevel: 'low' } } });
  h.reply(approval('approve')); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('esc', 'turn_ended', { hook_event_name: 'Interrupt' }));
  assert.equal(h.forwarded.at(-1).id, 'esc'); h.reply(result('esc', 'ended'));
  h.send(rpc('act', 'js', { code: 'await app.typeText("x")' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'act'); h.reply(approval('approved-again'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(asks, 1); assert.equal(collected, 0);
  h.reply(result('act'));
});
test('the next user message clears closing after an unconfirmed engine exit', async t => {
  const { harness } = setup(t);
  const h = harness('resume', { changeReview: false, stopGraceMs: 20, stopEngine: async () => ({ collected: false }) });
  h.send(rpc('stop', 'turn_ended', { hook_event_name: 'Interrupt', sleight_stop: true }));
  h.reply(result(h.forwarded.at(-1).id, 'ended')); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.find(m => m.id === 'stop').result.isError, true);
  h.send(rpc('blocked', 'js', { code: 'await app.typeText("x")' }));
  assert.match(h.received.at(-1).result.content[0].text, /closing/);
  h.send(rpc('new-message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('read-again', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result('read-again'));
  h.send(rpc('act', 'js', { code: 'await app.typeText("x")' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'act'); h.reply(result('act'));
});
test('confirmed stop waits for a new message, restarts once and retains session approval', async t => {
  const { harness } = setup(t);
  let asks = 0, starts = 0;
  const h = harness('confirmed resume', { changeReview: false, stopGraceMs: 20,
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => { starts++; return { serverIn: h.serverIn, serverOut: h.serverOut }; },
    ask: async () => { asks++; return 'accept'; } });
  const approval = () => ({ jsonrpc: '2.0', id: 'same-engine-token', method: 'elicitation/create', params: { message: 'Allow Computer Use to use "TextEdit"?',
    _meta: { connector_id: 'computer-use', persist: ['session'], tool_params: { app: 'TextEdit' }, riskLevel: 'low' } } });
  h.reply(approval()); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('before-message', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  assert.equal(starts, 0); assert.equal(h.received.at(-1).result.isError, true);
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  assert.equal(starts, 0, 'the message only authorizes the next call');
  h.send(rpc('read-after', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1); assert.equal(h.forwarded.at(-1).id, 'read-after');
  h.reply(approval()); await new Promise(resolve => setImmediate(resolve));
  assert.equal(asks, 1); h.reply(result('read-after'));
  assert.equal(h.received.at(-1).id, 'read-after'); assert.ok(!h.received.at(-1).result.isError);
});
test('a confirmed stop closes the turn receipt with the stopped call, and the next engine starts clean', async t => {
  const { harness } = setup(t);
  const written = [];
  const h = harness('stop receipt', { changeReview: false, stopGraceMs: 20, receipts: true, receiptWriter: r => { written.push(r); return '/tmp/r.json'; },
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  h.send(rpc('typing', 'js', { code: 'await app.typeText("x")' }));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(written.length, 1, 'the stop writes the stopped turn\'s receipt');
  assert.ok(written[0].calls.some(call => call.actions.some(a => a.action === 'typeText') && /error|pending/.test(call.result)), JSON.stringify(written[0].calls));
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('read-after', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  await new Promise(resolve => setImmediate(resolve));
  h.reply(result('read-after'));
  h.send(rpc('end', 'turn_ended', {})); h.reply(result(h.forwarded.at(-1).id, 'ended'));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(written.slice(1).every(r => !r.calls.some(call => call.actions.some(a => a.action === 'typeText'))), 'no stopped call carries into the next receipt');
});
test('a confirmed stop drops a rejected turn cleanup instead of retrying it on the next engine', async t => {
  const { harness } = setup(t);
  const h = harness('stop cleanup', { changeReview: false, stopGraceMs: 20,
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  h.send(rpc('end', 'turn_ended', {}));
  const rejected = h.forwarded.at(-1);
  h.serverOut.write(JSON.stringify({ jsonrpc: '2.0', id: rejected.id, error: { code: -32603, message: 'busy' } }) + '\n');
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
  await new Promise(resolve => setTimeout(resolve, 50));
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('read-after', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  await new Promise(resolve => setImmediate(resolve));
  h.reply(result('read-after'));
  const before = h.forwarded.length;
  const shuttingDown = h.relay.shutdown();
  // The fake engine must answer the new turn's cleanup. Its in-memory streams
  // don't keep Node 22 alive for the relay's unref'ed fallback deadline.
  for (const msg of h.forwarded.slice(before)) if (msg.params?.name === 'turn_ended') h.reply(result(msg.id, 'ended'));
  await shuttingDown;
  const retried = h.forwarded.slice(before).filter(m => m.params?.name === 'turn_ended' && m.params.arguments.turn_id === rejected.params.arguments.turn_id);
  assert.equal(retried.length, 0);
});
test('a replacement engine cannot reuse an old client approval response', async t => {
  const { harness } = setup(t);
  const h = harness('reused approval', { changeReview: false, stopGraceMs: 20,
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  const approval = app => ({ jsonrpc: '2.0', id: 'engine-approval-0', method: 'elicitation/create', params: { message: `Allow Computer Use to use "${app}"?`,
    _meta: { connector_id: 'computer-use', persist: ['session'], tool_params: { app }, riskLevel: 'low' } } });
  h.reply(approval('TextEdit')); const old = h.received.at(-1).id;
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('new-read', 'js', { code: 'let app = await cua.getApp("Calculator")' }));
  await new Promise(resolve => setImmediate(resolve));
  h.reply(approval('Calculator')); const current = h.received.at(-1).id;
  assert.notEqual(current, old);
  const before = h.forwarded.length;
  h.send({ jsonrpc: '2.0', id: old, result: { action: 'accept', content: {} } });
  assert.equal(h.forwarded.length, before);
  h.send({ jsonrpc: '2.0', id: current, result: { action: 'accept', content: {} } });
  assert.equal(h.forwarded.at(-1).id, 'engine-approval-0'); assert.equal(h.forwarded.at(-1).result.action, 'accept');
  h.reply(result('new-read', 'Window: "Calculator", App: Calculator.'));
});
test('restart cancellation checks authorization before starting a replacement engine', async t => {
  const { harness } = setup(t); let finish, spawned = 0;
  const h = harness('cancel restart', { changeReview: false, stopGraceMs: 20,
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async isCurrent => { await new Promise(resolve => { finish = resolve; });
      if (!isCurrent()) throw new Error('restart cancelled');
      spawned++; return { serverIn: h.serverIn, serverOut: h.serverOut }; } });
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('new-read', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  await new Promise(resolve => setImmediate(resolve));
  h.relay.close(); finish(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(spawned, 0);
  assert.match(h.received.find(m => m.id === 'new-read').result.content[0].text, /restart cancelled/);
});
test('a failed restart is collected and can retry after another user message', async t => {
  for (const timeout of [false, true]) {
    const { harness } = setup(t); let collections = 0;
    const h = harness('restart failure', { fresh: true, changeReview: false, stopGraceMs: 5, restartTimeoutMs: 10,
      stopEngine: async () => { collections++; return { collected: true }; }, inspectInput: async () => ({ ok: true }),
      restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
    h.send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    h.reply({ jsonrpc: '2.0', id: 'init', result: { protocolVersion: '2025-06-18' } });
    h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
    await new Promise(resolve => setImmediate(resolve));
    h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
    h.send(rpc('failed', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
    await new Promise(resolve => setImmediate(resolve));
    if (timeout) await new Promise(resolve => setTimeout(resolve, 20));
    else h.reply({ jsonrpc: '2.0', id: h.forwarded.at(-1).id, error: { code: -32000, message: 'startup failed' } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(collections, 2); assert.equal(h.received.find(m => m.id === 'failed').result.isError, true);
    h.send(rpc('next-message', 'turn_ended', { sleight_resume: true }));
    h.send(rpc('retry', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
    await new Promise(resolve => setImmediate(resolve));
    h.reply({ jsonrpc: '2.0', id: h.forwarded.at(-1).id, result: { protocolVersion: '2025-06-18' } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.forwarded.at(-1).id, 'retry'); h.reply(result('retry'));
    assert.ok(!h.received.at(-1).result.isError);
  }
});
test('stopping during initialization cancels its waiter before the next restart', async t => {
  const { harness } = setup(t); let starts = 0;
  const h = harness('stop during initialize', { fresh: true, changeReview: false, stopGraceMs: 5,
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => { starts++; return { serverIn: h.serverIn, serverOut: h.serverOut }; } });
  h.send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  h.reply({ jsonrpc: '2.0', id: 'init', result: { protocolVersion: '2025-06-18' } });
  for (const index of [1, 2]) {
    h.send(rpc('stop-' + index, 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
    await new Promise(resolve => setImmediate(resolve));
    h.send(rpc('message-' + index, 'turn_ended', { sleight_resume: true }));
    h.send(rpc('read-' + index, 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(starts, 2);
  h.reply({ jsonrpc: '2.0', id: h.forwarded.at(-1).id, result: { protocolVersion: '2025-06-18' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'read-2'); h.reply(result('read-2'));
});
test('unconfirmed collection during initialization cannot authorize another engine', async t => {
  const { harness } = setup(t); let starts = 0, collections = 0;
  const h = harness('uncollected initialization', { fresh: true, changeReview: false, stopGraceMs: 5,
    stopEngine: async () => ({ collected: ++collections !== 2 }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => { starts++; return { serverIn: h.serverIn, serverOut: h.serverOut }; } });
  h.send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  h.reply({ jsonrpc: '2.0', id: 'init', result: { protocolVersion: '2025-06-18' } });
  for (const index of [1, 2]) {
    h.send(rpc('stop-' + index, 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
    await new Promise(resolve => setImmediate(resolve));
    h.send(rpc('message-' + index, 'turn_ended', { sleight_resume: true }));
    h.send(rpc('read-' + index, 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(h.received.find(msg => msg.id === 'stop-2').result._meta['sleight/stop'].engine, 'unconfirmed');
  assert.equal(starts, 1, 'an uncollected initializing engine retains ownership');
  assert.match(h.received.find(msg => msg.id === 'read-2').result.content[0].text, /collection is unconfirmed/);
  h.send(rpc('stop-3', 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('message-3', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('read-3', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 2, 'confirmed collection permits replacement');
  h.reply({ jsonrpc: '2.0', id: h.forwarded.at(-1).id, result: { protocolVersion: '2025-06-18' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'read-3'); h.reply(result('read-3'));
});
test('a deferred split identity cannot publish or act after confirmed stop and restart', async t => {
  const { harness } = setup(t); let finish;
  const h = harness('old internal identity', { fresh: true, changeReview: false, stopGraceMs: 5,
    windowIdentity: window => new Promise(resolve => { finish = () => resolve({ ...window, status: 'ok', matches: 1,
      epoch: 'helper', window: 1, pid: 123, processStart: 1 }); }),
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  h.send(rpc('old', 'js', { code: 'let app = await cua.getApp("TextEdit"); await app.typeText("old");' }));
  h.reply(result(h.forwarded.at(-1).id, duplicateTree)); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); await new Promise(resolve => setTimeout(resolve, 20));
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('fresh', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); await new Promise(resolve => setImmediate(resolve));
  h.reply(result('fresh')); const count = h.received.length, sent = h.forwarded.length;
  finish(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.length, count); assert.equal(h.forwarded.length, sent);
});
test('a deferred split health observation cannot publish after collected stop and restart', async t => {
  const { harness } = setup(t); let finish, probes = 0;
  const health = { status: 'responding', windows: 1, windowTitles: ['a.txt'] };
  const h = harness('old internal health', { fresh: true, changeReview: false, stopGraceMs: 5,
    spaceProbe: () => ++probes === 1 ? new Promise(resolve => { finish = () => resolve(health); }) : Promise.resolve(health),
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  h.send(rpc('old', 'js', { code: 'let app = await cua.getApp("TextEdit"); await app.typeText("old");' }));
  await new Promise(resolve => setImmediate(resolve));
  h.reply(result(h.forwarded.at(-1).id));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); await new Promise(resolve => setTimeout(resolve, 20));
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('fresh', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); await new Promise(resolve => setImmediate(resolve));
  h.reply(result('fresh')); await new Promise(resolve => setImmediate(resolve));
  const count = h.received.length, sent = h.forwarded.length;
  finish(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.length, count); assert.equal(h.forwarded.length, sent);
});
test('a collected automatic recovery deadline cannot poison the new engine health state', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { harness } = setup(t);
  const h = harness('old recovery', { fresh: true, changeReview: false, stopGraceMs: 5,
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  const timeout = id => ({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'timeoutReached' }] } });
  for (const id of ['failed-1', 'failed-2']) {
    h.send(rpc(id, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(timeout(id));
  }
  t.mock.timers.tick(20000); assert.match(String(h.forwarded.at(-1).id), /^sleight-helper-/);
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); t.mock.timers.tick(5);
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('fresh', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); await new Promise(resolve => setImmediate(resolve));
  h.reply(result('fresh')); t.mock.timers.tick(5500);
  h.send(rpc('one-timeout', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(timeout('one-timeout'));
  assert.doesNotMatch(h.received.at(-1).result.content.map(c => c.text ?? '').join('\n'), /timed out twice/);
});
test('a scheduled helper retry cannot send stopped input to a replacement engine', async t => {
  const { harness } = setup(t);
  const h = harness('old timer', { changeReview: false, stopGraceMs: 5,
    stopEngine: async () => ({ collected: true }), inspectInput: async () => ({ ok: true }),
    restartEngine: async () => ({ serverIn: h.serverIn, serverOut: h.serverOut }) });
  h.send(rpc('old', 'js', { code: 'await app.pressKey("7")' }));
  h.reply({ jsonrpc: '2.0', id: 'old', result: { isError: true, content: [{ type: 'text', text: 'Sky Computer Use native pipe startup failed' }] } });
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); await new Promise(resolve => setTimeout(resolve, 20));
  h.send(rpc('message', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('fresh', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); await new Promise(resolve => setImmediate(resolve));
  h.reply(result('fresh')); const before = h.forwarded.length;
  await new Promise(resolve => setTimeout(resolve, 1050));
  assert.equal(h.forwarded.length, before);
});
test('an explicit engine window ID reaches native identity resolution', async t => {
  const { harness } = setup(t); let expected;
  const h = harness('windowId', { fresh: true, changeReview: false, windowIdentity: async window => {
    expected = window; return { ...window, status: 'ok', matches: 1, epoch: 'helper', window: 1,
      windowNumber: window.windowNumber, pid: 123, processStart: 1 }; } });
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp({ windowId: 11 })' }));
  h.reply(result('read', duplicateTree)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(expected.windowNumber, 11);
});
test('a closed engine transport after failed collection answers the next read with reconnect advice', async t => {
  const { harness } = setup(t);
  let h;
  h = harness('closed transport', { changeReview: false, stopGraceMs: 10, stopEngine: async () => { h.serverIn.end(); return { collected: false }; } });
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); h.reply(result(h.forwarded.at(-1).id, 'ended'));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('resume', 'turn_ended', { sleight_resume: true }));
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  assert.equal(h.received.at(-1).id, 'read'); assert.match(h.received.at(-1).result.content[0].text, /reconnect/i);
});
test('new-message recovery never revives pre-stop local input waiting for its target', async t => {
  const { harness } = setup(t);
  let resolveTarget, actions = 0;
  const h = harness('cancelled local', { changeReview: false, stopGraceMs: 5, stopEngine: async () => ({ collected: false }),
    localTools: { tools: [{ name: 'drag', inputSchema: { type: 'object' } }], target: () => new Promise(resolve => { resolveTarget = resolve; }), call: async () => { actions++; return { content: [] }; } } });
  h.send(rpc('old', 'drag', { app: 'TextEdit', from: [0, 0], to: [1, 1] }));
  h.send(rpc('stop', 'turn_ended', { sleight_stop: true })); await new Promise(resolve => setTimeout(resolve, 20));
  h.send(rpc('resume', 'turn_ended', { sleight_resume: true }));
  resolveTarget({ appId: 'com.apple.TextEdit' }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(actions, 0); assert.equal(h.inputLease.owned.size, 0);
  assert.equal(h.received.find(m => m.id === 'old').result.isError, true);
});
test('tree-free input checks focus for a unique target even without engine inventory', async t => {
  const { harness } = setup(t); let checks = 0;
  const h = harness('unique candidate', { fresh: true, changeReview: false,
    spaceProbe: async () => ({ status: 'responding', windows: 2, windowTitles: ['Unique', 'Other'] }),
    windowIdentity: async () => { checks++; return { status: 'unknown' }; } });
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result('read', 'Window: "Unique", App: TextEdit.'));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('act', 'js', { code: 'await app.typeText("x")' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'act'); assert.equal(checks, 2); h.reply(result('act', 'Window: "Unique", App: TextEdit.'));
});

test('first-off requires fresh focused-window confirmation on saved unique windows', async t => {
  for (const status of ['ok', 'unknown', 'mismatch', 'throw', 'absent']) {
    const { harness } = setup(t); let checks = 0;
    const admissions = [];
    const h = harness('focus-' + status, { fresh: true, changeReview: false,
      trace: (direction, data) => { if (direction === 'native-window-admission') admissions.push(data); },
      ...(status === 'absent' ? {} : {
      windowIdentity: async window => {
        checks++;
        if (status === 'throw') throw Error('helper unavailable');
        return { ...window, status, matches: 1, epoch: 'helper', window: 1, pid: 123, processStart: 1 };
      }
    }) });
    h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result('read'));
    await new Promise(resolve => setImmediate(resolve));
    h.send(rpc('act', 'js', { code: 'await app.pressKey("super+a"); await app.typeText("x");' }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, status === 'absent' ? 0 : 2);
    assert.equal(admissions.length, ['absent', 'mismatch'].includes(status) ? 0 : 1);
    if (admissions.length) {
      assert.equal(admissions[0].confirmed, status === 'ok');
      assert.ok(Number.isFinite(admissions[0].ms) && admissions[0].ms >= 0);
      t.diagnostic('native-window-admission ' + JSON.stringify({ status, ...admissions[0] }));
    }
    if (status === 'mismatch') {
      assert.equal(h.forwarded.at(-1).id, 'read');
      assert.equal(h.received.at(-1).result.isError, true);
    } else {
      assert.equal(h.forwarded.at(-1).id, 'act');
      const code = h.forwarded.at(-1).params.arguments.code;
      const update = JSON.parse(/__sleightDocumentGuardSetup\((\{[^\n]*\})\);/.exec(code)[1]);
      assert.equal(update.focused, status === 'ok');
      if (status !== 'ok') assert.equal(update.prior, undefined, 'unconfirmed focus cannot reuse the old tree');
      h.reply(result('act'));
    }
  }
});
test('normal action results and app acquisitions have no window note', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'app = await cua.getApp("TextEdit")' })); a.reply(result(1));
  assert.equal(windowContent(a.received.at(-1)).length, 1);
  a.send(rpc(2, 'js', { code: 'await app.typeText("x")' })); a.reply(result(2));
  assert.equal(windowContent(a.received.at(-1)).length, 1);
  a.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  const failure = result(3); failure.result.isError = true; a.reply(failure);
  assert.equal(windowContent(a.received.at(-1)).length, 1);
});
test('action window mismatch names the intended and observed document only with a selection', async t => {
  const { h: a } = await selectedHarness(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  a.reply(result(1, 'Window: "b.txt", App: TextEdit'));
  assert.match(windowContent(a.received.at(-1)).at(-1).text, /outcome unconfirmed.*a.txt.*b.txt/);
});
test('missing or ambiguous action headers leave a selected outcome unconfirmed', async t => {
  for (const response of ['done', header + '\nWindow: "b.txt", App: TextEdit']) {
    const { h: a } = await selectedHarness(t);
    a.send(rpc(1, 'js', { code: 'await app.typeText("x")' })); a.reply(result(1, response));
    assert.match(windowContent(a.received.at(-1)).at(-1).text, /outcome unconfirmed.*a.txt.*Missing full window header/);
  }
});
test('an action that leaves another window in front says so; a missing header adds nothing', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.pressKey("super+w")' })); a.reply(result(1, 'Window: "b.txt", App: TextEdit'));
  assert.match(windowContent(a.received.at(-1)).at(-1).text, /acted on .*a\.txt.*now is .*b\.txt/);
  const { a: other } = setup(t);
  other.send(rpc(1, 'js', { code: 'await app.pressKey("super+n")' })); other.reply(result(1, 'done'));
  assert.equal(windowContent(other.received.at(-1)).length, 1);
  const { a: same } = setup(t);
  same.send(rpc(1, 'js', { code: 'await app.typeText("x")' })); same.reply(result(1));
  assert.equal(windowContent(same.received.at(-1)).length, 1, 'the same window adds no window note');
});
// 2026-10-19 Firefox mdn b7 r2: Cmd+T in the selected Gate window retitled it "Mozilla Firefox" (a New Tab page has no title).
// The "outcome unconfirmed" note read as "my keys went to another window", and Haiku stopped. It is the same window when the
// strip Claude last saw is still there with exactly one selected tab added; anything else keeps the note (review, 2026-10-19).
const gateTitle = 'Sleight Gate 493bf03e-42f2-4b9a-8253-1e870fd9051d';
const firefoxTree = (title, tabs, selected = tabs.at(-1), app = 'Firefox') => `Window: "${title}", App: ${app}.\n0 standard window ${title}, Secondary Actions: Raise\n` +
  `\t1 container ${title}\n\t\t2 toolbar Browser tabs\n\t\t\t3 tab group\n` +
  tabs.map((tab, i) => `\t\t\t\t${i + 4} tab (${tab === selected ? 'selected' : 'selectable'}) Value: ${tab}, ${tab}\nClose tab\n`).join('') +
  `\t\t\t\t${tabs.length + 4} button Open a new tab (⌘T)\n\t\t${tabs.length + 5} scroll area\n` +
  `\t\t\t${tabs.length + 6} HTML Content Description: ${selected}, URL: …\n\t\t\t\t${tabs.length + 7} heading Mozilla Firefox, Value: 1`;
const newTabTree = firefoxTree('Mozilla Firefox', [gateTitle, 'New Tab']);
const firefoxResult = (id, text, appId = 'org.mozilla.firefox') => ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }],
  _meta: { 'codex/toolSurface': { app: { appId } } } } });
const noteText = msg => windowContent(msg).slice(1).map(item => item.text).join('\n');
async function firefoxHarness(t, { select, title = gateTitle, tree = firefoxTree(title, [title]) }) {
  const { harness } = setup(t);
  const target = { appId: 'org.mozilla.firefox', app: 'Firefox', title, url: null };
  const h = harness('firefox', { fresh: true, changeReview: false, ...(select ? { localTools: {
    tools: [SELECT_WINDOW_TOOL], target: async () => target,
    call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }),
  } } : {}) });
  if (select) { h.send(rpc('select', 'select_window', { app: 'Firefox', title })); await new Promise(resolve => setImmediate(resolve)); }
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("Firefox")' })); h.reply(firefoxResult(h.forwarded.at(-1).id, tree));
  await new Promise(resolve => setImmediate(resolve));
  h.forwarded.length = h.received.length = 0;
  return h;
}
engineTest('selected action mismatch omits file queries and fragments from both labels', async t => {
  const target = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'Report', url: 'file:///tmp/report%23.html?q=private#frag' };
  const h = setup(t).harness('files', { fresh: true, changeReview: false, localTools: {
    tools: [SELECT_WINDOW_TOOL], target: async () => target,
    call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }),
  } });
  h.send(rpc('select', 'select_window', { app: target.app, title: target.title }));
  await settle();
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  h.reply(result('read', 'Window: "Report", App: TextEdit\nURL: ' + target.url));
  await settle();
  h.send(rpc('act', 'js', { code: 'await app.click(1)' }));
  h.reply(result('act', 'Window: "Other", App: TextEdit\nURL: file:///tmp/other.html#private'));
  await settle();
  const note = windowContent(h.received.at(-1)).find(item => item.text?.includes('outcome unconfirmed'));
  assert.match(note?.text, /Intended .*report%23\.html\)\. Observed .*other\.html\)\./);
  assert.doesNotMatch(note.text, /private|frag/);
});

engineTest('file selection, recovery and split mismatch omit the query but retain the encoded file path', async t => {
  const target = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'a?.txt', url: 'file:///tmp/a%3F.txt?private=hidden' };
  const h = setup(t).harness('file', { fresh: true, changeReview: false,
    localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => target,
      call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }) } });
  h.send(rpc('select', 'select_window', { app: target.app, title: target.title }));
  await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('act', 'js', { code: 'let app = await cua.getApp("TextEdit"); await app.click(1)' }));
  h.reply(result(h.forwarded.at(-1).id, 'Window: "other.txt", App: TextEdit.\n0 standard window other.txt'));
  await new Promise(resolve => setImmediate(resolve));
  const text = h.received.flatMap(m => m.result?.content.map(c => c.text)).join('\n');
  assert.doesNotMatch(text, /private=hidden/);
  assert.match(text, /Call select_window .*a%3F.txt/);
  assert.match(text, /it was .*a%3F.txt/);
});

engineTest('browser recovery offers the full selectable title after matching a shorter header', async t => {
  const target = { appId: 'com.google.Chrome', app: 'Google Chrome', title: 'Settings - Google Chrome', url: 'https://example.com/settings' };
  const h = setup(t).harness('chrome', { fresh: true, changeReview: false,
    localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => target,
      call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }) } });
  h.send(rpc('select', 'select_window', { app: target.app, title: target.title }));
  await new Promise(resolve => setImmediate(resolve));
  for (const address of [', URL: example.com/settings', '']) {
    h.send(rpc(address ? 'first' : 'second', 'js', { code: 'app = await cua.getApp("Google Chrome")' }));
    h.reply(firefoxResult(h.forwarded.at(-1).id, `Window: "Settings", App: Google Chrome.\n0 standard window Settings - Google Chrome${address}`, target.appId));
    await new Promise(resolve => setImmediate(resolve));
    const reply = h.received.at(-1).result.content.map(c => c.text).join('\n');
    if (address) assert.doesNotMatch(reply, /selected window not observed/);
    else assert.match(reply, /Call select_window .*"title":"Settings - Google Chrome"/);
  }
});

engineTest('combined browser title acquisition handles unread counts and hides the selected query on mismatch', async t => {
  for (const matching of [true, false]) {
    const target = { appId: 'com.google.Chrome', app: 'Google Chrome', title: '(3) Inbox - Google Chrome', url: 'https://example.com/inbox?private=hidden' };
    const trace = [];
    const h = setup(t).harness('chrome', { fresh: true, changeReview: false, trace: (...args) => trace.push(args),
      localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => target,
        call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }) } });
    h.send(rpc('select', 'select_window', { app: target.app, title: target.title }));
    await new Promise(resolve => setImmediate(resolve));
    h.send(rpc('act', 'js', { code: 'let app = await cua.getApp("Google Chrome"); await app.click(1)' }));
    assert.match(h.forwarded.at(-1).id, /^sleight-acquire-/);
    const shown = 'Window: "(3) Inbox", App: Google Chrome.\n0 standard window (3) Inbox - Google Chrome, URL: ' +
      (matching ? 'example.com/inbox?private=hidden' : 'example.com/other') + ', Secondary Actions: Raise\n\t1 button Go';
    h.reply(firefoxResult(h.forwarded.at(-1).id, shown, target.appId));
    await new Promise(resolve => setImmediate(resolve));
    if (!matching) {
      assert.doesNotMatch(JSON.stringify([trace, h.received]), /private=hidden/);
      assert.equal(h.received.at(-1).result.isError, true);
    }
    assert.equal(h.forwarded.at(-1).id === 'act', matching);
  }
});
// Chromium: the selection knows the window's whole title and address. The engine's header has neither, its root row the title.
engineTest('a Chromium window chosen by its title is the one the next read shows, and the reply names no web address', async t => {
  const target = { appId: 'com.google.Chrome', app: 'Google Chrome', title: 'Settings - Google Chrome', url: 'http://127.0.0.1:5413/settings' };
  const tree = (title, header = title, url = '127.0.0.1:5413/settings') =>
    `Window: "${header}", App: Google Chrome.\n0 standard window ${title} - Google Chrome, URL: ${url}, Secondary Actions: Raise\n\t1 button Go`;
  for (const [shown, bound] of [[tree('Settings'), true], [tree('Settings', 'Settings - Google Chrome', target.url), true], [tree('Inbox'), false],
    [tree('Settings', 'Settings', '127.0.0.1:5413/other'), false], [tree('Settings - Google Chrome, more'), false],
    [tree('Inbox') + '\n0 standard window Settings - Google Chrome, URL: 127.0.0.1:5413/settings', false],
    [tree('Settings - Google Chrome, URL: 127.0.0.1:5413/settings, Help: x', undefined, 'evil.example/'), false],
    [tree('Settings - Google Chrome, URL: 127.0.0.1:5413/settings, Help: x', 'Settings', 'evil.example/'), false]]) {
    const h = setup(t).harness('chrome', { fresh: true, changeReview: false, localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => target,
      call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }) } });
    h.send(rpc('select', 'select_window', { app: 'Google Chrome', title: target.title })); await new Promise(resolve => setImmediate(resolve));
    const reply = h.received.at(-1).result.content.map(item => item.text).join('\n');
    assert.match(reply, /Settings - Google Chrome/); assert.doesNotMatch(reply, /127\.0\.0\.1/);
    h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("Google Chrome")' }));
    h.reply(firefoxResult(h.forwarded.at(-1).id, shown, target.appId)); await new Promise(resolve => setImmediate(resolve));
    assert.equal(/selected window not observed/.test(JSON.stringify(h.received.at(-1))), !bound, shown);
    h.send(rpc('act', 'js', { code: 'await app.click(1)' })); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.forwarded.at(-1).id === 'act', bound, shown);
  }
});
async function keyResult(h, key, reply) {
  h.send(rpc('key', 'js', { code: `await app.pressKey(${JSON.stringify(key)})` }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.forwarded.at(-1).id, 'key');
  h.reply(reply);
  return h.received.at(-1);
}
const windowNoteShown = (select, title, observed) => select
  ? new RegExp(`outcome unconfirmed\\. Intended "${title}" in Firefox\\. Observed "${observed}" in`)
  : new RegExp(`this call acted on "${title}" in Firefox\\. The window it shows now is "${observed}" in Firefox\\.`);
test('a new tab that retitles the window is the same window, with or without a selection', async t => {
  for (const select of [true, false]) {
    const h = await firefoxHarness(t, { select });
    const received = await keyResult(h, 'super+t', firefoxResult('key', newTabTree));
    assert.doesNotMatch(noteText(received), /outcome unconfirmed|this call acted on|The window it shows now/, `select ${select}`);
    assert.equal(windowContent(received).length, 1, `select ${select}: the tree alone, no window note`);
  }
});
test('the recorded mdn-418 tree after Cmd+T, the URL and Return is the same window', async t => {
  const title = 'Sleight Gate f1c079f2-1fd9-4013-b924-5e6789a807e2';
  const mdn = readFileSync(new URL('fixtures/mdn-418-tree.txt', import.meta.url), 'utf8');
  for (const select of [true, false]) {
    const h = await firefoxHarness(t, { select, title });
    assert.equal(windowContent(await keyResult(h, 'super+t', firefoxResult('key', mdn))).length, 1, `select ${select}`);
  }
});
test('another window, a tab switch or another app still gets the window note, with or without a selection', async t => {
  for (const select of [true, false]) {
    // A new window with only its own tab.
    let h = await firefoxHarness(t, { select });
    assert.match(noteText(await keyResult(h, 'super+n', firefoxResult('key', firefoxTree('Mozilla Firefox', ['New Tab'])))),
      windowNoteShown(select, gateTitle, 'Mozilla Firefox'), `new window, select ${select}`);
    // Another window whose strip also lists the Gate's title, with two tabs more than the Gate window.
    h = await firefoxHarness(t, { select });
    assert.match(noteText(await keyResult(h, 'super+`', firefoxResult('key', firefoxTree('Mail', [gateTitle, 'Mail', 'News'], 'Mail')))),
      windowNoteShown(select, gateTitle, 'Mail'), `duplicate title, select ${select}`);
    // A switch to an existing tab: the strip is unchanged and only the selection moved.
    h = await firefoxHarness(t, { select, tree: firefoxTree(gateTitle, [gateTitle, 'Mail'], gateTitle) });
    assert.match(noteText(await keyResult(h, 'ctrl+tab', firefoxResult('key', firefoxTree('Mail', [gateTitle, 'Mail'], 'Mail')))),
      windowNoteShown(select, gateTitle, 'Mail'), `tab switch, select ${select}`);
  }
  // Another app whose window looks like the Gate window plus a new tab. Without a selection the lease's own app check
  // applies, so only the selected path shows a window note here.
  const h = await firefoxHarness(t, { select: true });
  const received = await keyResult(h, 'super+t', firefoxResult('key', firefoxTree('Mozilla Firefox', [gateTitle, 'New Tab'], 'New Tab', 'Safari'), 'com.apple.Safari'));
  assert.match(received.result.content.map(item => item.text ?? '').join('\n'), /outcome unconfirmed\. Intended "Sleight Gate [^"]+" in Firefox\. Observed "Mozilla Firefox" in Safari\./);
});
// SW1 (Safari demoid b9-r2, 2026-10-19): "Sign in with DemoID" brought up a pop-up window. Safari prints each window's ID on
// its root line, so Haiku saw a new ID, could not tie the window to the dedicated one, and stopped before the consent click.
const safariTree = (title, uuid, url = '127.0.0.1:5420/t/demoid/shop/account') => `Window: "sleight benchmark — ${title}", App: Safari.\n` +
  `0 standard window sleight benchmark — ${title}, ID: SafariWindow?IsSecure=false&UUID=${uuid}, Secondary Actions: Raise\n` +
  `\t1 split group\n\t\t2 scroll area\n\t\t\t3 HTML content Description: ${title}, URL: ${url}\n\t\t\t\t4 button Go on`;
const SHOP = '21DC5D95-E1C6-4AD6-8D51-F8B091FD8556', POPUP = '77813D3A-B855-42CE-9CCD-5AFDCD80E5A4';
const SHOP_TITLE = 'sleight benchmark — Sign in · Tidewell Demo Shop';
const shopTree = safariTree('Sign in · Tidewell Demo Shop', SHOP), popupTree = safariTree('DemoID', POPUP, '127.0.0.1:5421/t/demoid/demoid/authorize');
const safariResult = (id, text) => firefoxResult(id, text, 'com.apple.Safari');
const settled = () => new Promise(resolve => setTimeout(resolve, 20));
// The health probe's answers as app-health.js gives them: one window carries no titles (it reads titles only for two or
// more), allWindows counts CGWindowList's windows, and spaceWindows those a Space holds (every Space).
const ONE = { status: 'responding', windows: 1, allWindows: 1, spaceWindows: 1, onScreen: 1 };
const TWO = { status: 'responding', windows: 2, windowTitles: [SHOP_TITLE, 'Personal — Mail'], allWindows: 2, spaceWindows: 2, onScreen: 2 };
// What the probe gave for Safari's one window in all three SW1 live rounds (2026-10-19), plus the count SW1b added: Safari
// keeps a 500x500 window from launch that is ordered out and held by no Space.
const SAFARI_LIVE = { status: 'responding', windows: 1, allWindows: 2, spaceWindows: 1, onScreen: 1 };
// `probes`: the health probe's answers for successive getApp reads; the last one repeats.
async function safariHarness(t, { select, tree = shopTree, probes = [ONE], events } = {}) {
  const { harness } = setup(t);
  const target = { appId: 'com.apple.Safari', app: 'Safari', title: SHOP_TITLE, url: null };
  let probe = 0;
  const h = harness('safari', { fresh: true, changeReview: false, ...(events ? { trace: (direction, msg) => { if (direction === 'popup-window') events.push(msg); } } : {}),
    spaceProbe: async () => probes[Math.min(probe++, probes.length - 1)], ...(select ? { localTools: {
    tools: [SELECT_WINDOW_TOOL], target: async () => target,
    call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }),
  } } : {}) });
  if (select) { h.send(rpc('select', 'select_window', { app: 'Safari', title: target.title })); await settled(); }
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("Safari")' })); h.reply(safariResult(h.forwarded.at(-1).id, tree));
  await settled();
  h.forwarded.length = h.received.length = 0;
  return h;
}
async function readResult(h, id, tree, code = 'await app.getAXState()') {
  h.send(rpc(id, 'js', { code })); await settled();
  h.reply(safariResult(h.forwarded.at(-1).id, tree)); await settled();
}
async function clickResult(h, id, reply) {
  h.send(rpc(id, 'js', { code: 'await app.click(4); await app.getAXState()' }));
  await settled();
  assert.equal(h.forwarded.at(-1).id, id);
  h.reply(reply);
  await settled();
  return noteText(h.received.at(-1));
}
const POPUP_LINE = /An earlier read counted "sleight benchmark — Sign in · Tidewell Demo Shop" in Safari as the app's only window, so this newer one belongs to its task \(a pop-up, say\)\.$/;
const PLAIN = /The window it shows now is "sleight benchmark — DemoID" in Safari\.$/;
test('a pop-up an action brought up is tied to the window it came from, and so is the window it returns to', async t => {
  for (const select of [false, true]) {
    const h = await safariHarness(t, { select });
    const opened = await clickResult(h, 'signin', safariResult('signin', popupTree));
    assert.match(opened, select
      ? /outcome unconfirmed\. Intended "sleight benchmark — Sign in · Tidewell Demo Shop" in Safari/
      : /this call acted on "sleight benchmark — Sign in · Tidewell Demo Shop" in Safari\. The window it shows now is "sleight benchmark — DemoID" in Safari/);
    assert.match(opened, POPUP_LINE, `select ${select}`);
    // The consent click closes the pop-up, and Safari shows the shop window again.
    const back = await clickResult(h, 'consent', safariResult('consent', safariTree('Account · Tidewell Demo Shop', SHOP)));
    assert.match(back, /The window it shows now is "sleight benchmark — Account · Tidewell Demo Shop" in Safari\. It has the ID of "sleight benchmark — Sign in · Tidewell Demo Shop" in Safari, the pop-up's opener\.$/, `select ${select}`);
    // After a selection the pop-up's result released it, so the next action goes through.
    h.send(rpc('next', 'js', { code: 'await app.click(4)' })); await settled();
    assert.equal(h.forwarded.at(-1)?.id, 'next', `select ${select}`);
  }
});
// FS2 (2026-10-19, safari-sleight-fs2on-r2): Haiku's Cmd+T call came back as a lease stop showing the same window
// retitled, which dropped the count, so the DemoID click got no line, and Haiku stopped again.
test('a lease stop that shows the counted window keeps the count (the FS2 flow)', async t => {
  const events = [];
  const h = await safariHarness(t, { events });
  assert.deepEqual(events.at(-1), { event: 'census', app: 'Safari', id: SHOP, counted: true, status: 'responding', windows: 1, allWindows: 1,
    spaceWindows: 1, onScreen: 1 });
  h.send(rpc('tab', 'js', { code: 'await app.pressKey("super+t"); await app.setValue({ id: "WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD" }, "x"); await app.pressKey("Return"); await app.getAXState()' }));
  await settled();
  h.reply({ jsonrpc: '2.0', id: h.forwarded.at(-1).id, result: { isError: true, content: [{ type: 'text', text:
    'Input lease stopped this action: window or URL changed. Read the intended window again before acting. Observed {"title":"sleight benchmark — Start Page","app":"Safari","url":null}\n' +
    safariTree('Start Page', SHOP) }], _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.Safari' } } } } });
  await settled();
  assert.ok(events.some(e => e.event === 'census-kept' && e.reason === 'stop-shows-counted-window'), JSON.stringify(events));
  await clickResult(h, 'url', safariResult('url', shopTree));
  assert.match(await clickResult(h, 'signin', safariResult('signin', popupTree)), POPUP_LINE);
  assert.equal(events.at(-1).event, 'popup-line');
});
// SW1b (2026-10-19, safari-sleight-sw1-r{1,2,3} on 6ba7204b): every round's getApp census said windows 1, allWindows 2,
// onScreen 1, so no click got the line, and r3's Haiku stopped at the pop-up. The flow is r3's: Start Page tab, the shop URL,
// then "Sign in with DemoID".
test('Safari\'s ordered-out launch window does not stop the count (the SW1 live flow)', async t => {
  const events = [];
  const h = await safariHarness(t, { probes: [SAFARI_LIVE], events, tree: safariTree('Sleight Gate 2bd281c3', SHOP) });
  assert.deepEqual(events.at(-1), { event: 'census', app: 'Safari', id: SHOP, counted: true, status: 'responding', windows: 1, allWindows: 2,
    spaceWindows: 1, onScreen: 1 });
  await clickResult(h, 'tab', safariResult('tab', safariTree('Start Page', SHOP)));
  await clickResult(h, 'url', safariResult('url', shopTree));
  assert.match(await clickResult(h, 'signin', safariResult('signin', popupTree)), POPUP_LINE);
  assert.equal(events.at(-1).event, 'popup-line');
  const back = await clickResult(h, 'consent', safariResult('consent', safariTree('Account · Tidewell Demo Shop', SHOP)));
  assert.match(back, /It has the ID of "sleight benchmark — Sign in · Tidewell Demo Shop" in Safari, the pop-up's opener\.$/);
  // The same answer with two windows on this Space (r3's later read, the pop-up open) or a Space count that disagrees with
  // what is on screen counts nothing.
  for (const probe of [{ ...SAFARI_LIVE, windows: 2, allWindows: 3, spaceWindows: 2, onScreen: 2 }, { ...SAFARI_LIVE, onScreen: 2 },
    { ...SAFARI_LIVE, spaceWindows: 0 }, { ...SAFARI_LIVE, onScreen: undefined }, { ...SAFARI_LIVE, onScreen: 0 }]) {
    const other = await safariHarness(t, { probes: [probe] });
    assert.match(await clickResult(other, 'signin', safariResult('signin', popupTree)), PLAIN, JSON.stringify(probe));
  }
});
test('the trace names why a new window got no line', async t => {
  let events = [];
  let h = await safariHarness(t, { probes: [TWO], events });
  await clickResult(h, 'two', safariResult('two', popupTree));
  assert.deepEqual(events.map(e => e.event + ':' + (e.reason ?? e.counted)), ['census:false', 'no-line:no-one-window-count']);
  events = [];
  h = await safariHarness(t, { events });
  h.send(rpc('fail', 'js', { code: 'await app.click(4); await app.getAXState()' })); await settled();
  h.reply({ jsonrpc: '2.0', id: 'fail', result: { isError: true, content: [{ type: 'text', text: popupTree }], _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.Safari' } } } } });
  await settled();
  assert.deepEqual(events.slice(1).map(e => e.event + ':' + e.reason), ['no-line:failed-call', 'census-dropped:stop-shows-other-window']);
});
test('the window count also comes from a first call that reads a property after getApp (Haiku b9-r2)', async t => {
  const { harness } = setup(t);
  const h = harness('safari', { fresh: true, changeReview: false, spaceProbe: async () => ONE });
  h.send(rpc('read', 'js', { code: 'let safari = await cua.getApp("com.apple.Safari"); safari.windows ?? null;' }));
  await settled();
  for (let i = 0; i < 3 && h.forwarded.length; i++) {
    const pending = h.forwarded.splice(0);
    for (const m of pending) h.reply(safariResult(m.id, shopTree));
    await settled();
  }
  h.forwarded.length = h.received.length = 0;
  h.send(rpc('signin', 'js', { code: 'await safari.click(4); await safari.getAXState()' })); await settled();
  assert.equal(h.forwarded.at(-1).id, 'signin');
  h.reply(safariResult('signin', popupTree)); await settled();
  assert.match(noteText(h.received.at(-1)), POPUP_LINE);
});
test('a handle read of the same window between the count and the click keeps it; a pop-up under its opener\'s title gets the note', async t => {
  const h = await safariHarness(t);
  // Codex b12-r3 read the window again through its handle after Cmd+T.
  await readResult(h, 'again', safariTree('Start Page', SHOP));
  const opened = await clickResult(h, 'same', safariResult('same', safariTree('Start Page', POPUP)));
  assert.match(opened, /^sleight: this call acted on "sleight benchmark — Start Page" in Safari\. The window it shows now is "sleight benchmark — Start Page" in Safari\. An earlier read counted/m);
});
test('no pop-up claim without a one-window count of the window acted on, or for a seen ID, the same ID, no ID, or a failed call', async t => {
  // The read counted two windows: the other one may be the owner's.
  let h = await safariHarness(t, { probes: [TWO] });
  assert.match(await clickResult(h, 'two', safariResult('two', popupTree)), PLAIN);
  // One window on this Space, another on a different Space (AXWindows leaves it out, CGWindowList and a Space hold it), and
  // a second CGWindowList window when the probe could not say which Space holds it.
  for (const probe of [{ ...ONE, allWindows: 2, spaceWindows: 2 }, { ...ONE, allWindows: 2, spaceWindows: undefined }]) {
    h = await safariHarness(t, { probes: [probe] });
    assert.match(await clickResult(h, 'space', safariResult('space', popupTree)), PLAIN, JSON.stringify(probe));
  }
  // A later getApp read whose probe gave no answer, or counted two windows, drops the count.
  for (const later of [undefined, { status: 'timeout' }, TWO]) {
    h = await safariHarness(t, { probes: [ONE, later] });
    await readResult(h, 'later', shopTree, 'app = await cua.getApp("Safari")');
    assert.match(await clickResult(h, 'stale', safariResult('stale', popupTree)), PLAIN, JSON.stringify(later));
  }
  // The count is used once: a second new window from the shop gets the plain note.
  h = await safariHarness(t);
  assert.match(await clickResult(h, 'first', safariResult('first', popupTree)), POPUP_LINE);
  await clickResult(h, 'close', safariResult('close', shopTree));
  assert.match(await clickResult(h, 'second', safariResult('second', safariTree('DemoID', 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'))),
    /The window it shows now is "sleight benchmark — DemoID" in Safari\.$/);
  // The action ran in a window other than the counted one: a window the session saw after the count, through a read whose
  // probe gave no answer.
  h = await safariHarness(t, { probes: [ONE, null] });
  await readResult(h, 'other', safariTree('Mail', 'BBBBBBBB-BBBB-CCCC-DDDD-EEEEEEEEEEEE'));
  assert.match(await clickResult(h, 'fromother', safariResult('fromother', popupTree)), /The window it shows now is "sleight benchmark — DemoID" in Safari\.$/);
  // Back to a window this session already read.
  h = await safariHarness(t);
  await readResult(h, 'popup', popupTree);
  await readResult(h, 'shop', shopTree);
  assert.match(await clickResult(h, 'switch', safariResult('switch', popupTree)), PLAIN);
  // The same window ID under a new title (a navigation in the same window), and with Safari's IsSecure flipped.
  h = await safariHarness(t);
  assert.doesNotMatch(await clickResult(h, 'nav', safariResult('nav', safariTree('Cart · Tidewell Demo Shop', SHOP).replace('IsSecure=false', 'IsSecure=true'))), /earlier read counted|the pop-up's opener/);
  // Roots without an ID (Firefox) keep the plain note.
  h = await safariHarness(t, { tree: shopTree.replace(/, ID: [^,]+/, '') });
  assert.match(await clickResult(h, 'noid', safariResult('noid', popupTree.replace(/, ID: [^,]+/, ''))), PLAIN);
  // A result that failed says nothing about where a window came from (popup-window.test.mjs covers the dropped count).
  h = await safariHarness(t);
  h.send(rpc('fail', 'js', { code: 'await app.click(4); await app.getAXState()' })); await settled();
  h.reply({ jsonrpc: '2.0', id: 'fail', result: { isError: true, content: [{ type: 'text', text: popupTree }], _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.Safari' } } } } });
  await settled();
  assert.doesNotMatch(noteText(h.received.at(-1)), /earlier read counted|the pop-up's opener/);
});
function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'sleight-relay-lease-'));
  const path = join(directory, 'a.txt');
  writeFileSync(path, 'before\n');
  const relays = [];
  t.after(() => { for (const r of relays) r.close(); removeTemp(directory); });
  const harness = (holder, { fresh, ...options } = {}) => {
    const clientIn = new PassThrough(), clientOut = new PassThrough(), serverIn = new PassThrough(), serverOut = new PassThrough();
    const forwarded = [], received = [];
    for (const [stream, output] of [[serverIn, forwarded], [clientOut, received]]) {
      stream.setEncoding('utf8').on('data', d => d.split('\n').filter(Boolean).forEach(line => output.push(JSON.parse(line))));
    }
    // The tests below move Date, and the leases with it.
    const inputLease = new InputLease({ directory, holder, clock: () => Date.now() });
    const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, inputLease, changeReview: true,
      // Recovery needs a running check; unless a test passes its own, every app is running.
      runningProbe: () => ({ status: 'responding' }), ...options });
    relays.push(relay);
    const send = msg => clientIn.write(JSON.stringify(modCall(msg)) + '\n');
    const reply = msg => serverOut.write(JSON.stringify(modCall(msg)).replaceAll('file:///tmp/a.txt', pathToFileURL(path).href) + '\n');
    if (!fresh) { send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); reply(result('read')); }
    forwarded.length = received.length = 0;
    return { send, reply, forwarded, received, relay, inputLease, serverIn, serverOut, clientOut };
  };
  return { a: harness('A'), b: harness('B'), directory, path, harness };
}
async function selectedHarness(t, options = {}) {
  const { harness, path } = setup(t);
  const target = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'a.txt', url: pathToFileURL(path).href };
  let failSelection = false;
  const h = harness('selection lifecycle', { changeReview: false, localTools: {
    tools: [SELECT_WINDOW_TOOL], target: async () => target,
    call: async () => failSelection ? { isError: true, content: [{ type: 'text', text: 'Selection failed' }] }
      : { content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] },
  }, ...options });
  h.send(rpc('select', 'select_window', { app: 'TextEdit', url: target.url })); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc('verify', 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result('verify'));
  h.forwarded.length = h.received.length = 0;
  return { h, target, failSelection: () => { failSelection = true; } };
}
test('hidden recovery for another app keeps the confirmed selected window and its action note', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { h } = await selectedHarness(t);
  for (const id of [1, 2]) {
    h.send(rpc(id, 'js', { code: 'let calc = await cua.getApp("Calculator")' }));
    h.reply({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: '-10005 timeoutReached' }] } });
  }
  h.send(rpc(3, 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result(3));
  t.mock.timers.tick(20000);
  const probe = h.forwarded.at(-1);
  assert.match(String(probe.id), /^sleight-helper-/);
  h.reply({ jsonrpc: '2.0', id: probe.id, result: { content: [{ type: 'text', text: 'Window: "Calculator", App: Calculator' }],
    _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.calculator' } } } } });
  h.send(rpc(4, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(h.forwarded.at(-1).id, 4);
  h.reply(result(4, 'Window: "b.txt", App: TextEdit'));
  assert.match(windowContent(h.received.at(-1)).at(-1).text, /outcome unconfirmed.*a.txt.*b.txt/);
});

test('reset releases a selection and a new document read permits later actions', async t => {
  const { h } = await selectedHarness(t);
  h.send(rpc(1, 'js_reset')); h.reply(result(1, 'reset'));
  h.send(rpc(2, 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result(2, 'Window: "b.txt", App: TextEdit'));
  h.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(h.forwarded.at(-1).id, 3); h.reply(result(3, 'Window: "b.txt", App: TextEdit'));
});
test('Save As and closing a selected window release selection after a confirmed change', async t => {
  for (const firstResponse of ['Window: "b.txt", App: TextEdit\nURL: file:///tmp/b.txt', 'closed']) {
    const { h } = await selectedHarness(t);
    h.send(rpc(1, 'js', { code: 'await app.pressKey("super+w")' })); h.reply(result(1, firstResponse));
    h.send(rpc(2, 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result(2, 'Window: "b.txt", App: TextEdit'));
    h.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
    assert.equal(h.forwarded.at(-1).id, 3); h.reply(result(3, 'Window: "b.txt", App: TextEdit'));
    assert.equal(windowContent(h.received.at(-1)).length, 1);
  }
});
test('failed reselection releases the previous selected window', async t => {
  const { h, failSelection } = await selectedHarness(t); failSelection();
  h.send(rpc(1, 'select_window', { app: 'TextEdit', title: 'missing' })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.at(-1).result.isError, true);
  h.send(rpc(2, 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result(2, 'Window: "b.txt", App: TextEdit'));
  h.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(h.forwarded.at(-1).id, 3); h.reply(result(3, 'Window: "b.txt", App: TextEdit'));
});
test('document mode retains its document_scope guard after window selection', async t => {
  const { h } = await selectedHarness(t, { approvalScope: 'document', ask: async () => 'accept' });
  h.send(rpc(1, 'document_scope')); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  const code = h.forwarded.at(-1).params.arguments.code;
  assert.match(code, /Document scope stopped.*document_scope/);
  assert.doesNotMatch(code, /Selected window changed/); h.reply(result(2));
});
test('lease refusal occurs before forwarding; standalone reads still pass', t => {
  const { a, b } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  b.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(a.forwarded.length, 1);
  assert.equal(b.forwarded.length, 0);
  assert.equal(b.relay.snapshotDirectory, undefined, 'a refused contender captures no snapshot');
  assert.match(b.received[0].result.content[0].text, /Input lease.*A.*30 s/);
  b.send(rpc(3, 'js', { code: 'await app.getAXState({ disableDiffing: true })' }));
  assert.equal(b.forwarded.length, 1);
  a.reply(result(1)); b.reply(result(3));
});

test('actions carry both guards and retain the original saved snapshot across turns', t => {
  const { a, path } = setup(t);
  assert.equal(a.relay.snapshotDirectory, undefined, 'discovery remains a read');
  a.send(rpc(1, 'js', { code: 'await app.typeText("first")' }));
  const bank = a.relay.snapshotDirectory;
  assert.ok(existsSync(bank), 'snapshot exists before forwarding');
  const code = a.forwarded[0].params.arguments.code;
  assert.match(code, /record.token !== state.lease.token/);
  assert.match(code, /observed\[key\] !== state\.expected\?\.\[key\]/);
  writeFileSync(path, 'first\n'); a.reply(result(1));
  a.send(rpc(2, 'turn_ended'));
  assert.ok(existsSync(bank), 'turn end retains review snapshots');
  a.send(rpc(3, 'js', { code: 'await app.typeText("second")' }));
  writeFileSync(path, 'second\n'); a.reply(result(3));
  a.send(rpc(4, 'review_changes', { op: 'list' }));
  assert.match(a.received.at(-1).result.content[0].text, /^  -before\n  \+second$/m);
  a.relay.close(); assert.equal(existsSync(bank), false);
  assert.equal(a.inputLease.owned.size, 0);
});

for (const [binding, reread, handle] of [
  ['reassignment', 'app = await cua.getApp("TextEdit")', 'app'],
  ['let', 'let app = await cua.getApp("TextEdit")', 'app'],
  ['const', 'const x = await cua.getApp("TextEdit")', 'x'],
  ['bare', 'await cua.getApp("TextEdit")', 'app'],
]) {
  test(`TextEdit transcript reread captures a later copy with ${binding}, despite overlapping Open`, t => {
    const events = [];
    const { directory, harness } = setup(t);
    const a = harness('transcript', { trace: (direction, msg) => events.push({ direction, msg }) });
    const path = join(realpathSync(directory), `${binding}.txt`);
    writeFileSync(path, 'alpha beta gamma\n');
    const document = `Window: "${binding}.txt", App: TextEdit.\n0 standard window ${binding}.txt, Secondary Actions: Raise, URL: ${pathToFileURL(path).href}\n2 text entry area Value: alpha beta gamma`;
    const dialog = 'Window: "Open", App: TextEdit.\n0 standard window Open\n64 button Open';
    a.send(rpc(1, 'js', { code: 'await app.pressKey("super+o"); await app.getAXState()' }));
    a.reply(result(1, dialog));
    a.send(rpc(2, 'js', { code: `await app.pressKey("super+shift+g"); await app.typeText(${JSON.stringify(path)}); await app.pressKey("Return"); await app.getAXState()` }));
    a.reply(result(2, dialog));
    a.send(rpc(3, 'js', { code: 'await app.click(64)' }));
    a.send(rpc(4, 'js', { code: reread })); // Both benchmark transcripts sent this before click returned.
    a.reply(result(3, document));
    assert.equal(events.some(e => e.direction === 'snapshot-after-read' && e.msg.path === path), false);
    a.reply(result(4, document));
    const snapshot = events.find(e => e.direction === 'snapshot-after-read' && e.msg.path === path);
    assert.ok(snapshot, 'the completed standalone read captures the newly discovered document');
    assert.equal(readFileSync(snapshot.msg.snapshot, 'utf8'), 'alpha beta gamma\n');
    a.send(rpc(5, 'js', { code: `await ${handle}.selectText(2, "beta"); await ${handle}.typeText("delta"); await ${handle}.pressKey("super+s"); await ${handle}.getAXState()` }));
    assert.ok(a.forwarded.some(m => m.id === 5), 'the edit reaches the engine with leases and change review enabled');
    writeFileSync(path, 'alpha delta gamma\n'); a.reply(result(5, document));
    a.send(rpc(6, 'review_changes', { op: 'list' }));
    assert.match(a.received.at(-1).result.content[0].text, /^Undo starts at the later copy[\s\S]*^  -alpha beta gamma\n  \+alpha delta gamma$/m);
  });
}

test('an early reread waits for the pending action, then a fresh read captures the later copy', t => {
  const events = [];
  const { directory, harness } = setup(t);
  const a = harness('early read', { trace: (direction, msg) => events.push({ direction, msg }) });
  const path = join(realpathSync(directory), 'early.txt');
  writeFileSync(path, 'before\n');
  const document = `Window: "early.txt", App: TextEdit\nURL: ${pathToFileURL(path).href}`;
  a.send(rpc(1, 'js', { code: 'await app.pressKey("super+o")' }));
  a.reply(result(1, 'Window: "Open", App: TextEdit\n0 standard window Open\n64 button Open'));
  a.send(rpc(2, 'js', { code: 'await app.click(64)' }));
  a.send(rpc(3, 'js', { code: 'const x = await cua.getApp("TextEdit")' }));
  a.reply(result(3, document));
  assert.equal(a.received.at(-1).result.isError, undefined, 'the read remains available');
  assert.match(a.received.at(-1).result.content.at(-1).text, /action is still pending.*another standalone cua.getApp read/);
  assert.equal(events.some(e => e.direction === 'snapshot-after-read'), false);
  a.reply(result(2, document));
  a.send(rpc(4, 'js', { code: 'await cua.getApp("TextEdit")' }));
  a.reply(result(4, document));
  assert.ok(events.some(e => e.direction === 'snapshot-after-read' && e.msg.path === path));
  a.send(rpc(5, 'js', { code: 'await app.typeText("after")' }));
  assert.ok(a.forwarded.some(m => m.id === 5));
  a.reply(result(5, document));
});

test('leases and change review allow Cmd+O followed by typing a path into its sheet', async t => {
  const { a, path } = setup(t);
  let ui = `Window: "a.txt", App: TextEdit\nURL: ${pathToFileURL(path).href}`;
  const writes = [];
  const raw = { getAXState: async () => ui,
    pressKey: async key => { if (key === 'super+o') ui = 'Window: "Open", App: TextEdit\n0 standard window Open';
      if (key === 'super+shift+g') ui = 'Window: "", App: TextEdit\n0 sheet ID: GoToWindow'; },
    typeText: async value => writes.push(value) };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  t.after(() => { delete globalThis.__sleightDocumentGuard; });
  for (const [id, code] of [[1, 'await app.pressKey("super+o");'],
    [2, 'await app.pressKey("super+shift+g"); await app.typeText("/tmp/next.txt"); await app.pressKey("Return");']]) {
    a.send(rpc(id, 'js', { code }));
    const forwarded = a.forwarded.find(m => m.id === id);
    assert.ok(forwarded, 'dialog actions are forwarded with both features on');
    await new AsyncFunction('app', 'cua', 'nodeRepl', forwarded.params.arguments.code)(raw, { getApp: async () => raw }, { write() {} });
    a.reply(result(id, ui));
  }
  assert.deepEqual(writes, ['/tmp/next.txt']);
  assert.equal(a.inputLease.owned.size, 2, 'both action calls acquired their observed window lease');
  const key = [...a.inputLease.owned.keys()].at(-1);
  const leasePath = join(a.inputLease.directory, key + '.json');
  const record = readFileSync(leasePath, 'utf8');
  const code = a.forwarded.find(m => m.id === 2).params.arguments.code;
  try {
    writeFileSync(leasePath, JSON.stringify({ ...JSON.parse(record), token: 'replaced' }));
    await assert.rejects(new AsyncFunction('app', 'cua', 'nodeRepl', code)(raw, { getApp: async () => raw }, { write() {} }), /ownership lost/);
    assert.deepEqual(writes, ['/tmp/next.txt'], 'dialog allowance never bypasses the lease token');
  } finally { writeFileSync(leasePath, record); }
});

test('ordinary leased actions leave change review off', t => {
  const { harness } = setup(t);
  const h = harness('default lease', { changeReview: false });
  h.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(h.forwarded.length, 1);
  assert.equal(h.relay.snapshotDirectory, undefined);
  assert.match(h.forwarded[0].params.arguments.code, /record.token !== state.lease.token/);
  h.reply(result(1));
});

test('window selection holds the app lease and needs a matching standalone acquisition', async t => {
  const { harness, path, b } = setup(t);
  const target = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'a.txt', url: pathToFileURL(path).href };
  let selections = 0;
  const h = harness('selector', { localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => target,
    call: async (_, args) => { assert.equal(args.expectedAppId, target.appId); selections++;
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }; } } });
  h.send(rpc(1, 'select_window', { app: 'TextEdit', url: target.url })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(selections, 1);
  b.send(rpc(9, 'js', { code: 'await app.typeText("x")' })); assert.equal(b.forwarded.length, 0);
  h.send(rpc(2, 'js', { code: 'await app.typeText("x")' })); assert.equal(h.forwarded.length, 0);
  assert.match(h.received.at(-1).result.content[0].text, /selected window is not confirmed.*Begin js with.*name or bundle ID.*actions may follow on its returned handle/);
  h.send(rpc(3, 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result(3, 'Window: "b.txt", App: TextEdit'));
  assert.match(h.received.at(-1).result.content.at(-1).text, /selected window not observed/);
  h.send(rpc(4, 'js', { code: 'await app.typeText("x")' })); assert.equal(h.forwarded.length, 1);
  h.send(rpc(5, 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result(5));
  assert.equal(h.received.at(-1).result.content.length, 1);
  h.send(rpc(6, 'js', { code: 'await app.typeText("x")' })); assert.equal(h.forwarded.length, 3);
  assert.match(h.forwarded.at(-1).params.arguments.code, /Selected window changed.*select_window/);
  h.reply(result(6));
  h.send(rpc(7, 'js_reset')); h.reply(result(7, 'reset'));
  h.send(rpc(8, 'js', { code: 'await app.typeText("x")' }));
  const acquisition = h.forwarded.at(-1);
  assert.match(String(acquisition.id), /^sleight-acquire/);
  h.reply(result(acquisition.id)); h.reply(result(8));
  assert.doesNotMatch(h.received.at(-1).result.content.map(c => c.text).join('\n'), /select_window/);
  h.send(rpc(10, 'js', { code: 'app = await cua.getApp("Calculator")' }));
  const other = result(10, 'Window: "Calculator", App: Calculator');
  other.result._meta['codex/toolSurface'].app.appId = 'com.apple.calculator'; h.reply(other);
  h.send(rpc(11, 'js', { code: 'await app.pressKey("1")' }));
  assert.equal(h.forwarded.at(-1).id, 11); h.reply(other);
});

test('suffix selection keeps the full-title acquisition guard and app lease', async t => {
  const { harness, b } = setup(t);
  const target = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'Work: Project page', url: null };
  const h = harness('suffix selector', { fresh: true, changeReview: false,
    localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => ({ appId: target.appId, app: target.app }),
      call: async (_, args) => {
        assert.equal(args.expectedAppId, target.appId);
        assert.equal(args.title, 'Project page');
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, target,
          identity: { pid: 123, windowNumber: 22 }, note: 'matched by its title ending: Work: Project page' }) }] };
      } } });
  h.send(rpc('select', 'select_window', { app: 'TextEdit', title: 'Project page' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(h.received.at(-1).result.content[0].text, /matched by its title ending: Work: Project page/);
  b.send(rpc('competing', 'js', { code: 'await app.typeText("x")' }));
  assert.equal(b.forwarded.length, 0);
  assert.match(b.received.at(-1).result.content[0].text, /Input lease.*suffix selector/);
  h.send(rpc('short', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  h.reply(result('short', 'Window: "Project page", App: TextEdit'));
  assert.match(h.received.at(-1).result.content.at(-1).text, /selected window not observed/);
  h.send(rpc('blocked', 'js', { code: 'await app.typeText("x")' }));
  assert.equal(h.forwarded.length, 1);
  h.send(rpc('full', 'js', { code: 'app = await cua.getApp("TextEdit")' }));
  h.reply(result('full', 'Window: "Work: Project page", App: TextEdit'));
  h.send(rpc('action', 'js', { code: 'await app.typeText("x")' }));
  assert.equal(h.forwarded.at(-1).id, 'action');
  assert.match(h.forwarded.at(-1).params.arguments.code, /Work: Project page/);
  assert.match(h.forwarded.at(-1).params.arguments.code, /Selected window changed/);
  h.reply(result('action', 'Window: "Work: Project page", App: TextEdit'));
});

test('window selection cannot raise an app while another session holds one of its documents', async t => {
  const { a, harness } = setup(t);
  let selections = 0;
  const h = harness('selector', { localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => ({ appId: 'com.apple.TextEdit' }),
    call: async () => { selections++; return { content: [] }; } } });
  a.send(rpc(1, 'js', { code: 'await app.typeText("x")' })); a.reply(result(1));
  h.send(rpc(2, 'select_window', { app: 'TextEdit', title: 'b.txt' })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(selections, 0); assert.match(h.received.at(-1).result.content[0].text, /Input lease.*A/);
});
test('open_file runs when its app isn\'t running yet; other local tools still need the app', async t => {
  const { harness } = setup(t);
  const called = [];
  const notRunning = async () => { throw new Error('Input lease: the local tool needs one running app with a bundle ID; launch it first'); };
  const h = harness('opener', { localTools: { tools: [{ name: 'open_file', inputSchema: { type: 'object' } }, { name: 'drag', inputSchema: { type: 'object' } }], target: notRunning,
    call: async name => { called.push(name); return { content: [{ type: 'text', text: 'ok' }] }; } } });
  h.send(rpc(1, 'open_file', { app: 'TextEdit', path: '/tmp/a.txt' })); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc(2, 'drag', { app: 'TextEdit', from: [1, 1], to: [2, 2] })); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(called, ['open_file']);
  assert.match(h.received.at(-1).result.content[0].text, /launch it first/);
});
test('a retained same-name handle cannot replace the selected bundle through an AX read', async t => {
  const { harness, path } = setup(t);
  const target = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'a.txt', url: pathToFileURL(path).href };
  const h = harness('bundle selector', { localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => target,
    call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }) } });
  h.send(rpc(1, 'select_window', { app: 'TextEdit', url: target.url })); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc(2, 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result(2));
  h.send(rpc(3, 'js', { code: 'await other.getAXState({ disableDiffing: true })' }));
  const other = result(3); other.result._meta['codex/toolSurface'].app.appId = 'another.bundle'; h.reply(other);
  h.send(rpc(4, 'js', { code: 'await other.typeText("x")' }));
  assert.equal(h.forwarded.length, 2); assert.match(h.received.at(-1).result.content[0].text, /selected window is not confirmed/);
});
test('document mode permits selection but still requires document approval after its matching read', async t => {
  const { harness, path } = setup(t);
  const target = { appId: 'com.apple.TextEdit', app: 'TextEdit', title: 'a.txt', url: pathToFileURL(path).href };
  const h = harness('document selector', { approvalScope: 'document', ask: async () => 'accept',
    localTools: { tools: [SELECT_WINDOW_TOOL], target: async () => target,
      call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, target }) }] }) } });
  h.send(rpc(1, 'select_window', { app: 'TextEdit', url: target.url })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.at(-1).result.isError, undefined);
  h.send(rpc(2, 'js', { code: 'app = await cua.getApp("TextEdit")' })); h.reply(result(2));
  h.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(h.forwarded.length, 1); assert.match(h.received.at(-1).result.content[0].text, /not approved/);
  h.send(rpc(4, 'document_scope')); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc(5, 'js', { code: 'await app.typeText("x")' })); assert.equal(h.forwarded.length, 2); h.reply(result(5));
});

test('AX re-read after a guard stop restores the known bundle identity', t => {
  const { a } = setup(t);
  a.send(rpc('unsaved', 'js', { code: 'app = await cua.getApp("TextEdit")' }));
  a.reply(result('unsaved', 'Window: "Untitled", App: TextEdit'));
  a.forwarded.length = 0;
  a.send(rpc(1, 'js', { code: 'await app.pressKey("super+s")' }));
  a.reply({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [
    { type: 'text', text: 'Input lease stopped this action: window or URL changed.' },
  ] } });
  a.send(rpc(2, 'js', { code: 'await app.getAXState({disableDiffing:true})' }));
  const reread = result(2, 'Window: "Untitled", App: TextEdit'); delete reread.result._meta; a.reply(reread);
  a.send(rpc(3, 'js', { code: 'await app.typeText("restored")' }));
  assert.equal(a.forwarded.length, 3, JSON.stringify(a.received));
  a.reply(result(3));
});

test('inventory reads do not erase a completed window target', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'await cua.listApps()' }));
  a.reply({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'TextEdit' }] } });
  a.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(a.forwarded.length, 2, JSON.stringify(a.received));
  a.reply(result(2));
});

test('bare getApp after reset recovers the session window bundle identity', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js_reset')); a.reply(result(1, 'reset'));
  a.send(rpc(2, 'js', { code: 'await cua.getApp("TextEdit")' }));
  const reread = result(2); delete reread.result._meta; a.reply(reread);
  a.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(a.forwarded.length, 3, JSON.stringify(a.received));
  a.reply(result(3));
});

test('an acquisition that ends by naming its handle is still an acquisition', t => {
  // Haiku 5.5 sent this three times on 2026-10-08 and was refused each time.
  for (const code of ['let app = await cua.getApp("com.apple.TextEdit"); app', 'const doc = await cua.getApp("TextEdit");\ndoc;']) {
    const a = setup(t).harness('fresh', { fresh: true });
    a.send(rpc(1, 'js', { code })); a.reply(result(1));
    assert.equal(a.forwarded.length, 1, JSON.stringify(a.received));
    assert.doesNotMatch(a.forwarded[0].params.arguments.code, /;\s*(app|doc);?\s*$/);
    a.send(rpc(2, 'js', { code: `await ${code.match(/(app|doc) =/)[1]}.typeText("x")` }));
    assert.equal(a.forwarded.length, 2, JSON.stringify(a.received));
    a.reply(result(2));
  }
});

test('a refused first call that names its app gets that app\'s bare acquisition as the advice', t => {
  const a = setup(t).harness('fresh', { fresh: true });
  // An inline acquisition isn't a leading statement, so the relay can't split it off.
  a.send(rpc(1, 'js', { code: 'await (await cua.getApp("com.apple.TextEdit")).typeText("x")' }));
  const recovery = a.received.at(-1).result.content[0].text.match(/`([^`]+)`/)?.[1];
  assert.equal(recovery, 'let app = await cua.getApp("com.apple.TextEdit")');
  a.send(rpc(2, 'js', { code: recovery })); a.reply(result(2));
  a.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(a.forwarded.length, 2, JSON.stringify(a.received));
  a.reply(result(3));
});

test('a trailing name that is not the acquired handle is left alone', t => {
  const a = setup(t).harness('fresh', { fresh: true });
  a.send(rpc(1, 'js', { code: 'let app = await cua.getApp("com.apple.TextEdit"); other' }));
  assert.equal(a.forwarded.length, 1);
  assert.doesNotMatch(a.forwarded[0].params.arguments.code, /\bother;?\s*$/, 'the acquisition goes alone');
  a.reply(result(a.forwarded[0].id));
  assert.equal(a.forwarded[1].id, 1);
  assert.match(a.forwarded[1].params.arguments.code, /\bother;?\s*$/m, 'the rest follows under the lease');
});

// 13 refusals in 29 TextEdit runs cost a turn each (2026-10-10): the relay now acquires first.
test('after a reset an action re-acquires the confirmed app, and runs when the window is the same', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js_reset')); a.reply(result(1, 'reset'));
  a.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  const acquisition = a.forwarded.at(-1);
  assert.match(acquisition.params.arguments.code, /\nlet app = await cua\.getApp\("com\.apple\.TextEdit"\)$/);
  a.reply(result(acquisition.id));
  assert.equal(a.forwarded.at(-1).id, 2, JSON.stringify(a.received));
  a.reply(result(2));
  assert.equal(a.received.at(-1).id, 2);
  assert.ok(!a.received.at(-1).result.isError);
});
test('after an error drops the lease, a changed window refuses the action and shows the new read', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.click(2)' }));
  a.reply({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'Computer Use server error -10005: timeoutReached' }],
    _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.TextEdit' } } } } });
  a.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  const acquisition = a.forwarded.at(-1);
  assert.match(acquisition.params.arguments.code, /cua\.getApp\("com\.apple\.TextEdit"\)/);
  a.reply(result(acquisition.id, 'Window: "b.txt", App: TextEdit'));
  assert.notEqual(a.forwarded.at(-1).id, 2, 'the typing never reaches the engine');
  const reply = a.received.at(-1);
  assert.equal(reply.id, 2); assert.equal(reply.result.isError, true);
  assert.match(reply.result.content.at(-1).text, /nothing from this call ran/);
  assert.ok(reply.result.content.some(c => /b\.txt/.test(c.text)), 'the new read comes with the refusal');
});

test('bundle identity is not inherited by an unrelated window or another session', t => {
  const { a, b } = setup(t);
  a.send(rpc(1, 'js', { code: 'await cua.getApp("Chess")' }));
  const unknown = result(1, 'Window: "Game", App: Chess'); delete unknown.result._meta;
  a.reply(unknown);
  a.send(rpc(2, 'js', { code: 'await app.click(1)' }));
  assert.equal(a.forwarded.length, 1);
  assert.equal(a.received.at(-1).result.isError, true);
  b.send(rpc(3, 'js', { code: 'await app.typeText("x")' })); b.reply(result(3));
  assert.equal(b.forwarded.length, 1);
});

test('a new bundle with the same display name cannot inherit a cached lease target', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'let other = await cua.getApp("org.other.TextEdit")' }));
  const unknown = result(1, 'Window: "Other", App: TextEdit'); delete unknown.result._meta;
  a.reply(unknown);
  a.send(rpc(2, 'js', { code: 'await other.typeText("x")' }));
  assert.equal(a.forwarded.length, 1);
  assert.equal(a.received.at(-1).result.isError, true);
});

test('a const app recovery uses a bare acquisition instead of reassigning the binding', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'const app = await cua.getApp("TextEdit")' })); a.reply(result(1));
  a.send(rpc(2, 'js', { code: 'await app.pressKey("super+s")' }));
  a.reply({ jsonrpc: '2.0', id: 2, result: { isError: true, content: [{ type: 'text', text: 'stopped' }] } });
  a.send(rpc(3, 'js', { code: 'await app.click(1)' }));
  // Never `let app = …` over a const binding: a bare acquisition, which the relay assigns to globalThis.app.
  assert.match(a.forwarded.at(-1).params.arguments.code, /\n(?:globalThis\.app = )?await cua\.getApp\("com\.apple\.TextEdit"\)$/);
});

test('interleaving known and unknown same-name handles never lends the known bundle ID', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'let te = await cua.getApp("com.apple.TextEdit")' })); a.reply(result(1));
  a.send(rpc(2, 'js', { code: 'let other = await cua.getApp("org.other.TextEdit")' }));
  const unknown = result(2, 'Window: "Other", App: TextEdit'); delete unknown.result._meta;
  a.reply(unknown);
  a.send(rpc(3, 'js', { code: 'await te.getAXState({disableDiffing:true})' }));
  const knownRead = result(3); delete knownRead.result._meta; a.reply(knownRead);
  a.send(rpc(4, 'js', { code: 'await other.getAXState({disableDiffing:true})' }));
  a.reply({ ...unknown, id: 4 });
  a.send(rpc(5, 'js', { code: 'await other.typeText("x")' }));
  assert.equal(a.forwarded.length, 4);
  assert.equal(a.received.at(-1).result.isError, true);
});

test('recovery follows an unknown handle after an interleaved read of another app', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'let chess = await cua.getApp("Chess")' }));
  const unknown = result(1, 'Window: "Game", App: Chess'); delete unknown.result._meta; a.reply(unknown);
  a.send(rpc(2, 'js', { code: 'await app.getAXState({disableDiffing:true})' }));
  const knownRead = result(2); delete knownRead.result._meta; a.reply(knownRead);
  a.send(rpc(3, 'js', { code: 'await chess.getAXState({disableDiffing:true})' })); a.reply({ ...unknown, id: 3 });
  a.send(rpc(4, 'js', { code: 'await chess.click(1)' }));
  assert.match(a.received.at(-1).result.content[0].text, /`let app = await cua.getApp\("Chess"\)`/);
});

test('a failed acquisition never becomes the recovery advice; the last good app stays', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'let app = await cua.getApp("nosuchapp")' }));
  a.reply({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'Invalid app: nosuchapp' }] } });
  a.send(rpc(2, 'js', { code: 'await app.click(1)' }));
  const acquisition = a.forwarded.at(-1).params.arguments.code;
  assert.doesNotMatch(acquisition, /nosuchapp/);
  assert.match(acquisition, /\nlet app = await cua\.getApp\("com\.apple\.TextEdit"\)$/);
});

// calculator-click, 2026-10-10: `const state = await cua.getState(); return state;` was refused and
// cost a turn. A read bound to a name is still the same literal read.
test('a read bound to a name and returned passes as a read, and an action bound the same way does not', t => {
  const fresh = setup(t).harness('bound', { fresh: true });
  fresh.send(rpc(1, 'js', { code: 'const state = await cua.getState(); return state;' }));
  assert.equal(fresh.forwarded.at(-1)?.id, 1);
  fresh.reply(result(1));
  const other = setup(t).harness('bound-action', { fresh: true });
  other.send(rpc(0, 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  other.reply(result(0, ''));
  other.send(rpc(2, 'js', { code: 'const x = await app.click(3); return x;' }));
  assert.equal(other.forwarded.some(m => m.id === 2), false);
});

test('a refused inventory statement is told the one-expression form that passes', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js_reset')); a.reply(result(1, 'reset'));
  // With no app this session ever confirmed, there's nothing to acquire for it.
  const fresh = setup(t).harness('fresh', { fresh: true });
  fresh.send(rpc(2, 'js', { code: 'let apps = await cua.listApps(); apps.length' }));
  assert.match(fresh.received.at(-1).result.content[0].text, /one expression with plain quotes, such as `\(await cua\.listApps\(\)\)\.map/);
});

// AB1: the Firefox race round (2026-10-17) sent Claude back to getState after it had read getState, and getState acquires
// nothing. An app id the code compares against names the app, and after getState the advice is getApp.
test('a refused lookup that compares an app id is told to acquire that app', t => {
  const fresh = setup(t).harness('named-id', { fresh: true });
  fresh.send(rpc(1, 'js', { code: 'const apps = await cua.listApps();\nconst ff = apps.find(a => a.id === "org.example.browser");\nnodeRepl.write(JSON.stringify(ff));' }));
  assert.match(fresh.received.at(-1).result.content[0].text, /Send exactly `let app = await cua\.getApp\("org\.example\.browser"\)` in js\./);
});

test('after a getState read, a refused lookup is told to acquire the app by its id, not to read getState again', t => {
  const fresh = setup(t).harness('after-state', { fresh: true });
  fresh.send(rpc(1, 'js', { code: 'await cua.getState();' }));
  assert.equal(fresh.forwarded.at(-1)?.id, 1);
  fresh.reply(result(1, '{"apps":[]}'));
  fresh.send(rpc(2, 'js', { code: 'const apps = await cua.listApps(); nodeRepl.write(JSON.stringify(apps.filter(a => /fox/i.test(a.id))));' }));
  const text = fresh.received.at(-1).result.content[0].text;
  assert.match(text, /Send `let app = await cua\.getApp\("<id>"\)` in js, with the app's id from getState\./);
  assert.doesNotMatch(text, /cua\.getState\(\)` in js/);
});

test('first-call docs without a js_reset mean the engine session restarted: handles are forgotten', t => {
  const { a } = setup(t);
  const docs = '## Computer Use\n\nControl native apps.\n';
  a.send(rpc(1, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); a.reply(result(1, docs + header));
  assert.equal(a.received.at(-1).result.content.length, 1);
  a.send(rpc(2, 'js', { code: 'await app.getAXState()' }));
  a.reply({ jsonrpc: '2.0', id: 2, result: { isError: true, content: [{ type: 'text', text: 'app is not defined\n' + docs }] } });
  assert.match(a.received.at(-1).result.content.at(-1).text, /session restarted.*`let app = await cua\.getApp/);
  a.send(rpc(3, 'js', { code: 'await app.click(1)' }));
  const acquisition = a.forwarded.at(-1);
  assert.match(String(acquisition.id), /^sleight-acquire/, 'the action waits for a new acquisition');
  a.reply(result(acquisition.id, header)); a.reply(result(3));
  a.send(rpc(4, 'js_reset')); a.reply(result(4, 'js kernel reset'));
  a.send(rpc(5, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); a.reply(result(5, docs + header));
  assert.doesNotMatch(a.received.at(-1).result.content.at(-1).text, /session restarted/, 'docs after js_reset are expected');
});

test('a guard stop keeps the lease from the header it read; any other error drops it', t => {
  for (const [text, kept] of [[`sleight stopped before click(3): an earlier action in this call changed what element 3 is.\n${header}`, true],
    ['Computer Use server error -10005: timeoutReached', false]]) {
    const a = setup(t).harness('stop', { changeReview: false });
    a.send(rpc(0, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); a.reply(result(0));
    a.send(rpc(1, 'js', { code: 'await app.click(2); await app.click(3)' }));
    a.reply({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text }],
      _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.TextEdit' } } } } });
    a.send(rpc(2, 'js', { code: 'await app.click({ id: "Save" })' }));
    // Save needs an AXDocument baseline after the failed call. A retained lease uses its handle;
    // without that lease, recovery must acquire the app again before any input.
    const read = a.forwarded.at(-1);
    assert.match(String(read.id), /^sleight-acquire/);
    assert.match(read.params.arguments.code, kept ? /await app\.getAXState\(/ : /await cua\.getApp\(/);
    assert.equal(a.forwarded.length, 3);
    if (kept) {
      a.reply(result(read.id));
      assert.equal(a.forwarded.at(-1).id, 2);
      a.reply(result(2));
    }
  }
});

test('inventory search strings that mention getApp do not erase the target', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'JSON.stringify((await cua.listApps()).filter(a => a.name === "cua.getApp("))' }));
  a.reply({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '[]' }] } });
  a.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(a.forwarded.length, 2);
  a.reply(result(2));
});

test('a Save baseline after a guard stop cannot adopt a window the user switched to', t => {
  const a = setup(t).harness('save baseline', { changeReview: false });
  a.send(rpc(0, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); a.reply(result(0));
  a.send(rpc(1, 'js', { code: 'await app.click(2)' }));
  a.reply({ ...result(1, `sleight stopped before click(2): element changed.\n${header}`),
    result: { ...result(1).result, isError: true, content: [{ type: 'text', text: `sleight stopped before click(2): element changed.\n${header}` }] } });
  a.send(rpc(2, 'js', { code: 'await app.pressKey("super+s")' }));
  const read = a.forwarded.at(-1);
  assert.match(read.params.arguments.code, /await app\.getAXState\(/);
  a.reply(result(read.id, header.replace('"a.txt"', '"other.txt"').replace(/URL: .*/, 'URL: file:///tmp/other.txt')));
  assert.equal(a.forwarded.some(m => m.id === 2), false, 'Save must not reach the changed document');
  assert.match(a.received.at(-1).result.content.at(-1).text, /window changed/);
});

test('a Save baseline retains the native identity check for an equal-title replacement', async t => {
  let identity = 1;
  const a = setup(t).harness('save identity', { fresh: true, changeReview: false, windowIdentity: async window => ({
    ...window, status: 'ok', matches: 1, epoch: 'helper', window: identity, pid: 123, processStart: 1,
  }) });
  a.send(rpc(0, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); a.reply(result(0, duplicateTree));
  await new Promise(resolve => setImmediate(resolve));
  a.send(rpc(1, 'js', { code: 'await app.click(2)' })); await new Promise(resolve => setImmediate(resolve));
  const stopped = result(1, 'sleight stopped before click(2): element changed.\n' + duplicateTree);
  stopped.result.isError = true; a.reply(stopped);
  identity = 2;
  a.send(rpc(2, 'js', { code: 'await app.pressKey("super+s")' }));
  const read = a.forwarded.at(-1); a.reply(result(read.id, duplicateTree));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.forwarded.some(m => m.id === 2), false, 'Save must not reach the replacement window');
  assert.match(a.received.at(-1).result.content.at(-1).text, /native window.*changed/);
});

test('a failed snapshot prevents the leased action from reaching the engine', t => {
  const { a, path } = setup(t);
  rmSync(path);
  a.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(a.forwarded.length, 0);
  assert.match(a.received[0].result.content[0].text, /Change review.*cannot snapshot/);
  a.send(rpc(2, 'turn_ended'));
  assert.equal(a.inputLease.owned.size, 0);
});

test('a screenshot read cannot bypass the next action snapshot conflict check', t => {
  const { a, path } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("edit")' }));
  writeFileSync(path, 'edit\n'); a.reply(result(1));
  a.send(rpc(2, 'js', { code: 'await app.getScreenshot()' })); a.reply(result(2, 'image only'));
  writeFileSync(path, 'outside edit\n');
  a.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(a.forwarded.length, 2);
  assert.match(a.received.at(-1).result.content[0].text, /Change review.*cannot snapshot/);
  assert.equal(readFileSync(path, 'utf8'), 'outside edit\n');
});

test('review renews its reservation while the user decides and only the user can undo', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  const { a, b, path } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("edit")' }));
  writeFileSync(path, 'edit\n'); a.reply(result(1));
  a.send(rpc(2, 'turn_ended'));
  a.send(rpc(3, 'review_changes', { op: 'review', decision: 'undo' }));
  assert.equal(a.received.at(-1).result.isError, true);
  assert.equal(readFileSync(path, 'utf8'), 'edit\n');
  a.send(rpc(4, 'review_changes', { op: 'review' }));
  await new Promise(resolve => setImmediate(resolve));
  const prompt = a.received.find(m => m.method === 'elicitation/create');
  assert.deepEqual(prompt.params.requestedSchema.properties.decision.enum, ['keep', 'undo', 'later']);
  for (let i = 0; i < 8; i++) t.mock.timers.tick(5000);
  b.send(rpc(5, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(b.forwarded.length, 0);
  assert.match(b.received.at(-1).result.content[0].text, /Input lease.*A/);
  b.send(rpc(6, 'js', { code: 'await app.getAXState()' })); b.reply(result(6));
  a.send({ jsonrpc: '2.0', id: prompt.id, result: { action: 'accept', content: { decision: 'undo' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(readFileSync(path, 'utf8'), 'before\n');
  assert.match(a.received.find(m => m.id === 4).result.content[0].text, /undone/);
  assert.equal(a.inputLease.owned.size, 0, 'review releases its broad reservation after the decision');
  b.send(rpc(7, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(b.forwarded.length, 2); b.reply(result(7));
});

test('review refuses another holder before prompting, while review listing remains a read', async t => {
  const { a, b, path } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("edit")' }));
  writeFileSync(path, 'edit\n'); a.reply(result(1)); a.send(rpc(2, 'turn_ended'));
  b.send(rpc(3, 'js', { code: 'await app.typeText("x")' })); b.reply(result(3));
  a.send(rpc(4, 'review_changes', { op: 'list' }));
  assert.match(a.received.at(-1).result.content[0].text, /^  -before\n  \+edit$/m);
  a.send(rpc(5, 'review_changes', { op: 'review' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(a.received.at(-1).result.content[0].text, /Input lease.*B/);
  assert.equal(a.received.some(m => m.method === 'elicitation/create'), false);
});

test('a user Undo still refuses if review ownership expired before the decision', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { a, b, path } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("edit")' }));
  writeFileSync(path, 'edit\n'); a.reply(result(1)); a.send(rpc(2, 'turn_ended'));
  a.send(rpc(3, 'review_changes', { op: 'review' }));
  await new Promise(resolve => setImmediate(resolve));
  const prompt = a.received.find(m => m.method === 'elicitation/create');
  t.mock.timers.tick(31000);
  b.send(rpc(4, 'js', { code: 'await app.typeText("x")' })); b.reply(result(4));
  a.send({ jsonrpc: '2.0', id: prompt.id, result: { action: 'accept', content: { decision: 'undo' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(readFileSync(path, 'utf8'), 'edit\n');
  assert.equal(a.received.find(m => m.id === 3).result.isError, true);
  assert.match(a.received.find(m => m.id === 3).result.content[0].text, /Input lease.*expired/);
  assert.doesNotThrow(() => b.inputLease.renew(), 'the expired reviewer cannot remove its successor');
});
test('turn end releases; pending action cannot release early', t => {
  const { a, b, directory } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  a.send(rpc(2, 'turn_ended'));
  assert.ok(a.received[0].result.isError);
  b.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(b.forwarded.length, 0);
  a.reply(result(1)); a.send(rpc(4, 'turn_ended'));
  assert.equal(readdirSync(directory).filter(f => f.endsWith('.json')).length, 0);
  b.send(rpc(5, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(b.forwarded.length, 1); b.reply(result(5));
});
test('missing or ambiguous observation refuses actions and reset clears the target', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js_reset')); a.reply(result(1, 'reset'));
  a.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  const acquisition = a.forwarded.at(-1);
  assert.match(String(acquisition.id), /^sleight-acquire/);
  // An ambiguous read (two windows) confirms nothing, so the typing never goes out.
  a.reply(result(acquisition.id, header + '\nWindow: "b.txt", App: TextEdit'));
  assert.equal(a.forwarded.length, 2);
  assert.equal(a.received.at(-1).id, 2); assert.equal(a.received.at(-1).result.isError, true);
});
test('active calls renew every 5 s; completed calls stop renewing and close removes leases', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  for (let i = 0; i < 8; i++) t.mock.timers.tick(5000);
  const values = [...a.inputLease.owned.keys()];
  assert.ok(values.length);
  assert.doesNotThrow(() => a.inputLease.renew());
  a.reply(result(1));
  t.mock.timers.tick(30000);
  assert.throws(() => a.inputLease.renew(), /expired/);
  a.relay.close(); assert.equal(a.inputLease.owned.size, 0);
});

test('shutdown drains the running action before releasing and rejects new work', async t => {
  const { a, b } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  const done = a.relay.shutdown();
  a.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  assert.match(a.received[0].result.content[0].text, /closing/);
  b.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(b.forwarded.length, 0);
  a.reply(result(1)); await new Promise(resolve => setImmediate(resolve));
  const end = a.forwarded.at(-1); assert.equal(end.params.name, 'turn_ended');
  a.reply(result(end.id, 'ended')); await done;
  b.send(rpc(4, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(b.forwarded.length, 1); b.reply(result(4));
});

test('document grants remain necessary and do not bypass another session lease', async t => {
  const { a, harness } = setup(t);
  const document = harness('document session', { approvalScope: 'document', ask: async () => 'accept' });
  document.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(document.forwarded.length, 0);
  assert.equal(document.inputLease.owned.size, 0);
  document.send(rpc(2, 'document_scope')); await new Promise(resolve => setImmediate(resolve));
  a.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  document.send(rpc(4, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(document.forwarded.length, 0);
  assert.match(document.received.at(-1).result.content[0].text, /Input lease.*A/);
  a.reply(result(3));
});

test('approved document screenshot reads preserve identity without snapshots or leases', async t => {
  const { harness } = setup(t);
  const h = harness('document screenshot', { approvalScope: 'document', ask: async () => 'accept' });
  h.send(rpc(1, 'document_scope')); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc(2, 'js', { code: 'await app.getScreenshot()' }));
  h.reply({ jsonrpc: '2.0', id: 2, result: { content: [{ type: 'image', data: '', mimeType: 'image/png' }] } });
  assert.equal(h.received.find(m => m.id === 2).result.isError, undefined);
  assert.equal(h.relay.snapshotDirectory, undefined);
  assert.equal(h.inputLease.owned.size, 0);
  h.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(h.forwarded.length, 2, 'the approved document remains usable'); h.reply(result(3));
});

test('local actions take an app lease; inventory reads stay available', async t => {
  const { harness, b } = setup(t);
  const h = harness('local', { localTools: { tools: [{ name: 'drag', inputSchema: { type: 'object' } }, { name: 'menu_bar', inputSchema: { type: 'object' } }],
    call: async () => ({ content: [] }) } });
  h.send(rpc(1, 'drag', { app: 'TextEdit', from: [0, 0], to: [1, 1] }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received[0].result.isError, undefined);
  assert.equal(h.inputLease.owned.size, 1);
  b.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.match(b.received[0].result.content[0].text, /Input lease.*local/);
  h.send(rpc(2, 'menu_bar', { op: 'apps' })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.received.at(-1).result.isError, undefined);
});

test('hover reserves only its app and conflicts with another holder before approval', async t => {
  const { harness, b } = setup(t);
  let approvals = 0, actions = 0;
  const h = harness('hover', { ask: async () => { approvals++; return 'accept'; },
    localTools: { tools: [{ name: 'hover', inputSchema: { type: 'object' } }], target: async () => ({ appId: 'com.apple.TextEdit', app: 'TextEdit' }),
      call: async (_name, _args, approve) => { if (await approve(['hover', 'TextEdit'], 'Allow hover?')) actions++; return { content: [] }; } } });
  b.send(rpc(1, 'js', { code: 'await app.typeText("x")' })); b.reply(result(1));
  h.send(rpc(2, 'hover', { app: 'TextEdit', at: [1, 2] })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(actions, 0); assert.equal(approvals, 0);
  b.send(rpc(3, 'turn_ended'));
  h.send(rpc(4, 'hover', { app: 'TextEdit', at: [1, 2] })); await new Promise(resolve => setImmediate(resolve));
  h.send(rpc(5, 'hover', { app: 'TextEdit', at: [1, 2] })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(actions, 2); assert.equal(approvals, 1);
  assert.doesNotThrow(() => b.inputLease.acquire({ appId: 'com.apple.calculator', app: 'Calculator' }, 'app'));
});

test('a delayed local approval cannot act after expiry and another session takeover', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const { harness, b } = setup(t);
  let answer, actions = 0;
  const h = harness('local approval', { ask: () => new Promise(resolve => { answer = resolve; }),
    localTools: { tools: [{ name: 'drag', inputSchema: { type: 'object' } }], call: async (_name, _args, approve) => {
      if (await approve(['drag', 'TextEdit'], 'Allow drag?')) actions++;
      return { content: [] };
    } } });
  h.send(rpc(1, 'drag', { app: 'TextEdit' }));
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(31000);
  b.send(rpc(2, 'js', { code: 'await app.typeText("x")' })); b.reply(result(2));
  answer('accept'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(actions, 0);
  assert.match(h.received.find(m => m.id === 1).result.content[0].text, /Input lease.*expired/);
  assert.doesNotThrow(() => b.inputLease.renew());
});

test('a delayed local approval is cancelled while the session drains on shutdown', async t => {
  const { harness } = setup(t);
  let answer, actions = 0;
  const h = harness('local shutdown', { ask: () => new Promise(resolve => { answer = resolve; }),
    localTools: { tools: [{ name: 'drag', inputSchema: { type: 'object' } }], call: async (_name, _args, approve) => {
      if (await approve(['drag', 'TextEdit'], 'Allow drag?')) actions++;
      return { content: [] };
    } } });
  h.send(rpc(1, 'drag', { app: 'TextEdit' }));
  await new Promise(resolve => setImmediate(resolve));
  const done = h.relay.shutdown();
  answer('accept'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(actions, 0);
  assert.match(h.received.find(m => m.id === 1).result.content[0].text, /closing/);
  const end = h.forwarded.at(-1); h.reply(result(end.id, 'ended')); await done;
});

test('transient heartbeat contention retries; repeated contention stops the owned engine', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const { harness, directory } = setup(t);
  const faults = [];
  const h = harness('heartbeat', { onLeaseFault: err => faults.push(err) });
  h.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  const db = new DatabaseSync(join(directory, '.coordinator.sqlite'));
  db.exec('BEGIN IMMEDIATE'); t.mock.timers.tick(5000);
  db.exec('ROLLBACK'); t.mock.timers.tick(5000);
  assert.equal(faults.length, 0);
  assert.doesNotThrow(() => h.inputLease.renew());
  db.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < 3; i++) t.mock.timers.tick(5000);
  assert.equal(faults.length, 1);
  h.send(rpc(2, 'js', { code: 'await app.typeText("x")' }));
  assert.match(h.received[0].result.content[0].text, /closing/);
  db.exec('ROLLBACK'); db.close(); h.reply(result(1));
});

test('release failure is traced without crashing; persistent renewal errors stop the engine', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const { harness, directory } = setup(t);
  const traces = [], faults = [];
  const h = harness('failure', { trace: (direction, msg) => traces.push({ direction, msg }), onLeaseFault: err => faults.push(err) });
  h.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  const path = join(directory, [...h.inputLease.owned.keys()][0] + '.json');
  const original = readFileSync(path); writeFileSync(path, '{}');
  t.mock.timers.tick(5000);
  assert.equal(faults.length, 1);
  assert.doesNotThrow(() => h.relay.close());
  assert.ok(traces.some(t => t.direction === 'input-lease-release-error'));
  writeFileSync(path, original);
});

test('read polling during an active call cannot reset the heartbeat deadline', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  for (let id = 2; id < 42; id++) {
    a.send(rpc(id, 'js', { code: 'await app.getScreenshot()' }));
    a.reply(result(id)); t.mock.timers.tick(1000);
  }
  assert.doesNotThrow(() => a.inputLease.renew()); a.reply(result(1));
});

test('late approval after server input ends is suppressed; stream faults trigger teardown', async t => {
  const { harness } = setup(t);
  let answer;
  const traces = [], faults = [];
  const h = harness('late approval', { ask: () => new Promise(resolve => { answer = resolve; }),
    trace: (direction, msg) => traces.push({ direction, msg }), onLeaseFault: err => faults.push(err) });
  h.reply({ jsonrpc: '2.0', id: 'approval', method: 'elicitation/create', params: { message: 'Allow Computer Use?',
    _meta: { connector_id: 'computer-use', persist: ['session'], tool_params: { app: 'com.apple.TextEdit' } } } });
  await new Promise(resolve => setImmediate(resolve));
  h.serverIn.end(); answer('accept'); await new Promise(resolve => setImmediate(resolve));
  assert.ok(traces.some(t => t.direction === 'server-input-closed'));
  assert.equal(faults.length, 0);
  h.clientOut.emit('error', new Error('EPIPE'));
  assert.equal(faults.length, 1);
});

test('acquire and act in one call: the relay sends the acquisition first, then the actions under the lease', t => {
  const a = setup(t).harness('fresh', { fresh: true });
  a.send(rpc(1, 'js', { code: 'let app = await cua.getApp("com.apple.TextEdit");\nawait app.typeText("x")' }));
  assert.equal(a.forwarded.length, 1);
  assert.match(a.forwarded[0].params.arguments.code, /let app = await cua\.getApp\("com\.apple\.TextEdit"\);\s*$/);
  assert.doesNotMatch(a.forwarded[0].params.arguments.code, /typeText\("x"\)/, 'no action rides with the acquisition');
  assert.notEqual(a.forwarded[0].id, 1, 'the acquisition runs under its own id');
  a.reply(result(a.forwarded[0].id));
  assert.equal(a.received.length, 0, 'Claude gets one reply, after the actions');
  assert.equal(a.forwarded.length, 2);
  assert.equal(a.forwarded[1].id, 1);
  assert.match(a.forwarded[1].params.arguments.code, /typeText\("x"\)/);
  assert.doesNotMatch(a.forwarded[1].params.arguments.code, /^let app = await cua\.getApp/m, 'the acquisition runs once');
  a.reply(result(1, header + '\nWindow changed'));
  assert.equal(a.received.length, 1);
  const reply = a.received[0];
  assert.equal(reply.id, 1); assert.notEqual(reply.result.isError, true);
  const text = reply.result.content.map(c => c.text).join('\n');
  assert.match(text, /Window: "a\.txt"/); assert.match(text, /Window changed/);
});

test('a failed acquisition in a combined call stops before any action', t => {
  const a = setup(t).harness('fresh', { fresh: true });
  a.send(rpc(1, 'js', { code: 'let app = await cua.getApp("Nope");\nawait app.click(3)' }));
  const failed = result(a.forwarded[0].id, 'appNotFound'); failed.result.isError = true; delete failed.result._meta;
  a.reply(failed);
  assert.equal(a.forwarded.length, 1, 'no action reached the engine');
  assert.equal(a.received.length, 1);
  assert.equal(a.received[0].id, 1); assert.equal(a.received[0].result.isError, true);
  assert.match(a.received[0].result.content[0].text, /appNotFound/);
});

test('another session\'s lease on the window refuses the actions of a combined call', t => {
  const s = setup(t);
  s.a.send(rpc(1, 'js', { code: 'await app.typeText("x")' }));
  const c = s.harness('C', { fresh: true });
  c.send(rpc(2, 'js', { code: 'let app = await cua.getApp("com.apple.TextEdit");\nawait app.typeText("y")' }));
  c.reply(result(c.forwarded.at(-1).id));
  const reply = c.received.at(-1);
  assert.equal(reply.id, 2); assert.equal(reply.result.isError, true);
  assert.match(reply.result.content.map(c => c.text).join('\n'), /held by A/);
  assert.match(reply.result.content.map(c => c.text).join('\n'), /Window: "a\.txt"/, 'the read still reaches Claude');
  assert.ok(!c.forwarded.some(m => m.id === 2), 'the actions never reached the engine');
  s.a.reply(result(1));
});

test('a combined call is only split when it starts with an acquisition statement and does more', t => {
  for (const code of ['await app.typeText("x")', 'let app = await cua.getApp("com.apple.TextEdit")', 'let app = await cua.getApp("com.apple.TextEdit"); app']) {
    const a = setup(t).harness('fresh', { fresh: true });
    a.send(rpc(1, 'js', { code }));
    assert.ok(a.forwarded.every(m => m.id === 1) && a.received.every(m => m.id === 1), code);
  }
});

test('re-acquiring the app the lease already holds, then acting, is split too', t => {
  // The guard's setup refers to `app` before a `let app` in the same script, which throws
  // "Cannot access 'app' before initialization" (2/3 simulator-form runs, 2026-10-08).
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'let app = await cua.getApp("TextEdit"); await app.typeText("x")' }));
  assert.equal(a.forwarded.length, 1);
  assert.notEqual(a.forwarded[0].id, 1, 'the acquisition goes alone');
  a.reply(result(a.forwarded[0].id));
  assert.equal(a.forwarded[1].id, 1);
  assert.doesNotMatch(a.forwarded[1].params.arguments.code, /let app = await cua\.getApp\("TextEdit"\)/);
  a.reply(result(1)); assert.notEqual(a.received.at(-1).result.isError, true);
});

test('a lease stop for a retitled window keeps the lease on the window it saw, so the retry needs no re-acquisition', t => {
  const a = setup(t).harness('retitle', { changeReview: false });
  a.send(rpc(0, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); a.reply(result(0));
  a.send(rpc(1, 'js', { code: 'await app.click(2); await app.click(3)' }));
  a.reply({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text:
    'Input lease stopped this action: window or URL changed. Read the intended window again before acting. Observed {"title":"b.txt"}\nWindow: "b.txt", App: TextEdit\n0 standard window b.txt' }],
    _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.TextEdit' } } } } });
  a.send(rpc(2, 'js', { code: 'await app.click(3)' }));
  assert.equal(a.forwarded.length, 3, JSON.stringify(a.received.at(-1)));
  assert.match(a.forwarded[2].params.arguments.code, /"b\.txt"/, 'the guard now expects the window it saw');
  a.reply(result(2, 'Window: "b.txt", App: TextEdit'));
});

test('acquire and act in one call: the split acquisition\'s read reaches the actions\' guard', async t => {
  const { harness } = setup(t);
  const h = harness('reuse', { changeReview: false, fresh: true });
  h.send(rpc(1, 'js', { code: 'let app = await cua.getApp("com.apple.calculator"); await app.click({ id: "AllClear" });' }));
  await new Promise(resolve => setImmediate(resolve));
  const acquisition = h.forwarded.at(-1);
  assert.match(acquisition.params.arguments.code, /\[sleight:windows\]/);
  h.reply({ jsonrpc: '2.0', id: acquisition.id, result: { content: [{ type: 'text', text: '[sleight:windows][]\nWindow: "Calculator", App: Calculator.\n0 standard window Calculator, ID: main' }],
    _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.calculator', kind: 'appId' }, kind: 'computerUse' } } } });
  await new Promise(resolve => setImmediate(resolve));
  const action = h.forwarded.at(-1);
  assert.equal(action.id, 1);
  assert.match(action.params.arguments.code, /"prior":\{"text":"Window: \\"Calculator\\"/);
});

// The traced Best Buy run (2026-10-11T00:45Z): the header's inch mark is unescaped and it has no URL line.
const bestBuyTree = 'Window: "Personal — HP 24yh 23.8" IPS LED Full HD Monitor (VGA, DVI D, HDMI) Black - Best Buy", App: Safari.\n' +
  '0 standard window Personal — HP 24yh 23.8" IPS LED Full HD Monitor (VGA, DVI D, HDMI) Black - Best Buy, ID: SafariWindow, Secondary Actions: Raise\n' +
  '\t13 link Shop now, Value: bestbuy.com/top-deals';
const bestBuyReply = (id, text = bestBuyTree) => ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }],
  _meta: { 'codex/toolSurface': { app: { appId: 'com.apple.Safari' } } } } });

test('one Safari acquisition of the Best Buy window leases it, and another document does not', async t => {
  const { harness } = setup(t);
  const h = harness('bestbuy', { fresh: true, changeReview: false });
  h.send(rpc(1, 'js', { code: 'let app = await cua.getApp("Safari");\nawait app.click(13);\nawait app.getAXState({ disableDiffing: true });' }));
  const acquisition = h.forwarded.at(-1);
  assert.match(String(acquisition.id), /^sleight-acquire/);
  h.reply(bestBuyReply(acquisition.id));
  const action = h.forwarded.at(-1);
  assert.equal(action.id, 1, JSON.stringify(h.received.at(-1)));
  h.reply(bestBuyReply(1));
  h.send(rpc(2, 'js', { code: 'await app.click(14)' }));
  const next = h.forwarded.at(-1);
  assert.equal(next.id, 2, JSON.stringify(h.received.at(-1)));
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  let clicked = false;
  const other = 'Window: "Personal — Other", App: Safari.\n0 standard window Other\n\t14 link Elsewhere';
  const app = { getAXState: async () => other, click: async () => { clicked = true; } };
  await assert.rejects(new AsyncFunction('app', 'cua', 'nodeRepl', next.params.arguments.code)(
    app, { getApp: async () => app, listApps: async () => [] }, { write() {}, emitImage() {} }), /window or URL changed/);
  assert.equal(clicked, false);
});

test('the Best Buy lease refusal is one getApp call, and that call satisfies the lease', async t => {
  const { harness } = setup(t);
  const h = harness('bestbuy-recipe', { fresh: true, changeReview: false });
  h.send(rpc(1, 'js', { code: 'let app = await cua.getApp("Safari");\nawait app.click(13);' }));
  const acquisition = h.forwarded.at(-1);
  const unread = bestBuyReply(acquisition.id);
  delete unread.result._meta;
  h.reply(unread);
  const refusal = h.received.at(-1).result.content.map(c => c.text ?? '').join('\n');
  const recipe = /Send exactly `([^`]+)` in js\./.exec(refusal);
  assert.ok(recipe, refusal);
  assert.equal(recipe[1], 'let app = await cua.getApp("Safari")');
  assert.doesNotMatch(refusal, /then /);
  h.send(rpc(2, 'js', { code: recipe[1] }));
  h.reply(bestBuyReply(h.forwarded.at(-1).id));
  h.send(rpc(3, 'js', { code: 'await app.click(13)' }));
  assert.equal(h.forwarded.at(-1).id, 3, JSON.stringify(h.received.at(-1)));
});

// GA1 (2026-10-18): a recovery getApp launched Helium, then Chrome's profile picker. Recovery acquires an app the lease
// had; it never launches one, and it never speaks for a call that names its own app or handle.
const appReply = (id, text, appId) => ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], _meta: { 'codex/toolSurface': { app: { appId } } } } });
const chromeTab = 'Window: "New Tab", App: Google Chrome.\n0 standard window New Tab';
const heliumTab = 'Window: "New Tab", App: Helium.\n0 standard window New Tab';
const settle = () => new Promise(resolve => setImmediate(resolve));
const acquisitions = h => h.forwarded.filter(m => String(m.id).startsWith('sleight-acquire'));
// The lease on Helium dropped by a failed action, with Helium still the recovery target.
async function droppedOnHelium(t, options = {}) {
  const probed = [];
  const h = setup(t).harness('ga1', { fresh: true, changeReview: false, runningProbe: async app => { probed.push(app); return { status: 'responding', windows: 1 }; }, ...options });
  h.send(rpc(1, 'js', { code: 'let app = await cua.getApp("net.imput.helium")' })); h.reply(appReply(1, heliumTab, 'net.imput.helium'));
  await settle();
  h.send(rpc(2, 'js', { code: 'await app.click(1)' }));
  h.reply({ jsonrpc: '2.0', id: 2, result: { isError: true, content: [{ type: 'text', text: 'Computer Use server error -10005: timeoutReached' }],
    _meta: { 'codex/toolSurface': { app: { appId: 'net.imput.helium' } } } } });
  await settle();
  h.forwarded.length = h.received.length = 0; probed.length = 0;
  return { h, probed };
}
test('GA1: a call that acquires another app with a bare assignment is not replaced by a recovery getApp of the last app', async t => {
  const { h, probed } = await droppedOnHelium(t);
  h.send(rpc(3, 'js', { code: 'app = await cua.getApp("Google Chrome"); await app.click(3);' }));
  await settle();
  const sent = h.forwarded.map(m => m.params.arguments.code).join('\n');
  assert.doesNotMatch(sent, /helium/i, 'no getApp of the dropped lease\'s app goes to the engine');
  assert.equal(acquisitions(h).length, 1);
  assert.match(acquisitions(h)[0].params.arguments.code, /\napp = await cua\.getApp\("Google Chrome"\);?$/, 'the call\'s own acquisition goes first');
  assert.equal(probed.filter(app => /helium/i.test(app)).length, 0, 'the call names its own app, so Helium was never checked or launched');
  h.reply(appReply(acquisitions(h)[0].id, chromeTab, 'com.google.Chrome'));
  await settle();
  assert.equal(h.forwarded.at(-1).id, 3);
  assert.ok(h.forwarded.at(-1).params.arguments.code.includes('await app.click(3);'), 'the call\'s action follows');
});
test('GA1: a call with an acquisition anywhere in it never gets a recovery getApp in front', async t => {
  const { h } = await droppedOnHelium(t);
  h.send(rpc(3, 'js', { code: 'await sleight.noop?.(); const c = await cua.getApp("Google Chrome"); await c.click(3);' }));
  await settle();
  assert.equal(h.forwarded.filter(m => /helium/i.test(m.params.arguments.code)).length, 0);
  assert.equal(h.received.at(-1)?.result.isError, true);
  assert.match(h.received.at(-1).result.content.map(c => c.text ?? '').join('\n'), /Send exactly `let app = await cua\.getApp\("Google Chrome"\)`/);
});
test('GA1: a result whose acquisition shows no single window forgets the old recovery target', async t => {
  const h = setup(t).harness('ga1-echo', { fresh: true, changeReview: false, runningProbe: async () => ({ status: 'responding', windows: 1 }) });
  h.send(rpc(1, 'js', { code: 'let app = await cua.getApp("Google Chrome")' })); h.reply(appReply(1, chromeTab, 'com.google.Chrome'));
  // A filtered write that echoes a Window: line after the tree: the result has two headers, so no single window.
  await settle();
  h.send(rpc(2, 'js', { code: 'const t = 1; let h = await cua.getApp("net.imput.helium"); const s = await h.getAXState({ disableDiffing: true }); nodeRepl.write(s.split("\\n").filter(l => l.startsWith("Window:")).join("\\n"));' }));
  h.reply(appReply(2, heliumTab + '\nWindow: "Other", App: Helium.', 'net.imput.helium'));
  await settle();
  h.forwarded.length = h.received.length = 0;
  h.send(rpc(3, 'js', { code: 'await h.click(63)' }));
  await settle();
  assert.equal(h.forwarded.length, 0, 'no recovery acquisition went to the engine');
  const refusal = h.received.at(-1).result.content.map(c => c.text ?? '').join('\n');
  assert.doesNotMatch(refusal, /Chrome/);
  assert.match(refusal, /net\.imput\.helium/, 'the advice names the app the call acquired');
});
test('GA1: a result whose window is unknown but whose app is the same keeps the recovery target', async t => {
  const h = setup(t).harness('ga1-same', { fresh: true, changeReview: false });
  h.send(rpc(1, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result(1));
  h.send(rpc(2, 'js', { code: 'const t = 1; let again = await cua.getApp("TextEdit"); const s = await again.getAXState({ disableDiffing: true }); nodeRepl.write(s);' }));
  h.reply(result(2, header + '\n0 standard window a.txt\nWindow: "x", App: TextEdit.'));
  h.forwarded.length = 0;
  h.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.match(acquisitions(h).at(-1)?.params.arguments.code ?? '', /let app = await cua\.getApp\("com\.apple\.TextEdit"\)$/);
});
test('GA1: closing the last window forgets the recovery target, so the next action is not sent to an app with no windows', t => {
  const { a } = setup(t);
  a.send(rpc(1, 'js', { code: 'await app.pressKey("super+w")' }));
  a.reply({ jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'noWindowsAvailable' }] } });
  assert.match(a.received.at(-1).result.content[0].text, /no windows left/);
  a.forwarded.length = 0;
  a.send(rpc(2, 'js', { code: 'await app.click(1)' }));
  assert.equal(a.forwarded.length, 0);
  assert.equal(a.received.at(-1).result.isError, true);
});
test('DP1 native-confirmed close keeps the old result and clears the recovery target in both prompt forms', t => {
  for (const prompt of [undefined, 'lean']) {
    const traces = [];
    const a = setup(t).harness('dp1-' + (prompt ?? 'default'), { fresh: true, changeReview: false, prompt,
      trace: (direction, msg) => traces.push({ direction, msg }) });
    a.send(rpc(1, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); a.reply(result(1));
    a.send(rpc(2, 'js', { code: 'await app.pressKey("super+shift+w")' }));
    const code = a.forwarded.find(m => m.id === 2).params.arguments.code;
    const mark = JSON.parse(/__sleightDocumentGuardSetup\((\{[^\n]*\})\);/.exec(code)[1]).guardStopMark;
    const event = { decision: 'skipped-read', reason: 'no windows', status: 'ok', running: true,
      pid: 123, processStart: 1, windowCount: 0, modalCount: 0, match: 'native-ax+leased-pid' };
    a.reply(result(2, 'earlier output\n[sleight:dp1]' + JSON.stringify(event) + '\n' + mark + ':closed\n'));
    assert.deepEqual(traces.filter(t => t.direction === 'dp1-decision').map(t => t.msg), [{ id: 2, ...event }]);
    assert.deepEqual(a.received.at(-1).result.content, [{ type: 'text', text: prompt === 'lean'
      ? 'sleight: last window closed; nothing more to read.'
      : 'sleight: the app has no windows left, so the window this call closed was its last. Nothing more to read.' }]);
    assert.equal(a.received.at(-1).result.isError, false);
    a.forwarded.length = 0;
    a.send(rpc(3, 'js', { code: 'await app.click(1)' }));
    assert.equal(a.forwarded.length, 0);
    assert.equal(a.received.at(-1).result.isError, true);
  }
});
test('DP1 caller-read stops need the current private mark and the matching error', t => {
  const cases = [
    { isError: true, error: '[sleight:closed-read]', closed: true },
    { isError: false, error: 'caller caught the stop', closed: false },
    { isError: true, error: 'unrelated caller error', closed: false },
    { isError: true, error: '[sleight:closed-read]', wrongMark: true, closed: false },
    { isError: true, error: '[sleight:closed-read]', disabled: true, closed: false },
  ];
  for (const c of cases) {
    const a = setup(t).harness('caller-read', { fresh: true, changeReview: false, closeReadSkip: !c.disabled });
    a.send(rpc(1, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); a.reply(result(1));
    a.send(rpc(2, 'js', { code: 'await app.pressKey("super+w"); await app.getAXStateAndScreenshot();' }));
    const code = a.forwarded.find(m => m.id === 2).params.arguments.code;
    const mark = JSON.parse(/__sleightDocumentGuardSetup\((\{[^\n]*\})\);/.exec(code)[1]).guardStopMark;
    const reply = result(2, (c.wrongMark ? 'wrong-mark' : mark) + ':closed-read\n' + c.error + '\n' + header);
    reply.result.isError = c.isError;
    a.reply(reply);
    const outcome = a.received.at(-1).result;
    assert.equal(outcome.isError, c.isError && !c.closed);
    const text = outcome.content.map(item => item.text ?? '').join('\n');
    if (c.closed) assert.match(text, /the app has no windows left/);
    else assert.ok(!text.includes('the app has no windows left'));
    if (!c.wrongMark) assert.ok(!text.includes(mark + ':closed-read'));
  }
});
test('GA1: recovery sends nothing when the app is not running or the check gets no answer', async t => {
  for (const health of [{ status: 'absent' }, undefined]) {
    const { h, probed } = await droppedOnHelium(t, { runningProbe: async app => { probes.push(app); return health; } });
    const probes = probed;
    h.send(rpc(3, 'js', { code: 'await app.click(1)' }));
    await settle();
    assert.equal(h.forwarded.length, 0, 'no getApp reached the engine, which would launch a quit app');
    assert.equal(h.received.at(-1).result.isError, true);
    assert.match(h.received.at(-1).result.content.map(c => c.text ?? '').join('\n'), /Send exactly `let app = await cua\.getApp\("net\.imput\.helium"\)`/);
    assert.deepEqual(probes.filter(app => app === 'net.imput.helium'), ['net.imput.helium']);
  }
});
test('GA1: recovery runs the call when the app is running, after one check', async t => {
  const { h, probed } = await droppedOnHelium(t);
  h.send(rpc(3, 'js', { code: 'await app.click(1)' }));
  assert.equal(h.forwarded.length, 0, 'held for the running check');
  await settle();
  assert.equal(probed[0], 'net.imput.helium', 'the running check is the first thing sent');
  assert.match(acquisitions(h).at(-1).params.arguments.code, /let app = await cua\.getApp\("net\.imput\.helium"\)$/);
  h.reply(appReply(acquisitions(h).at(-1).id, heliumTab, 'net.imput.helium'));
  await settle();
  assert.equal(h.forwarded.at(-1).id, 3);
});
test('GA1: a call held for the running check refuses a second call that arrives meanwhile', async t => {
  let release, hold = false;
  const { h } = await droppedOnHelium(t, { runningProbe: () => hold ? new Promise(resolve => { release = () => resolve({ status: 'responding', windows: 1 }); }) : Promise.resolve({ status: 'responding', windows: 1 }) });
  hold = true;
  h.send(rpc(3, 'js', { code: 'await app.click(1)' }));
  h.send(rpc(4, 'js', { code: 'await app.click(2)' }));
  assert.match(h.received.at(-1).result.content[0].text, /pending/);
  await settle();
  release(); await settle();
  assert.match(acquisitions(h).at(-1).params.arguments.code, /getApp\("net\.imput\.helium"\)$/);
});
test('GA1: recovery for a handle uses that handle\'s app, not the last app any call read', async t => {
  const h = setup(t).harness('ga1-handle', { fresh: true, changeReview: false, runningProbe: async () => ({ status: 'responding', windows: 1 }) });
  h.send(rpc(1, 'js', { code: 'let te = await cua.getApp("com.apple.TextEdit")' })); h.reply(result(1)); await settle();
  h.send(rpc(2, 'js', { code: 'let ch = await cua.getApp("com.google.Chrome")' })); h.reply(appReply(2, chromeTab, 'com.google.Chrome')); await settle();
  h.send(rpc(3, 'js', { code: 'await ch.click(1)' }));
  h.reply({ jsonrpc: '2.0', id: 3, result: { isError: true, content: [{ type: 'text', text: 'Computer Use server error -10005: timeoutReached' }],
    _meta: { 'codex/toolSurface': { app: { appId: 'com.google.Chrome' } } } } });
  await settle();
  h.forwarded.length = 0;
  h.send(rpc(4, 'js', { code: 'await te.typeText("x")' }));
  await settle();
  const acquisition = acquisitions(h).at(-1).params.arguments.code;
  assert.match(acquisition, /let sleightRecovery\d+ = await cua\.getApp\("com\.apple\.TextEdit"\)$/, 'TextEdit, bound to a fresh name');
  assert.doesNotMatch(acquisition, /let app =/, 'no binding of Claude\'s changes');
  h.reply(result(acquisitions(h).at(-1).id));
  await settle();
  assert.equal(h.forwarded.at(-1).id, 4);
});
test('GA1: recovery refuses a handle it has no app for, and a call that mixes two apps', async t => {
  const h = setup(t).harness('ga1-unknown', { fresh: true, changeReview: false, runningProbe: async () => ({ status: 'responding', windows: 1 }) });
  h.send(rpc(1, 'js', { code: 'let te = await cua.getApp("com.apple.TextEdit")' })); h.reply(result(1)); await settle();
  h.send(rpc(2, 'js', { code: 'let ch = await cua.getApp("com.google.Chrome")' })); h.reply(appReply(2, chromeTab, 'com.google.Chrome')); await settle();
  h.send(rpc(3, 'js', { code: 'await ch.click(1)' }));
  h.reply({ jsonrpc: '2.0', id: 3, result: { isError: true, content: [{ type: 'text', text: 'Computer Use server error -10005: timeoutReached' }],
    _meta: { 'codex/toolSurface': { app: { appId: 'com.google.Chrome' } } } } });
  await settle();
  h.forwarded.length = 0;
  // After a reset the engine has no handles, so `te` has no app of its own; `app` is the name recovery binds.
  const mixed = 'await te.typeText("x"); await ch.click(1)';
  h.send(rpc('mixed', 'js', { code: mixed })); await settle();
  assert.equal(h.forwarded.length, 0, 'two apps in one call get no recovery');
  assert.equal(h.received.at(-1).result.isError, true);
  h.send(rpc('reset', 'js_reset')); h.reply(result('reset', 'reset'));
  h.forwarded.length = 0;
  h.send(rpc('unknown', 'js', { code: 'await te.typeText("x")' })); await settle();
  assert.equal(h.forwarded.length, 0, 'a handle with no app of its own gets no recovery');
  assert.equal(h.received.at(-1).result.isError, true);
});

// GA1 review: every handle method counts as a handle, an unmappable receiver or a handle bound without a bundle gets no
// recovery, no running probe means no recovery, and every way to reach getApp skips it.
async function droppedOnChrome(t, options = {}) {
  const probed = [];
  const h = setup(t).harness('ga1-review', { fresh: true, changeReview: false, runningProbe: async app => { probed.push(app); return { status: 'responding', windows: 1 }; }, ...options });
  h.send(rpc(1, 'js', { code: 'let te = await cua.getApp("com.apple.TextEdit")' })); h.reply(result(1)); await settle();
  h.send(rpc(2, 'js', { code: 'let ch = await cua.getApp("com.google.Chrome")' })); h.reply(appReply(2, chromeTab, 'com.google.Chrome')); await settle();
  h.send(rpc(3, 'js', { code: 'await ch.click(1)' }));
  h.reply({ jsonrpc: '2.0', id: 3, result: { isError: true, content: [{ type: 'text', text: 'Computer Use server error -10005: timeoutReached' }],
    _meta: { 'codex/toolSurface': { app: { appId: 'com.google.Chrome' } } } } });
  await settle();
  h.forwarded.length = h.received.length = 0; probed.length = 0;
  return { h, probed };
}
test('GA1: dragTo, press, pickFromList, getJsDialog, doubleClick, rightClick and waitFor map to their handle like click', async t => {
  for (const call of ['dragTo(1, 2)', 'press("a")', 'pickFromList("x")', 'getJsDialog()', 'doubleClick(1)', 'rightClick(1)', 'waitFor("x")']) {
    const { h, probed } = await droppedOnChrome(t);
    h.send(rpc('m', 'js', { code: `await te.${call}` }));
    await settle();
    assert.match(acquisitions(h).at(-1)?.params.arguments.code ?? '', /let sleightRecovery\d+ = await cua\.getApp\("com\.apple\.TextEdit"\)$/, call);
    assert.deepEqual(probed, ['com.apple.TextEdit'], call);
  }
});
test('GA1: a handle-style call on a receiver recovery cannot name gets no recovery', async t => {
  const { h, probed } = await droppedOnChrome(t);
  for (const code of ['await (await cua.listApps())[0].click(1)', 'const hs = [te]; await hs[0].click(1)', 'await te?.click(1)', 'await te.click(1); await hs[0].dragTo(1, 2)']) {
    h.send(rpc(`r-${code.length}`, 'js', { code })); await settle();
    assert.equal(acquisitions(h).length, 0, code);
    assert.equal(probed.length, 0, code);
  }
});
test('GA1: a handle bound by a read with no bundle ID gets no recovery, not the last app\'s', async t => {
  const h = setup(t).harness('ga1-unconfirmed', { fresh: true, changeReview: false, runningProbe: () => ({ status: 'responding' }) });
  h.send(rpc(1, 'js', { code: 'let te = await cua.getApp("TextEdit")' })); h.reply(result(1));
  h.send(rpc(2, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(appReply(2, 'nothing to show', 'com.apple.TextEdit'));
  h.forwarded.length = 0;
  h.send(rpc(3, 'js', { code: 'await app.typeText("x")' }));
  assert.equal(acquisitions(h).length, 0, 'app is bound to something unconfirmed');
  assert.equal(h.received.at(-1).result.isError, true);
  h.send(rpc(4, 'js', { code: 'await te.typeText("x")' }));
  assert.match(acquisitions(h).at(-1)?.params.arguments.code ?? '', /getApp\("com\.apple\.TextEdit"\)$/, 'a confirmed handle still recovers');
});
test('GA1: a failed acquisition leaves the handle as it was, so recovery still follows it', t => {
  const h = setup(t).harness('ga1-failed', { fresh: true, changeReview: false, runningProbe: () => ({ status: 'responding' }) });
  h.send(rpc(1, 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result(1));
  h.send(rpc(2, 'js', { code: 'app = await cua.getApp("nosuchapp")' }));
  h.reply({ jsonrpc: '2.0', id: 2, result: { isError: true, content: [{ type: 'text', text: 'Invalid app: nosuchapp' }] } });
  h.forwarded.length = 0;
  h.send(rpc(3, 'js', { code: 'await app.click(1)' }));
  assert.match(acquisitions(h).at(-1)?.params.arguments.code ?? '', /let app = await cua\.getApp\("com\.apple\.TextEdit"\)$/);
});
test('GA1: with no running probe at all, recovery sends nothing', async t => {
  const { h } = await droppedOnChrome(t, { runningProbe: undefined });
  h.send(rpc('n', 'js', { code: 'await te.typeText("x")' })); await settle();
  assert.equal(acquisitions(h).length, 0, 'no probe, no recovery: nothing could check the app is running');
  assert.equal(h.received.at(-1).result.isError, true);
});
test('GA1: every way to reach getApp skips recovery, so no app gets a getApp it did not ask for', async t => {
  const { h, probed } = await droppedOnChrome(t);
  const forms = [
    'const c = await cua.getApp ("Calculator")',
    'const c = await cua["getApp"]("Calculator")',
    "const c = await cua['getApp']('Calculator')",
    'const { getApp } = cua; const c = await getApp("Calculator")',
    'const { getApp: g } = cua; const c = await g("Calculator")',
    'const g = cua.getApp.bind(cua); const c = await g("Calculator")',
    'const k = "get" + "App"; const c = await cua[k]("Calculator")',
    'const c = await cua?.getApp("Calculator")',
  ];
  for (const [i, code] of forms.entries()) {
    // `te` is a known handle, so only the getApp in the code keeps recovery from sending a getApp for TextEdit.
    h.send(rpc(`f${i}`, 'js', { code: `await te.click(1); ${code}` })); await settle();
    assert.equal(acquisitions(h).length, 0, code);
    assert.equal(probed.length, 0, code);
    assert.equal(h.forwarded.some(m => /sleightRecovery|getApp\("com\.(?:apple|google)/.test(m.params.arguments.code ?? '')), false, code);
  }
});
test('GA1: a getApp named only in a comment or typed text does not stop recovery', async t => {
  const { h } = await droppedOnChrome(t);
  h.send(rpc('c', 'js', { code: '// cua.getApp is how this was acquired\nawait te.typeText("cua.getApp(x)")' })); await settle();
  assert.match(acquisitions(h).at(-1)?.params.arguments.code ?? '', /getApp\("com\.apple\.TextEdit"\)$/);
});

for (const fault of ['none', 'ambiguous', 'unreadable', 'replacement', 'recycled-pid', 'lost-list',
  'duplicate-same-bounds', 'duplicate-other-bounds', 'retitled', 'minimized-duplicate', 'other-space-duplicate']) {
  test(`AD3 single-window lease using macOS 27 helper: ${fault}`, async t => {
    const { inspect } = await import('./helpers/window-identity-fixture.mjs');
    const { harness } = setup(t);
    let changed = false;
    const h = harness('ad3', { fresh: true, changeReview: false, windowIdentity: request =>
      inspect(request, fault === 'ambiguous' || changed && fault.startsWith('duplicate-') ? [null, null] : [null],
        changed && fault === 'duplicate-other-bounds' ? 1 : 0, true, [], (_app, windows, _list, runtime) => {
        windows.forEach(window => { window.missing = ['AXWindowNumber', 'AXDocument']; });
        runtime.cgUnavailable = fault === 'unreadable' || changed && fault === 'lost-list';
        if (changed && fault === 'replacement') runtime.cgNumber = 77;
        if (changed && fault === 'recycled-pid') runtime.running.launchDate.timeIntervalSince1970 = 2;
        if (changed && fault === 'duplicate-same-bounds') windows[1].AXPosition = windows[0].AXPosition;
        if (changed && fault === 'retitled') windows[0].AXTitle = 'Renamed';
        if (changed && ['minimized-duplicate', 'other-space-duplicate'].includes(fault)) {
          const row = { kCGWindowOwnerPID: 123, kCGWindowLayer: 0, kCGWindowNumber: 11, kCGWindowName: 'Untitled',
            kCGWindowBounds: { X: 0, Y: 20, Width: 300, Height: 200 } };
          runtime.cgWindows = [row, { ...row, kCGWindowNumber: 12, kCGWindowIsOnscreen: false,
            ...(fault === 'minimized-duplicate' ? { minimized: true } : {}) }];
        }
      }) });
    const reply = id => result(id, 'Window: "Untitled", App: TextEdit.\n0 standard window Untitled');
    h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(reply('read'));
    await settle();
    const warning = h.received.flatMap(msg => msg.result.content).some(c => /sleight-warning:.*identity/.test(c.text ?? ''));
    assert.equal(warning, ['ambiguous', 'unreadable'].includes(fault));
    changed = true;
    h.forwarded.length = 0;
    h.send(rpc('act', 'js', { code: 'await app.typeText("x")' }));
    await settle();
    if (!['none', 'ambiguous', 'unreadable'].includes(fault)) {
      assert.equal(h.forwarded.length, 0);
      assert.equal(h.received.at(-1).result.isError, true);
      const step = fault === 'replacement' ? 'window-number' : fault === 'recycled-pid' ? 'window-metadata'
        : fault === 'retitled' ? 'window-inventory' : fault === 'duplicate-other-bounds' ? 'window-root' : 'native-identity';
      const reason = ['replacement', 'recycled-pid', 'duplicate-other-bounds'].includes(fault) ? 'the native window changed'
        : fault === 'retitled' ? 'window identity is ambiguous' : 'native window identity is unavailable';
      const category = reason.includes('unavailable') ? 'Missing target identity: status=ok, epoch, window, pid, processStart'
        : 'Unconfirmed target identity';
      assert.equal(h.received.at(-1).result.content.map(c => c.text ?? '').join(' '),
        `Input lease: step=${step} ${reason}. ${category}. Read the intended window again before acting. Next: await cua.getApp("com.apple.TextEdit").`);
    } else {
      assert.equal(h.forwarded.at(-1).id, 'act'); h.reply(reply('act'));
    }
  });
}

for (const status of ['ok', 'unknown']) for (const tree of [true, false]) test(`AD3X helper calls per read and action, status=${status}, tree=${tree}`, async t => {
  const { harness } = setup(t);
  let calls = 0;
  const events = [];
  const h = harness('ad3x-cost', { fresh: true, changeReview: false,
    trace: (direction, msg) => { if (direction.startsWith('native-window-')) events.push({ direction, msg }); },
    windowIdentity: request => { calls++; return { ...request, status, matches: 1,
      epoch: 'fixture', window: 1, windowNumber: 11, pid: 123, processStart: 1 }; } });
  const reply = id => result(id, 'Window: "Untitled", App: TextEdit.' + (tree ? '\n0 standard window Untitled\n1 button Next' : ''));
  h.send(rpc('first', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(reply('first')); await settle();
  const first = calls;
  h.send(rpc('reread', 'js', { code: 'await app.getAXState()' })); h.reply(reply('reread')); await settle();
  const reread = calls - first;
  h.send(rpc('act', 'js', { code: 'await app.typeText("x")' })); await settle();
  assert.equal(h.forwarded.at(-1).id, 'act');
  const action = calls - first - reread;
  h.reply(reply('act')); await settle();
  const initial = status === 'unknown' && tree ? 2 : 1;
  assert.deepEqual([first, reread, action, calls], [initial, 1, 1, initial + 2]);
  const reads = events.filter(e => e.direction === 'native-window-read-identity').map(e => e.msg);
  assert.equal(reads.length, 2);
  assert.equal(reads[0].reused, false);
  assert.equal(reads[1].reused, false, 'missing independent health evidence prevents reuse');
  assert.ok(reads.every(e => Number.isFinite(e.ms) && e.ms >= 0));
  assert.equal(events.filter(e => e.direction === 'native-window-admission').length, 1);
  t.diagnostic(JSON.stringify({ status, tree, firstRead: first, unchangedRead: reread, action, total: calls, events }));
});

for (const inventory of [true, false]) test(`AD3X a second read turning ambiguous keeps its pin, inventory=${inventory}`, async t => {
  const { inspect } = await import('./helpers/window-identity-fixture.mjs');
  const { harness } = setup(t);
  let changed = false, requests = 0;
  const h = harness('ad3x-reread', { fresh: true, changeReview: false, windowIdentity: request => {
    requests++;
    return inspect(request, changed ? [null, null] : [null], 0, true, [], (_app, windows) => {
      windows.forEach(window => { window.missing = ['AXWindowNumber', 'AXDocument']; window.AXPosition = { x: 0, y: 20 }; });
    });
  } });
  const text = 'Window: "Untitled", App: TextEdit.\n0 standard window Untitled';
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' })); h.reply(result('read', text)); await settle();
  changed = true;
  h.send(rpc('again', 'js', { code: 'await app.getAXState()' })); h.reply(result('again', inventory ? duplicateTree : text)); await settle();
  assert.equal(requests, 2, 'a matching header without process and window evidence still rechecks');
  const forwarded = h.forwarded.length;
  h.send(rpc('act', 'js', { code: 'await app.typeText("x")' })); await settle();
  assert.equal(h.forwarded.length, forwarded);
  assert.equal(h.received.at(-1).result.isError, true);
  assert.match(h.received.at(-1).result.content[0].text, /native window identity is unavailable/);
});

test('AD3X a rejected read helper cannot drop a retained pin', async t => {
  const { harness } = setup(t);
  let fail = false;
  const h = harness('ad3x-reject', { fresh: true, changeReview: false, windowIdentity: request => {
    if (fail) throw Error('fake helper rejection');
    return { ...request, status: 'ok', matches: 1, epoch: 'fixture', window: 1, windowNumber: 11, pid: 123, processStart: 1 };
  } });
  h.send(rpc('read', 'js', { code: 'let app = await cua.getApp("TextEdit")' }));
  h.reply(result('read', 'Window: "Untitled", App: TextEdit.\n0 standard window Untitled')); await settle();
  fail = true;
  h.send(rpc('again', 'js', { code: 'await app.getAXState()' })); h.reply(result('again', duplicateTree)); await settle();
  const forwarded = h.forwarded.length;
  h.send(rpc('act', 'js', { code: 'await app.typeText("x")' })); await settle();
  assert.equal(h.forwarded.length, forwarded);
  assert.match(h.received.at(-1).result.content[0].text, /native window identity is unavailable/);
});
