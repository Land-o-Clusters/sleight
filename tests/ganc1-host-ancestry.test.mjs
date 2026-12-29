import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { macHostProcessAncestry, macProcessAncestry, createMacSafety, loadMacAppPolicy } from '../plugins/sleight/lib/mac-safety.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/driver-client.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS } from '../plugins/sleight/lib/mac-driver/protocol.mjs';

// GANC1 cases 1-3 and 18 describe these shapes. Terminal's login/order comes
// from gxd4-live r1-r3, quoted in the lane brief. Pids, times and helper rows
// are synthetic OS-boundary inputs. iTerm/Ghostty are spec controls, not live
// recordings. No AX tree, window fields or desktop API are used here.
const terminal = '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal';
const cases = {
  Terminal: ['/fixture/server', '/opt/homebrew/bin/node', '/bin/zsh', '/bin/zsh', '/usr/bin/login', terminal],
  iTerm: ['/fixture/server', '/opt/homebrew/bin/node', '/bin/zsh', '/bin/zsh', '/usr/bin/login',
    '/Applications/iTerm.app/Contents/MacOS/ShellLauncher', '/fixture/iTermServer', '/Applications/iTerm.app/Contents/MacOS/iTerm2'],
  Ghostty: ['/fixture/server', '/opt/homebrew/bin/node', '/bin/zsh', '/bin/bash', '/usr/bin/login',
    '/Applications/Ghostty.app/Contents/MacOS/ghostty'],
  sudo: ['/fixture/server', '/bin/zsh', '/usr/bin/sudo', '/bin/zsh', terminal],
};
const ids = { 'Terminal.app': 'com.apple.Terminal', 'iTerm.app': 'com.googlecode.iterm2',
  'Ghostty.app': 'com.mitchellh.ghostty', 'X.app': 'test.x', 'Evil.app': 'test.evil', 'RootTerm.app': 'test.rootterm', 'Host.app': 'test.host' };
function rowsFor(paths = cases.Terminal) {
  return paths.map((path, at) => ({ pid: 900 - at, ppid: at === paths.length - 1 ? 1 : 899 - at,
    uid: /\/(login|sudo)$/.test(path) ? 0 : 501, path, command: path === '/usr/bin/login' ? 'login' : path,
    startBefore: `${100 + at}.25`, startAfter: `${100 + at}.25` }));
}
function helper({ chain = rowsFor(), helperMs = 12, plistMs = 4, helloMs = 0, missingPlist = false,
  walker = macHostProcessAncestry, advertised = true, scanError, partial = false } = {}) {
  const calls = [], reports = []; let clock = 0;
  const driver = { supports: method => advertised && method === 'driverProcessChain', async request(method, params, options) {
    calls.push({ method, params, options });
    if (method === 'ping') { clock += helloMs; return { methods: advertised ? ['driverProcessChain'] : [] }; }
    assert.equal(method, 'driverProcessChain');
    assert.deepEqual(params, { pid: 900 }); assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 3000);
    clock += helperMs; return { chain };
  } };
  const run = (file, args, options) => {
    calls.push({ file, args, options }); assert.ok(options.timeout > 0 && options.timeout <= 3000);
    assert.equal(options.killSignal, 'SIGKILL');
    if (file === '/bin/ps') { clock += 20; return chain.map(row => `${row.pid} ${row.ppid} ${row.command}\n`).join(''); }
    if (file === '/usr/sbin/lsof') {
      clock += 760;
      assert.deepEqual(args, ['-a', '-p', chain.map(row => row.pid).join(','), '-d', 'txt', '-Fn']);
      if (scanError) throw scanError;
      return (partial ? chain.filter(row => row.path !== '/usr/bin/login') : chain)
        .map(row => `p${row.pid}\nn${row.path}\n`).join('');
    }
    assert.equal(file, '/usr/bin/plutil'); clock += plistMs;
    if (missingPlist) throw Error('unreadable plist');
    const name = /([^/]+\.app)\/Contents\/Info.plist$/.exec(args.at(-1))?.[1];
    assert.ok(ids[name], name); return ids[name];
  };
  return { driver, calls, reports, chain, get elapsed() { return clock; },
    walk: (extra = {}) => walker({ driver, pid: 900, ppid: 899, run, now: () => clock,
      onLookup: row => reports.push(row), ...extra }) };
}
async function policyResult(t, chain, id) {
  const name = Object.keys(ids).find(name => ids[name] === id)?.replace('.app', '') ?? 'TextEdit';
  const path = id === 'com.apple.Terminal' ? terminal.split('/Contents/')[0] : `/Applications/${name}.app`;
  const app = { id, name, pid: 42, processStart: '1.2', path };
  const safety = createMacSafety({ driver: { request: async () => ({ apps: [app], windows: [] }) }, ancestry: () => chain,
    targetParents: () => [42], ownHostPid: () => false,
    policy: await loadMacAppPolicy({ executable: () => `${path}/Contents/MacOS/${name}` }),
    permissions: { app() {}, page() {}, sitesLimited: () => false }, lease: { close() {} }, diagnostics() {} });
  t.after(() => safety.close());
  return safety.request('getState', {});
}

