// GLF6: Glide's app card on the client path, and withdrawal of an unanswered card.
// GLF6_MUTANT names a broken variant; each must fail at least one test below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const MUTANTS = {
  route: ['runtime-select.mjs', 'const clientRoute = !shellRoute && !clientApproval.ask && !clientApproval.fallbackAsk;', 'const clientRoute = false;'],
  grant: ['runtime-select.mjs', "granted === 'away' ? 'unanswered' : granted === true", "granted === 'away' ? 'unanswered' : granted !== undefined"],
  cell: ['repl/client.mjs', '    call.ended?.abort();\n', '\n'],
  epoch: ['mac-safety.mjs', 'pendingApprovals.delete(card); card.abort();', ''],
  dialog: ['launch.mjs', "if (!settled) options.signal?.addEventListener('abort', withdraw", "if (false) options.signal?.addEventListener('abort', withdraw"],
  'dialog-early': ['launch.mjs', " || options.signal?.aborted) return Promise.resolve('cancel');", ") return Promise.resolve('cancel');"],
  away: ['mac-safety.mjs', "if (answer === 'unanswered') fail('APPROVAL_UNANSWERED', physicalApprovalNotice);\n        if (approvalScope === 'session') {",
    "if (approvalScope === 'session') {"],
};
const mutant = MUTANTS[process.env.GLF6_MUTANT];
if (process.env.GLF6_MUTANT) {
  assert.ok(mutant, 'unknown GLF6_MUTANT');
  const target = new URL('../plugins/sleight/lib/' + mutant[0], import.meta.url).href;
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url !== target) return loaded;
    assert.ok(String(loaded.source).includes(mutant[1]), 'mutation anchor');
    return { ...loaded, source: String(loaded.source).replace(mutant[1], mutant[2]) };
  } });
}
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const { askWithDialog, resumeHelpers } = await import('../plugins/sleight/lib/launch.mjs');

const withEnv = (t, values) => {
  const before = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  t.after(() => { for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
};
const client = t => withEnv(t, { SLEIGHT_APPROVAL_PROMPT: 'client', SLEIGHT_APPROVAL_SCOPE: undefined, CLAUDE_CODE_ENTRYPOINT: undefined });
const form = { elicitation: { form: {} } };
const cards = f => f.notices.filter(row => row.method === 'elicitation/create');
const cancelled = f => f.notices.filter(row => row.method === 'notifications/cancelled').map(row => row.params.requestId);
const reads = f => f.calls.filter(row => row.method === 'getAXState').length;
const GET = 'var app = await cua.getApp("TextEdit");';
const waitFor = async (check, what) => {
  for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail('timed out waiting for ' + what);
};

test('client route asks the Glide app card as the relay elicitation, once per session, without Always allow', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  client(t);
  // The dialog stand-in offers Always allow, so only the route can keep it off this card.
  const f = await parityRuntime(t, { capabilities: form, elicit: () => ({ action: 'accept', content: {} }),
    preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'high' }] });
  for (let i = 0; i < 2; i++) {
    const result = (await f.call('js', { code: GET })).result;
    assert.equal(result.isError, false, plain(result));
  }
  assert.equal(f.cards.length, 0, 'no dialog card on the client route');
  assert.equal(cards(f).length, 1, 'Glide keeps the session decision');
  assert.equal(cards(f)[0].params.message, 'Allow Computer Use to use "com.apple.TextEdit"?');
  assert.deepEqual(cards(f)[0].params.requestedSchema, { type: 'object', properties: {} }, 'the card has no Always allow choice');
  assert.deepEqual(f.writes, []);
});

test('no client answer writes Always allow, and only accept grants', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  for (const [name, answer, granted] of [
    ['always action', { action: 'always' }, false],
    ['accept with an Always field', { action: 'accept', content: { remember: 'Always', choice: 'always' } }, true],
    ['accept with a persist marker', { action: 'accept', content: {}, _meta: { persist: 'always' } }, true],
    ['decline', { action: 'decline' }, false],
    ['cancel', { action: 'cancel' }, false],
    ['malformed', { content: {} }, false],
  ]) await t.test(name, async t => {
    client(t);
    const f = await parityRuntime(t, { capabilities: form, elicit: () => answer,
      preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'high' }] });
    const result = (await f.call('js', { code: GET })).result;
    assert.equal(result.isError, !granted, plain(result));
    if (!granted) { assert.match(plain(result), /app access was declined/); assert.equal(reads(f), 0, 'no read after a refusal'); }
    assert.deepEqual(f.writes, [], 'the client path never writes Always allow');
    assert.equal(f.cards.length, 0);
  });
});

test('a client that cannot show forms refuses the card without any dialog', { timeout: 15000 }, async t => {
  client(t);
  const f = await parityRuntime(t, { capabilities: {}, elicit: () => ({ action: 'accept', content: {} }) });
  const result = (await f.call('js', { code: GET })).result;
  assert.equal(result.isError, true, plain(result));
  assert.equal(f.cards.length, 0); assert.equal(cards(f).length, 0); assert.equal(reads(f), 0);
});

