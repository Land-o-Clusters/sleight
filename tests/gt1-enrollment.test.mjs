// GT1: a teamless Always entry records the measured signer on its first verified use (Fable 5.2, GT1 E1 to E9).
// File cases run on temp homes; runtime cases drive the real runtime over the in-memory native wire (gpm7 fixture).
// Nothing here opens an app, a card or the owner's own preapproved.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// Each broken variant must fail at least one test below (GT1 section 2).
const variants = {
  'launch-retry': ['mac-safety.mjs', '// GT1: a failed launch cannot retain a session decision.\n          access().drop(app?.id ?? approvedIdentity.bundleId);', '// broken: keep the decision'],
  'missing-pending': ['runtime-select.mjs', 'if (!pending) return !silentStopped.has(target.app);', 'if (!pending) return true;'],
  'read-gap': ['preapproved.mjs', 'if (readStat) compareStat(io.fstatSync(fd, { bigint: true }), readStat);', '// broken: no read comparison'],
  'audit-early': ['preapproved.mjs', "audit('enrolling');", "audit('enrolled');"],
  'notice-id': ['preapproved.mjs', "if (!validEnrollApp(app)) throw error('invalid enrollment bundle id');", '// broken: free text notice'],
  'post-warning': ['runtime-select.mjs', 'if (target.warning || !signerFields.every', 'if (!signerFields.every'],
  'runtime-enforce': ['runtime-select.mjs', "typeof storage.enroll === 'function' && !SETTINGS_BUILD_POLICY.enforce", "typeof storage.enroll === 'function'"],

  memory: ['preapproved.mjs', 'const apps = raw.apps;', 'const apps = cleanPreapproved(raw).apps;'],
  overwrite: ['preapproved.mjs', "if (Object.hasOwn(entry, 'launchTeam')) {", "if (Object.hasOwn(entry, 'launchTeam') && entry.launchTeam === team) {"],
  create: ['preapproved.mjs', 'if (same.length !== 1 || same[0].app !== app || !seen.stat) throw',
    "if (!same.length) { apps.push({ app, riskLevel: 'low' }); same.push(apps.at(-1)); }\n    if (same.length !== 1 || same[0].app !== app || !seen.stat) throw"],
  card: ['runtime-select.mjs', 'inspected.pid !== target.pid || inspected.processStart !== target.processStart || ', ''],
  roots: ['runtime-select.mjs', 'identity.path !== inspected.path || !savedLaunchAllowed(measured)) return false;', 'identity.path !== inspected.path) return false;'],
  refused: ['runtime-select.mjs', '    } catch { return false; }\n  }', '    } catch { return true; }\n  }'],
  retry: ['runtime-select.mjs', ' && !enrollAttempts.has(card.app)) {', ') {'],
  stat: ['preapproved.mjs', '    if (expected) unchangedSince(io, file, expected);\n', ''],
  enforce: ['preapproved.mjs', 'if (SETTINGS_BUILD_POLICY.enforce || enforce === true) return Promise.reject', 'if (false) return Promise.reject'],
  namespace: ['mac-driver/launch-approval.mjs', "return !app.toLowerCase().startsWith('com.apple.') || team === 'apple';", 'return true;'],
  // gfix43: E9's post-launch snapshot back on the scheduled driver, from either side of the callback.
  'launch-request-select': ['runtime-select.mjs', 'runtime.inspectLaunchGrant(target.app, request)', 'runtime.inspectLaunchGrant(target.app)'],
  'launch-request-safety': ['mac-safety.mjs', "}, { request }) !== true) fail('IDENTITY_UNVERIFIED');", "}) !== true) fail('IDENTITY_UNVERIFIED');"],
  place: ['mac-driver/launch-approval.mjs', "['/Applications', '/System/Applications', home + '/Applications'].some(",
    "['/Applications', '/System/Applications', '/System/Library/CoreServices', home + '/Applications'].some("],
};
function replaceOnce(loaded, anchor, replacement) {
  const source = String(loaded.source);
  assert.equal(source.split(anchor).length, 2, 'unique test injection anchor: ' + anchor);
  return { ...loaded, source: source.replace(anchor, replacement) };
}
if (process.env.GT1_MUTANT) registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  const pair = variants[process.env.GT1_MUTANT];
  assert.ok(pair, 'known mutation');
  if (!new URL(url).pathname.endsWith('/lib/' + pair[0])) return loaded;
  return replaceOnce(loaded, pair[1], pair[2]);
} });
// Separate module URLs keep each injected condition local to its test, without changing the shared runtime.
async function runtimeCondition(t, condition) {
  const suffix = '?gt1=' + condition;
  const hook = registerHooks({ load(url, context, next) {
    const loaded = next(url, context);
    if (url.endsWith('/tests/fixtures/gpm7-runtime.mjs' + suffix))
      return replaceOnce(loaded, "'../../plugins/sleight/lib/runtime-select.mjs'",
        "'../../plugins/sleight/lib/runtime-select.mjs" + suffix + "'");
    if (!url.endsWith('/lib/runtime-select.mjs' + suffix)) return loaded;
    if (condition === 'enforce')
      return replaceOnce(loaded, "const { appendSettingsSealNotes, SETTINGS_BUILD_POLICY } = await import('./sealed-settings.mjs');",
        "const { appendSettingsSealNotes } = await import('./sealed-settings.mjs'); const SETTINGS_BUILD_POLICY = { enforce: true };");
    assert.equal(condition, 'drop-pending');
    return replaceOnce(loaded, 'const pending = pendingLaunches.get(target.app);',
      'pendingLaunches.clear(); const pending = pendingLaunches.get(target.app);');
  } });
  t.after(() => hook.deregister());
  return (await import('./fixtures/gpm7-runtime.mjs' + suffix)).parityRuntime;
}
const { fixturePid, parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const { PreapprovedApps, livePreapproved, enrollPreapprovedTeamAsync, preapprovedFile, preapprovedEnrollNotice, listPreapproved } =
  await import('../plugins/sleight/lib/preapproved.mjs');
const { allowCommand } = await import('../plugins/sleight/lib/launch.mjs');
const { threadApprovals } = await import('../plugins/sleight/lib/thread-approvals.mjs');
const { runOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { DRIVER_CODES } = await import('../plugins/sleight/lib/mac-driver/protocol.mjs');
// A helper refusal in the exact envelope the driver client accepts.
const fault = (code, message = code) => ({ code, message, unhealthy: DRIVER_CODES[code].unhealthy, next: DRIVER_CODES[code].next });

const app = 'com.example.Editor', team = 'FIXTURE123';
const path = userInfo().homedir + '/Applications/ClaimedTextEdit.app';
const identity = { bundleId: app, path, executablePath: path + '/Contents/MacOS/Editor',
  codeIdentifier: app, teamIdentifier: team, signingAuthority: 'developer-id', cdHash: 'a'.repeat(40) };
const notice = preapprovedEnrollNotice(app, team);

function home(t, apps, { raw } = {}) {
  const root = registerTemp(t, fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'sleight-gt1-'))));
  fs.mkdirSync(join(root, 'Library/Application Support/sleight'), { recursive: true, mode: 0o700 });
  const file = preapprovedFile(root);
  if (apps) fs.writeFileSync(file, raw ?? JSON.stringify({ version: 1, apps }, null, 2) + '\n', { mode: 0o600 });
  return { root, file, bytes: () => fs.readFileSync(file, 'utf8'), json: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    stat: () => fs.statSync(file, { bigint: true }), folder: () => fs.readdirSync(join(root, 'Library/Application Support/sleight')) };
}
const same = (a, b) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => a[key] === b[key]);
const refuses = async (h, run) => {
  const before = h.bytes(), stat = h.stat();
  await assert.rejects(run(), /Preapproved apps:/);
  assert.equal(h.bytes(), before); assert.ok(same(stat, h.stat()), 'inode, size and times unchanged');
};

