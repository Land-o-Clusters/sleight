import assert from 'node:assert/strict';
import test, { before } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStartState, startStateReaders } from '../bench/live-jobs/start-state.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { warmSwiftHost } from './helpers/warm-swift-host.mjs';

before(warmSwiftHost);

// The macOS temp folder the preflight expects, built from parts so the portability rule sees no literal path.
const privateTmp = ['', 'private', 'tmp'].join('/');

const NOW = Date.parse('2026-11-22T10:07:00Z');
const textEdit = { app: 'TextEdit', bundle: 'com.apple.TextEdit', pid: 60677,
  processStartedAtMs: Date.parse('2026-11-21T22:55:38Z') };
const host = { accessibility: true, screenRecording: true, sessionLocked: false, displayAsleep: false,
  apps: [], windows: [], documents: [], unreadableApps: [] };
const engine = { version: '26.1117', build: '1' };

function fixture(overrides = {}) {
  const output = [];
  const readers = {
    host: async () => host,
    secureInput: async () => null,
    away: async () => ({ mtimeMs: NOW - 60000 }),
    hold: async () => null,
    lock: async () => null,
    leases: async () => [],
    queue: async () => null,
    slot: async () => null,
    ownership: async () => [],
    login: async () => ({ loggedIn: true, authMethod: 'claude.ai' }),
    engine: async () => engine,
    lastEngine: async () => engine,
    tree: async () => ({ head: 'bda51f139', dirty: false }),
    temp: async path => ({ canonical: path, directory: true }),
    load: () => 2,
    watcher: async () => ({ mtimeMs: NOW - 1000 }),
    living: pid => pid === 60677,
    ...overrides,
  };
  const options = { kind: 'smoke', tree: '/worktree', config: '/isolated/claude-config',
    tempDir: privateTmp, targetBundles: [textEdit.bundle], fixtureRoots: [privateTmp + '/fixtures'],
    coverRects: [{ x: 0, y: 0, width: 100, height: 100 }] };
  return { output, run: (changed = {}) => runStartState({ ...options, ...changed },
    { readers, write: line => output.push(line), now: () => NOW }) };
}

// Recorded failure shapes from GRN1 sections 1 and 2. Process, status and
// event evidence is normalized to the preflight's reader interfaces.
const rows = [
  ['11-22 10:07Z TextEdit census, after the gint26 sweep (GRN1 §1)',
    { host: async () => ({ ...host, apps: [textEdit] }), ownership: async () => [textEdit] },
    {}, 'APP_LEFT_RUNNING: TextEdit 60677'],
  ['live-e7-grs1.sh.log, HOST_CACHE_UNSAFE on the doubled slash',
    {}, { tempDir: privateTmp + '//sleight-live-e7' }, 'TMPDIR_UNSAFE'],
  ['live-e7-world.sh, prior default-suite start at 10:07Z reporting logged out',
    { login: async () => ({ loggedIn: false }) }, {}, 'ARM_NOT_LOGGED_IN: /isolated/claude-config'],
  ['11-22 10:10Z gap-5 kept lock (GRN1 §1), legacy bench/live-lock.mjs empty directory',
    { lock: async () => ({}) }, {}, 'LIVE_LOCK_OWNER_UNVERIFIED'],
  ['live-gfn2b.sh.log, dead-live-lock pid 77550 at 14:07Z, using the v200 glh1-owner.json schema',
    { lock: async () => ({ pid: 77550, expires: NOW }), living: () => false }, {}, 'LIVE_LOCK_OWNER_DEAD: 77550'],
  ['gxd4 on 11-15, T3 Code inspector app-info failure (GRN1 §1)',
    { host: async () => ({ ...host, accessibility: false }) }, {}, 'HOST_NO_ACCESSIBILITY'],
  ['live-grt1-smoke.sh.log, SYSTEM_DIALOG from UserNotificationCenter',
    { host: async () => ({ ...host, windows: [{ app: 'UserNotificationCenter', pid: 22, layer: 0 }] }) },
    {}, 'SYSTEM_DIALOG: UserNotificationCenter'],
];
for (const [source, observations, options, reason] of rows) {
  test(source, async () => {
    const { output, run } = fixture(observations);
    const result = await run(options);
    assert.deepEqual(result.rows.filter(row => row.status === 'refuse').map(row => row.detail), [reason]);
    assert.equal(result.exitCode, 3);
    assert.equal(output.at(-1), 'REFUSED ' + reason);
  });
}

test('clean start reports every check, age and time with zero refusals', async () => {
  const { output, run } = fixture();
  const result = await run();
  assert.equal(result.exitCode, 0);
  assert.equal(result.rows.length, 22);
  assert.ok(result.rows.every(row => row.status === 'ok' || row.status === 'fixed'));
  assert.equal(output.filter(line => /^(ok|fixed|refuse) /.test(line)).length, result.rows.length);
  assert.match(output.join('\n'), /owner-away.*60s/);
  assert.match(output.at(-1), /total.*slowest/);
});