test('a cell timeout withdraws its unanswered card, keeps the session and never grants', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  client(t);
  let answering = false;
  const f = await parityRuntime(t, { capabilities: form, elicit: () => answering ? { action: 'accept', content: {} } : undefined });
  const started = Date.now();
  const first = (await f.call('js', { code: GET, timeout_ms: 1000 })).result;
  const elapsed = Date.now() - started;
  assert.equal(first.isError, true);
  assert.match(plain(first), /REPL_TIMEOUT/);
  assert.match(plain(first), /The cell ended\. App handles remain available/, 'the withdrawn card let the cell settle inside its cancel window');
  assert.ok(elapsed < 3000, `the cell ended in ${elapsed} ms, not at the card's 300 s timeout`);
  const card = cards(f)[0];
  assert.ok(card, 'the card was shown');
  assert.deepEqual(cancelled(f), [card.id], 'the client was told the card is withdrawn');
  // A late Allow on the withdrawn card grants nothing.
  f.send({ jsonrpc: '2.0', id: card.id, result: { action: 'accept', content: {} } });
  await f.request('ping', {});
  assert.equal(reads(f), 0);
  answering = true;
  const second = (await f.call('js', { code: GET, timeout_ms: 5000 })).result;
  assert.equal(second.isError, false, plain(second));
  assert.equal(cards(f).length, 2, 'the next cell asks again instead of reusing the withdrawn card');
  assert.deepEqual(f.writes, []);
});

test('nobody at the Mac refuses the card without a session decision, so the next call asks again', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  client(t);
  let present = false;
  const remoteApprovals = {
    presence: async () => present ? { locked: false, idleSeconds: 0 } : { locked: true, idleSeconds: 600 },
    catalog: async () => ({ apps: [{ id: 'com.apple.TextEdit', name: 'TextEdit' }], defaults: {} }),
  };
  const f = await parityRuntime(t, { capabilities: form, relayOptions: { remoteApprovals },
    elicit: () => present ? { action: 'accept', content: {} } : undefined });
  const first = (await f.call('js', { code: GET, timeout_ms: 5000 })).result;
  assert.equal(first.isError, true, plain(first));
  assert.match(plain(first), /needs the user at the Mac/);
  assert.doesNotMatch(plain(first), /declined/);
  assert.equal(reads(f), 0);
  present = true;
  const second = (await f.call('js', { code: GET, timeout_ms: 5000 })).result;
  assert.equal(second.isError, false, plain(second));
  assert.deepEqual(f.writes, []);
});

// The relay refuses js_reset while a cell is pending, so a reset meets a card only
// through the safety epoch (helper restart, turn end, revoke, close), tested here.
test('an ended turn withdraws the pending card through the safety epoch', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  client(t);
  const f = await parityRuntime(t, { capabilities: form, elicit: () => undefined });
  const pending = f.call('js', { code: GET, timeout_ms: 60000 });
  await waitFor(() => cards(f).length === 1, 'the card');
  Promise.resolve().then(() => f.owner.runtime.safety.endTurn()).catch(() => {});
  await waitFor(() => cancelled(f).length === 1, 'the withdrawal');
  assert.deepEqual(cancelled(f), [cards(f)[0].id]);
  const first = (await pending).result;
  assert.equal(first.isError, true, 'the cell ends without a grant');
  assert.equal(reads(f), 0);
});

test('the dialog route passes the cell end to its card and is not wedged by it', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  withEnv(t, { SLEIGHT_APPROVAL_PROMPT: 'dialog', SLEIGHT_APPROVAL_SCOPE: undefined });
  let signal, answer = new Promise(() => {});
  const f = await parityRuntime(t, { ask: (_message, _scoped, options) => { signal = options.signal; return answer; } });
  const first = (await f.call('js', { code: GET, timeout_ms: 1000 })).result;
  assert.match(plain(first), /REPL_TIMEOUT/);
  assert.match(plain(first), /The cell ended\. App handles remain available/);
  assert.equal(signal?.aborted, true, 'the dialog card was withdrawn');
  assert.equal(reads(f), 0);
  answer = Promise.resolve('accept');
  const second = (await f.call('js', { code: GET, timeout_ms: 5000 })).result;
  assert.equal(second.isError, false, plain(second));
});

test('a withdrawn dialog closes its own osascript child and answers cancel', { timeout: 15000 }, async () => {
  // Earlier runtimes' close() stopped the shared helpers; this card is a new one.
  resumeHelpers();
  for (const early of [false, true]) {
    const child = new EventEmitter(), signals = [];
    let callback, launched = 0;
    child.kill = signal => { signals.push(signal); queueMicrotask(() => { child.emit('close', null, signal); callback(Object.assign(Error('killed'), { signal }), '', ''); }); return true; };
    const controller = new AbortController();
    if (early) controller.abort();
    const answer = askWithDialog('Allow Computer Use to use "TextEdit"?', true, { signal: controller.signal },
      (_file, _args, done) => { launched++; callback = done; return child; });
    if (!early) controller.abort();
    assert.equal(await answer, 'cancel');
    assert.equal(launched, early ? 0 : 1, 'an already withdrawn card never shows a dialog');
    assert.deepEqual(signals, early ? [] : ['SIGTERM'], 'only the card\'s own child is closed');
  }
});