for (const [number, name, id] of [[1, 'Terminal', 'com.apple.Terminal'], [2, 'iTerm', 'com.googlecode.iterm2'],
  [3, 'Ghostty', 'com.mitchellh.ghostty'], [18, 'sudo', 'com.apple.Terminal']])
  test(`GANC1 case ${number}: ${name} keeps every kernel row and refuses its host`, async t => {
    const h = helper({ chain: rowsFor(cases[name]) }), chain = await h.walk();
    assert.deepEqual(chain.map(row => row.path), cases[name]);
    assert.equal(chain.at(-1).bundleId, id);
    if (name === 'iTerm') assert.equal(chain[5].bundleId, id);
    assert.equal(chain.find(row => /\/(login|sudo)$/.test(row.path)).kind, 'non-app');
    assert.equal(h.calls.filter(row => ['/bin/ps', '/usr/sbin/lsof'].includes(row.file)).length, 0);
    assert.equal((await policyResult(t, chain, 'com.apple.TextEdit')).apps.length, 1);
    assert.equal((await policyResult(t, chain, id)).apps.length, 0);
  });

test('GANC1 case 4 and rule 9: a vanished chain is retried, a resolution is cached', async t => {
  let attempts = 0;
  const chain = rowsFor(['/fixture/server', '/bin/zsh']);
  chain[0].pid = process.pid; chain[0].ppid = process.ppid; chain[1].pid = process.ppid;
  const h = helper({ chain });
  const driver = { supports: () => true, async request(method) {
    if (method === 'ping') return { methods: ['driverProcessChain'] };
    if (method === 'driverProcessChain') { attempts++; return { chain: attempts === 1 ? null : chain }; }
    return { apps: [{ id: 'com.apple.TextEdit', name: 'TextEdit', pid: 42, processStart: '1.2' }], windows: [] };
  } };
  const safety = createMacSafety({ driver, policy: () => ({ allow: true }), targetParents: () => [42], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, lease: { close() {} }, diagnostics() {} });
  t.after(() => safety.close());
  await assert.rejects(safety.request('getState', {}), { code: 'ANCESTRY_UNAVAILABLE' });
  assert.equal((await safety.request('getState', {})).apps.length, 1);
  assert.equal((await safety.request('getState', {})).apps.length, 1);
  assert.equal(attempts, 2); assert.equal(h.chain.length, 2);
});

test('GANC1 case 5: mismatched start times refuse the helper reply', async () => {
  const chain = rowsFor(); chain[3].startAfter = '999.1';
  await assert.rejects(helper({ chain }).walk(), /ANCESTRY_UNAVAILABLE/);
});
async function assertCase6(walker = macHostProcessAncestry, path = null) {
  const chain = rowsFor(); Object.assign(chain[4], { path, uid: 0, command: 'login' });
  await assert.rejects(helper({ chain, walker }).walk(), /ANCESTRY_UNAVAILABLE/);
}
for (const path of [null, '', 7, '/x'.repeat(8193)]) test(`GANC1 case 6: path ${JSON.stringify(path)?.slice(0, 30)} refuses despite root login`,
  () => assertCase6(macHostProcessAncestry, path));
