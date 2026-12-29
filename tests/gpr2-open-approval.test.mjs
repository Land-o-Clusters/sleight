import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InputLease, leaseKey } from '../plugins/sleight/lib/input-lease.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Each broken variant must fail a behavioral assertion through the real client.
const mutants = {
  app: [
    ['const signature = approvalSignature(app);', 'const signature = older.program ?? approvalSignature(app);'],
  ],
  signing: [["...app.identity ? { identity: launchIdentity(app) } : {}", '']],
  process: [['path: app.path, pid: app.pid, processStart: app.processStart,', 'path: app.path,']],
  decline: [['return granted === true;', 'return true;']],
  failure: [['if (!completed && opening && generation === epoch) {', 'if (false) {']],
  'unsigned-success': [["if (!before && granted === true && !result?.isError && result?._meta?.['sleight/openedApp']) completed = true;", '']],
  'relay-renew': [["const key = leaseCalls.get(msg.id)?.key;\n          if (key) inputLease.renew([key]);", '']],
  'relay-decline': [['if (!allowed) localDeclined = true;', '']],
  'relay-options': [['...approvalOptions, ...localPolicy.warning', '...options, ...localPolicy.warning']],
};
if (process.env.GPR2_MUTANT) {
  const changes = mutants[process.env.GPR2_MUTANT];
  assert.ok(changes, 'known mutation');
  registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (!url.endsWith(process.env.GPR2_MUTANT.startsWith('relay-') ? '/relay.mjs' : '/mac-safety.mjs')) return loaded;
    let source = String(loaded.source);
    for (const [before, after] of changes) {
      assert.ok(source.includes(before), 'mutation anchor'); source = source.replace(before, after);
    }
    return { ...loaded, source };
  } });
}
const { fixturePid, parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const GET = 'var app = await cua.getApp("TextEdit");';
const opened = f => f.calls.filter(row => row.method === 'localTool' && row.params.args[1].op === 'open');

async function fixture(t, options = {}) {
  let cdHash = 'a'.repeat(40), identity = {}, appPath = '/System/Applications/TextEdit.app';
  let broken = false, refused = false, stopped = false;
  const f = await parityRuntime(t, {
    ask: () => refused ? 'decline' : 'accept',
    nativeRequest(method, params, window) {
      if (method !== 'resolveApp') return;
      const path = appPath;
      return { app: { id: window.bundleId, name: window.app, path, pid: stopped ? null : window.pid,
        running: !stopped, processStart: stopped ? null : window.processStart,
        ...params.inspectGrant || stopped ? { identity: { bundleId: window.bundleId, path,
          executablePath: path + '/Contents/MacOS/TextEdit', codeIdentifier: window.bundleId,
          signingAuthority: 'apple', teamIdentifier: '', cdHash, ...identity } } : {} }, windows: stopped ? [] : [window] };
    },
    localReply([script, request]) {
      if (script === 'open-file-window.js' && request.op === 'open') {
        if (broken) return { ok: false, error: 'fixture launch failed' };
        stopped = false;
        options.afterOpen?.(f);
      }
      return { ok: true };
    },
    ...options.runtime,
  });
  const path = join(f.directory, options.fileName ?? 'fixture.txt'); writeFileSync(path, 'fixture');
  return Object.assign(f, {
    open: (app = 'TextEdit') => f.call('open_file', { app, path }),
    sign: value => { cdHash = value; }, fail: () => { broken = true; },
    identity: value => { identity = value; }, path: value => { appPath = value; },
    decline: () => { refused = true; }, allow: () => { refused = false; },
    stop: () => { stopped = true; }, start: () => { stopped = false; },
  });
}

for (const when of ['dispatch', 'recheck']) test('opens21 helper lost on open_file ' + when, { skip: replWorkerSkip }, async t => {
  let sent = 0, lost = false;
  const f = await fixture(t, { runtime: { control(request, child) {
    if (request.method === 'localTool' && request.params.args[1].op === 'open') sent++;
    if (!sent || lost || request.method !== (when === 'dispatch' ? 'localTool' : 'resolveApp')) return;
    lost = true;
    queueMicrotask(() => child.emit('close', 1));
    return true;
  } } });
  const { result } = await f.open();
  assert.ok(lost);
  assert.equal(sent, 1);
  assert.equal(result.isError, true);
  assert.match(plain(result), /may be open/);
  assert.doesNotMatch(plain(result), /Window handle|Nothing was sent/);
  assert.deepEqual(f.owner.runtime.safety.acquiredIdentities(), []);
});

test('opens21 selection explains a hidden app only with hidden evidence', { skip: replWorkerSkip }, async t => {
  for (const hidden of [false, true]) {
    const f = await parityRuntime(t, {
      localReply: () => ({ ok: true, target: { app: 'TextEdit', appId: 'com.apple.TextEdit', title: 'Draft' },
        identity: { pid: fixturePid, processStart: '100.25', windowNumber: 101 } }),
      nativeError: method => method === 'verifyWindowIdentity' ? { code: 'IDENTITY_CHANGED',
        message: 'IDENTITY_CHANGED step=window-inventory', next: DRIVER_CODES.IDENTITY_CHANGED.next, unhealthy: false } : undefined,
    });
    f.patch({ hidden, onScreen: false });
    const { result } = await f.call('select_window', { app: 'TextEdit', title: 'Draft' });
    const line = plain(result);
    assert.equal(result.isError, true);
    assert.match(line, /window-inventory/);
    assert.equal(/hidden.*open.*select_window/i.test(line), hidden, line);
    assert.equal(f.calls.filter(row => row.method === 'localTool').length, 1);
  }
});

test('one session card covers open, automatic acquisition and a bundle-id alias through the real client', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  for (const app of ['TextEdit', 'com.apple.TextEdit']) {
    const result = await f.open(app);
    assert.notEqual(result.result.isError, true, plain(result.result));
  }
  assert.equal(f.cards.length, 1);
  assert.equal(opened(f).length, 2);
  assert.ok(f.calls.some(row => row.method === 'getAXState'));
  assert.deepEqual(f.writes, []);
});