// The real list functions over a temp home, seen through the real live reload.
function storage(h, { enroll } = {}) {
  const load = () => new PreapprovedApps(JSON.parse(fs.readFileSync(h.file, 'utf8')));
  return { load, live: initial => livePreapproved(initial, { file: h.file, load }),
    add: () => { throw Error('GT1 tests never click Always'); },
    enroll: (bundle, signer, options) => (enroll ?? enrollPreapprovedTeamAsync)(bundle, signer, { ...options, home: h.root }) };
}
async function runtime(t, h, options = {}, runRuntime = parityRuntime) {
  const bundle = options.bundle ?? app;
  let current = { ...identity, bundleId: bundle, codeIdentifier: bundle, ...options.identity }, inspections = 0;
  const appPath = options.path ?? current.path;
  const f = await runRuntime(t, { answer: 'decline', ...options, approvalStorage: options.approvalStorage ?? storage(h, options),
    nativeError: options.nativeError,
    nativeRequest(method, params, window) {
      if (method !== 'resolveApp') return;
      const result = { app: { id: bundle, name: options.name ?? 'TextEdit', path: appPath, pid: window.pid,
        processStart: window.processStart, running: true }, windows: [window] };
      if (params.inspectGrant) {
        inspections++;
        result.app.identity = structuredClone({ ...current, path: appPath, executablePath: appPath + '/Contents/MacOS/Editor' });
        if (options.changedProcess) result.app.processStart = 'replaced';
      }
      return result;
    } });
  f.patch({ bundleId: bundle });
  return { ...f, acquire: () => f.call('js', { code: 'var app=await cua.getApp("TextEdit");' }),
    replace: value => { current = { ...current, ...value }; }, inspections: () => inspections };
}
const teamless = [{ app: 'com.example.Other', riskLevel: 'low', added: '2026-10-01', source: 'always-allow' },
  { app, riskLevel: 'high', added: '2026-10-02', source: 'always-allow' }, { app: 'com.example.Third', riskLevel: 'medium' }];

test('a real session gets the enrolling store from the launcher', async t => {
  // Every other case here injects its own store, which hid that the launcher's default had no `enroll`.
  let received;
  const stub = 'data:text/javascript,' + encodeURIComponent(`export const prepareOwnRuntimeHost = async () => ({});
    export const runOwnRuntime = options => globalThis.gt1Received(options);`);
  const hook = registerHooks({ resolve: (specifier, context, next) =>
    specifier === './runtime-select.mjs' && context.parentURL?.endsWith('/lib/launch.mjs?gt1=launcher')
      ? { url: stub, shortCircuit: true } : next(specifier, context) });
  globalThis.gt1Received = options => { received = options.approvalStorage; };
  const before = process.env.SLEIGHT_RUNTIME; process.env.SLEIGHT_RUNTIME = 'own';
  t.after(() => { hook.deregister(); delete globalThis.gt1Received;
    if (before === undefined) delete process.env.SLEIGHT_RUNTIME; else process.env.SLEIGHT_RUNTIME = before; });
  const { run } = await import('../plugins/sleight/lib/launch.mjs?gt1=launcher');
  await run({ platform: 'darwin', directBrowser: null, toolsMissing: async () => false, sweepClipboard: async () => {},
    ownRuntimeOptions: { input: true, relayOptions: {} } });
  assert.equal(received.enroll, enrollPreapprovedTeamAsync, 'a saved approval without a signer can enroll');
  assert.deepEqual(Object.keys(received).sort(), ['add', 'enroll', 'live', 'load']);
});

