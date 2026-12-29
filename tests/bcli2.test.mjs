import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Duplex, Readable } from 'node:stream';
import { createV3Bridge, serveV3Worker } from '../plugins/sleight/lib/direct-browser/worker.mjs';
import { loadMacAppPolicy } from '../plugins/sleight/lib/mac-safety.mjs';
import { PLAN_VERBS } from '../plugins/sleight/lib/repl/plan-runner.mjs';
import { fileURLToPath } from 'node:url';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

const bin = fileURLToPath(new URL('../plugins/sleight/bin/sleight-browser', import.meta.url));
const request = (steps, browser = 'firefox') => JSON.stringify({ browser, steps, options: { waitMs: 0 } });
const clicks = request([{ click: 2 }, { click: 2 }]);
const read = request([{ read: 'Done' }]);
async function fixture(t, { authority, nativeBrowserApproval, paymentCardFactory, row = 'button Done', person, personStart, personWait, runtimeHandClient,
  answer, act, authorize, directHost, policy, browser = 'Firefox', bundleId = 'org.mozilla.firefox' } = {}) {
  const { browserSession } = await import('../plugins/sleight/lib/browser-worker.mjs');
  const { runOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
  const sent = [], payments = [], cancelled = [], controller = new AbortController();
  let id = 0;
  const f = await parityRuntime(t, {
    directHost, answer, policy, clientInfo: { name: 'sleight-browser', version: '1' },
    personStart, personWait, onCancel: id => cancelled.push(id),
    runtimeFactory: async options => {
      const session = browserSession(authority ?? { session: 'one', caller: 'fixture',
        authorize: authorize ?? (async () => ({ turn: 'one', signal: controller.signal, expiresAt: Date.now() + 30000 })) },
        directHost, options.input, options.output);
      const transport = session.transport(options.policy);
      return session.attach(await runOwnRuntime({ ...options, ...transport, nativeBrowserApproval,
        relayOptions: { ...options.relayOptions, ...transport.relayOptions, ...runtimeHandClient ? { runtimeHandClient } : {} } }));
    },
    paymentCardFactory: paymentCardFactory ?? (() => ({ ask: async details => { payments.push(details); }, close() {} })),
    nativeRequest(method, params, window) {
      if (method === 'resolveApp') return { app: { id: bundleId, name: browser, pid: window.pid,
        processStart: window.processStart, path: '/Applications/' + browser + '.app' }, windows: [window] };
      if (method === 'personState') return { token: 'fixture', targetActive: person?.() ?? false, personTookOver: false };
      if (method === 'getAXState') return { window, readId: ++id, truncated: false,
        text: 'Window: "Fixture", App: ' + browser + '.\n0 standard window Fixture\n\t1 HTML content Fixture, URL: https://example.test/\n\t\t2 ' + row };
      if (DRIVER_ACTION_METHODS.includes(method)) {
        sent.push(method); act?.(f, controller);
        return { window, readId: params.readId, delivery: 'sent-verified' };
      }
    },
  });
  f.patch({ title: 'Fixture', app: browser, bundleId });
  return { ...f, sent, payments, cancelled, controller, run: f.owner.run };
}
test('unrelated process cannot use the channel even with identical input and environment', { skip: replWorkerSkip }, async t => {
  let result;
  const f = await fixture(t, { act() {
    result ??= spawnSync(process.execPath, [bin], { env: {}, input: clicks, timeout: 5000, killSignal: 'SIGKILL', encoding: 'utf8' });
  } });
  const ok = await f.run(clicks);
  assert.equal(ok.isError, false, plain(ok));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /private channel/);
  assert.equal(result.stdout, '');
  assert.deepEqual(f.sent, ['click', 'click']);
});
for (const event of ['Stop','Escape']) test('1. ' + event + ' halts an admitted plan', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { act(host, controller) {
    if (event === 'Stop') host.owner.runtime.safety.stop();
    else controller.abort();
  } });
  await f.run(clicks).catch(() => {});
  assert.deepEqual(f.sent, ['click', 'modifiers'], 'only release held modifiers after the first click');
  if (event === 'Escape') assert.equal(f.cancelled.length, 1);
  await assert.rejects(f.run(clicks));
});
test('2. touch pauses and resumes without double delivery', { skip: replWorkerSkip }, async t => {
  const events = [];
  const f = await fixture(t, {
    personWait(request) {
      assert.equal(request.method, 'click');
      assert.equal(request.params.personToken, undefined);
      events.push('pause');
      return true;
    },
    act() { events.push('send'); },
  });
  const result = await f.run(clicks);
  assert.equal(result.isError, false, plain(result));
  assert.deepEqual(events, ['pause', 'send', 'pause', 'send']);
  assert.deepEqual(f.sent, ['click', 'click']);
});
test('2. legacy personState touch pauses and resumes without double delivery', { skip: replWorkerSkip }, async t => {
  let samples = 0;
  const f = await fixture(t, { personStart: false, person: () => ++samples <= 2, act() { assert.ok(samples >= 4); } });
  const result = await f.run(clicks);
  assert.equal(result.isError, false, plain(result));
  assert.deepEqual(f.sent, ['click','click']);
});
test('3. Pay asks the real payment gate and a declined card sends nothing', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { row: 'button Pay $49.00' });
  const result = await f.run(clicks);
  assert.equal(f.payments.length, 1, plain(result));
  assert.deepEqual(f.sent, []);
});
test('4. one Glide app decision per session, no client Always', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  for (const raw of [read, read]) {
    const result = await f.run(raw);
    assert.equal(result.isError, false, plain(result));
    assert.match(plain(result), /Done/);
  }
  assert.equal(f.cards.length, 1);
  assert.deepEqual(f.writes, []);
  await assert.rejects(f.run(JSON.stringify({ ...JSON.parse(read), always: true })));
  const denied = await fixture(t, { answer: 'decline' });
  assert.equal((await denied.run(clicks)).isError, true);
  assert.deepEqual(denied.sent, []);
});
test('browser session fallback uses the native card and a missing answer refuses input', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { nativeBrowserApproval: true });
  const result = await f.run(clicks);
  assert.equal(result.isError, true);
  assert.deepEqual(f.cards, [], 'the ordinary dialog must not answer');
  assert.equal(f.payments.length, 1);
  assert.match(f.payments[0].request, /Firefox/);
  assert.deepEqual(f.sent, []);
});
for (const scope of ['session', 'once']) test('native browser card matches the app grant for ' + scope, { skip: replWorkerSkip }, async t => {
  const { createPaymentCard } = await import('../plugins/sleight/lib/payment-card.mjs');
  const old = process.env.SLEIGHT_APPROVAL_SCOPE;
  t.after(() => { if (old === undefined) delete process.env.SLEIGHT_APPROVAL_SCOPE; else process.env.SLEIGHT_APPROVAL_SCOPE = old; });
  process.env.SLEIGHT_APPROVAL_SCOPE = scope;
  const shown = [];
  const f = await fixture(t, { nativeBrowserApproval: true, paymentCardFactory: () => createPaymentCard({
    open: async () => ({
      present(id, data, choices, deliver) { shown.push({ data, choices }); deliver({ choice: 'once' }); },
      authenticate: () => true,
    }),
  }) });
  for (let i = 0; i < 2; i++) assert.equal((await f.run(read)).isError, false);
  assert.equal(shown.length, scope === 'session' ? 1 : 2);
  const { data: { view, operation }, choices } = shown[0];
  assert.deepEqual(choices, ['once', 'cancel']);
  assert.equal(view.scope, operation.scope);
  if (scope === 'session') {
    assert.equal(view.scope, 'Allow for this browser worker session only');
    assert.match(operation.request, /until this browser worker closes.*one plan/);
  } else {
    assert.equal(view.scope, 'Allow this action once');
    assert.match(operation.request, /asks again next time/);
  }
  assert.doesNotMatch(operation.request, /server session|Grok Bot/);
});
test('private browser relay cancels even if its ordinary dialog would accept', async t => {
  const { runOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
  const f = await parityRuntime(t, { clientInfo: { name: 'sleight-browser', version: '1' },
    runtimeFactory: options => runOwnRuntime({ ...options, nativeBrowserApproval: true }) });
  const decision = await f.owner.relay.clientAppApproval('org.mozilla.firefox', 'Allow Firefox?', {});
  assert.deepEqual(f.cards, []);
  assert.notEqual(decision, true);
});
test('5. read cannot disclose secure field contents', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { row: 'secure text field Password, Value: private-canary' });
  const result = await f.run(request([{ read: { role: 'secure text field' } }]));
  assert.doesNotMatch(JSON.stringify(result), /private-canary/);
  assert.match(plain(result), /hidden|redacted/i);
});
test('6. no OS prompt target', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run(request([{ click: 'Allow' }], 'com.apple.SecurityAgent')));
  assert.deepEqual(f.calls.filter(c => c.method === 'resolveApp'), []);
});
for (const [browser, bundleId, reason] of [
  ['SecurityAgent','com.apple.SecurityAgent', /only you can answer/],
  ['Terminal','com.apple.Terminal', /Only the user|terminals/],
]) test('an apparent browser resolving to ' + browser + ' is denied below the CLI', { skip: replWorkerSkip }, async t => {
  const policy = await loadMacAppPolicy({ executable: () => '/System/Applications/' + browser + '.app/Contents/MacOS/' + browser });
  const f = await fixture(t, { browser, bundleId, policy });
  f.patch({ secureInput: false, focusedSecureField: false, focusedTextInput: true });
  const result = await f.run(clicks);
  assert.equal(result.isError, true);
  assert.match(plain(result), reason);
  assert.deepEqual(f.cards, []);
  assert.ok(!f.calls.some(c => c.method === 'getAXState'));
  assert.deepEqual(f.sent, []);
});
test('7. no clipboard chord even in a branch', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  const result = await f.run(request([{ ifVisible: 'Done', then: [{ pressKey: 'super+v' }] }]));
  assert.match(plain(result), /"pressKey","refused".*ACTION_UNSUPPORTED/);
  assert.deepEqual(f.sent, []);
});
test('8. terminal targets stay off', async t => {
  const f = await fixture(t);
  for (const name of ['Terminal','com.apple.Terminal','iTerm','__proto__']) await assert.rejects(f.run(request([{ click: 2 }], name)));
  assert.deepEqual(f.sent, []);
});
test('no unbound, expired or redirected call, extra authority or executable payload', async t => {
  for (const authorize of [() => false, () => ({ turn: 'x', signal: new AbortController().signal, expiresAt: Date.now() - 1 })]) {
    const f = await fixture(t, { authorize });
    await assert.rejects(f.run(clicks));
    assert.deepEqual(f.sent, []);
  }
  const f = await fixture(t);
  for (const command of ['sleight-browser ; open Safari','sleight-browser > ~/.config/sleight/preapproved.json']) {
    await assert.rejects(f.run(clicks, command));
  }
  for (const key of ['endpoint','text','grant','settings','host','turn','command','script','confirmPayments','tab'])
    await assert.rejects(f.run(JSON.stringify({ ...JSON.parse(clicks), [key]: 'x' })));
  for (const step of [{ evaluate: '1' }, { open: 'javascript:void(0)' }, { open: ['https://example.test/', { grant: true }] }])
    await assert.rejects(f.run(request([{ click: 2 }, step])));
  assert.deepEqual(f.sent, []);
});