test('GANC1 case 7: another user app keeps its bundle identity or unreadable metadata', async t => {
  const chain = rowsFor(['/fixture/server', '/Applications/X.app/Contents/MacOS/X']); chain[1].uid = 502;
  const complete = await helper({ chain }).walk();
  assert.equal(complete[1].bundleId, 'test.x'); assert.equal((await policyResult(t, complete, 'test.x')).apps.length, 1);
  const unreadable = await helper({ chain, missingPlist: true }).walk();
  assert.equal(unreadable[1].bundleId, null); assert.equal(unreadable[1].kind, undefined);
  assert.equal((await policyResult(t, unreadable, 'com.apple.TextEdit')).apps.length, 0);
});
test('GANC1 case 8: root outside system paths is non-app by kernel path', async () => {
  const chain = rowsFor(['/fixture/server', '/usr/local/bin/tool']); chain[1].uid = 0;
  assert.equal((await helper({ chain }).walk())[1].kind, 'non-app');
});
for (const command of ['/usr/bin/login', '/bin/zsh']) test(`GANC1 case 9: forged ${command} cannot hide Evil`, async t => {
  const chain = rowsFor(['/fixture/server', '/Applications/Evil.app/Contents/MacOS/Evil']); chain[1].command = command;
  for (const advertised of [true, false]) {
    const resolved = await helper({ chain, advertised }).walk();
    assert.equal(resolved[1].bundleId, 'test.evil');
    assert.equal((await policyResult(t, resolved, 'test.evil')).apps.length, 1);
  }
});
test('GANC1 case 10: forged root login remains RootTerm app', async t => {
  const chain = rowsFor(['/fixture/server', '/Applications/RootTerm.app/Contents/MacOS/RootTerm']);
  Object.assign(chain[1], { uid: 0, command: 'login' });
  const resolved = await helper({ chain }).walk(); assert.equal(resolved[1].bundleId, 'test.rootterm');
  assert.equal((await policyResult(t, resolved, 'test.rootterm')).apps.length, 1);
});
async function assertCase11(t, walker = macHostProcessAncestry) {
  const chain = rowsFor(['/fixture/server', '/bin/zsh', '/usr/bin/login',
    '/Applications/Host.app/Contents/Helpers/helper', '/Applications/Host.app/Contents/MacOS/Host']);
  const resolved = await helper({ chain, walker }).walk(); assert.equal(resolved.length, 5);
  assert.deepEqual(resolved.slice(3).map(row => row.bundleId), ['test.host', 'test.host']);
  assert.equal((await policyResult(t, resolved, 'test.host')).apps.length, 1);
}
test('GANC1 case 11: both Host rows above root login stay in the chain', t => assertCase11(t));
const invalidChains = {
  'row zero pid': rows => { rows[0].pid = 999; }, 'row zero ppid': rows => { rows[0].ppid = 998; rows[1].pid = 998; },
  gap: rows => { rows[2].pid = 777; }, repeated: rows => { rows[2].pid = rows[0].pid; },
  'last parent': rows => { rows.at(-1).ppid = 12; }, 'non-string path': rows => { rows[3].path = {}; },
  uid: rows => { rows[3].uid = -1; }, 'missing start': rows => { delete rows[3].startBefore; },
  '33 rows': rows => { rows.splice(0, rows.length, ...rowsFor(Array(33).fill('/bin/zsh'))); },
};
for (const [name, change] of Object.entries(invalidChains)) test(`GANC1 case 12: ${name} refuses`, async () => {
  const chain = rowsFor(); change(chain); await assert.rejects(helper({ chain }).walk(), /ANCESTRY_UNAVAILABLE/);
});
for (const path of ['relative', '/a/../b', '/a//b', '/a/./b', '/a\nb', '/a\0b'])
  test(`GANC1 case 13: malformed ${JSON.stringify(path)} refuses`, async () => {
    const chain = rowsFor(); chain[4].path = path;
    await assert.rejects(helper({ chain }).walk(), /ANCESTRY_UNAVAILABLE/);
  });
for (const nonzero of [true, false]) test(`GANC1 case 14: partial lsof refuses (nonzero=${nonzero})`, async () => {
  const chain = rowsFor(), stdout = chain.filter(row => row.path !== '/usr/bin/login').map(row => `p${row.pid}\nn${row.path}\n`).join('');
  const h = helper({ advertised: false, partial: true, ...nonzero ? { scanError: Object.assign(Error('lsof exit 1'), { status: 1, stdout }) } : {} });
  await assert.rejects(h.walk(), /ANCESTRY_UNAVAILABLE|lsof exit 1/);
  assert.equal(h.calls.filter(row => row.file === '/bin/ps').length, 1);
  assert.equal(h.calls.filter(row => row.file === '/usr/sbin/lsof').length, 1);
  assert.deepEqual(h.calls.filter(row => row.method).map(row => row.method), ['ping']);
});
test('GANC1 cases 15 and 17: strict fallback scans the whole chain once', async () => {
  const h = helper({ advertised: false }); assert.equal((await h.walk()).length, 6);
  assert.deepEqual(h.reports, [{ durationMs: 784, spawnCount: 3, deadline: 'met', outcome: 'resolved' }]);
});
for (const options of [{ helperMs: 3000 }, { helperMs: 2998, plistMs: 4 }, { helperMs: 2000, plistMs: 1000 }])
  test(`GANC1 case 16: one deadline covers helper and plist ${JSON.stringify(options)}`, async () => {
    const h = helper(options); await assert.rejects(h.walk(), /ANCESTRY_UNAVAILABLE/);
    assert.equal(h.reports[0].deadline, 'exceeded'); assert.equal(h.reports[0].outcome, 'refused');
  });