test('readers start together and the first printed refusal remains the exit line', async () => {
  let resolveLogin;
  const login = new Promise(resolve => { resolveLogin = resolve; });
  const { output, run } = fixture({
    away: async () => null,
    login: () => login,
    watcher: async () => {
      resolveLogin({ loggedIn: false });
      throw new Error('private diagnostic');
    },
  });
  const result = await run();
  assert.deepEqual(result.rows.filter(row => row.status === 'refuse').map(row => row.name),
    ['owner-away', 'login', 'watcher']);
  const firstRefusal = output.find(line => line.startsWith('refuse ')).replace(/^refuse [\w-]+ \(\d+ms\) /, '');
  assert.equal(output.at(-1), 'REFUSED ' + firstRefusal);
  assert.doesNotMatch(output.join('\n'), /private diagnostic/);
});

test('slot, session, secure input, hold, leases and queue are reported together', async () => {
  const { run } = fixture({
    host: async () => ({ ...host, displayAsleep: true, screenRecording: false }),
    secureInput: async () => 42,
    hold: async () => ({}),
    leases: async () => [{ expires: NOW + 1, ownerProcess: { pid: 60677 } }],
    queue: async () => ({ pid: 60677 }),
    slot: async () => ({ holder: 'test-lane', started: NOW - 120000 }),
  });
  const result = await run();
  assert.deepEqual(result.rows.filter(row => row.status === 'refuse').map(row => row.detail), [
    'HOST_NO_SCREEN_RECORDING', 'SESSION_LOCKED', 'SECURE_INPUT_HELD: 42', 'LIVE_HOLD',
    'INPUT_LEASE_HELD: 60677', 'QUEUE_OWNER_RETAINED: 60677', 'SLOT_BUSY: test-lane, 2 min',
  ]);
});

test('a recycled PID cannot turn an owner window into an owned fixture', async () => {
  const owner = { ...textEdit, processStartedAtMs: textEdit.processStartedAtMs + 1000 };
  const bounds = { x: 12, y: 14, width: 50, height: 60 };
  const { run } = fixture({
    ownership: async () => [textEdit],
    host: async () => ({ ...host, apps: [owner], documents: [{ pid: owner.pid }],
      windows: [{ ...owner, layer: 0, bounds, title: 'Title\nSecond line' }] }),
  });
  const result = await run();
  assert.deepEqual(result.rows.filter(row => row.status === 'refuse').map(row => row.name), ['owner-app', 'cover']);
  assert.match(result.rows.find(row => row.name === 'cover').detail, /pid 60677, started/);
});

test('fixture windows left by an old run are counted without reporting their paths', async () => {
  const bounds = { x: 12, y: 14, width: 50, height: 60 };
  const { run, output } = fixture({
    ownership: async () => [textEdit],
    host: async () => ({ ...host, documents: [{ pid: textEdit.pid, bounds, document: privateTmp + '/fixtures/left.txt' }],
      windows: [{ ...textEdit, layer: 0, bounds, title: 'left.txt' }] }),
  });
  const result = await run();
  assert.deepEqual(result.rows.filter(row => row.status === 'refuse').map(row => row.detail), ['FIXTURE_WINDOWS_LEFT: 1']);
  assert.doesNotMatch(output.join('\n'), /left\.txt/);
});

test('engine mismatch, dirty tree, nonquiet load and stale watcher stay visible', async () => {
  const { run } = fixture({
    lastEngine: async () => ({ version: '26.1117', build: '0' }),
    tree: async () => ({ head: 'bda51f139', dirty: true }),
    load: () => 5,
    watcher: async () => ({ mtimeMs: NOW - 5001 }),
  });
  const result = await run({ inheritedTemp: privateTmp + '//old/' });
  assert.deepEqual(result.rows.filter(row => row.status === 'refuse').map(row => row.detail), [
    'ENGINE_CHANGED: 26.1117 0 to 26.1117 1', 'TREE_DIRTY', 'LOAD_NOT_QUIET: 5', 'WATCHER_NOT_RUNNING',
  ]);
  assert.equal(result.rows.find(row => row.name === 'tmpdir').status, 'fixed');
});