test('the app card names the file being opened without its parent path', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  assert.notEqual((await f.open()).result.isError, true);
  assert.equal(f.cards[0][0], 'Allow Computer Use in "TextEdit" to open "fixture.txt"?');
  assert.ok(!f.cards[0][0].includes(f.directory));
});

for (const [name, shown] of [
  ['invoice\u202egnp.txt', 'invoicegnp.txt'],
  ['in\u200bvoice\u2066.txt\u2069', 'invoice.txt'],
  ['invoice\n\t.txt', 'invoice.txt'],
  ...['\u0301', '\ufe0f', '\u00a0', '\u3000', '\u2003', '\u3164', '\u115f', '\u2800', '\u200b']
    .flatMap(character => [[`in${character}voice.txt`, 'invoice.txt'], [character, 'a file']]),
  [('e\u0301').repeat(process.platform === 'linux' ? 85 : 100), 'e'.repeat(30) + '…' + 'e'.repeat(29)],
  ['a'.repeat(180) + '-tail.txt', 'a'.repeat(30) + '…' + 'a'.repeat(20) + '-tail.txt'],
]) test('the real open client keeps the app first and sanitizes the file: ' + JSON.stringify(name), { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { fileName: name });
  assert.notEqual((await f.open()).result.isError, true);
  assert.equal(f.cards.length, 1, 'automatic acquisition reuses the carded open');
  assert.equal(f.cards[0][0], `Allow Computer Use in "TextEdit" to open ${JSON.stringify(shown)}?`);
  assert.equal(opened(f).length, 1);
  assert.ok(f.calls.some(row => row.method === 'getAXState'));
});

test('a long app-card wait renews the relay app lease before opening', { skip: replWorkerSkip }, async t => {
  const start = Date.now(); let now = start, renewed = false, dispatch, waiting = false;
  const directory = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gpr2b-lease-')));
  const lease = new InputLease({ directory, now: () => now });
  const key = leaseKey({ appId: 'com.apple.TextEdit' }, 'app');
  const renew = lease.renew.bind(lease);
  lease.renew = (keys = lease.owned.keys()) => { keys = [...keys]; if (now === start + 29000 && keys.includes(key)) renewed = true; return renew(keys); };
  const f = await fixture(t, { runtime: { lease, ask: () => { if (waiting) now = start + 29000; return 'accept'; } }, afterOpen() {
    dispatch = { renewed, expires: JSON.parse(readFileSync(join(directory, key + '.json'))).expires };
  } });
  assert.equal((await f.call('js', { code: GET })).result.isError, false);
  // A different signer needs a fresh question even after getApp.
  f.sign('b'.repeat(40));
  waiting = true;
  const result = await f.open();
  assert.deepEqual(dispatch, { renewed: true, expires: start + 59000 }, plain(result.result));
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.equal(opened(f).length, 1);
});

