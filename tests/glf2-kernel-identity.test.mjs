// GLF2: the parent's target checks read the helper's kernel process facts once
// per dispatch instead of spawning ps and lsof. Every OS boundary is a fixture
// table; nothing here reads or drives a real process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMacSafety, loadMacAppPolicy, macProcessParents, macOwnHostPid, macKernelFacts } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

const APP = '/Applications/Fixture.app/Contents/MacOS/Fixture';
const HOME = ['', 'Users', 'fixture'].join('/'); // A fixture home path, not a real one.
const CACHE = `${HOME}/Library/Caches/sleight/turbo-host`;
const window = { windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.fixture', app: 'Fixture', title: 'Draft',
  identityVerified: true, onScreen: true, minimized: false, secureInput: false, focusedSecureField: false, focusedTextInput: true,
  windowSubrole: 'AXStandardWindow', bounds: { x: 0, y: 0, width: 100, height: 100 } };
const text = 'Window: "Draft", App: Fixture.\n0 standard window Draft\n\t1 button Press';
const binding = { windowId: '7', processStart: '1.2' };
const benign = { 42: { ppid: 1, command: APP, path: APP } };
const UID = process.getuid(); // A table row's uid defaults to this user's.

// ps and lsof as the parent calls them, answered from a pid table.
function spawnRun(table, spawns) {
  return (file, argv) => {
    spawns.push(file.split('/').at(-1));
    const pid = Number(argv[argv.indexOf('-p') + 1]), row = table()[pid];
    if (file === '/bin/ps' && argv.includes('ppid=')) {
      if (row?.ppid === undefined) throw Error('ps failed');
      return `${row.ppid}\n`;
    }
    if (file === '/bin/ps' && argv.includes('comm=')) return `${row?.command ?? ''}\n`;
    // lsof prints no txt row for another user's process.
    if (file === '/usr/sbin/lsof') return row?.path && (row.uid ?? UID) === UID ? `p${pid}\nftxt\nn${row.path}\n` : '';
    throw Error(`unexpected spawn ${file}`);
  };
}
// The helper's DriverProcessFacts walk over the same kind of table.
function kernelChain(table, pid) {
  const chain = [];
  for (let at = pid; at > 1; at = table[at].ppid) {
    if (table[at]?.ppid === undefined || chain.length >= 32) return null;
    chain.push({ pid: at, ppid: table[at].ppid, uid: table[at].uid ?? UID, path: table[at].path ?? null, command: table[at].command ?? null });
  }
  return chain;
}

// Both public listings go through the same getState reply. Answer any fallback
// from a separate table so that a missing check cannot pass by coincidence.
const listed = { id: 'test.fixture', name: 'Fixture', running: true, useCount: 0 };
function listingApp(pid, table) {
  const app = { ...listed, pid, processStart: '1.2' };
  if (table) app.process = { pid, processStart: app.processStart, chain: kernelChain(table, pid) };
  return app;
}
async function listing(method, apps, table = benign) {
  const spawns = [], run = spawnRun(() => table, spawns);
  const safety = createMacSafety({
    driver: { async request(name) { assert.equal(name, 'getState'); return { apps }; } },
    lease: { close() {} }, ancestry: () => [{ pid: 999, path: '/usr/libexec/fixture-host', bundleId: 'test.host' }],
    policy: await loadMacAppPolicy({ executable: pid => {
      spawns.push('lsof');
      return table[pid]?.path;
    } }),
    targetParents: (pid, budgetMs) => macProcessParents({ pid, run, budgetMs }),
    ownHostPid: macOwnHostPid({ run }), permissions: { app() {}, page() {}, sitesLimited: () => false },
  });
  try { return { result: await safety.request(method, {}), spawns }; }
  finally { await safety.close(); }
}

