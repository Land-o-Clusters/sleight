import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('GINT17 e: settings lock retries concurrent creation once only on ENOENT and validates the final descriptor',
  { skip: process.platform !== 'darwin', timeout: 300000 }, async t => {
    const bank = await realpath(trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gint17-lock-'))));
    t.after(() => rm(bank, { recursive: true, force: true }));
    const path = new URL('../plugins/sleight/lib/mac-driver/native/SealedSettings.swift', import.meta.url);
    const original = await readFile(path, 'utf8');
    const start = original.indexOf('    private func locked<'), end = original.indexOf('    private func publish(', start);
    assert.ok(start > 0 && end > start);
    // Swap only syscall transports inside the actual locked() body. All guard
    // predicates, retry decisions and directory identity checks stay production.
    const body = original.slice(start, end)
      .replaceAll('openat(fd, ".settings-lock",', 'gint17Open(fd, ".settings-lock",')
      .replace('fstat(lock, &st)', 'gint17Stat(lock, &st)')
      .replaceAll('flock(lock,', 'gint17Flock(lock,')
      .replace('fstatat(fd, ".settings-lock", &named,', 'gint17Named(fd, ".settings-lock", &named,');
    assert.equal((body.match(/gint17Open/g) ?? []).length, 2);
    const source = original.slice(0, start) + body + original.slice(end) + '\n' +
      await readFile(new URL('./fixtures/gint17-settings-lock.swift', import.meta.url), 'utf8');
    async function compile(name, from, to) {
      const swift = join(bank, name + '.swift'), binary = join(bank, name);
      let variant = source;
      if (from) {
        const at = source.indexOf('    private func locked<'), until = source.indexOf('    private func publish(', at);
        const lock = source.slice(at, until);
        assert.equal(lock.split(from).length, name === 'no-follow' ? 3 : 2, from);
        variant = source.slice(0, at) + lock.replaceAll(from, to) + source.slice(until);
      }
      await writeFile(swift, variant);
      const built = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
        { timeout: 240000, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 65536 });
      assert.equal(built.status, 0, built.stderr); return binary;
    }
    async function run(binary, scenario) {
      const root = await mkdtemp(join(bank, 'root-'));
      const out = spawnSync(binary, [root, scenario], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
      assert.equal(out.status, 0, out.stderr); assert.equal(out.stderr, ''); return JSON.parse(out.stdout);
    }
    const oracle = (row, scenario) => {
      const success = scenario === 'concurrent';
      assert.equal(row.entered, success, JSON.stringify(row));
      assert.equal(row.code, success ? 'ok' : 'SETTINGS_UNSAFE');
      if (scenario === 'symlink') assert.equal(row.lockOpened, false, 'the symlink target must never be opened, even if a later inode check would refuse');
      const immediate = ['access-denied', 'interrupted', 'loop-error'].includes(scenario);
      assert.equal(row.opens, immediate ? 1 : 2);
      assert.equal(row.creates, immediate ? 0 : 1);
      assert.equal(new Set(row.parents).size, 1); assert.equal(new Set(row.flags).size, 1);
      assert.deepEqual(row.modes, Array(row.opens).fill(0o600));
    };
    const binary = await compile('production');
    const scenarios = ['concurrent', 'twice-enoent', 'access-denied', 'interrupted', 'loop-error',
      'planted-file', 'symlink', 'owner', 'mode', 'fifo', 'nonregular-metadata', 'hardlink', 'stat-failed', 'flock-failed', 'named-failed', 'directory-replaced'];
    for (const scenario of scenarios) await t.test(scenario, async () => oracle(await run(binary, scenario), scenario));
    const retry = 'if lock < 0 && errno == ENOENT {';
    for (const [name, from, to, scenario] of [
      ['no-retry', retry, 'if false {', 'concurrent'],
      ['all-errors', retry, 'if lock < 0 {', 'access-denied'],
      ['unbounded-retry', retry, 'while lock < 0 && errno == ENOENT {', 'twice-enoent'],
      ['owner-check', 'st.st_uid == getuid(),\n            (st.st_mode', 'true,\n            (st.st_mode', 'owner'],
      ['mode-check', '(st.st_mode & 0o7777) == 0o600, gint17Flock', 'true, gint17Flock', 'mode'],
      ['named-inode', 'named.st_ino == st.st_ino, named.st_dev == st.st_dev else', 'true else', 'planted-file'],
      ['file-type', '(st.st_mode & S_IFMT) == S_IFREG, st.st_nlink == 1', 'true, st.st_nlink == 1', 'nonregular-metadata'],
      ['link-count', 'st.st_nlink == 1, st.st_uid == getuid(),\n            (st.st_mode', 'true, st.st_uid == getuid(),\n            (st.st_mode', 'hardlink'],
      ['no-follow', 'O_RDWR | O_CREAT | O_NOFOLLOW | O_NONBLOCK', 'O_RDWR | O_CREAT | O_NONBLOCK', 'symlink'],
      ['flock', 'gint17Flock(lock, LOCK_EX) == 0', 'true', 'flock-failed'],
      ['directory-identity', 'try unchangedDirectory(fd, root)', '/* mutant omits directory identity */', 'directory-replaced'],
    ]) await t.test(name + ' mutant violates the same lock oracle', async () => {
      const mutant = await compile(name, from, to), row = await run(mutant, scenario);
      assert.throws(() => oracle(row, scenario), assert.AssertionError);
      t.diagnostic('mutant=' + name + ' scenario=' + scenario + ' oracle=FAIL control=PASS');
    });
  });