test('GANC1 case 17 and rule 13: helper reports only plist spawns and four fixed fields', async t => {
  const h = helper(); await h.walk();
  assert.deepEqual(h.reports, [{ durationMs: 16, spawnCount: 1, deadline: 'met', outcome: 'resolved' }]);
  t.diagnostic('GANC1 Terminal helper fixture: lookup=16 ms; spawnCount=1 (plutil); ps=0; lsof=0');
  assert.equal((await helper().walk({ onLookup: () => { throw Error('diagnostic failed'); } })).length, 6);
});

// Transport is synthetic, but framing, nonce, method advertisement and the
// parent safety default are the shipped client. A model cannot call this method
// through createMacSafety's public request allowlist.
for (const mode of ['resolved', 'vanished', 'unbound', 'pathless']) test(`GANC1 real-client ${mode} binds the server and stays private`, {
  skip: mode === 'resolved' && process.platform !== 'darwin' && 'resolved ancestry checks the macOS Terminal bundle',
}, async t => {
  const requests = [], chain = rowsFor();
  chain[0].pid = process.pid; chain[0].ppid = process.ppid; chain[1].pid = process.ppid;
  if (mode === 'unbound') chain[0].pid += 1;
  if (mode === 'pathless') chain[4].path = null;
  const client = createMacDriverClient({ platform: 'darwin', prepare: async () => ({ status: 'ready', build: 'b'.repeat(64), spawn({ nonce }) {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdin = new Writable({ write(bytes, _encoding, done) {
      const request = JSON.parse(bytes); requests.push(request); done();
      const result = request.method === 'ping' ? { protocol: request.protocol, apiVersion: 2, build: 'b'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'driverProcessChain'] }
        : request.method === 'driverProcessChain' ? { chain: mode === 'vanished' ? null : chain } : { apps: [{ id: 'test.app', name: 'App', pid: 42, processStart: '1.2' }], windows: [] };
      queueMicrotask(() => child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce, id: request.id, ok: true, result }) + '\n'));
    } }); child.kill = () => { queueMicrotask(() => child.emit('close')); return true; }; return child;
  } }) }); t.after(() => client.close());
  const diagnostics = [];
  const safety = createMacSafety({ driver: client, policy: () => ({ allow: true }), targetParents: () => [42], ownHostPid: () => false,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, lease: { close() {} }, diagnostics: line => diagnostics.push(line) }); t.after(() => safety.close());
  for (let at = 0; at < 2; at++) {
    if (mode === 'resolved') assert.equal((await safety.request('getState', {})).apps.length, 1);
    else await assert.rejects(safety.request('getState', {}), { code: 'ANCESTRY_UNAVAILABLE' });
  }
  const lookups = requests.filter(row => row.method === 'driverProcessChain'); assert.equal(lookups.length, mode === 'resolved' ? 1 : 2);
  assert.deepEqual(lookups[0].params, { pid: process.pid });
  await assert.rejects(safety.request('driverProcessChain', { pid: process.pid }), { code: 'METHOD_NOT_FOUND' });
  assert.equal(requests.filter(row => row.method === 'driverProcessChain').length, lookups.length);
  if (mode === 'resolved') {
    assert.match(diagnostics[0], /spawns=1; deadline=met; outcome=resolved$/);
    t.diagnostic(diagnostics[0] + ' (synthetic transport/kernel chain, real Terminal plist)');
  }
});