for (const method of ['getState', 'listApps']) {
  test(`speedfix20 ${method} keeps the public rows, policy errors and order with no ps or lsof`, async () => {
    const table = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [100000 + i, benign[42]]));
    table[100003] = { ...benign[42], path: '/Applications/kitty.app/Contents/MacOS/kitty' };
    table[100012] = { ...benign[42], uid: UID + 1, path: null };
    const rows = facts => Object.keys(table).map(pid => ({ ...listingApp(Number(pid), facts), id: 'test.app' + pid }));
    const before = await listing(method, rows(), table);
    assert.equal(before.result.apps.length, 118);
    assert.equal(before.result.errors.length, 1);
    assert.equal(before.spawns.length, 360);
    const after = await listing(method, rows(table), table);
    assert.deepEqual(after.result, before.result);
    assert.deepEqual(after.spawns, []);
  });
  test(`speedfix20 ${method} walks only missing facts and rejects wrong starts and broken chains`, async () => {
    const wrong = listingApp(42, benign);
    wrong.process.processStart = '9.9';
    const { result, spawns } = await listing(method, [wrong, listingApp(43, {}), listingApp(42, benign),
      listingApp(44), listingApp(45)], { 42: benign[42], 43: benign[42], 44: benign[42] });
    assert.deepEqual(result.apps, [listed, listed]);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(spawns, ['ps', 'ps', 'lsof', 'ps']);
  });
}

for (const [host, path] of Object.entries({
  Glide: `${CACHE}/mac-driver/glide-engine`, consent: `${CACHE}/consent-host`,
  authentication: '/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent',
})) for (const spoof of [false, true]) {
  test(`speedfix20 getState excludes ${host} ancestors by ${spoof ? 'path despite a spoofed command' : 'command alone'}`, async () => {
    const table = { 42: { ...benign[42], ppid: 77 }, 77: { ppid: 1, path: spoof ? path : APP, command: spoof ? APP : path } };
    const { result, spawns } = await listing('getState', [listingApp(42, table)]);
    assert.deepEqual(result, { apps: [], windows: [], errors: [] });
    assert.deepEqual(spawns, []);
  });
}