test('the host admits only one immutable invocation at a time, with a fresh request identity', { skip: replWorkerSkip }, async t => {
  const seen = [], signal = new AbortController().signal;
  const f = await fixture(t, { authorize(operation) {
    assert.ok(Object.isFrozen(operation));
    assert.equal(operation.caller, 'fixture');
    assert.equal(operation.session, 'one');
    assert.equal(operation.command, 'sleight-browser');
    assert.equal(operation.stdin, read);
    seen.push(operation);
    return { signal, turn: 'user-turn', expiresAt: Date.now() + 10000 };
  } });
  const pending = f.run(read);
  await assert.rejects(f.run(clicks));
  assert.equal((await pending).isError, false);
  assert.equal((await f.run(read)).isError, false);
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0].id, seen[1].id);
  assert.equal(seen[0].digest, seen[1].digest);
  assert.deepEqual(f.sent, []);
});
test('a host decision object cannot be replayed against another plan', { skip: replWorkerSkip }, async t => {
  const decision = { signal: new AbortController().signal, turn: 'user-turn', expiresAt: Date.now() + 10000 };
  const f = await fixture(t, { authorize: () => decision });
  assert.equal((await f.run(read)).isError, false);
  await assert.rejects(f.run(clicks));
  assert.deepEqual(f.sent, []);
});
test('form and expect follow the installed shared plan grammar', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  const plan = request([{ click: { label: 'Done' }, expect: 'Done' }, { form: [['Question', 'Answer']] }]);
  if (PLAN_VERBS.includes('form')) {
    const result = await f.run(plan);
    assert.match(plain(result), /expect-unconfirmed/);
    assert.match(plain(result), /\[\[1,"click","sent"\],\[2,"form","untouched"\]\]/);
    assert.deepEqual(f.sent, ['click']);
  } else {
    await assert.rejects(f.run(plan), { code: 'INVALID_PLAN' });
    assert.deepEqual(f.sent, []);
  }
});
test('Safari uses the same runner, no launch and no executable string interpolation', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { browser: 'Safari', bundleId: 'com.apple.Safari' });
  const result = await f.run(request([{ read: '"); await browserApp.click(2); //' }], 'safari'));
  assert.match(plain(result), /"reason":"missing"/);
  assert.equal(f.calls.find(c => c.method === 'resolveApp').params.launch, false);
  assert.deepEqual(f.sent, []);
});

