import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { userInfo } from 'node:os';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const variants = {
  signer: ['launch-approval.mjs', "if (!['apple', 'app-store', 'developer-id'].includes(identity.signingAuthority)) return undefined;", ''],
  team: ['runtime-select.mjs', 'team: launchTeam(card) ?? null, rows: [card.app]', 'rows: [card.app]'],
  typed: ['relay.mjs', '!!team && await signer === team && ', ''],
  always: ['runtime-select.mjs', 'const signed = savedLaunchAllowed(card) && ', 'const signed = !!card.identity && '],
  'running-team': ['runtime-select.mjs', 'const team = always ? launchTeam(card) : undefined;',
    'const team = undefined;'],
};
if (process.env.GPMI2B_MUTANT) registerHooks({ load(url, context, next) {
  const result = next(url, context), [file, from, to] = variants[process.env.GPMI2B_MUTANT] ?? [];
  assert.ok(file, 'known mutation');
  if (!url.endsWith('/' + file)) return result;
  assert.ok(String(result.source).includes(from), 'mutation anchor');
  return { ...result, source: String(result.source).replace(from, to) };
} });
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const { MOD_META } = await import('./fixtures/mod-attribution.mjs');
const bundle = 'com.apple.TextEdit', team = 'FIXTURE123';
const allowed = userInfo().homedir + '/Applications/ClaimedTextEdit.app';
async function fixture(t, options = {}) {
  let launched = false;
  const path = options.path ?? allowed;
  const identity = { bundleId: bundle, path, executablePath: path + '/Contents/MacOS/Editor',
    codeIdentifier: bundle, teamIdentifier: team, signingAuthority: 'developer-id', cdHash: 'a'.repeat(40), ...options.identity };
  const f = await parityRuntime(t, { answer: 'decline', ...options,
    preapproved: options.preapproved ?? [{ app: bundle, riskLevel: 'high', launchTeam: team }],
    nativeRequest(method, params, window) {
      if (method === 'resolveApp') {
        if (params.launch) launched = true;
        return { app: { id: bundle, name: 'TextEdit', path, running: launched,
          pid: launched ? window.pid : null, processStart: launched ? window.processStart : null, identity }, windows: launched ? [window] : [] };
      }
    } });
  return { ...f, identity, launched: () => launched, acquire: () => f.call('js', { code: 'var app=await cua.getApp(' + JSON.stringify(path) + ');' }) };
}
for (const [name, options] of [
  ['ad hoc claimed id in Applications', { identity: { signingAuthority: 'ad-hoc', teamIdentifier: '' } }],
  ['forged team on ad hoc bundle', { identity: { signingAuthority: 'ad-hoc' } }],
  ['unsigned bundle', { identity: { signingAuthority: 'unsigned', teamIdentifier: '' } }],
  ['untrusted signing certificate', { identity: { signingAuthority: 'untrusted' } }],
  ['replaced signing team', { identity: { teamIdentifier: 'OTHERTEAM1' } }],
  ['old grant without signing team', { preapproved: [{ app: bundle, riskLevel: 'high' }] }],
]) test(name + ' asks once and decline sends no launch', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, options), result = await f.acquire();
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 1); assert.equal(f.launched(), false); assert.deepEqual(f.writes, []);
});
test('a matching verified team retains the saved launch shortcut', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t), result = await f.acquire();
  assert.equal(result.result.isError, false, plain(result.result)); assert.equal(f.cards.length, 0); assert.equal(f.launched(), true);
});
test('a person upgrades a legacy grant with its signing team on Always', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { preapproved: [{ app: bundle, riskLevel: 'high' }], answer: 'always' });
  assert.equal((await f.acquire()).result.isError, false);
  assert.equal(f.cards.length, 1); assert.equal(f.cards[0][2].always, true);
  assert.deepEqual(f.writes, [[bundle, 'high', { launchTeam: team }]]);
});
test('a new running-app Always grant records its measured launch team', { skip: replWorkerSkip }, async t => {
  const identity = { bundleId: bundle, path: allowed, executablePath: allowed + '/Contents/MacOS/Editor',
    codeIdentifier: bundle, teamIdentifier: team, signingAuthority: 'developer-id', cdHash: 'a'.repeat(40) };
  const f = await parityRuntime(t, { ask() { identity.teamIdentifier = 'OTHERTEAM1'; return 'always'; }, nativeRequest(method, params, window) {
    if (method === 'resolveApp') return {
      app: { id: bundle, name: 'TextEdit', path: allowed, running: true, pid: window.pid,
        processStart: window.processStart, identity }, windows: [window] };
  } });
  const result = await f.call('js', { code: 'var app=await cua.getApp("TextEdit");' });
  assert.equal(result.result.isError, false, plain(result.result));
  assert.deepEqual(f.writes, [[bundle, 'high', { launchTeam: team }]]);
  assert.equal(identity.teamIdentifier, 'OTHERTEAM1', 'replacement while the card waits cannot change its captured grant team');
});
for (const answer of ['accept', 'always']) test('outside-folder card is session-only: ' + answer, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { path: '/fixture/Downloads/Editor.app', answer });
  const result = await f.acquire();
  assert.equal(f.cards[0][2].always, false); assert.deepEqual(f.writes, []);
  assert.equal(f.launched(), answer === 'accept'); assert.equal(result.result.isError, answer !== 'accept');
});
for (const authority of ['developer-id', 'ad-hoc']) test('typed launch grant checks the recorded signer: ' + authority, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { preapproved: [], identity: { signingAuthority: authority }, relayOptions: {
    remoteApprovals: { presence: async () => ({ locked: true, idleSeconds: 600 }),
      catalog: async () => ({ apps: [{ id: bundle, name: 'TextEdit' }], defaults: {} }) } } });
  const boot = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  const envelope = JSON.parse(plain(boot.result)).sleightTurbo;
  await f.call('turn_ended', { sleight_turbo: { ...envelope, event: 'begin', turn: 'gpmi2b',
    text: 'allow TextEdit', origin: 'bridge', turbo: false } }, MOD_META);
  const result = await f.acquire();
  assert.equal(result.result.isError, authority !== 'developer-id', plain(result.result));
  assert.equal(f.cards.length, authority === 'developer-id' ? 0 : 1);
});
test('replacing a bundle after the typed grant cannot enroll a new signer', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { preapproved: [], relayOptions: {
    remoteApprovals: { presence: async () => ({ locked: true, idleSeconds: 600 }),
      catalog: async () => ({ apps: [{ id: bundle, name: 'TextEdit' }], defaults: {} }) } } });
  const boot = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  await f.call('turn_ended', { sleight_turbo: { ...JSON.parse(plain(boot.result)).sleightTurbo,
    event: 'begin', turn: 'gpmi2b-replace', text: 'allow TextEdit', origin: 'bridge', turbo: false } }, MOD_META);
  // Finish the grant's metadata inspection before replacing the fixture bundle.
  for (let i = 0; i < 20 && !f.calls.some(row => row.method === 'resolveApp'); i++) await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 20));
  f.identity.teamIdentifier = 'OTHERTEAM1';
  const result = await f.acquire();
  assert.equal(result.result.isError, true, plain(result.result)); assert.equal(f.cards.length, 1); assert.equal(f.launched(), false);
});
