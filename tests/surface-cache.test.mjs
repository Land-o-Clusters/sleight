import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { selectSurfaces } from '../plugins/sleight/lib/legacy-engine/engine-config.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('client reply refresh ignores initialize and can be disposed before fallback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { firstClientCallRefresh } = await import('../plugins/sleight/lib/legacy-engine/surface-cache.mjs');
  let refreshes = 0;
  const observe = firstClientCallRefresh({ refresh() { refreshes++; } });
  observe.reply({ id: 1, result: { capabilities: {} } });
  assert.equal(refreshes, 0);
  observe.reply({ id: 2, result: { content: [] } });
  observe.reply({ id: 3, result: { content: [] } });
  t.mock.timers.tick(60001);
  assert.equal(refreshes, 1);
  const cancelled = firstClientCallRefresh({ refresh() { refreshes++; } });
  cancelled.dispose();
  t.mock.timers.tick(60001);
  cancelled.reply({ id: 4, result: { content: [] } });
  assert.equal(refreshes, 1);
});

function setup(t, discover) {
  const directory = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-surface-cache-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let now = 100000;
  const file = join(directory, 'extensions.json');
  const server = () => ({ command: 'engine', args: ['server'], version: '1', env: {} });
  return { file, server, time: value => { now = value; }, options: { file, now: () => now, discover } };
}