async function mutant(from, to) {
  const url = new URL('../plugins/sleight/lib/mac-safety.mjs', import.meta.url), source = readFileSync(url, 'utf8');
  let modified = source;
  for (const [before, after] of Array.isArray(from) ? from : [[from, to]]) {
    assert.ok(modified.includes(before), before); modified = modified.replace(before, after);
  }
  assert.notEqual(modified, source);
  return import('data:text/javascript;base64,' + Buffer.from(modified
    .replace(/from '(\.[^']+)'/g, (_match, path) => `from '${new URL(path, url).href}'`)).toString('base64'));
}
for (const [name, from, to, make, rejects = false] of [
  ['case 6 filter pathless rows', [
    ['row.startBefore !== row.startAfter || !validString(row.path) || row.path.length > 16384 ||\n          !classifyAncestorPath(row.path, () => \'path-validation\')',
      'row.startBefore !== row.startAfter || row.path && (!validString(row.path) || row.path.length > 16384 || !classifyAncestorPath(row.path, () => \'path-validation\'))'],
    ['const rows = chain.map(row => {', 'const rows = chain.filter(row => row.path).map(row => {'],
  ], undefined, () => { const rows = rowsFor(); rows[4].path = null; return rows; }],
  ['case 6 accept pathless uid 0', 'const chain = reply?.chain, seen = new Set();', 'const chain = reply?.chain?.map(row => row.uid === 0 && !row.path ? { ...row, path: "/usr/bin/login" } : row), seen = new Set();',
    () => { const rows = rowsFor(); rows[4].path = null; return rows; }],
  ['case 9 restore comm shortcut', 'const paths = new Map(), mapped = new Set(rows.map(row => row.pid));',
    'const paths = new Map(rows.filter(row => row.command === "/bin/zsh").map(row => [row.pid, row.command])), mapped = new Set(rows.filter(row => !paths.has(row.pid)).map(row => row.pid));', null],
  ['case 10 root login pass-through', 'path: row.path, ...classification ??', 'path: row.path, ...row.uid === 0 && row.command === "login" ? { kind: "non-app" } : classification ??',
    () => { const rows = rowsFor(['/fixture/server', '/Applications/RootTerm.app/Contents/MacOS/RootTerm']); Object.assign(rows[1], { uid: 0, command: 'login' }); return rows; }],
  ['case 11 stop at login', 'return { pid: row.pid, ppid: row.ppid, path: row.path, ...classification ?? { bundleId: null } };',
    'return { pid: row.pid, ppid: row.ppid, path: row.path, ...classification ?? { bundleId: null } };', null],
  ['case 12 remove row zero binding', '(index === 0 && (row.pid !== pid || row.ppid !== ppid)) ||', '',
    () => { const rows = rowsFor(); rows[0].pid = 999; return rows; }],
  ['case 12 remove contiguity', '(index > 0 && row.pid !== chain[index - 1].ppid) ||', '',
    () => { const rows = rowsFor(); rows[2].pid = 777; return rows; }],
  ['case 16 per-step timeout', 'const started = now(), left = ancestryBudget(now);', 'const started = now(), left = () => 3000;', () => rowsFor()],
]) test(`GANC1 mutant: ${name}`, async t => {
  if (name.includes('restore comm')) {
    const mod = await mutant(from, to), chain = rowsFor(['/fixture/server', '/Applications/Evil.app/Contents/MacOS/Evil']); chain[1].command = '/bin/zsh';
    const run = (file, args) => file === '/bin/ps' ? chain.map(row => `${row.pid} ${row.ppid} ${row.command}\n`).join('')
      : file === '/usr/sbin/lsof' ? args[2].split(',').map(pid => `p${pid}\nn${chain.find(row => row.pid === +pid).path}\n`).join('') : 'test.evil';
    assert.equal(macProcessAncestry({ pid: 900, run })[1].bundleId, 'test.evil');
    assert.equal(mod.macProcessAncestry({ pid: 900, run })[1].bundleId, undefined); return;
  }
  if (name.includes('stop at login')) {
    for (const stop of ['row.path === "/usr/bin/login"', 'row.uid === 0']) {
      const mod = await mutant('const rows = chain.map(row => {',
        `const rows = chain.slice(0, chain.findIndex(row => ${stop}) + 1).map(row => {`);
      await assert.rejects(assertCase11(t, mod.macHostProcessAncestry), { code: 'ERR_ASSERTION' });
    } return;
  }
  const mod = await mutant(from, to);
  if (name.startsWith('case 6')) {
    await assert.rejects(assertCase6(mod.macHostProcessAncestry), error => {
      assert.equal(error.code, 'ERR_ASSERTION'); assert.match(error.message, /Missing expected rejection/); return true;
    }); return;
  }
  const chain = make();
  const h = helper({ chain, walker: mod.macHostProcessAncestry, ...name.includes('per-step') ? { helperMs: 2998, plistMs: 4 } : {} });
  if (rejects) await assert.rejects(h.walk(), /ANCESTRY_UNAVAILABLE/, 'remaining chain guard also catches the filter mutant');
  else {
    const result = await h.walk();
    if (name.includes('root login')) assert.equal(result[1].bundleId, undefined);
    else assert.ok(result.length > 0, 'the corresponding refusal assertion would fail');
  }
});

test('GANC1 case 14 mutant: error stdout plus a comm repair admits the partial scan', async () => {
  const source = "const output = String(run('/usr/sbin/lsof', ['-a', '-p', [...mapped].join(','), '-d', 'txt', '-Fn'],\n    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: left(), stdio: ['ignore', 'pipe', 'ignore'] }));";
  const mod = await mutant([
    [source, "let output; try { output = String(run('/usr/sbin/lsof', ['-a', '-p', [...mapped].join(','), '-d', 'txt', '-Fn'],\n    { killSignal: 'SIGKILL', encoding: 'utf8', timeout: left(), stdio: ['ignore', 'pipe', 'ignore'] })); } catch (error) { output = error.stdout; }"],
    ['  return paths;\n}\nexport function macProcessAncestry', '  for (const row of rows) if (!paths.has(row.pid)) paths.set(row.pid, row.command);\n  return paths;\n}\nexport function macProcessAncestry'],
  ]);
  const chain = rowsFor(); chain[4].command = '/usr/bin/login';
  const stdout = chain.filter(row => row.path !== '/usr/bin/login').map(row => `p${row.pid}\nn${row.path}\n`).join('');
  const h = helper({ chain, advertised: false, walker: mod.macHostProcessAncestry,
    scanError: Object.assign(Error('lsof exit 1'), { status: 1, stdout }) });
  assert.equal((await h.walk()).length, 6, 'the partial-scan refusal assertion detects this mutant');
});

test('GANC1 case 17 mutant: missing batch rows trigger forbidden per-pid lsof', async () => {
  const mod = await mutant('  return paths;\n}\nexport function macProcessAncestry',
    `  for (const row of rows) if (!paths.has(row.pid)) {
      paths.set(row.pid, /^n(.+)$/m.exec(run('/usr/sbin/lsof', ['-a', '-p', String(row.pid), '-d', 'txt', '-Fn'],
        { killSignal: 'SIGKILL', encoding: 'utf8', timeout: left(), stdio: ['ignore', 'pipe', 'ignore'] }))?.[1]);
    }
  return paths;
}
export function macProcessAncestry`);
  const paths = ['/fixture/server', '/usr/bin/login'], scans = [];
  const run = (file, args) => {
    if (file === '/bin/ps') return '900 899 /fixture/server\n899 1 /usr/bin/login\n';
    assert.equal(file, '/usr/sbin/lsof'); scans.push(args[2]);
    return args[2].includes(',') ? `p900\nn${paths[0]}\n` : `p899\nn${paths[1]}\n`;
  };
  assert.throws(() => macProcessAncestry({ pid: 900, run }), /ANCESTRY_UNAVAILABLE/); assert.deepEqual(scans, ['900,899']); scans.length = 0;
  assert.equal(mod.macProcessAncestry({ pid: 900, run }).length, 2); assert.deepEqual(scans, ['900,899', '899']);
});

async function helloOracle(t, walker = macHostProcessAncestry, { delay = 40, old = false, deadline = false } = {}) {
  const chain = rowsFor(['/fixture/server', '/fixture/host']);
  const requests = [], spawns = [], timers = new Set();
  const build = 'b'.repeat(64);
  let peers = 0;
  const client = createMacDriverClient({ platform: 'darwin', diagnostics() {}, prepare: async () => ({ status: 'ready', build,
    spawn({ nonce }) {
      peers++;
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.stdin = new Writable({ write(bytes, _encoding, done) {
        const request = JSON.parse(bytes); requests.push(request); done();
        const result = request.method === 'ping' ? { protocol: request.protocol, apiVersion: 2, build,
          methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, ...old ? [] : ['driverProcessChain']] } : { chain };
        const timer = setTimeout(() => {
          timers.delete(timer);
          child.stdout.write(JSON.stringify({ protocol: request.protocol, platform: 'darwin', nonce,
            id: request.id, ok: true, result }) + '\n');
        }, request.method === 'ping' ? delay : 0);
        timers.add(timer);
      } });
      child.kill = () => { for (const timer of timers) clearTimeout(timer); timers.clear(); queueMicrotask(() => child.emit('close')); return true; };
      return child;
    } }) });
  t.after(() => client.close());
  const run = (file, _args, options) => {
    spawns.push({ file, timeout: options.timeout });
    if (file === '/bin/ps') return chain.map(row => `${row.pid} ${row.ppid} ${row.path}\n`).join('');
    assert.equal(file, '/usr/sbin/lsof');
    return chain.map(row => `p${row.pid}\nn${row.path}\n`).join('');
  };
  for (let generation = 0; generation < (deadline ? 1 : 2); generation++) {
    if (generation) await client.restart();
    const before = spawns.length, began = performance.now(), reports = [];
    const lookup = walker({ driver: client, pid: 900, ppid: 899, run, onLookup: report => reports.push(report) });
    if (deadline) {
      await assert.rejects(lookup, error => error.code === 'DEADLINE_EXCEEDED' || /ANCESTRY_UNAVAILABLE/.test(error.message));
      assert.ok(performance.now() - began >= 2700 && performance.now() - began < 4000, 'hello belongs to the 3000 ms lookup budget');
      assert.equal(reports.at(-1).deadline, 'exceeded');
      assert.equal(spawns.length, before, 'expired hello cannot choose fallback');
    } else {
      assert.deepEqual((await lookup).map(row => row.path), chain.map(row => row.path));
      assert.equal(spawns.length - before, old ? 2 : 0, 'hello selects the advertised route without a stale supports snapshot');
      assert.equal(reports.length, 1);
    }
  }
  if (!deadline) {
    assert.equal(peers, 2, 'cold and restarted helper generations are tested');
    assert.equal(requests.filter(row => row.method === 'driverProcessChain').length, old ? 0 : 2);
  }
}
test('GINT16 ancestry awaits a delayed cold and restarted real-client hello', t => helloOracle(t));
test('GINT16 an older hello selects the strict fallback after startup', t => helloOracle(t, macHostProcessAncestry, { old: true }));
test('GINT16 slow hello cannot reset the ancestry deadline', { timeout: 10000 }, t => helloOracle(t, macHostProcessAncestry, { delay: 4500, deadline: true }));
test('GINT16 snapshot-route mutant fails the same restarted-client oracle', async t => {
  const broken = await mutant("    const hello = await request('ping', {});", "    if (!driver.supports('driverProcessChain')) return fallback();\n    const hello = await request('ping', {});");
  await assert.rejects(helloOracle(t, broken.macHostProcessAncestry), error => {
    assert.equal(error.code, 'ERR_ASSERTION'); assert.match(error.message, /hello selects the advertised route/); return true;
  });
});

