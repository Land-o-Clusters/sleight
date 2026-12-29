import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Broken variants affect only this process's loaded source, never disk.
const variants = {
  'name-only': ["relay.typedYes(card.app, launchTeam(card))", "relay.access.may(card.name, { risk: 'low' }).yes", '/runtime-select.mjs'],
  warning: ["!card.warning && await relay.typedYes(", "await relay.typedYes(", '/runtime-select.mjs'],
  'typed-always': ["        const typedLine =", "        if (/^Always allow /i.test(frame.text)) pendingTyped.add(frame.text.slice(7));\n        const typedLine ="],
  'cached-decline': ["denied.clear(); access.nextMessage();", "denied.clear();"],
  unattributed: ["attributedToMod(msg, modHost())", "modHost()"],
  'other-session': ["directHost?.bootstrapEnvelope() ?? { version: 1, session: randomUUID(), nonce: randomBytes(32).toString('hex') }", "{ version: 1, session: 'shared-session', nonce: 'a'.repeat(64) }"],
};
if (process.env.GPM7B_TYPED_MUTANT) {
  const replacement = variants[process.env.GPM7B_TYPED_MUTANT]; assert.ok(replacement);
  registerHooks({ load(url, context, next) {
    const result = next(url, context);
    const [from, to, file = '/relay.mjs'] = replacement;
    if (!url.endsWith(file)) return result;
    const source = String(result.source); assert.ok(source.includes(from));
    return { ...result, source: source.replace(from, to) };
  } });
}
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const { loadMacAppPolicy } = await import('../plugins/sleight/lib/mac-safety.mjs');
import { MOD_META, MODEL_ID } from './fixtures/mod-attribution.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const remoteApprovals = {
  presence: async () => ({ locked: true, idleSeconds: 600 }),
  catalog: async () => ({ apps: [{ id: 'com.apple.TextEdit', name: 'TextEdit' }], defaults: {} }),
};
const bootstrap = async f => {
  const reply = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  assert.equal(reply.result.isError, false, plain(reply.result));
  return JSON.parse(plain(reply.result)).sleightTurbo;
};
const begin = (f, envelope, meta = MOD_META, extra = {}) => f.call('turn_ended', { sleight_turbo: {
  ...envelope, event: 'begin', turn: 'fixture-turn', text: 'allow TextEdit', origin: 'bridge', turbo: false, ...extra,
} }, meta);
const noGrant = async f => {
  const reply = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(reply.result.isError, true, plain(reply.result));
  assert.equal(f.cards.length, 1, 'Glide asked its card instead of accepting text');
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
  assert.deepEqual(f.writes, [], 'text never writes Always allow');
};

for (const [label, meta] of [['unattributed', {}], ['model', { 'claudecode/toolUseId': MODEL_ID }]]) {
  test(`${label} bootstrap refuses and reveals no envelope to a Glide client`, { skip: replWorkerSkip }, async t => {
    const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
    const result = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, meta);
    assert.equal(result.result.isError, true);
    assert.doesNotMatch(plain(result.result), /sleightTurbo|nonce/);
    await noGrant(f);
  });
  test(`${label} allow frame with a real nonce grants no Glide app access`, { skip: replWorkerSkip }, async t => {
    const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
    const envelope = await bootstrap(f);
    const result = await begin(f, envelope, meta);
    assert.equal(result.result.isError, true);
    await noGrant(f);
  });
}

test('an allow frame from another session grants no Glide access', { skip: replWorkerSkip }, async t => {
  const a = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
  const b = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
  const envelope = await bootstrap(a); await bootstrap(b);
  const result = await begin(b, envelope);
  assert.equal(result.result.isError, true);
  await noGrant(b);
});

test('mod reload invalidates the earlier allow envelope on Glide', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
  const old = await bootstrap(f), current = await bootstrap(f);
  assert.notEqual(old.nonce, current.nonce);
  const result = await begin(f, old);
  assert.equal(result.result.isError, true);
  await noGrant(f);
});

test('mod-attributed typed session approval reaches Glide through production wiring', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
  const result = await begin(f, await bootstrap(f));
  assert.equal(result.result.isError, false, plain(result.result));
  const acquired = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(acquired.result.isError, false, plain(acquired.result));
  assert.equal(f.cards.length, 0);
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 1);
  assert.deepEqual(f.writes, []);
});