test('background inventory informs the next session for six hours and refreshes every session', async t => {
  let calls = 0;
  const f = setup(t, async () => { calls++; return [{ type: 'extension', metadata: { extensionInstanceId: 'connected' } }]; });
  const first = f.server(); const cache = selectSurfaces(first, {}, f.options);
  assert.equal(first.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  assert.equal(calls, 0);
  await cache.refresh();
  assert.equal(first.env.CUA_REPL_ENABLED_SURFACES, 'computer', 'session tool description stays fixed');
  assert.equal(JSON.parse(readFileSync(f.file)).checkedAt, 100000);
  f.time(100000 + 3 * 60 * 60 * 1000);
  const next = f.server(); const nextCache = selectSurfaces(next, {}, f.options);
  assert.equal(next.env.CUA_REPL_ENABLED_SURFACES, 'browser,computer');
  await Promise.all([nextCache.refresh(), nextCache.refresh()]); assert.equal(calls, 2);
  assert.equal(JSON.parse(readFileSync(f.file)).checkedAt, 100000 + 3 * 60 * 60 * 1000);
});

test('stale, future, malformed and other-engine caches cannot enable browser control', async t => {
  const f = setup(t, async () => [{ type: 'extension', metadata: { extensionInstanceId: 'connected' } }]);
  await selectSurfaces(f.server(), {}, f.options).refresh();
  const valid = JSON.parse(readFileSync(f.file));
  for (const change of [{ checkedAt: 100000 - 6 * 60 * 60 * 1000 }, { checkedAt: 100001 }, { connected: 'yes' }, { engine: 'different' }]) {
    writeFileSync(f.file, JSON.stringify({ ...valid, ...change }));
    const server = f.server(); selectSurfaces(server, {}, f.options);
    assert.equal(server.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  }
  writeFileSync(f.file, 'broken');
  const server = f.server(); selectSurfaces(server, {}, f.options);
  assert.equal(server.env.CUA_REPL_ENABLED_SURFACES, 'computer');
});

test('discovery and collection time count against the cache lifetime', async t => {
  const f = setup(t, async () => {
    f.time(100000 + 6 * 60 * 60 * 1000);
    return [{ type: 'extension', metadata: { extensionInstanceId: 'connected' } }];
  });
  await selectSurfaces(f.server(), {}, f.options).refresh();
  const server = f.server(); selectSurfaces(server, {}, f.options);
  assert.equal(server.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  assert.equal(JSON.parse(readFileSync(f.file)).checkedAt, 100000);
});

test('negative inventory stays computer-only, and shutdown cancels owned discovery', async t => {
  for (const inventory of [[], [{ type: 'iab' }], [{ type: 'extension' }]]) {
    const f = setup(t, async () => inventory);
    await selectSurfaces(f.server(), {}, f.options).refresh();
    const server = f.server(); selectSurfaces(server, {}, f.options);
    assert.equal(server.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  }
  const f = setup(t, (_server, { signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve([]), { once: true })));
  const cache = selectSurfaces(f.server(), {}, f.options);
  const refresh = cache.refresh(); await cache.close(); await refresh;
  assert.throws(() => readFileSync(f.file), { code: 'ENOENT' });
});

test('a newly connected extension refreshes a fresh negative for the following session', async t => {
  const f = setup(t, async () => []);
  await selectSurfaces(f.server(), {}, f.options).refresh();
  f.time(100001);
  const current = f.server();
  const cache = selectSurfaces(current, {}, { ...f.options, discover: async () => [{ type: 'extension', metadata: { extensionInstanceId: 'new' } }] });
  assert.equal(current.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  await cache.refresh();
  assert.equal(current.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  const next = f.server(); selectSurfaces(next, {}, f.options);
  assert.equal(next.env.CUA_REPL_ENABLED_SURFACES, 'browser,computer');
});

test('discovery failure neither creates a negative entry nor extends a previous result', async t => {
  const failure = setup(t, async () => { throw new Error('failed'); });
  await selectSurfaces(failure.server(), {}, failure.options).refresh();
  assert.equal(existsSync(failure.file), false);
  const f = setup(t, async () => [{ type: 'extension', metadata: { extensionInstanceId: 'connected' } }]);
  await selectSurfaces(f.server(), {}, f.options).refresh();
  const previous = readFileSync(f.file, 'utf8');
  f.time(100001);
  await selectSurfaces(f.server(), {}, { ...f.options, discover: async () => { throw new Error('timeout'); } }).refresh();
  assert.equal(readFileSync(f.file, 'utf8'), previous);
});

test('a late older discovery cannot overwrite the newer inventory', async t => {
  let completeOlder;
  const f = setup(t, () => new Promise(resolve => { completeOlder = resolve; }));
  const older = selectSurfaces(f.server(), {}, f.options).refresh();
  f.time(100001);
  await selectSurfaces(f.server(), {}, { ...f.options, discover: async () => [{ type: 'extension', metadata: { extensionInstanceId: 'connected' } }] }).refresh();
  completeOlder([]); await older;
  const inventory = JSON.parse(readFileSync(f.file));
  assert.equal(inventory.checkedAt, 100001);
  assert.equal(inventory.connected, true);
});

test('a publisher crash cannot leave future inventory refreshes locked out', async t => {
  const f = setup(t, async () => [{ type: 'extension', metadata: { extensionInstanceId: 'connected' } }]);
  mkdirSync(`${f.file}.publish`); // An abandoned directory from the earlier lock implementation.
  const code = `import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(process.argv[1]);
    db.exec('BEGIN IMMEDIATE'); process.exit(0);`;
  execFileSync(process.execPath, ['--input-type=module', '-e', code, `${f.file}.publish.sqlite`], { timeout: 60000, killSignal: 'SIGKILL' });
  await selectSurfaces(f.server(), {}, f.options).refresh();
  const next = f.server(); selectSurfaces(next, {}, f.options);
  assert.equal(next.env.CUA_REPL_ENABLED_SURFACES, 'browser,computer');
});

test('unsafe cache files fail closed without following links or reading special files', { skip: process.platform === 'win32' }, async t => {
  const f = setup(t, async () => [{ type: 'extension', metadata: { extensionInstanceId: 'connected' } }]);
  await selectSurfaces(f.server(), {}, f.options).refresh();
  const valid = readFileSync(f.file);
  const positive = `${f.file}.positive`; writeFileSync(positive, valid, { mode: 0o600 });
  for (const prepare of [
    () => symlinkSync(positive, f.file),
    () => writeFileSync(f.file, Buffer.alloc(2048)),
    () => { writeFileSync(f.file, valid); chmodSync(f.file, 0o666); },
    () => execFileSync('/usr/bin/mkfifo', [f.file], { timeout: 30000, killSignal: 'SIGKILL' }),
  ]) {
    rmSync(f.file, { force: true }); prepare();
    const server = f.server(); selectSurfaces(server, {}, f.options);
    assert.equal(server.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  }
});

test('a symlinked cache directory cannot supply or receive an inventory', async t => {
  const f = setup(t, async () => []);
  const link = `${f.file}.link`; symlinkSync(join(f.file, '..'), link, 'dir');
  const file = join(link, 'through-link.json');
  const server = f.server(); const cache = selectSurfaces(server, {}, { ...f.options, file });
  assert.equal(server.env.CUA_REPL_ENABLED_SURFACES, 'computer');
  await cache.refresh(); assert.equal(existsSync(file), false);
});