async function bridgeFor(browser, events, { onAct, label = 'Done', flags = '', openReply = 'tOwned https://example.test' } = {}) {
  const child = new EventEmitter(), channel = new EventEmitter();
  child.connected = channel.connected = true;
  child.send = value => queueMicrotask(() => channel.emit('message', structuredClone(value)));
  channel.send = value => queueMicrotask(() => child.emit('message', structuredClone(value)));
  child.disconnect = () => { child.connected = channel.connected = false; channel.emit('disconnect'); child.emit('disconnect'); };
  child.unref = () => {};
  const session = serveV3Worker({ channel, browser: 'bfixture', async begin(message) {
    events.push(message.text);
    return { async call(request) {
      events.push(request.name);
      const action = request.name === 'browser_act' && request.arguments.steps[0];
      if (action) onAct?.(action);
      const text = request.name === 'browser_open' ? openReply :
        request.name === 'browser_read' ? '- button "' + label + '"' + flags + ' [ref=e2]\n- textbox "Password" [ref=e3]: "[redacted]"' :
          action?.do === 'press' ? '1 press: input sent; observation below' : '1 click e2: input sent; observation below';
      return { isError: false, text };
    }, delivered: () => true, end: async () => ({ revoked: true, cleanup: [] }) };
  } });
  return createV3Bridge({}, { readConfig: () => ({ executable: '/Applications/' + browser + '.app/Contents/MacOS/' + browser }),
    acceptPackage: () => ({ current: () => true }), shareConsent: async () => undefined,
    forkWorker() { queueMicrotask(() => session.ready()); return child; } });
}
for (const [key, browser, bundleId] of [['chrome','Google Chrome','com.google.Chrome'],['helium','Helium','net.imput.helium']]) {
  for (const pressKey of ['Enter', 'Return', 'Space']) test(key + ' ' + pressKey + ' on a focused Pay button asks before dispatch', { skip: replWorkerSkip }, async t => {
    const events = [], label = 'Pay $49.00', directHost = await bridgeFor(browser, events, { label, flags: ' [active]' });
    t.after(() => directHost.detach());
    const f = await fixture(t, { browser, bundleId, directHost });
    const result = await f.run(request([{ open: 'https://example.test/' }, { pressKey }, { click: label }], key));
    assert.equal(f.payments.length, 1);
    assert.equal(f.payments[0].control, label);
    assert.equal(result.isError, true);
    assert.match(plain(result), /PAYMENT_REFUSED.*Earlier steps may have run/);
    assert.deepEqual(events, ['', 'browser_open', 'browser_read']);
  });
  test(key + ' quoted active text is not focus and an ordinary key is sent once', { skip: replWorkerSkip }, async t => {
    const events = [], actions = [];
    const directHost = await bridgeFor(browser, events, { label: 'Pay [active]', onAct: action => actions.push(action) });
    t.after(() => directHost.detach());
    const f = await fixture(t, { browser, bundleId, directHost });
    const result = await f.run(request([{ open: 'https://example.test/' }, { pressKey: 'Return' }], key));
    assert.equal(result.isError, false, plain(result));
    assert.deepEqual(f.payments, []);
    assert.deepEqual(actions, [{ do: 'press', key: 'Enter' }]);
  });
  test(key + ' unsupported steps are invalid before host authorization, including nested steps', async t => {
    const { parseBrowserPlan } = await import('../plugins/sleight/lib/browser-worker.mjs');
    let decisions = 0;
    const f = await fixture(t, { browser, bundleId, authorize() { decisions++; return false; } });
    for (const step of [{ typeText: 'x' }, { fillBatch: [[2, 'x']] }, { click: 2 }, { waitFor: { url: 'test' } },
      { pressKey: 'super+v' }, { ifVisible: 'Done', then: [{ read: 'Done' }], else: [{ typeText: 'x' }] }]) {
      const plan = request([step], key);
      assert.throws(() => parseBrowserPlan(plan), { code: 'INVALID_PLAN' });
      await assert.rejects(f.run(plan), { code: 'INVALID_PLAN' });
    }
    assert.equal(decisions, 0);
    assert.equal(f.cards.length, 0);
  });
  for (const event of ['Stop', 'abort']) test(key + ' ' + event + ' ends the plan without a retry hint', { skip: replWorkerSkip }, async t => {
    const events = [], directHost = await bridgeFor(browser, events, { onAct() {
      if (event === 'Stop') f.owner.runtime.safety.stop();
      else f.controller.abort();
    } });
    t.after(() => directHost.detach());
    const f = await fixture(t, { browser, bundleId, directHost });
    const result = await f.run(request([{ open: 'https://example.test/' }, { click: 'Done' }, { click: 'Done' }], key))
      .catch(error => ({ isError: true, content: [{ type: 'text', text: JSON.stringify(error) }] }));
    assert.equal(events.filter(name => name === 'browser_act').length, 1);
    assert.equal(result.isError, true);
    assert.match(plain(result), /USER_STOPPED/);
    assert.match(plain(result), /stop-tell-user/);
    assert.doesNotMatch(plain(result), /retry|Done|example\.test/i);
  });
  // The Stop control refuses at the first step, or goes away before the second.
  for (const [working, dispatched] of [[0, ['']], [1, ['', 'browser_open']]])
    test(key + ' without a Stop control after ' + working + ' steps says so and sends nothing more', { skip: replWorkerSkip }, async t => {
      const events = [], directHost = await bridgeFor(browser, events);
      t.after(() => directHost.detach());
      let begun = 0;
      const f = await fixture(t, { browser, bundleId, directHost, runtimeHandClient: { enabled: false, showPersonInput: async () => () => {}, close() {},
        async beginGlideStop() {
          if (begun++ >= working) throw Object.assign(Error('no control'), { code: 'HAND_HOST_UNAVAILABLE', delivery: 'not-sent', retry: 'safe' });
          return () => {};
        } } });
      const result = await f.run(request([{ open: 'https://example.test/' }, { click: 'Done' }], key));
      assert.equal(result.isError, true);
      assert.deepEqual(JSON.parse(plain(result)), { code: 'HAND_HOST_UNAVAILABLE', next: 'stop-tell-user',
        message: 'Stop control unavailable. Earlier steps may have run. Stop and tell the user.' });
      assert.deepEqual(events, dispatched);
    });
  test(key + ' Pay asks before dispatch and decline sends no browser_act', { skip: replWorkerSkip }, async t => {
    const events = [], label = 'Pay $49.00', directHost = await bridgeFor(browser, events, { label });
    t.after(() => directHost.detach());
    const f = await fixture(t, { browser, bundleId, directHost });
    const result = await f.run(request([{ open: 'https://example.test/' }, { click: label }], key));
    assert.deepEqual(events, ['', 'browser_open', 'browser_read']);
    assert.equal(f.payments.length, 1, plain(result));
    assert.equal(f.payments[0].control, label);
    assert.equal(result.isError, true);
  });
  test(key + ' checks touch after acquiring a second window of the same browser', { skip: replWorkerSkip }, async t => {
    const events = [], directHost = await bridgeFor(browser, events);
    t.after(() => directHost.detach());
    const f = await fixture(t, { browser, bundleId, directHost });
    const raw = request([{ open: 'https://example.test/' }], key);
    assert.equal((await f.run(raw)).isError, false);
    f.patch({ windowId: '102' });
    const result = await f.run(raw);
    assert.equal(result.isError, false, plain(result));
    assert.equal(events.filter(name => name === 'browser_open').length, 2);
    assert.ok(f.calls.some(c => c.method === 'personState' && c.params.windowId === '102'));
  });
  test(key + ' stops before the next action when open returns no owned tab', { skip: replWorkerSkip }, async t => {
    const events = [], directHost = await bridgeFor(browser, events, { openReply: 'https://example.test' });
    const f = await fixture(t, { browser, bundleId, directHost });
    t.after(() => directHost.detach());
    const result = await f.run(request([{ open: 'https://example.test/' }, { click: 'Done' }], key));
    assert.deepEqual(events, ['', 'browser_open']);
    assert.equal(result.isError, true);
    assert.match(plain(result), /^Plan stopped\. Read before retrying\./);
    assert.deepEqual(f.sent, []);
  });
  test(key + ' binds empty text, asks Glide and runs semantic steps on the selected v3 worker', { skip: replWorkerSkip }, async t => {
    const events = [], directHost = await bridgeFor(browser, events);
    let samples = 0;
    const f = await fixture(t, { browser, bundleId, directHost, person: () => ++samples <= 2 });
    t.after(() => directHost.detach());
    const result = await f.run(request([{ open: 'https://example.test/' }, { click: 'Done' }, { read: 'Password' }], key));
    assert.equal(result.isError, false, plain(result));
    assert.match(plain(result), /"hidden":true/);
    assert.deepEqual(events, ['', 'browser_open','browser_read','browser_act','browser_read']);
    assert.deepEqual(JSON.parse(plain(result)).steps[0], [1, 'open', 'verified']);
    assert.ok(samples >= 6);
    assert.equal(f.cards.length, 1);
    assert.deepEqual(f.sent, []);
    await assert.rejects(f.run(request([{ pressKey: 'super+c' }], key)));
    await assert.rejects(f.run(request([{ open: 'example.test' }], key === 'chrome' ? 'helium' : 'chrome')));
    assert.equal(events.length, 5);
  });
}