test('declining the native open card ends hand protection and hides it', async t => {
  const predicates = []; let hidden = 0;
  const f = await fixture(t, { runtime: { relayOptions: { hand: {
    protect(_target, current) { predicates.push(current); }, hide() { hidden++; },
    result() {}, close() {}, approval() {}, answered() {}, admit() {},
  } } } });
  f.decline();
  const result = await f.open();
  assert.equal(result.result.isError, true, plain(result.result));
  assert.ok(predicates.length >= 2);
  assert.ok(predicates.every(current => current() === false), 'decline must end every protection callback');
  assert.ok(hidden > 0, 'decline must hide the protected hand');
  assert.equal(opened(f).length, 0);
});

for (const failed of [false, true]) test(`an unsigned ${failed ? 'failed' : 'successful'} open ${failed ? 'revokes' : 'keeps'} existing handles`, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t); f.identity({ signingAuthority: 'unsigned', teamIdentifier: '', cdHash: '' });
  assert.equal((await f.call('js', { code: GET })).result.isError, false);
  const revocations = [], revoke = f.owner.runtime.safety.revoke;
  f.owner.runtime.safety.revoke = function (...args) { revocations.push(args); return revoke.apply(this, args); };
  if (failed) f.fail();
  const result = await f.open();
  assert.equal(result.result.isError === true, failed, plain(result.result));
  assert.equal(revocations.length, failed ? 1 : 0);
  const read = await f.call('js', { code: 'await app.getAXState();' });
  assert.equal(read.result.isError === true, failed, plain(read.result));
  assert.deepEqual(f.writes, []);
});

test('an unverified open cannot borrow even a high saved app grant', async t => {
  const f = await fixture(t, { runtime: { preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'high', launchTeam: 'apple' }] } });
  f.identity({ signingAuthority: 'unsigned', teamIdentifier: '', cdHash: '' }); f.decline();
  const result = await f.open('com.apple.TextEdit');
  assert.equal(opened(f).length, 0, plain(result.result));
  assert.equal(result.result.isError, true); assert.equal(f.cards.length, 1); assert.deepEqual(f.writes, []);
});

test('each unverified open asks again without borrowing a local-tool session decision', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t); f.identity({ signingAuthority: 'unsigned', teamIdentifier: '', cdHash: '' });
  assert.notEqual((await f.open()).result.isError, true);
  assert.equal(f.cards.length, 2, 'fallback open and acquisition have separate unsigned decisions');
  assert.notEqual((await f.open()).result.isError, true);
  assert.equal(f.cards.length, 3, 'the next unsigned open asks once more');
});

test('a stopped-app open refused by the process guard enrolls no session grant', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t); f.stop();
  const result = await f.open();
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 1); assert.equal(opened(f).length, 0);
  f.start();
  assert.equal((await f.call('js', { code: GET })).result.isError, false);
  assert.equal(f.cards.length, 2);
  assert.deepEqual(f.writes, []);
});