test('E4: enrollment adds one launchTeam key and keeps every other entry, field and order', async t => {
  const h = home(t, teamless), audits = [];
  const result = await enrollPreapprovedTeamAsync(app, team, { home: h.root, audit: outcome => audits.push([outcome, h.json()]) });
  assert.equal(result, 'enrolled');
  assert.deepEqual(h.json(), { version: 1, apps: [teamless[0], { ...teamless[1], launchTeam: team }, teamless[2]] });
  assert.deepEqual(audits, [['enrolling', { version: 1, apps: teamless }], ['enrolled', h.json()]], 'intent precedes the write and enrolled follows it');
  assert.deepEqual(h.folder().filter(name => name.endsWith('.tmp') || name.endsWith('.lock')), []);
  const stat = h.stat();
  assert.equal(await enrollPreapprovedTeamAsync(app, team, { home: h.root }), 'bound');
  assert.ok(same(stat, h.stat()), 'a bound entry leaves the file alone');
});

test('case 1: another team before first use binds OTHERTEAM1, names it, and the real app then gets a card', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless);
  const f = await runtime(t, h, { identity: { teamIdentifier: 'OTHERTEAM1' } });
  const first = await f.acquire();
  assert.equal(first.result.isError, false, plain(first.result)); assert.equal(f.cards.length, 0);
  assert.ok(plain(first.result).includes(preapprovedEnrollNotice(app, 'OTHERTEAM1')));
  assert.equal(h.json().apps[1].launchTeam, 'OTHERTEAM1');
  f.replace({ teamIdentifier: team }); f.patch({ pid: 121, processStart: '200.5' });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.json().apps[1].launchTeam, 'OTHERTEAM1');
});
test('case 1 refused: a disk bundle replaced after the process started (native IDENTITY_CHANGED)', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  const f = await runtime(t, h, { nativeError: (method, params) => method === 'resolveApp' && params.inspectGrant
    ? fault('IDENTITY_CHANGED', 'IDENTITY_CHANGED step=native-identity') : undefined });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
});

for (const [name, change] of [['ad hoc', { signingAuthority: 'ad-hoc' }], ['unsigned', { signingAuthority: 'unsigned', teamIdentifier: '' }],
  ['untrusted', { signingAuthority: 'untrusted' }]])
  test('case 2: ' + name + ' signer is refused and the card offers no Always', { skip: replWorkerSkip }, async t => {
    const h = home(t, teamless), before = h.bytes();
    const f = await runtime(t, h, { identity: change });
    assert.equal((await f.acquire()).result.isError, true);
    assert.equal(f.cards.length, 1); assert.equal(f.cards[0][2].always, false); assert.equal(h.bytes(), before);
  });

test('case 3: a translocated copy is refused, as is a disk/process path split (native IDENTITY_CHANGED)', { skip: replWorkerSkip }, async t => {
  const translocated = '/private/var/folders/x/T/AppTranslocation/8E1D6C2A-0000-4000-8000-000000000000/d/TextEdit.app';
  const h = home(t, teamless), before = h.bytes();
  const f = await runtime(t, h, { path: translocated });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
  // A noncanonical path that starts in an app folder is still outside the saved-launch places.
  const dotted = await runtime(t, h, { path: ['', 'Applications', '..', 'private', 'tmp', 'Editor.app'].join('/') });
  assert.equal((await dotted.acquire()).result.isError, true);
  assert.equal(dotted.cards.length, 1); assert.equal(h.bytes(), before);
  const g = await runtime(t, h, { nativeError: (method, params) => method === 'resolveApp' && params.inspectGrant
    ? fault('IDENTITY_CHANGED', 'IDENTITY_CHANGED step=native-identity') : undefined });
  assert.equal((await g.acquire()).result.isError, true);
  assert.equal(g.cards.length, 1); assert.equal(h.bytes(), before);
});

const child = (h, signer) => new Promise((resolve, reject) => {
  const proc = spawn(process.execPath, [fileURLToPath(new URL('./fixtures/gt1-enroll-child.mjs', import.meta.url)), h.root, app, signer],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; proc.stdout.on('data', bytes => { out += bytes; });
  proc.once('error', reject); proc.once('close', () => resolve(out));
});
test('case 4: two processes, same team: exactly one rename and the other is bound', async t => {
  const h = home(t, teamless);
  assert.deepEqual((await Promise.all([child(h, team), child(h, team)])).sort(), ['bound', 'enrolled']);
  assert.equal(h.json().apps[1].launchTeam, team);
});
test('case 4: two processes, different teams: the first write is kept and the second is refused', async t => {
  const h = home(t, teamless);
  const results = await Promise.all([child(h, team), child(h, 'OTHERTEAM1')]);
  assert.deepEqual([...results].sort(), ['enrolled', 'refused']);
  assert.equal(h.json().apps[1].launchTeam, results[0] === 'enrolled' ? team : 'OTHERTEAM1');
});
test('case 4: a refused write after the session loaded the list grants nothing (card)', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless);
  const f = await runtime(t, h, { enroll: (bundle, signer, options) => {
    // Another process binds another team between this session's load and its locked read.
    const raced = h.json(); raced.apps[1].launchTeam = 'OTHERTEAM1';
    fs.writeFileSync(h.file + '.race', JSON.stringify(raced), { mode: 0o600 }); fs.renameSync(h.file + '.race', h.file);
    return enrollPreapprovedTeamAsync(bundle, signer, options);
  } });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.json().apps[1].launchTeam, 'OTHERTEAM1');
});

test('case 5: an entry removed before the lock is refused and not created again; a lowered riskLevel is kept', async t => {
  const h = home(t, [teamless[0]]);
  await refuses(h, () => enrollPreapprovedTeamAsync(app, team, { home: h.root }));
  assert.equal(h.json().apps.length, 1);
  const lowered = home(t, [{ ...teamless[1], riskLevel: 'low' }]);
  assert.equal(await enrollPreapprovedTeamAsync(app, team, { home: lowered.root }), 'enrolled');
  assert.deepEqual(lowered.json().apps, [{ ...teamless[1], riskLevel: 'low', launchTeam: team }]);
});
test('case 5: the runtime never creates a missing entry (no file, an app without an entry)', async t => {
  const missing = home(t);
  await assert.rejects(enrollPreapprovedTeamAsync(app, team, { home: missing.root }), /Preapproved apps:/);
  assert.equal(fs.existsSync(missing.file), false);
});