test('model-written allow inside JavaScript grants no Glide app access', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
  const result = await f.call('js', { code: 'nodeRepl.write("allow TextEdit");' });
  assert.equal(result.result.isError, false, plain(result.result));
  await noGrant(f);
});


test('typed app identity never matches a different bundle with the same display name', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
  await begin(f, await bootstrap(f));
  f.patch({ bundleId: 'org.example.TextEdit' });
  await noGrant(f);
});

for (const warning of ['This app could be dangerous.', 'App policy warning']) {
  test(`a policy warning keeps the Glide card physical: ${warning}`, { skip: replWorkerSkip }, async t => {
    const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals },
      policy: () => ({ allow: true, warning }) });
    await begin(f, await bootstrap(f)); await noGrant(f);
    assert.equal(f.cards[0][2].appWarning, warning);
  });
}

for (const scope of ['once', 'document']) {
  test(`typed text cannot answer a Glide ${scope} card`, { skip: replWorkerSkip }, async t => {
    const previous = process.env.SLEIGHT_APPROVAL_SCOPE; process.env.SLEIGHT_APPROVAL_SCOPE = scope;
    let f;
    try { f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } }); }
    finally {
      if (previous === undefined) delete process.env.SLEIGHT_APPROVAL_SCOPE;
      else process.env.SLEIGHT_APPROVAL_SCOPE = previous;
    }
    await begin(f, await bootstrap(f)); await noGrant(f);
  });
}

test('typing Always allow does not answer a Glide session card or write a persistent grant', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
  await begin(f, await bootstrap(f), MOD_META, { text: 'Always allow TextEdit' });
  await noGrant(f);
});

for (const app of ['com.apple.Terminal', 'com.apple.Passwords', 'com.apple.systempreferences']) {
  test(`typed text cannot bypass the Glide policy for ${app}`, async t => {
    const approvals = { ...remoteApprovals, catalog: async () => ({ apps: [{ id: app, name: 'Forbidden' }] }) };
    const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals: approvals },
      policy: await loadMacAppPolicy({ executable: () => '/Fixtures/Editor.app/Contents/MacOS/Editor' }) });
    await begin(f, await bootstrap(f), MOD_META, { text: 'allow Forbidden' });
    f.patch({ bundleId: app, app: 'Forbidden' });
    const result = await f.call('js', { code: 'var app = await cua.getApp("Forbidden");' });
    assert.equal(result.result.isError, true, plain(result.result));
    assert.equal(f.cards.length, 0); assert.deepEqual(f.writes, []);
    assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
  });
}

test('typed app approval does not bypass a policy refusal', async t => {
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals },
    policy: () => ({ allow: false, code: 'APP_POLICY_REFUSED' }) });
  await begin(f, await bootstrap(f));
  const result = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 0); assert.deepEqual(f.writes, []);
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
});

test('a new attributed typed grant retries a previously declined Glide card', { skip: replWorkerSkip }, async t => {
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals } });
  await noGrant(f);
  await begin(f, await bootstrap(f));
  const result = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.equal(f.cards.length, 1, 'only the earlier declined card was asked');
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 1);
  assert.deepEqual(f.writes, []);
});

test('a repeated attributed grant retries a warning decline without bypassing policy', { skip: replWorkerSkip }, async t => {
  let warning = 'App policy warning';
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals },
    policy: () => ({ allow: true, warning }) });
  const envelope = await bootstrap(f);
  await begin(f, envelope); await noGrant(f);
  warning = undefined;
  await begin(f, envelope, MOD_META, { turn: 'retry-turn' });
  const result = await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.equal(f.cards.length, 1); assert.deepEqual(f.writes, []);
});

test('a later warning cannot reuse the earlier typed app approval', { skip: replWorkerSkip }, async t => {
  let warning;
  const f = await parityRuntime(t, { answer: 'decline', relayOptions: { remoteApprovals },
    policy: () => ({ allow: true, warning }) });
  await begin(f, await bootstrap(f));
  assert.equal((await f.call('js', { code: 'var app = await cua.getApp("TextEdit");' })).result.isError, false);
  assert.equal(f.cards.length, 0);
  warning = 'App policy warning';
  const result = await f.call('js', { code: 'var other = await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 1); assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 1);
  assert.deepEqual(f.writes, []);
});