test('GINT16 fallback child calls share the time already spent on hello', async () => {
  const h = helper({ advertised: false, helloMs: 2900 });
  await assert.rejects(h.walk(), /ANCESTRY_UNAVAILABLE/);
  assert.deepEqual(h.calls.filter(row => row.file).map(row => [row.file, row.options.timeout]),
    [['/bin/ps', 100], ['/usr/sbin/lsof', 80]]);
  assert.equal(h.reports[0].deadline, 'exceeded');
  const expired = helper({ advertised: false, helloMs: 3000 });
  await assert.rejects(expired.walk(), /ANCESTRY_UNAVAILABLE/);
  assert.equal(expired.calls.filter(row => row.file).length, 0);
});
test('GINT16 a fresh fallback budget mutant fails the remaining-time oracle', async () => {
  const broken = await mutant('pid, run, now, budgetMs: left(), readBundleId,', 'pid, run, now, budgetMs: 3000, readBundleId,');
  const h = helper({ advertised: false, helloMs: 2900, walker: broken.macHostProcessAncestry });
  await assert.rejects(h.walk(), /ANCESTRY_UNAVAILABLE/);
  assert.throws(() => assert.deepEqual(h.calls.filter(row => row.file).map(row => [row.file, row.options.timeout]),
    [['/bin/ps', 100], ['/usr/sbin/lsof', 80]]), { code: 'ERR_ASSERTION' });
});