test('case 6: a hand edit between the locked read and the rename aborts with the edit intact and no temp file', async t => {
  const h = home(t, teamless);
  const edit = JSON.stringify({ version: 1, apps: [teamless[0], { ...teamless[1], riskLevel: 'low' }] }, null, 2) + '\n';
  let edited = false;
  const io = { ...fs, writeFileSync(target, bytes, ...rest) {
    fs.writeFileSync(target, bytes, ...rest);
    if (!edited && typeof bytes === 'string' && bytes.includes('"launchTeam"')) { edited = true; fs.writeFileSync(h.file, edit); }
  } };
  await assert.rejects(enrollPreapprovedTeamAsync(app, team, { home: h.root, io }), /file changed/);
  assert.equal(edited, true); assert.equal(h.bytes(), edit);
  assert.deepEqual(h.folder().filter(name => name !== 'preapproved.json'), []);
});
test('case 6: the runtime shows a card when the file changed under the write', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless);
  const f = await runtime(t, h, { enroll: (bundle, signer, options) => enrollPreapprovedTeamAsync(bundle, signer, { ...options,
    io: { ...fs, writeFileSync(target, bytes, ...rest) {
      fs.writeFileSync(target, bytes, ...rest);
      if (typeof bytes === 'string' && bytes.includes('"launchTeam"')) fs.appendFileSync(h.file, ' ');
    } } }) });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.json().apps[1].launchTeam, undefined);
});

test('case 7: a different recorded team is never replaced', { skip: replWorkerSkip }, async t => {
  for (const recorded of ['OTHERTEAM1', 'apple']) {
    const h = home(t, [{ ...teamless[1], launchTeam: recorded }]);
    await refuses(h, () => enrollPreapprovedTeamAsync(app, team, { home: h.root }));
  }
  const h = home(t, [{ ...teamless[1], launchTeam: 'OTHERTEAM1' }]), before = h.bytes();
  const f = await runtime(t, h);
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
});

test('case 8: duplicates and a case-only id difference are refused from the raw file', { skip: replWorkerSkip }, async t => {
  for (const apps of [[{ app, riskLevel: 'high', launchTeam: team }, { app, riskLevel: 'low' }], [{ app, riskLevel: 'high' }, { app, riskLevel: 'low' }],
    [{ app: app.toLowerCase(), riskLevel: 'high' }], [{ app, riskLevel: 'high' }, { app: app.toLowerCase(), riskLevel: 'low' }]]) {
    const h = home(t, apps);
    await refuses(h, () => enrollPreapprovedTeamAsync(app, team, { home: h.root }));
  }
  const h = home(t, [{ app, riskLevel: 'high', launchTeam: 'OTHERTEAM1' }, { app, riskLevel: 'low' }]), before = h.bytes();
  const f = await runtime(t, h);
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
});

test('case 9: an Apple platform app records "apple"; empty developer or store teams are refused', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless);
  const f = await runtime(t, h, { path: '/System/Applications/TextEdit.app', identity: { teamIdentifier: '', signingAuthority: 'apple' } });
  const result = await f.acquire();
  assert.equal(result.result.isError, false, plain(result.result)); assert.equal(f.cards.length, 0);
  assert.equal(h.json().apps[1].launchTeam, 'apple');
  assert.ok(plain(result.result).includes(preapprovedEnrollNotice(app, 'apple')));
  assert.ok(h.bytes().includes('"launchTeam": "apple"'));
  for (const authority of ['developer-id', 'app-store']) {
    const g = home(t, teamless), before = g.bytes();
    const r = await runtime(t, g, { identity: { teamIdentifier: '', signingAuthority: authority } });
    assert.equal((await r.acquire()).result.isError, true);
    assert.equal(r.cards.length, 1); assert.equal(g.bytes(), before);
  }
  const bound = home(t, [{ ...teamless[1], launchTeam: 'apple' }]), before = bound.bytes();
  const r = await runtime(t, bound);
  assert.equal((await r.acquire()).result.isError, true);
  assert.equal(r.cards.length, 1); assert.equal(bound.bytes(), before);
});