for (const [name, change] of [
  ['another app', f => f.patch({ bundleId: 'org.fixture.Other', app: 'Other' })],
  ['a replacement signature', f => f.sign('b'.repeat(40))],
  ['another bundle path', f => f.path('/System/Applications/Other.app')],
  ['another executable path', f => f.identity({ executablePath: '/System/Applications/TextEdit.app/Contents/MacOS/Other' })],
  ['another signed identifier', f => f.identity({ codeIdentifier: 'org.fixture.Other' })],
  ['another signing team', f => f.identity({ teamIdentifier: 'ABCDEFGHIJ' })],
  ['another signing authority', f => f.identity({ signingAuthority: 'developer-id', teamIdentifier: 'ABCDEFGHIJ' })],
  ['another filesystem identity', f => f.identity({ bundleDevice: '1', bundleInode: '2', executableDevice: '1', executableInode: '3' })],
  ['another pid', f => f.patch({ pid: 121 })],
  ['a reused pid', f => f.patch({ processStart: '200.50' })],
]) test('the open decision never grants ' + name, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t); await f.open(); assert.equal(f.cards.length, 1);
  change(f); f.decline();
  const before = f.calls.filter(row => row.method === 'getAXState').length;
  const result = await f.call('js', { code: GET });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 2, 'a new identity needs a new decision');
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, before, 'declined identity has no content read');
  assert.deepEqual(f.writes, []);
});

test('Decline opens nothing and never becomes an automatic acquisition grant', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t); f.decline();
  const result = await f.open();
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(opened(f).length, 0);
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
  assert.equal(f.cards.length, 1);
  f.allow();
  assert.equal((await f.call('js', { code: GET })).result.isError, true);
  assert.equal((await f.open()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.deepEqual(f.writes, []);
  assert.equal(opened(f).length, 0);
});

test('a failed open keeps consent for the same process but revokes acquired handles', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t); await f.open(); assert.equal(f.cards.length, 1);
  assert.equal((await f.call('js', { code: GET })).result.isError, false);
  f.fail(); const result = await f.open();
  assert.equal(result.result.isError, true, plain(result.result));
  const stale = await f.call('js', { code: 'await app.pressKey("a");' });
  assert.equal(stale.result.isError, true, plain(stale.result));
  assert.equal(f.calls.filter(row => row.method === 'pressKey').length, 0, 'the old handle cannot send input');
  f.decline();
  const acquired = await f.call('js', { code: GET });
  assert.equal(acquired.result.isError, false, plain(acquired.result));
  assert.equal(f.cards.length, 1, 'the same verified process keeps consent');
  assert.deepEqual(f.writes, []);
});

test('a failed first open keeps only the approved process and signer', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  f.fail();
  assert.equal((await f.open()).result.isError, true);
  f.decline();
  assert.equal((await f.call('js', { code: GET })).result.isError, false);
  assert.equal(f.cards.length, 1);
  f.patch({ processStart: '101.25' });
  assert.equal((await f.call('js', { code: GET })).result.isError, true);
  assert.equal(f.cards.length, 2);
});

test('an identity change during open cannot enroll the replacement', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { afterOpen: f => f.sign('b'.repeat(40)) });
  f.allow(); await f.open();
  assert.equal(f.cards.length, 2, 'automatic acquisition must ask about the replacement');
  assert.deepEqual(f.writes, []);
});

test('an unavailable signing check drops reuse and still offers a session card', { skip: replWorkerSkip }, async t => {
  let unavailable = false;
  const f = await fixture(t, { runtime: { nativeError(method, params) {
    if (unavailable && method === 'resolveApp' && params.inspectGrant) return { code: 'IDENTITY_UNVERIFIED', unhealthy: false };
  } } });
  await f.open(); unavailable = true; f.decline();
  const result = await f.call('js', { code: GET });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 2); assert.deepEqual(f.writes, []);
});