async function harness({ spawnTable = benign, kernelTable, resolveTable, approve = () => true } = {}) {
  const spawns = [], verifies = [], clicks = [], tables = { spawn: structuredClone(spawnTable), kernel: kernelTable && structuredClone(kernelTable) };
  const run = spawnRun(() => tables.spawn, spawns);
  let readId = 0;
  const driver = { ping: async () => ({ build: 'a'.repeat(64) }), async request(method, params, options) {
    if (method === 'inputGateState') return { enabled: true };
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: 42, processStart: '1.2',
      path: '/Applications/Fixture.app' }, windows: [structuredClone(window)],
      ...resolveTable && { process: listingApp(42, resolveTable).process } };
    if (method === 'verifyWindowIdentity') {
      verifies.push(method);
      const reply = { window: structuredClone(window) };
      if (tables.kernel) reply.process = { pid: 42, processStart: '1.2', chain: kernelChain(tables.kernel, 42) };
      return reply;
    }
    if (method === 'personState') return { token: 'person', personTookOver: false };
    if (method === 'getAXState') return { window: structuredClone(window), text, readId: ++readId, truncated: false };
    if (method === 'click') {
      await options?.beforeInput?.(); // The helper's last parent check before posting.
      clicks.push(method);
      return { window: structuredClone(window), delivery: 'sent-unverified' };
    }
    assert.fail(method);
  } };
  const safety = createMacSafety({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)),
    lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve,
    policy: await loadMacAppPolicy({ executable: (pid, timeout) =>
      /^n(.+)$/m.exec(run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'txt', '-Fn'], { timeout }))?.[1] }),
    targetParents: (pid, budgetMs) => macProcessParents({ pid, run, budgetMs }),
    ownHostPid: macOwnHostPid({ run }),
    ancestry: () => [{ pid: 999, path: '/usr/libexec/fixture-host', bundleId: 'test.host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  return { safety, spawns, verifies, tables, clicks };
}
const settle = promise => promise.then(result => ({ ok: true, timing: result?.timing }),
  error => ({ code: error.code, message: error.message }));

test('speedfix20 getApp uses resolution facts before the card and fresh window facts afterwards', async () => {
  const h = await harness({ resolveTable: benign, kernelTable: benign });
  try {
    const acquire = () => h.safety.request('getApp', { selector: 'Fixture' });
    const reply = await acquire();
    assert.equal(reply.text, text);
    assert.equal(Object.hasOwn(reply, 'process'), false);
    h.tables.kernel[42].path = `${CACHE}/consent-host`;
    await assert.rejects(acquire(), { code: 'OWN_HOST_REFUSED' });
    assert.equal(h.verifies.length, 2);
    assert.deepEqual(h.spawns, []);
  } finally { await h.safety.close(); }
});

for (const [label, resolveTable, code] of [
  ['unreadable chain', {}, 'ANCESTRY_UNAVAILABLE'],
  ['spoofed host', { 42: { ...benign[42], path: `${CACHE}/mac-driver/glide-engine` } }, 'OWN_HOST_REFUSED'],
  ['terminal', { 42: { ...benign[42], path: '/Applications/kitty.app/Contents/MacOS/kitty' } }, 'FORBIDDEN_TARGET'],
  ['other user', { 42: { ...benign[42], uid: UID + 1 } }, 'APP_POLICY_INVALID_METADATA'],
]) test(`speedfix20 getApp refuses ${label} before approval`, async () => {
  let cards = 0;
  const h = await harness({ resolveTable, kernelTable: benign, approve: () => { cards++; return true; } });
  try {
    await assert.rejects(h.safety.request('getApp', { selector: 'Fixture' }), { code });
    assert.equal(cards, 0);
    assert.deepEqual(h.verifies, []);
    assert.deepEqual(h.spawns, []);
  } finally { await h.safety.close(); }
});

test('speedfix20 getApp missing window facts force a new walk after approval', async () => {
  const h = await harness({ resolveTable: benign, approve: () => {
    h.tables.spawn[42].command = 'SecurityAgent';
    return true;
  } });
  try {
    await assert.rejects(h.safety.request('getApp', { selector: 'Fixture' }), { code: 'OWN_HOST_REFUSED' });
    assert.equal(h.verifies.length, 1);
    assert.deepEqual(h.spawns, ['ps', 'ps']);
  } finally { await h.safety.close(); }
});

async function outcome(options) {
  const h = await harness(options);
  try {
    const steps = [];
    for (const [method, params] of [['getApp', { selector: 'Fixture' }], ['click', { ...binding, readId: 1, args: [1] }],
      ['getAXState', binding]]) {
      const step = await settle(h.safety.request(method, params));
      delete step.timing;
      steps.push(step);
    }
    return steps;
  } finally { await h.safety.close(); }
}

// Each fact the old ps/lsof route refused on. The kernel side carries the
// fact while ps and lsof stay benign, so only the helper's facts can refuse.
const CASES = {
  'benign app': benign,
  'terminal executable (kitty)': { 42: { ppid: 1, command: APP, path: '/Applications/kitty.app/Contents/MacOS/kitty' } },
  'benign app (codex)': { 42: { ppid: 1, command: APP, path: '/Applications/Codex.app/Contents/MacOS/codex' } },
  'benign app (Claude Code versions executable)': { 42: { ppid: 1, command: APP, path: `${HOME}/.local/share/claude/versions/2.1.0` } },
  'unreadable executable': { 42: { ppid: 1, command: APP } },
  'consent host target name': { 42: { ppid: 1, command: `${CACHE}/consent-host`, path: APP } },
  'consent host parent': { 42: { ppid: 77, command: APP, path: APP }, 77: { ppid: 1, command: `${CACHE}/consent-host` } },
  'Glide engine parent': { 42: { ppid: 77, command: APP, path: APP }, 77: { ppid: 1, command: `${CACHE}/mac-driver/glide-engine` } },
  'SecurityAgent grandparent': { 42: { ppid: 77, command: APP, path: APP }, 77: { ppid: 78, command: '/bin/zsh' },
    78: { ppid: 1, command: '/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent' } },
  'unreadable parent': { 42: { command: APP, path: APP } },
  'unreadable name': { 42: { ppid: 1, path: APP } },
  // Only the target's own executable is policy input; lsof never read a parent's.
  'terminal executable under a shell': { 42: { ppid: 77, command: APP, path: '/Applications/kitty.app/Contents/MacOS/kitty' },
    77: { ppid: 1, command: '/bin/zsh', path: '/bin/zsh' } },
  "another user's target": { 42: { ppid: 1, command: APP, path: APP, uid: UID + 1 } },
  'benign app under a terminal-named parent': { 42: { ppid: 77, command: APP, path: APP },
    77: { ppid: 1, command: '/bin/zsh', path: '/Applications/kitty.app/Contents/MacOS/kitty' } },
};

for (const [name, table] of Object.entries(CASES)) test(`GLF2 kernel facts refuse exactly what ps and lsof refused: ${name}`, async t => {
  const spawned = await outcome({ spawnTable: table });
  const kernel = await outcome({ spawnTable: benign, kernelTable: table });
  assert.deepEqual(kernel, spawned);
  t.diagnostic(kernel.map(step => step.code ?? 'ok').join(' '));
  if (name.startsWith('benign app')) assert.ok(kernel.every(step => step.ok), JSON.stringify(kernel));
  else assert.equal(kernel[0].ok, undefined, `${name} was admitted: ${JSON.stringify(kernel)}`);
});

test('GLF2 a card-free action does not walk the process tree', async () => {
  const h = await harness({ kernelTable: benign });
  try {
    await h.safety.request('getApp', { selector: 'Fixture' });
    h.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args, noApprovalWait: true }) });
    const before = h.spawns.length;
    await h.safety.request('click', { ...binding, readId: 1, args: [1] });
    assert.equal(h.spawns.length, before);
    assert.deepEqual(h.clicks, ['click']);
  } finally { await h.safety.close(); }
});