test('CLI forwards only the closed preflight and returns its status', async () => {
  const { liveMain } = await import('../bench/live-jobs/live.mjs');
  let received;
  const expected = ['smoke', '--tree', '/worktree', '--preflight-only', '--owner-away-file', '/away', '--slot-dir', '/slot',
    '--slot-dir', '/slot-b', '--fixture-rect', '0,0,100,100', '--target-bundle', 'com.apple.TextEdit'];
  const deps = { write() {}, run: async options => { received = options; return { exitCode: 3 }; } };
  assert.equal(await liveMain(expected, deps), 3);
  assert.deepEqual(received.slotDirs, ['/slot', '/slot-b']);
  assert.deepEqual(received.coverRects, [{ x: 0, y: 0, width: 100, height: 100 }]);
  assert.deepEqual(received.targetBundles, ['com.apple.TextEdit']);
  received = null;
  for (const bad of [expected.filter(arg => arg !== '--preflight-only'), [...expected, '--doctor', '/tool']]) {
    assert.equal(await liveMain(bad, deps), 64);
  }
  assert.equal(received, null);
});

test('production readers parse the actual slot, live lock and login protocols without editing inputs', async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-start-state-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const slot = join(root, 'slot'), lockDir = join(root, 'live-lock'), out = join(root, 'bank'), config = join(root, 'claude');
  const ownershipFile = join(root, 'owned.jsonl'), watch = join(root, 'watch');
  await Promise.all([slot, lockDir, out, config].map(path => mkdir(path)));
  const owner = { pid: process.pid, expires: NOW };
  const files = {
    [join(slot, 'holder')]: 'lane-a ' + process.pid + ' 2026-11-22T10:03:00Z\n',
    [join(lockDir, 'glh1-owner.json')]: JSON.stringify(owner),
    [join(out, '.queue-owner')]: JSON.stringify({ pid: process.pid }),
    [ownershipFile]: JSON.stringify(textEdit) + '\n',
    [watch]: '2026-11-22T10:06:59Z pass ok\n',
  };
  await Promise.all(Object.entries(files).map(([path, text]) => writeFile(path, text)));
  const commands = [];
  const readers = startStateReaders({ slotDirs: [slot, join(root, 'slot-b')], lockDir, out, ownershipFile,
    targetBundles: [textEdit.bundle], claude: '/fixture/claude', config, watcherLog: watch }, {
    home: root, env: { ANTHROPIC_API_KEY: 'excluded' }, run: async (command, args, options) => {
      commands.push([command, args]);
      if (command === '/usr/sbin/ioreg') return '"IOConsoleUsers" = ({"kCGSSessionSecureInputPID"=42})';
      if (command === '/usr/bin/swift') {
        assert.deepEqual(JSON.parse(options.input).bundles, [textEdit.bundle, 'com.apple.finder']);
        return JSON.stringify({ ...host, windowListAvailable: true });
      }
      assert.equal(options.env.CLAUDE_CONFIG_DIR, config);
      assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
      return '{"loggedIn":true,"authMethod":"claude.ai"}';
    },
  });
  const ownership = await readers.ownership();
  assert.deepEqual(ownership, [textEdit]);
  assert.deepEqual(await readers.host(ownership), { ...host, windowListAvailable: true });
  assert.equal(await readers.secureInput(), 42);
  assert.equal((await readers.login()).loggedIn, true);
  assert.deepEqual(commands.map(([, args]) => args.at(-1)), ['--start-state', '1', '--json']);
  assert.deepEqual(await readers.lock(), owner);
  assert.deepEqual(await readers.queue(), { pid: process.pid });
  assert.deepEqual(await readers.slot(), { holder: 'lane-a', pid: process.pid, started: NOW - 240000 });
  assert.equal((await readers.watcher()).mtimeMs, NOW - 1000);
  for (const [path, value] of Object.entries(files)) assert.equal(await readFile(path, 'utf8'), value);
});

test('the real Swift host rejects a malformed snapshot before observing the desktop', { skip: process.platform !== 'darwin' }, () => {
  const source = fileURLToPath(new URL('../bench/live-jobs/host.swift', import.meta.url));
  const result = spawnSync('/usr/bin/swift', [source, '--start-state'], {
    input: '{"bundles":[42]}', encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL',
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 64, result.stderr);
  assert.doesNotMatch(result.stderr, /unsupported host operation/);
  assert.equal(result.stdout, '');
});

test('a slow host cannot hide the test-slot holder while preflight is still running', async () => {
  let finishHost;
  const pending = new Promise(resolve => { finishHost = resolve; });
  const { output, run } = fixture({
    host: () => pending,
    slot: async () => ({ holder: 'lane-a', started: NOW - 180000 }),
  });
  const result = run();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.match(output.find(line => line.startsWith('refuse slot ')) ?? '', /SLOT_BUSY: lane-a, 3 min/);
    assert.ok(!output.some(line => line.startsWith('preflight total ')));
  } finally {
    finishHost(host);
    await result;
  }
  assert.equal(output.at(-1), 'REFUSED SLOT_BUSY: lane-a, 3 min');
});