const stoppedRuntime = async (t, h, options = {}, runRuntime = parityRuntime) => {
  let current = { ...identity }, launches = 0;
  const f = await runRuntime(t, { answer: 'decline', ...options, approvalStorage: storage(h, options), nativeError: options.nativeError,
    nativeRequest(method, params, window) {
      if (method !== 'resolveApp') return;
      if (!params.launch && !params.inspectGrant && launches === 0)
        return { app: { id: app, name: 'TextEdit', path, running: false, pid: null, processStart: null, identity: structuredClone(identity) }, windows: [] };
      if (params.launch) launches++;
      const result = { app: { id: app, name: 'TextEdit', path, running: true, pid: window.pid, processStart: window.processStart,
        ...params.launch ? { identity: structuredClone(identity) } : {} }, windows: [window] };
      if (params.inspectGrant) { result.app.identity = structuredClone(current); if (options.changedProcess) result.app.processStart = 'replaced'; }
      return result;
    } });
  f.patch({ bundleId: app });
  return { ...f, acquire: () => f.call('js', { code: 'var app=await cua.getApp("TextEdit");' }),
    replace: value => { current = { ...current, ...value }; }, launches: () => launches };
};
test('case 10: an app that is not installed gives APP_NOT_FOUND and leaves the teamless entry', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  const f = await runtime(t, h, { nativeError: method => method === 'resolveApp' ? fault('APP_NOT_FOUND') : undefined });
  const result = await f.acquire();
  assert.equal(result.result.isError, true); assert.match(plain(result.result), /APP_NOT_FOUND/);
  assert.equal(f.cards.length, 0); assert.equal(h.bytes(), before);
});
test('E9: a stopped teamless app launches without a card and records the team from the launched pid', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless);
  const f = await stoppedRuntime(t, h);
  const result = await f.acquire();
  assert.equal(result.result.isError, false, plain(result.result));
  assert.equal(f.cards.length, 0); assert.equal(f.launches(), 1);
  assert.equal(h.json().apps[1].launchTeam, team);
  assert.ok(plain(result.result).includes(notice));
  const order = f.calls.filter(row => row.method === 'resolveApp').map(row => row.params.launch ? 'launch' : row.params.inspectGrant ? 'grant' : 'resolve');
  assert.deepEqual(order, ['resolve', 'launch', 'grant'], 'the write follows a fresh snapshot of the launched pid');
});
test('E9: a launched process that fails identity does not write', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  let first = true;
  const f = await stoppedRuntime(t, h, { nativeError: (method, params) => {
    if (method === 'resolveApp' && params.launch && first) { first = false; return fault('IDENTITY_CHANGED', 'IDENTITY_CHANGED step=native-identity'); }
  } });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 0); assert.equal(h.bytes(), before);
  await f.owner.runtime.safety.endTurn();
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1, 'retry must ask instead of reusing the silent decision');
  assert.equal(f.launches(), 0); assert.equal(h.bytes(), before);
});
test('E9: a conflict after the launch revokes the session decision, so the next call asks', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  const f = await stoppedRuntime(t, h);
  f.replace({ teamIdentifier: 'OTHERTEAM1' });
  const result = await f.acquire();
  assert.equal(result.result.isError, true, plain(result.result));
  assert.equal(f.cards.length, 0); assert.equal(h.bytes(), before);
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1, 'the revoked decision asks again'); assert.equal(h.bytes(), before);
});
test('E9: a storage without enroll keeps the launch card', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  const { enroll, ...plainStorage } = storage(h);
  assert.equal(typeof enroll, 'function');
  const g = await parityRuntime(t, { answer: 'decline', approvalStorage: plainStorage,
    nativeRequest(method, params) {
      if (method === 'resolveApp' && !params.launch)
        return { app: { id: app, name: 'TextEdit', path, running: false, pid: null, processStart: null, identity: structuredClone(identity) }, windows: [] };
    } });
  g.patch({ bundleId: app });
  assert.equal((await g.call('js', { code: 'var app=await cua.getApp("TextEdit");' })).result.isError, true);
  assert.equal(g.cards.length, 1); assert.equal(h.bytes(), before);
  assert.equal(g.calls.filter(row => row.params?.launch).length, 0);
});

test('case 11: a process replaced during inspection, a policy warning or a failed audit is refused', { skip: replWorkerSkip }, async t => {
  for (const options of [{ changedProcess: true }, { policy: () => ({ allow: true, warning: 'sleight: fixture warning.' }) },
    { grantAudit: () => { throw Error('audit disk full'); } }]) {
    const h = home(t, teamless), before = h.bytes();
    const f = await runtime(t, h, options);
    assert.equal((await f.acquire()).result.isError, true);
    assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
  }
});

test('case 12: a strict-check timeout gives a session card, and a later valid snapshot does not enroll (E6)', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  let timeout = true;
  const f = await runtime(t, h, { answer: 'accept', nativeError: (method, params) => method === 'resolveApp' && params.inspectGrant && timeout
    ? fault('IDENTITY_UNVERIFIED') : undefined });
  assert.equal((await f.acquire()).result.isError, false);
  assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
  timeout = false; f.patch({ pid: 121, processStart: '200.5' });
  assert.equal((await f.acquire()).result.isError, false);
  assert.equal(f.cards.length, 2); assert.equal(f.inspections(), 1); assert.equal(h.bytes(), before);
});

test('case 13: an enforcing build never writes the list or its sidecar', async t => {
  const h = home(t, teamless), seal = h.file + '.seal';
  fs.writeFileSync(seal, '{"version":1}', { mode: 0o600 });
  const sealBefore = fs.statSync(seal, { bigint: true }), sealBytes = fs.readFileSync(seal);
  await refuses(h, () => enrollPreapprovedTeamAsync(app, team, { home: h.root, enforce: true }));
  assert.ok(same(sealBefore, fs.statSync(seal, { bigint: true }))); assert.deepEqual(fs.readFileSync(seal), sealBytes);
  assert.equal(fs.existsSync(h.file + '.lock'), false);
});

const sleightNames = () => {
  const names = new Set();
  const walk = folder => { for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = join(folder, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.mjs')) for (const match of fs.readFileSync(full, 'utf8').matchAll(/SLEIGHT_[A-Z0-9_]+/g)) names.add(match[0]);
  } };
  walk(fileURLToPath(new URL('../plugins/sleight/lib', import.meta.url)));
  // Trace, log and folder settings name places to write (SLEIGHT_TRACE=1 is the person's own log folder), not approvals.
  return [...names].filter(name => !/TRACE|LOG|DIR|HOME|PATH|FILE|ROOT|FOLDER/.test(name));
};
for (const value of ['0', '1'])
  test('case 14: every SLEIGHT_ variable at ' + value + ' and a hostile display name cannot change the written team', { skip: replWorkerSkip }, async t => {
    const saved = {};
    for (const name of sleightNames()) { saved[name] = process.env[name]; process.env[name] = value; }
    t.after(() => { for (const [name, old] of Object.entries(saved)) if (old === undefined) delete process.env[name]; else process.env[name] = old; });
    const h = home(t, teamless);
    // Glide now loads this setting at startup. Use a valid private file for
    // the enabled case instead of reading the person's installed flow rules.
    if (value === '1') {
      const file = join(h.root, 'flow-rules.json');
      fs.writeFileSync(file, JSON.stringify({ version: 1, rules: [] }), { mode: 0o600 });
      process.env.SLEIGHT_FLOW_RULES = file;
    }
    const f = await runtime(t, h, { name: 'TextEdit\nteam APPLE' });
    f.patch({ app: 'TextEdit\nteam APPLE' });
    const result = await f.acquire();
    assert.equal(h.json().apps[1].launchTeam, team, plain(result.result));
    const lines = plain(result.result).split('\n').filter(line => line.includes('tied to its signer'));
    assert.deepEqual(lines, [notice]);
    assert.equal((await f.acquire()).result.content.filter(row => row.text?.includes('tied to its signer')).length, 0, 'the notice appears once');
  });