test('GLF2 facts never carry across dispatches: each dispatch verifies and reads its own', async () => {
  const h = await harness({ kernelTable: benign });
  try {
    await h.safety.request('getApp', { selector: 'Fixture' });
    const verified = h.verifies.length;
    const click = () => settle(h.safety.request('click', { ...binding, readId: 1, args: [1] }, { cell: 'identity' }));
    assert.equal((await click()).ok, true);
    assert.equal(h.verifies.length, verified);
    h.tables.spawn[42].path = '/Applications/kitty.app/Contents/MacOS/kitty';
    const refused = await click();
    assert.equal(refused.ok, undefined, 'a stale verdict admitted the second dispatch');
    assert.equal(refused.code, 'FORBIDDEN_TARGET');
    assert.equal(h.verifies.length, verified);
    h.tables.spawn[42].path = APP;
    h.tables.kernel[42] = { ppid: 77, command: APP, path: APP };
    h.tables.kernel[77] = { ppid: 1, command: `${CACHE}/consent-host` };
    // A second getApp has no approval wait: its pre-verify spawned verdict
    // (benign ps) must give way to the verified kernel facts.
    assert.equal((await settle(h.safety.request('getApp', { selector: 'Fixture' }))).code, 'OWN_HOST_REFUSED');
  } finally { await h.safety.close(); }
});

test('GLF2 an unreadable kernel name refuses even when the own-host seam would allow it', async () => {
  const facts = { pid: 42, processStart: '1.2', chain: [{ pid: 42, ppid: 1, uid: UID, path: APP, command: null }] };
  const driver = { async request(method) {
    if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: 42, processStart: '1.2',
      path: '/Applications/Fixture.app' }, windows: [structuredClone(window)] };
    if (method === 'verifyWindowIdentity') return { window: structuredClone(window), process: facts };
    assert.fail(method);
  } };
  const safety = createMacSafety({ driver, lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1], ownHostPid: () => false,
    ancestry: () => [{ pid: 999, path: '/usr/libexec/fixture-host', bundleId: 'test.host' }],
    permissions: { app() {}, page() {}, sitesLimited: () => false } });
  try { assert.equal((await settle(safety.request('getApp', { selector: 'Fixture' }))).code, 'ANCESTRY_UNAVAILABLE'); }
  finally { await safety.close(); }
});