test('the installed worker refuses host-provided approval or payment implementations', async () => {
  const { startBrowserWorker } = await import('../plugins/sleight/lib/browser-worker.mjs');
  for (const key of ['ask','paymentCard','paymentCardFactory','approvalStorage','policy','relayOptions']) {
    await assert.rejects(startBrowserWorker({ driver: {}, runtimeHost: {}, inputRegistrar: {}, [key]: {} }, {}),
      { code: 'HOST_OPTIONS_REFUSED' });
  }
});
test('malformed JSON never echoes plan bytes', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run('{"browser":secret-canary}'), error =>
    error.code === 'INVALID_PLAN' && !error.message.includes('canary'));
  assert.deepEqual(f.calls.filter(c => c.method === 'resolveApp'), []);
});
test('unbound shell error directs Bash agents to sleight-mcp js', () => {
  const r = spawnSync(process.execPath, [bin], { input: read, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /sleight-mcp js/);
});
test('the agent launcher refuses an unapproved start and a guarded launch before spawning', async () => {
  const { serveAgent } = await import('../plugins/sleight/lib/browser-agent.mjs');
  const asks = [];
  const options = { start: assert.fail, card: { ask: async x => { asks.push(x); return 'cancel'; }, close() {} },
    spawnAgent() { assert.fail('no process before physical approval'); } };
  for (const command of [['/usr/bin/open', 'Safari'], ['/bin/sh', '-c', 'echo hi > "$HOME/Library/Application Support/sleight/preapproved.json"']])
    assert.equal(await serveAgent(['--', ...command], options), 1);
  assert.equal(asks.length, 0);
  assert.equal(await serveAgent(['--', process.execPath], options), 1);
  assert.equal(asks.length, 1);
});
test('a malformed runtime line stops the private session with a plain worker error', async () => {
  const { browserSession } = await import('../plugins/sleight/lib/browser-worker.mjs');
  const session = browserSession({ session: 'one', caller: 'test', authorize: () => false });
  const { input, output } = session.transport(() => false);
  let stops = 0;
  const worker = session.attach({ runtime: { safety: { stop() { stops++; } } }, close() {} });
  input.once('data', () => output.write('malformed secret-canary\n'));
  await assert.rejects(session.initialize(), { code: 'WORKER_ERROR', message: 'Browser worker failed. Stop and tell the user.' });
  assert.equal(stops, 1);
  await worker.close();
});
test('a refused plan flushes and closes the reply descriptor before waiting for script exit', async () => {
  const { serveAgent } = await import('../plugins/sleight/lib/browser-agent.mjs');
  const child = new EventEmitter();
  let reply = '', beforeFlush, beforeExit, asks = 0;
  // Like a spawned extra pipe, keep the readable side open through finish.
  const output = new Duplex({
    read() {},
    write(chunk, encoding, done) {
      reply += chunk;
      setImmediate(() => {
        beforeFlush = output.destroyed;
        done();
        setImmediate(() => {
          beforeExit = output.destroyed;
          child.emit('exit', 0);
        });
      });
    },
  });
  child.stdio = [null, null, null, Readable.from([Buffer.from('{}')]), output];
  const status = await serveAgent(['--', process.execPath], {
    card: { async ask() { asks++; return 'once'; }, close() {} },
    spawnAgent: () => child, warn() {}, start: assert.fail,
  });
  assert.equal(asks, 1);
  assert.equal(status, 1);
  assert.match(JSON.parse(reply).content[0].text, /INVALID_PLAN/);
  assert.equal(beforeFlush, false, 'keep the socket until the reply drains');
  assert.equal(beforeExit, true, 'release the socket without depending on child exit');
});
for (const mode of ['approved', 'denied', 'twice', 'unsupported']) test('script agent over inherited descriptors: ' + mode, { skip: mode === 'approved' && replWorkerSkip }, async t => {
  const { serveAgent } = await import('../plugins/sleight/lib/browser-agent.mjs');
  const agent = fileURLToPath(new URL('./fixtures/bcli2-agent.mjs', import.meta.url));
  const asks = [], errors = [];
  let host, exit;
  const status = await serveAgent(['--', process.execPath, agent, mode], {
    warn: message => errors.push(message),
    spawnAgent(...args) {
      const child = spawn(...args);
      child.once('exit', code => { exit = code; });
      return child;
    },
    card: { ask: async ({ request }) => {
      asks.push(request);
      return mode === 'denied' && asks.length === 2 ? 'cancel' : 'once';
    }, close() {} },
    async start(browser, authority) {
      assert.equal(browser, 'firefox');
      assert.equal(asks.length, 2);
      host = await fixture(t, { authority });
      return host.owner;
    },
  });
  assert.equal(asks.length, ['twice', 'unsupported'].includes(mode) ? 1 : 2);
  if (mode === 'denied') assert.match(errors.join(''), /plan declined or timed out at the Mac/i);
  assert.equal(exit, 0, 'the script itself verified its reply');
  assert.equal(status, mode === 'approved' ? 0 : 1);
  assert.equal(host?.cards.length ?? 0, mode === 'approved' ? 1 : 0);
});
for (const [args, why] of [
  [[], /no arguments/i],
  [['node', 'heading.mjs'], /missing --/i],
  [['--'], /missing program/i],
  [['--', 'node', 'heading.mjs'], /absolute path/i],
]) test('launch.mjs agent reports ' + why.source + ' with usage and no card', () => {
  const launch = fileURLToPath(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [launch, 'agent', ...args], { timeout: 10000, killSignal: 'SIGKILL', encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, why);
  assert.match(r.stderr, /usage: sleight-mcp agent -- \/absolute\/program \[args\]/);
  assert.doesNotMatch(r.stderr, /card|approval/i);
});
test('a declined or timed out launch is distinct from a usage error', async () => {
  const { serveAgent } = await import('../plugins/sleight/lib/browser-agent.mjs');
  const errors = [];
  assert.equal(await serveAgent(['--', process.execPath], { card: { ask: async () => 'cancel', close() {} },
    start: assert.fail, spawnAgent: assert.fail, warn: text => errors.push(text) }), 1);
  assert.match(errors.join(''), /launch declined or timed out at the Mac/i);
  assert.doesNotMatch(errors.join(''), /usage:/);
});
test('launcher binds the canonical plan shown on the native card instead of padded input', async () => {
  const { serveAgent } = await import('../plugins/sleight/lib/browser-agent.mjs');
  const agent = fileURLToPath(new URL('./fixtures/bcli2-agent.mjs', import.meta.url));
  const requests = [];
  const expected = '{"browser":"firefox","steps":[\n{"read":"Done"},\n{"read":"Other"}\n]}';
  let actual, approved, different;
  const status = await serveAgent(['--', process.execPath, agent, 'padded'], {
    card: { ask({ request }) { requests.push(request); return 'once'; }, close() {} },
    async start(browser, authority) {
      return { async run(stdin) {
        actual = stdin;
        approved = await authority.authorize({ stdin: expected, id: 'one' });
        different = await authority.authorize({ stdin: expected + ' ', id: 'two' });
        return { isError: false, content: [{ type: 'text', text: 'Done' }] };
      }, close() {} };
    },
  });
  assert.equal(status, 0);
  assert.equal(actual, expected);
  assert.equal(requests[1].slice(requests[1].indexOf('\n') + 1), expected);
  assert.equal(approved.turn, 'one');
  assert.equal(different, false);
});
test('plan approval pairs parsed ASCII hosts with original names across both branches', async () => {
  const { serveAgent } = await import('../plugins/sleight/lib/browser-agent.mjs');
  const agent = fileURLToPath(new URL('./fixtures/bcli2-agent.mjs', import.meta.url));
  const cards = [];
  let sent;
  const status = await serveAgent(['--', process.execPath, agent, 'hosts'], {
    card: { ask({ request }) { cards.push(request); return 'once'; }, close() {} },
    async start() { return { run(stdin) { sent = stdin; return { isError: false, content: [{ type: 'text', text: 'Done' }] }; }, close() {} }; },
  });
  assert.equal(status, 0);
  assert.ok(cards[1].endsWith(sent));
  const hosts = cards[1].slice(0, -sent.length);
  assert.match(hosts, /xn--bcher-kva\.test \(bücher\.test\)/);
  assert.match(hosts, /Wait for host xn--bcher-kva\.test \(BÜCHER\.test\)/);
  assert.match(hosts, /Wait for host xn--bcher-kva\.test \(bücher\.test\)/);
  assert.match(hosts, /Wait for host bare\.test/);
  assert.match(hosts, /Open host shop\.xn--bcher-kva\.test \(shop\.bücher\.test\)/);
  assert.doesNotMatch(hosts, /path-only/);
  const { steps } = JSON.parse(sent);
  assert.ok(steps.some(step => step.waitFor?.url === ' //bücher.test/next '));
  assert.ok(steps.some(step => step.open === ' https://shop.bücher.test/path '));
  assert.match(hosts, /xn--[a-z0-9-]+\.test \(p\u0430y\.test\)/);
  assert.match(hosts, /example\.test/);
  assert.doesNotMatch(hosts, /decoy|about:blank/);
  assert.match(sent, /https:\/\/bücher\.test/);
});
test('scheme-relative waits inherit the page protocol without extending open permissions', async () => {
  const { urlMatches } = await import('../plugins/sleight/lib/repl/intent-verbs.mjs');
  const { parseBrowserPlan } = await import('../plugins/sleight/lib/browser-worker.mjs');
  for (const url of ['//bücher.test/next', ' //bücher.test/next ']) {
    for (const scheme of ['http:', 'https:']) assert.ok(urlMatches(scheme + '//xn--bcher-kva.test/next', url));
    assert.equal(urlMatches('https://other.test/next', url), false);
    assert.throws(() => parseBrowserPlan(request([{ open: url }])), { code: 'INVALID_PLAN' });
  }
});
for (const [mode, reason] of [['bidi', /bidirectional/i], ['zero', /zero-width/i],
  ['separator', /line separator/i], ['long', /too long|2,048 bytes/i]]) {
  test('plan card refuses ' + mode + ' before approval and names the reason', async () => {
    const { serveAgent } = await import('../plugins/sleight/lib/browser-agent.mjs');
    const agent = fileURLToPath(new URL('./fixtures/bcli2-agent.mjs', import.meta.url));
    const cards = [], errors = [];
    const status = await serveAgent(['--', process.execPath, agent, mode], {
      card: { ask({ request }) { cards.push(request); return 'once'; }, close() {} },
      warn: message => errors.push(message), start: assert.fail,
    });
    assert.equal(status, 1);
    assert.equal(cards.length, 1);
    assert.match(errors.join(''), reason);
    assert.doesNotMatch(errors.join(''), /private-canary/);
  });
}
test('agentCommand clears both prompt selectors before processing the command and the child inherits neither', async t => {
  const { agentCommand, serveAgent } = await import('../plugins/sleight/lib/browser-agent.mjs');
  for (const [name, value] of [['SLEIGHT_APPROVAL_PROMPT', 'dialog'], ['CLAUDE_CODE_ENTRYPOINT', 'claude-desktop']]) {
    const old = process.env[name];
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
    process.env[name] = value;
  }
  assert.equal(await agentCommand([]), 1);
  assert.equal(process.env.SLEIGHT_APPROVAL_PROMPT, undefined);
  assert.equal(process.env.CLAUDE_CODE_ENTRYPOINT, undefined);
  const agent = fileURLToPath(new URL('./fixtures/bcli2-agent.mjs', import.meta.url));
  assert.equal(await serveAgent(['--', process.execPath, agent, 'environment'], {
    card: { ask: () => 'once', close() {} },
    async start() { return { run: () => ({ isError: false, content: [{ type: 'text', text: 'Done' }] }), close() {} }; },
  }), 0);
});
test('installed startup prepares only the selected route and always detaches turbo', async () => {
  const { installed } = await import('../plugins/sleight/lib/browser-agent.mjs');
  const events = [], authority = {}, signal = new AbortController().signal;
  const directHost = { detach: async () => events.push('detach') };
  const host = { driver: { close: async () => events.push('driver close') }, runtimeHost: {
    startup: { abort: () => events.push('abort') }, actionEvents: { close: () => events.push('events close') } } };
  const factories = {
    prepareInstalledStartup(a, b, options) {
      assert.equal(options.signal, signal);
      assert.equal(options.ensure, undefined);
      events.push('turbo');
      return { directHost };
    },
    prepareOwnRuntimeHost(options) { assert.equal(options.lazy, true); events.push('prepare'); return host; },
    startBrowserWorker(options, context) {
      assert.equal(context, authority);
      assert.equal(options.driver, host.driver);
      events.push(options.directHost === directHost ? 'bridge' : 'AX');
      return { run: async () => events.push('run'), close: async () => events.push('close') };
    },
  };
  for (const browser of ['firefox','chrome']) {
    const worker = await installed(browser, authority, signal, factories);
    await worker.run();
    await worker.close();
  }
  assert.deepEqual(events, ['prepare','AX','run','close','turbo','prepare','bridge','run','close','detach']);
  events.length = 0;
  await assert.rejects(installed('helium', authority, signal, { ...factories, startBrowserWorker() { throw Error('fixture failure'); } }));
  assert.deepEqual(events, ['turbo','prepare','abort','driver close','events close','detach']);
});
test('expiry before admission retires the session without touching the driver', async t => {
  let decisions = 0;
  const f = await fixture(t, { authorize: () => ({ signal: new AbortController().signal, turn: 'person',
    expiresAt: Date.now() + (++decisions === 1 ? -1 : 30000) }) });
  await assert.rejects(f.run(read), { code: 'EXPIRED' });
  await assert.rejects(f.run(read), { code: 'USER_STOPPED' });
  assert.equal(decisions, 1);
  assert.deepEqual(f.sent, []);
});