test('case 14: an app without an entry and invalid teams never write', { skip: replWorkerSkip }, async t => {
  const h = home(t, [teamless[0]]), before = h.bytes();
  const f = await runtime(t, h);
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
  const g = home(t, teamless);
  for (const bad of ['', 'apple\n', 'fixture123', 'TOO-LONG-TEAM', 'APPLE', 42, undefined])
    await refuses(g, () => enrollPreapprovedTeamAsync(app, bad, { home: g.root }));
});

test('a storage without enroll never enrolls a running app', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  const { enroll, ...plainStorage } = storage(h);
  assert.equal(typeof enroll, 'function');
  const f = await runtime(t, h, { approvalStorage: plainStorage });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
});
test('audit names the recorded team and allow list shows the signer', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), audits = [];
  const f = await runtime(t, h, { grantAudit: record => audits.push(record) });
  assert.equal((await f.acquire()).result.isError, false);
  assert.deepEqual(audits, [false, true].map(enrolled => ({ app, riskLevel: 'high', tool: 'own', source: '~/Library/Application Support/sleight/preapproved.json',
    launchTeam: team, enrolled })));
  const out = [];
  assert.equal(allowCommand(['allow', 'list'], { list: () => listPreapproved({ home: h.root }), out: text => out.push(text) }), 0);
  assert.match(out.join(''), /com\.example\.Editor {2}high {2}added 2026-10-02 by Always allow {2}signer team FIXTURE123/);
});

// Security review hardening: an id in Apple's namespace binds only Apple's platform signer, and only the three app folders
// enroll silently. Both keep the ordinary card.
test('an Apple-namespace id with a developer signer gets the card; with the Apple platform signer it enrolls', { skip: replWorkerSkip }, async t => {
  const apple = 'com.apple.TextEdit', entries = [{ app: apple, riskLevel: 'high' }];
  const h = home(t, entries), before = h.bytes();
  const f = await runtime(t, h, { bundle: apple });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
  const g = home(t, entries);
  const r = await runtime(t, g, { bundle: apple, path: '/System/Applications/TextEdit.app', identity: { teamIdentifier: '', signingAuthority: 'apple' } });
  assert.equal((await r.acquire()).result.isError, false);
  assert.equal(r.cards.length, 0); assert.equal(g.json().apps[0].launchTeam, 'apple');
});
test('an app outside /Applications, /System/Applications and ~/Applications gets the card instead of enrolling', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  const f = await runtime(t, h, { path: '/System/Library/CoreServices/Editor.app' });
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(f.cards[0][2].always, true, 'a saved-launch place still offers Always');
  assert.equal(h.bytes(), before);
});

test('case 6 read gap: an in-place edit during read refuses before rename or audit', async t => {
  const h = home(t, teamless), audits = [];
  const edit = JSON.stringify({ version: 1, apps: [teamless[0]] });
  let edited = false;
  const io = { ...fs, readFileSync(target, ...args) {
    const bytes = fs.readFileSync(target, ...args);
    if (!edited && typeof bytes === 'string' && bytes.includes('"apps"')) { edited = true; fs.writeFileSync(h.file, edit); }
    return bytes;
  } };
  await assert.rejects(enrollPreapprovedTeamAsync(app, team, { home: h.root, io, audit: value => audits.push(value) }), /file changed/);
  assert.equal(edited, true); assert.equal(h.bytes(), edit); assert.deepEqual(audits, []);
  assert.deepEqual(h.folder(), ['preapproved.json']);
});
test('an aborted write audits intent without claiming enrolled', async t => {
  const h = home(t, teamless), audits = [];
  const io = { ...fs, renameSync() { throw Error('rename refused'); } };
  await assert.rejects(enrollPreapprovedTeamAsync(app, team, { home: h.root, io, audit: value => audits.push(value) }), /rename refused/);
  assert.deepEqual(audits, ['enrolling']); assert.equal(h.json().apps[1].launchTeam, undefined);
});
test('notice bundle ids refuse free text, underscores and trailing newlines', async t => {
  for (const bad of ['com.example.Editor\n', 'com.example.A B', 'com.example.A_B', '', 42]) {
    assert.throws(() => preapprovedEnrollNotice(bad, team), /invalid enrollment bundle id/);
    const h = home(t, [{ app: String(bad), riskLevel: 'high' }]);
    await assert.rejects(enrollPreapprovedTeamAsync(bad, team, { home: h.root }), /invalid app or launch signing team/);
  }
});
for (const [name, options] of [
  ['different process', { changedProcess: true }],
  ['post-launch warning', { policy: (id, chain, title) => ({ allow: true, ...title ? { warning: 'sleight: fixture warning.' } : {} }) }],
  ['failed audit', { grantAudit: () => { throw Error('audit disk full'); } }],
]) test('E9: ' + name + ' refuses and retry asks', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes(), f = await stoppedRuntime(t, h, options);
  assert.equal((await f.acquire()).result.isError, true); assert.equal(f.cards.length, 0); assert.equal(h.bytes(), before);
  assert.equal((await f.acquire()).result.isError, true); assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
});
test('E8 runtime: an enforcing build keeps the card and never calls enrollment', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes(); let enrolls = 0;
  const f = await runtime(t, h, { enroll: () => { enrolls++; return 'enrolled'; } }, await runtimeCondition(t, 'enforce'));
  assert.equal((await f.acquire()).result.isError, true);
  assert.equal(f.cards.length, 1); assert.equal(enrolls, 0); assert.equal(h.bytes(), before);
});