test('GLF2 kernel facts validate their shape and fail closed', () => {
  const row = (pid, ppid, extra = {}) => ({ pid, ppid, uid: UID, path: APP, command: APP, ...extra });
  const facts = chain => macKernelFacts({ pid: 42, processStart: '1.2', chain }, window);
  assert.equal(macKernelFacts(undefined, window), undefined);
  for (const value of [null, [], { pid: 43, processStart: '1.2', chain: [row(43, 1)] }, { pid: 42, processStart: '9.9', chain: [row(42, 1)] }])
    assert.throws(() => macKernelFacts(value, window), { code: 'DRIVER_PROTOCOL' });
  assert.deepEqual(facts([row(42, 77), row(77, 1, { command: ' /bin/zsh \n' })]),
    { pid: 42, processStart: '1.2', executablePath: APP,
      chain: [{ pid: 42, command: APP, path: APP }, { pid: 77, command: '/bin/zsh', path: APP }] });
  assert.equal(facts([row(42, 1, { path: null })]).executablePath, null);
  // Another user's target keeps no executable path, as lsof read none.
  assert.equal(facts([row(42, 1, { uid: UID + 1 })]).executablePath, null);
  assert.equal(facts([row(42, 77), row(77, 1, { uid: 0 })]).executablePath, APP);
  for (const chain of [null, [], [row(43, 1)], [row(42, 77)], [row(42, 77), row(78, 1)], [row(42, 77), row(77, 42), row(42, 1)],
    [row(42, 0)], [row(42, 1), row(1, 1)], [row(42, 1, { command: 7 })], [row(42, 1, { path: {} })],
    [row(42, 1, { uid: undefined })], [row(42, 1, { uid: -1 })], [row(42, 77), row(77, 1, { uid: '0' })],
    Array.from({ length: 33 }, (_, at) => row(42 + at, at === 32 ? 1 : 43 + at))])
    assert.equal(facts(chain).unavailable, true, JSON.stringify(chain)?.slice(0, 80));
});

test('GLF2 own-host check spawns ps only without a kernel name', () => {
  const spawns = [];
  const check = macOwnHostPid({ run: spawnRun(() => ({ 5: { command: `${CACHE}/consent-host` } }), spawns), owned: pid => pid === 9 });
  assert.equal(check(5, 1000, APP), false);
  assert.equal(check(9, 1000, APP), APP);
  assert.equal(check(5, 1000, `  ${CACHE}/consent-host\n`), `${CACHE}/consent-host`);
  assert.deepEqual(spawns, []);
  assert.equal(check(5, 1000), `${CACHE}/consent-host`);
  assert.deepEqual(spawns, ['ps']);
  assert.throws(() => check(5, 1000, ' '), /ANCESTRY_UNAVAILABLE/);
});

// A wait inside beforeAction (a payment or approval card) must not leave the
// pre-wait facts in force: the target execs a terminal during the card.
test('GLF2 a process that execs a terminal during a policy wait receives no input', async () => {
  const h = await harness({ kernelTable: benign });
  try {
    await h.safety.request('getApp', { selector: 'Fixture' });
    const verified = h.verifies.length;
    h.safety.setPolicy({ checkPause() {}, beforeAction: async ({ args }) => {
      h.tables.spawn[42].path = '/Applications/kitty.app/Contents/MacOS/kitty';
      return { args };
    } });
    const refused = await settle(h.safety.request('click', { ...binding, readId: 1, args: [1] }));
    assert.equal(refused.code, 'FORBIDDEN_TARGET');
    assert.deepEqual(h.clicks, [], 'input was sent on pre-wait facts');
    assert.equal(h.verifies.length, verified, 'no window recheck');
  } finally { await h.safety.close(); }
});

// Beyond ps: the kernel exec path is checked too, so argv[0] cannot hide an
// own host. ps alone admitted these; the kernel route refuses them.
for (const [name, table] of Object.entries({
  'consent host with a spoofed argv[0]': { 42: { ppid: 1, command: APP, path: `${CACHE}/consent-host` } },
  'SecurityAgent parent with a shell argv[0]': { 42: { ppid: 77, command: APP, path: APP },
    77: { ppid: 1, command: '-zsh', path: '/System/Library/Frameworks/Security.framework/Versions/A/MachServices/SecurityAgent.bundle/Contents/MacOS/SecurityAgent' } },
})) test(`GLF2 own-host check reads the kernel exec path: ${name}`, async () => {
  const spawned = await outcome({ spawnTable: table });
  assert.notEqual(spawned[0].code, 'OWN_HOST_REFUSED', 'ps alone already refused this, so the case tests nothing');
  const kernel = await outcome({ spawnTable: benign, kernelTable: table });
  assert.equal(kernel[0].code, 'OWN_HOST_REFUSED', JSON.stringify(kernel));
});