for (const removal of [true, false]) test(`an open of an app that macOS can't inspect ${removal ? 'stops when that app is removed while the card is open' : 'goes on otherwise'}`, { skip: !removal && replWorkerSkip }, async t => {
  let asked = 0;
  const f = await fixture(t, { runtime: { async ask() {
    asked++; if (removal) await f.owner.runtime.safety.revoke(['com.apple.TextEdit']);
    return 'accept';
  }, nativeError(method, params) {
    if (method === 'resolveApp' && params.inspectGrant) return { code: 'IDENTITY_UNVERIFIED', message: 'IDENTITY_UNVERIFIED', next: DRIVER_CODES.IDENTITY_UNVERIFIED.next, unhealthy: false, delivery: 'not-sent', retry: 'safe' };
  } } });
  const { result } = await f.open(); assert.equal(asked, removal ? 1 : 2, 'the open asks, then its window: ' + plain(result));
  assert.equal(opened(f).length, removal ? 0 : 1, plain(result)); assert.equal(result.isError === true, removal);
});
for (const answer of ['decline', 'cancel']) test(`${answer === 'decline' ? "a Don't allow" : 'a closed card'} on the one-time question of an open ${answer === 'decline' ? 'is a no to the app' : 'is none'}`, { skip: replWorkerSkip }, async t => {
  let say = 'accept'; const f = await fixture(t, { runtime: { ask: () => say } });
  f.identity({ signingAuthority: 'unsigned', teamIdentifier: '', cdHash: '' });
  assert.notEqual((await f.call('js', { code: GET })).result.isError, true); const before = f.cards.length;
  say = answer; assert.equal((await f.open()).result.isError, true); assert.equal(opened(f).length, 0); assert.equal(f.cards.length, before + 1);
  const { result } = await f.call('js', { code: GET });
  assert.equal(result.isError, true, plain(result)); assert.equal(f.cards.length, before + (answer === 'decline' ? 1 : 2), 'after a no nobody is asked again');
});

for (const [how, scope] of [['with one yes per question', 'once'], ["in an app that macOS can't inspect", undefined]]) test(`the same open isn't asked again after a Don't allow, ${how}`, async t => {
  const previous = process.env.SLEIGHT_APPROVAL_SCOPE; if (scope) process.env.SLEIGHT_APPROVAL_SCOPE = scope;
  t.after(() => { if (previous === undefined) delete process.env.SLEIGHT_APPROVAL_SCOPE; else process.env.SLEIGHT_APPROVAL_SCOPE = previous; });
  let asked = 0; const f = await fixture(t, { runtime: { ask: () => { asked++; return 'decline'; }, nativeError(method, params) {
    if (!scope && method === 'resolveApp' && params.inspectGrant) return { code: 'IDENTITY_UNVERIFIED', message: 'IDENTITY_UNVERIFIED', next: DRIVER_CODES.IDENTITY_UNVERIFIED.next, unhealthy: false, delivery: 'not-sent', retry: 'safe' };
  } } });
  if (scope) f.identity({ signingAuthority: 'unsigned', teamIdentifier: '', cdHash: '' });
  for (let n = 0; n < 2; n++) { const { result } = await f.open(); assert.equal(result.isError, true, plain(result)); assert.equal(asked, 1); }
  assert.equal(opened(f).length, 0);
});

test('revoking by bundle id clears the shared open decision', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t); await f.open();
  await f.owner.runtime.safety.revoke(['com.apple.TextEdit']); f.decline();
  const result = await f.call('js', { code: GET });
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 2); assert.deepEqual(f.writes, []);
});

test('once scope asks again on automatic acquisition', { skip: replWorkerSkip }, async t => {
  const previous = process.env.SLEIGHT_APPROVAL_SCOPE; process.env.SLEIGHT_APPROVAL_SCOPE = 'once';
  t.after(() => { if (previous === undefined) delete process.env.SLEIGHT_APPROVAL_SCOPE; else process.env.SLEIGHT_APPROVAL_SCOPE = previous; });
  const f = await fixture(t); const result = await f.open();
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 2); assert.deepEqual(f.writes, []);
});

test('the client-card route also asks one session card without a persistent grant', { skip: replWorkerSkip }, async t => {
  const previous = process.env.SLEIGHT_APPROVAL_PROMPT; process.env.SLEIGHT_APPROVAL_PROMPT = 'client';
  t.after(() => { if (previous === undefined) delete process.env.SLEIGHT_APPROVAL_PROMPT; else process.env.SLEIGHT_APPROVAL_PROMPT = previous; });
  const f = await fixture(t, { runtime: { capabilities: { elicitation: { form: {} } }, elicit: () => ({ action: 'accept', content: {} }) } });
  const result = await f.open();
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 0);
  assert.equal(f.notices.filter(row => row.method === 'elicitation/create').length, 1);
  assert.deepEqual(f.writes, []);
});

test('only the native card Always answer persists its verified app binding', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { runtime: { ask: () => 'always' } });
  const result = await f.open();
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 1);
  assert.equal(f.cards[0][2].always, true);
  assert.deepEqual(f.writes, [['com.apple.TextEdit', 'high', { launchTeam: 'apple' }]]);
});