test('E9 missing pending: a silent launch refuses when its pending record disappears', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  const f = await stoppedRuntime(t, h, {}, await runtimeCondition(t, 'drop-pending'));
  assert.equal((await f.acquire()).result.isError, true); assert.equal(f.cards.length, 0); assert.equal(h.bytes(), before);
  await f.owner.runtime.safety.endTurn();
  assert.equal((await f.acquire()).result.isError, true); assert.equal(f.cards.length, 1); assert.equal(h.bytes(), before);
});

// gfix43 (gint43a review, item 1): open_file of a stopped app whose preapproved entry is unbound takes E9's cardless
// launch. open_file holds the driver schedule while launchForOpen runs, and E9's post-launch snapshot
// (runtime.inspectLaunchGrant in the launched callback) went through the scheduled driver, so open_file waited on its own
// schedule. It now takes launchForOpen's unscheduled request, as G9.4's policy snapshot does; every check stays.
const stoppedOpen = async (t, h, options = {}) => {
  let started = options.running ?? false, current = { ...identity }, inspections = 0;
  const f = await parityRuntime(t, { answer: 'decline', ...options, approvalStorage: storage(h, options),
    nativeRequest(method, params, window) {
      if (method !== 'resolveApp') return;
      if (params.launch) started = true;
      if (params.inspectGrant && ++inspections > 1 && options.replacement) {
        const { cdHash, ...process } = options.replacement;
        if (cdHash) current = { ...current, cdHash };
        window = { ...window, ...process };
      }
      return { app: { id: app, name: 'TextEdit', path, running: started, pid: started ? window.pid : null,
        processStart: started ? window.processStart : null,
        identity: structuredClone(started && params.inspectGrant ? current : identity) }, windows: started ? [window] : [],
        // As the helper does: an app that somebody else started first didn't get the document.
        ...params.openDocument && !options.startedFirst ? { documentSent: true } : {} };
    },
    localReply: () => options.openReply ?? { ok: true } });
  f.patch({ bundleId: app });
  const file = join(f.directory, 'note.txt'); fs.writeFileSync(file, 'note', { mode: 0o600 });
  const bounded = promise => Promise.race([promise, new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timedOut: true }), options.boundMs ?? 3000); timer.unref?.(); })]);
  return { ...f, open: () => bounded(f.call('open_file', { app, path: file })),
    replace: value => { current = { ...current, ...value }; },
    opened: () => f.calls.filter(row => row.method === 'localTool' && row.params.args[1]?.op === 'open') };
};
test('pres1: open_file enrolls an already running app from its signed inspection without a card', { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), f = await stoppedOpen(t, h, { running: true });
  const reply = await f.open();
  assert.equal(f.cards.length, 0);
  assert.notEqual(reply.result.isError, true, plain(reply.result));
  assert.equal(h.json().apps[1].launchTeam, team);
  assert.equal(f.calls.some(row => row.method === 'resolveApp' && row.params.launch), false);
  assert.deepEqual(f.opened().map(row => row.params.args[1].boundProcess), [{ pid: fixturePid, processStart: '100.25' }]);
});
for (const replacement of [{ pid: 121 }, { processStart: '101.25' }, { cdHash: 'e'.repeat(40) }]) {
  test('pres1: running open asks before binding a changed ' + Object.keys(replacement)[0], { skip: replWorkerSkip }, async t => {
    const h = home(t, teamless), before = h.bytes();
    const f = await stoppedOpen(t, h, { running: true, replacement });
    const reply = await f.open();
    assert.notEqual(reply.timedOut, true);
    assert.equal(f.cards.length, 1);
    assert.equal(f.cards[0][2].always, false, 'the old identity cannot back a new Always choice');
    assert.equal(h.bytes(), before);
    assert.equal(f.opened().length, 0);
  });
}
for (const failure of ['signer', 'write']) test('pres1: running open keeps the card on failed ' + failure, { skip: replWorkerSkip }, async t => {
  const h = home(t, teamless), before = h.bytes();
  const f = await stoppedOpen(t, h, { running: true, ...(failure === 'write' ? { enroll: () => { throw Error('locked'); } } : {}) });
  if (failure === 'signer') f.replace({ codeIdentifier: 'com.example.Other' });
  await f.open();
  assert.equal(f.cards.length, 1);
  assert.equal(f.opened().length, 0);
  assert.equal(h.bytes(), before);
});
test('gfix43: open_file of a stopped app with an unbound entry launches without a card, within 3 s', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const h = home(t, teamless), f = await stoppedOpen(t, h);
  const reply = await f.open();
  assert.notEqual(reply.timedOut, true, 'open_file waited on its own driver schedule');
  assert.notEqual(reply.result.isError, true, plain(reply.result));
  assert.equal(f.cards.length, 0);
  assert.equal(f.calls.filter(row => row.method === 'resolveApp' && row.params.launch === true).length, 1);
  assert.equal(h.json().apps[1].launchTeam, team);
  // The post-launch snapshot has the scheduled request's exact parameters and precedes the open.
  const launchAt = f.calls.findIndex(row => row.method === 'resolveApp' && row.params.launch === true);
  const openAt = f.calls.findIndex(row => row.method === 'localTool' && row.params.args[1]?.op === 'open');
  const after = f.calls.slice(launchAt + 1, openAt).filter(row => row.method === 'resolveApp' && row.params.inspectGrant === true);
  assert.deepEqual(after.map(row => row.params), [{ selector: app, launch: false, inspectLaunch: true, inspectGrant: true }]);
  assert.deepEqual(f.opened().map(row => row.params.args[1].boundProcess), [{ pid: fixturePid, processStart: '100.25' }]);
});
for (const [name, options, refusal] of [
  ['the launched process has another signer', { replace: { teamIdentifier: 'OTHERTEAM1' } },
    /background app identity changed or could not be verified/],
  ['the launched window fails the app policy', { policy: (id, chain, title) => title ? { allow: false, code: 'APP_POLICY_REFUSED',
    message: 'sleight: fixture policy refusal.' } : { allow: true } }, /fixture policy refusal/],
  ['the launched process fails the ancestry walk', { ownHostPid: pid => pid === fixturePid }, /sleight's own confirmation window/],
]) test('gfix43 control: ' + name + ', so open_file refuses within 3 s and writes nothing', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const h = home(t, teamless), before = h.bytes(), f = await stoppedOpen(t, h, options);
  if (options.replace) f.replace(options.replace);
  const reply = await f.open();
  assert.notEqual(reply.timedOut, true, 'open_file waited on its own driver schedule');
  assert.equal(reply.result.isError, true, plain(reply.result));
  assert.match(plain(reply.result), refusal);
  assert.equal(f.cards.length, 0); assert.equal(f.opened().length, 0); assert.equal(h.bytes(), before);
});

