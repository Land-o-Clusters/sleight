import test from 'node:test';
import assert from 'node:assert/strict';
import { userInfo } from 'node:os';
import { registerHooks } from 'node:module';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const variants = {
  running: ['runtime-select.mjs', 'if (!card.identity) {', "if (card.runningApp && preapproved.allows(card.app, 'low')) return true;\n      if (!card.identity) {"],
  team: ['runtime-select.mjs', 'team: launchTeam(card) ?? null, rows: [card.app]', 'rows: [card.app]'],
  signer: ['mac-driver/launch-approval.mjs', "if (!['apple', 'app-store', 'developer-id'].includes(identity.signingAuthority)) return undefined;", ''],
  once: ['relay.mjs', 'signer: signer ?? measured', 'signer: onTypedAppApproval(app, true)'],
  process: ['mac-safety.mjs', 'JSON.stringify(runningApproval(app));', "'bundle-only';"],
};
if (process.env.GPMI2C_MUTANT) registerHooks({ load(url, context, next) {
  const loaded = next(url, context), pair = variants[process.env.GPMI2C_MUTANT];
  assert.ok(pair, 'known mutation');
  if (!url.endsWith('/' + pair[0])) return loaded;
  assert.ok(String(loaded.source).includes(pair[1]), 'mutation anchor');
  return { ...loaded, source: String(loaded.source).replace(pair[1], pair[2]) };
} });
const { parityRuntime, plain, settle } = await import('./fixtures/gpm7-runtime.mjs');
const { MOD_META } = await import('./fixtures/mod-attribution.mjs');
const app = 'com.apple.TextEdit', team = 'FIXTURE123';
const path = userInfo().homedir + '/Applications/ClaimedTextEdit.app';
const identity = { bundleId: app, path, executablePath: path + '/Contents/MacOS/Editor',
  codeIdentifier: app, teamIdentifier: team, signingAuthority: 'developer-id', cdHash: 'a'.repeat(40) };
async function fixture(t, options = {}) {
  let current = { ...identity, ...options.identity }, inspections = 0;
  let inspected;
  const firstInspection = new Promise(resolve => { inspected = resolve; });
  const f = await parityRuntime(t, { answer: 'decline', ...options,
    preapproved: options.preapproved ?? [{ app, riskLevel: 'high', launchTeam: team }],
    nativeRequest(method, params, window) {
      if (method !== 'resolveApp') return;
      const result = { app: { id: app, name: 'TextEdit', path, pid: window.pid,
        processStart: window.processStart, running: true }, windows: [window] };
      if (params.inspectGrant) {
        inspections++; inspected();
        if (!options.missing) result.app.identity = structuredClone(current);
        if (options.changedProcess) result.app.processStart = 'replaced';
      }
      return result;
    } });
  return { ...f, acquire: () => f.call('js', { code: 'var app=await cua.getApp("TextEdit");' }),
    replace: value => { current = { ...current, ...value }; }, inspections: () => inspections, firstInspection };
}
for (const [name, options] of [
  ['ad hoc bundle with a claimed saved id', { identity: { signingAuthority: 'ad-hoc' } }],
  ['unsigned bundle', { identity: { signingAuthority: 'unsigned', teamIdentifier: '' } }],
  ['untrusted signer', { identity: { signingAuthority: 'untrusted' } }],
  ['different team', { identity: { teamIdentifier: 'OTHERTEAM1' } }],
  ['missing signature', { missing: true }],
  ['process changed during inspection', { changedProcess: true }],
  ['legacy unbound grant without an enrolling storage', { preapproved: [{ app, riskLevel: 'high' }] }],
]) test('running ' + name + ' gets a card before any read', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, options), result = await f.acquire();
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 1); assert.deepEqual(f.writes, []);
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, 0);
  assert.equal(f.calls.filter(row => row.params.launch).length, 0);
});
test('running app with the recorded verified team reuses Always through the real client', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t), result = await f.acquire();
  assert.equal(result.result.isError, false, plain(result.result)); assert.equal(f.cards.length, 0);
  assert.equal(f.inspections(), 1);
});
// GT1: the legacy entry records the verified team on first use, with zero cards and one enrollment.
test('running legacy grant records the verified team on first use without a card', { skip: replWorkerSkip }, async t => {
  // An id in Apple's namespace enrolls only Apple's platform signer.
  const f = await fixture(t, { preapproved: [{ app, riskLevel: 'high' }], answer: 'always', enroll: true,
    identity: { teamIdentifier: '', signingAuthority: 'apple' } });
  assert.equal((await f.acquire()).result.isError, false);
  assert.equal((await f.acquire()).result.isError, false);
  assert.equal(f.cards.length, 0); assert.deepEqual(f.enrolls, [[app, 'apple']]); assert.deepEqual(f.writes, []);
});
test('a new process claiming the same id cannot reuse a session decision', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  assert.equal((await f.acquire()).result.isError, false);
  assert.equal(f.inspections(), 1);
  const reads = f.calls.filter(row => row.method === 'getAXState').length;
  f.replace({ signingAuthority: 'ad-hoc' }); f.patch({ pid: 121, processStart: '200.5' });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(f.inspections(), 2);
  assert.equal(f.calls.filter(row => row.method === 'getAXState').length, reads);
  assert.deepEqual(f.writes, []);
});
test('the same process revalidates its signed decision before reuse', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t);
  assert.equal((await f.acquire()).result.isError, false);
  assert.equal((await f.acquire()).result.isError, false);
  assert.equal(f.inspections(), 2);
  assert.equal(f.cards.length, 0);
  f.replace({ signingAuthority: 'ad-hoc' });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1);
});
test('repeated applyTyped cannot overwrite the team captured at the typed grant', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { preapproved: [], relayOptions: { remoteApprovals: {
    presence: async () => ({ locked: true, idleSeconds: 600 }),
    catalog: async () => ({ apps: [{ id: app, name: 'TextEdit' }], defaults: {} }),
  } } });
  let callbacks = 0;
  const { access } = f.owner.relay, yes = access.yes;
  access.yes = (...args) => { callbacks++; return yes(...args); };
  const boot = await f.call('turn_ended', { sleight_turbo: { event: 'bootstrap' } }, MOD_META);
  const envelope = JSON.parse(plain(boot.result)).sleightTurbo;
  await f.call('turn_ended', { sleight_turbo: { ...envelope,
    event: 'begin', turn: 'gpmi2c-capture', text: 'allow TextEdit', origin: 'bridge', turbo: false } }, MOD_META);
  await f.firstInspection; await settle();
  f.replace({ teamIdentifier: 'OTHERTEAM1' });
  const repeated = await f.call('turn_ended', { sleight_turbo: { ...envelope,
    event: 'begin', turn: 'gpmi2c-repeat', text: 'allow TextEdit', origin: 'bridge', turbo: false } }, MOD_META);
  assert.equal(repeated.result.isError, false, plain(repeated.result));
  assert.equal(callbacks, 2, 'both authenticated frames reach the owner of the app\'s yes');
  const result = await f.acquire();
  assert.equal(result.result.isError, true, plain(result.result)); assert.equal(f.cards.length, 1);
  assert.equal(f.inspections(), 2, 'one grant capture and one running approval snapshot; repeated applyTyped does not capture again');
});