for (const riskLevel of ['low', 'medium', 'high']) test(`a saved signed ${riskLevel} app grant covers open and automatic acquisition without a new card`, { skip: replWorkerSkip }, async t => {
  const audits = [];
  const f = await fixture(t, { runtime: { preapproved: [{ app: 'com.apple.TextEdit', riskLevel, launchTeam: 'apple' }],
    grantAudit: record => audits.push(record) } });
  const result = await f.open();
  assert.notEqual(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 0); assert.deepEqual(f.writes, []);
  assert.equal(opened(f).length, 1);
  assert.ok(f.calls.some(row => row.method === 'getAXState'));
  assert.ok(audits.length > 0);
  assert.ok(audits.every(record => record.app === 'com.apple.TextEdit'));
});

for (const riskLevel of ['low', 'medium']) {
  test(`a saved ${riskLevel} grant answers the open without reaching a declined card`, { skip: replWorkerSkip }, async t => {
    const audits = [];
    const f = await fixture(t, { runtime: { preapproved: [{ app: 'com.apple.TextEdit', riskLevel, launchTeam: 'apple' }],
      grantAudit: record => audits.push(record) } });
    f.decline();
    assert.notEqual((await f.open()).result.isError, true);
    assert.equal(f.cards.length, 0); assert.equal(opened(f).length, 1); assert.deepEqual(f.writes, []);
    assert.ok(audits.length > 0);
    assert.ok(audits.every(record => record.app === 'com.apple.TextEdit'));
  });
  test(`a saved ${riskLevel} grant still covers ordinary app acquisition`, { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { runtime: { preapproved: [{ app: 'com.apple.TextEdit', riskLevel, launchTeam: 'apple' }] } });
    f.decline();
    const result = await f.call('js', { code: GET });
    assert.notEqual(result.result.isError, true, plain(result.result));
    assert.equal(f.cards.length, 0);
  });
}

for (const grant of [
  { app: 'org.fixture.Other', riskLevel: 'low', launchTeam: 'apple' },
  { app: 'com.apple.TextEdit', riskLevel: 'low', launchTeam: 'OTHERTEAM1' },
  { app: 'com.apple.TextEdit', riskLevel: 'low' },
]) test('an open never borrows a different or unbound saved app grant: ' + JSON.stringify(grant), async t => {
  const f = await fixture(t, { runtime: { preapproved: [grant] } }); f.decline();
  assert.equal((await f.open()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(opened(f).length, 0); assert.deepEqual(f.writes, []);
});

test('a failed saved-grant audit asks before opening', async t => {
  const f = await fixture(t, { runtime: { preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'low', launchTeam: 'apple' }],
    grantAudit() { throw Error('fixture audit unavailable'); } } }); f.decline();
  assert.equal((await f.open()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(opened(f).length, 0);
});

for (const replaced of [false, true]) test(`a typed app grant ${replaced ? 'refuses a replacement signer' : 'covers only its verified app'} on open`, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { runtime: { relayOptions: { remoteApprovals: {
    presence: async () => ({ locked: true, idleSeconds: 600 }),
    catalog: async () => ({ apps: [{ id: 'com.apple.TextEdit', name: 'TextEdit' }], defaults: {} }),
  } } } });
  const boot = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  await f.call('turn_ended', { sleight_turbo: { ...JSON.parse(plain(boot.result)).sleightTurbo,
    event: 'begin', turn: 'gpr2b-typed', text: 'allow TextEdit', origin: 'bridge', turbo: false } }, MOD_META);
  // Finish the queued metadata work before replacing the fixture signer.
  const captured = await f.owner.runtime.inspectLaunchGrant('com.apple.TextEdit');
  assert.equal(captured.app.identity.signingAuthority, 'apple');
  if (replaced) f.identity({ signingAuthority: 'developer-id', teamIdentifier: 'OTHERTEAM1' });
  f.decline();
  const result = await f.open();
  assert.equal(result.result.isError === true, replaced, plain(result.result));
  assert.equal(opened(f).length, replaced ? 0 : 1);
  assert.equal(f.cards.length, replaced ? 1 : 0); assert.deepEqual(f.writes, []);
});