// The launch of a stopped app already takes the document. What fails after it can't say that nothing was opened.
for (const [name, options, why] of [
  ['the app took focus', { nativeError: (method, params) => method === 'resolveApp' && params.launch ? { code: 'KEY_FOCUS_UNAVAILABLE',
    message: 'KEY_FOCUS_UNAVAILABLE step=launch-focus', next: DRIVER_CODES.KEY_FOCUS_UNAVAILABLE.next, unhealthy: false, focusChanged: true, focusRestored: false } : undefined }, /took focus/],
  ['the launched app has another signer', { replacement: { cdHash: 'e'.repeat(40) } }, /identity changed or could not be verified/],
]) test('open_file after a cold launch says that the file may be open: ' + name, { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const h = home(t, teamless), f = await stoppedOpen(t, h, options);
  const reply = await f.open(), said = plain(reply.result);
  assert.equal(f.calls.filter(row => row.method === 'resolveApp' && row.params.launch === true).length, 1);
  assert.equal(reply.result.isError, true, said);
  assert.match(said, /sleight couldn't confirm that .*note\.txt opened in .*, so it may be open: /);
  assert.match(said, why);
  assert.doesNotMatch(said, /didn't open|macOS couldn't/);
});
test('open_file after a cold launch whose own open timed out says "may be open" and not "Nothing was sent"', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const h = home(t, teamless), f = await stoppedOpen(t, h, { openReply: { ok: false, timedOut: true, helperHealthy: true, delivery: 'not-sent', retry: 'safe',
    error: 'Local tool timed out; the shared helper is still healthy. Nothing was sent.' } });
  const said = plain((await f.open()).result);
  assert.equal(f.opened().length, 1);
  assert.match(said, /sleight couldn't confirm that .*note\.txt opened in .*, so it may be open: Local tool timed out/);
  assert.doesNotMatch(said, /Nothing was sent|didn't open/);
  // Another program had started the app first, so the launch carried nothing.
  const other = await stoppedOpen(t, home(t, teamless), { startedFirst: true, openReply: { ok: false, delivery: 'not-sent', error: 'Local tool timed out.' } });
  assert.match(plain((await other.open()).result), /sleight didn't open .*note\.txt in .*: Local tool timed out/);
});
test('open_file whose launch the helper refused as not sent says that the file did not open', { skip: replWorkerSkip, timeout: 15000 }, async t => {
  const h = home(t, teamless), f = await stoppedOpen(t, h, { nativeError: (method, params) => method === 'resolveApp' && params.launch
    ? { ...fault('TARGET_CHANGED'), delivery: 'not-sent', retry: 'safe' } : undefined });
  const reply = await f.open(), said = plain(reply.result);
  assert.equal(f.calls.filter(row => row.method === 'resolveApp' && row.params.launch === true).length, 1);
  assert.equal(reply.result.isError, true, said);
  assert.match(said, /sleight didn't open .*note\.txt in /);
  assert.doesNotMatch(said, /may be open/); assert.equal(f.opened().length, 0);
});

// LAWS D211: the T3 form names the thread only when the yes can be saved for it. In the first round the signer's second look fails.
test('running open: the T3 form says "this thread" only if the yes is kept for it', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const before = process.env.CLAUDE_CODE_ENTRYPOINT; process.env.CLAUDE_CODE_ENTRYPOINT = 't3-code';
  t.after(() => { if (before === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT; else process.env.CLAUDE_CODE_ENTRYPOINT = before; });
  for (const failing of [2, 0]) {
    const h = home(t, teamless), saves = []; let inspections = 0;
    const threads = threadApprovals({ env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', CLAUDE_CODE_SESSION_ID: '019a0000-0000-7000-8000-00000000000a' }, home: h.root });
    const save = threads.save; threads.save = (...args) => { const done = save(...args); saves.push(done); return done; };
    const f = await stoppedOpen(t, h, { running: true, boundMs: 12000, enroll: () => { throw Error('locked'); }, capabilities: { elicitation: {} }, ask: () => new Promise(() => {}),
      relayOptions: { remoteApprovals: { presence: async () => ({ idleSeconds: 999, locked: false }), catalog: async () => ({ apps: [{ id: app, name: 'TextEdit', path }], defaults: {} }) } },
      elicit: () => ({ action: 'accept', content: { decision: 'Allow' } }), runtimeFactory: given => runOwnRuntime({ ...given, threadApprovals: threads }),
      nativeError: (method, params) => method === 'resolveApp' && params.inspectGrant && ++inspections === failing ? fault('IDENTITY_UNVERIFIED') : undefined });
    const reply = await f.open(); await Promise.all(saves);
    assert.ok(reply.result && reply.result.isError !== true, JSON.stringify(reply));
    const forms = f.notices.filter(row => row.method === 'elicitation/create');
    assert.equal(forms.length, 1);
    assert.match(forms[0].params.message, failing ? /Allow lasts for this session\.$/ : /Allow lasts for this thread\.$/);
    assert.equal(threads.allows('glide', app, 'low', team), !failing);
  }
});
