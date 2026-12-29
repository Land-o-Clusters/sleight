import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { closeFixtures, openFixture, retryFixtureCleanup } from '../bench/real-fixture.mjs';

function fixtures(t) {
  const root = realpathSync(registerTemp(t, mkdtempSync(join(tmpdir(), 'wordclean20-'))));
  const recovery = join(root, 'AutoRecovery');
  mkdirSync(recovery);
  function make(nonce) {
    const fixtureRoot = join(root, 'sleight-bench'), dir = join(fixtureRoot, 'stamp', 'sleight-word-memo-' + nonce);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const officePath = join(dir, 'Memo-' + nonce + '.docx');
    writeFileSync(officePath, 'fixture', { mode: 0o600 });
    return { fixtureRoot, dir, officePath, nonce, ownerAway: true };
  }
  return { recovery, first: make('12345678'), next: make('abcdef12') };
}

test('only exact AutoRecovery names of a prior registered Word slot are retired', async t => {
  const { prepareWordRecovery } = await import('../bench/word-recovery.mjs');
  const { recovery, first, next } = fixtures(t);
  prepareWordRecovery(first, recovery);
  const names = ['AutoRecovery save of Memo-12345678.docx', 'AutoRecovery save of Memo-12345678',
    'AutoRecovery save of Normal.dotm', 'AutoRecovery save of Memo-11111111.docx', 'AutoRecovery save of Memo-12345678.docx.bak'];
  for (const name of names) writeFileSync(join(recovery, name), '');
  prepareWordRecovery(next, recovery);
  assert.deepEqual(names.map(name => existsSync(join(recovery, name))), [false, false, true, true, true]);
});

// The runner passes the temp folder as macOS prints it: /var/..., a link to /private/var/... .
test('a fixture folder reached through a link is proved and recorded by its real path', async t => {
  const { prepareWordRecovery } = await import('../bench/word-recovery.mjs');
  const { recovery, first, next } = fixtures(t);
  const root = join(first.fixtureRoot, '..'), linked = join(root, 'linked');
  symlinkSync(first.fixtureRoot, linked);
  const through = item => ({ ...item, fixtureRoot: linked, dir: item.dir.replace(item.fixtureRoot, linked),
    officePath: item.officePath.replace(item.fixtureRoot, linked) });
  prepareWordRecovery(through(first), recovery);
  assert.deepEqual(JSON.parse(readFileSync(join(first.fixtureRoot, '.word-recovery.json'), 'utf8')), { target: first.officePath });
  const file = join(recovery, 'AutoRecovery save of Memo-12345678.docx');
  writeFileSync(file, '');
  prepareWordRecovery(through(next), recovery);
  assert.ok(!existsSync(file));
});

for (const kind of ['collision', 'link', 'outside', 'unknown name']) test('Word recovery refuses ' + kind, async t => {
  const { prepareWordRecovery } = await import('../bench/word-recovery.mjs');
  const { recovery, first, next } = fixtures(t);
  const file = join(recovery, 'AutoRecovery save of Memo-12345678.docx');
  if (kind === 'collision') writeFileSync(file, '');
  if (kind === 'link') { prepareWordRecovery(first, recovery); symlinkSync(next.officePath, file); }
  if (kind === 'outside') first.officePath = next.officePath;
  if (kind === 'unknown name') { first.officePath = join(first.dir, 'Normal.dotm'); writeFileSync(first.officePath, ''); }
  assert.throws(() => prepareWordRecovery(kind === 'link' ? next : first, recovery), /Word/);
  if (kind === 'collision' || kind === 'link') assert.ok(existsSync(file));
  assert.ok(existsSync(next.officePath));
});

test('Word leaves an older exact match and an ambiguous pair untouched', async t => {
  const { prepareWordRecovery } = await import('../bench/word-recovery.mjs');
  const { recovery, first, next } = fixtures(t);
  prepareWordRecovery(first, recovery);
  const stem = join(recovery, 'AutoRecovery save of Memo-12345678');
  writeFileSync(stem + '.docx', '');
  writeFileSync(stem, '');
  utimesSync(stem, 1, 1);
  assert.throws(() => prepareWordRecovery(next, recovery), /Word/);
  assert.ok(existsSync(stem));
  assert.ok(existsSync(stem + '.docx'));
});

test('a clean Word exit leaves no claim on a later same-named recovery file', async t => {
  const { prepareWordRecovery } = await import('../bench/word-recovery.mjs');
  const { recovery, first, next } = fixtures(t);
  const retire = prepareWordRecovery(first, recovery);
  retire();
  const file = join(recovery, 'AutoRecovery save of Memo-12345678.docx');
  writeFileSync(file, '');
  prepareWordRecovery(next, recovery);
  assert.ok(existsSync(file));
});

test('a failed Word close cannot fall back to quit, force or a second recovery helper', async t => {
  const { first: ctx, recovery } = fixtures(t);
  const calls = [];
  const lease = await openFixture(ctx, { app: 'Microsoft Word', bundle: 'com.microsoft.Word', mode: 'document', target: ctx.officePath }, {
    wordRecoveryDir: recovery, launch: async begin => begin(true), exited: async () => true,
    async run(command, args, options) {
      const mode = args.at(-1) === '--request' ? 'force' : JSON.parse(args.at(-1)).mode;
      calls.push(mode);
      if (mode !== 'document') throw Error('unexpected ' + mode);
      options.onStdout(JSON.stringify({ stage: 'identified', running: false, setupCase: 'cold-launch', pid: 42, processStartedAtMs: Date.now() }) + '\n');
      options.onStdout('{"stage":"armed"}\n');
      await new Promise(resolve => setImmediate(resolve));
      options.onStdout('{"stage":"ready"}\n');
      await new Promise(resolve => setImmediate(resolve));
      return { groupClean: true, exit: { code: 1 }, stderr: 'unknown window' };
    },
  });
  await assert.rejects(closeFixtures(ctx), /unconfirmed/);
  await assert.rejects(retryFixtureCleanup(ctx), /Word/);
  assert.equal(lease.diagnostics.appQuit, undefined);
  assert.deepEqual(calls, ['document']);
});
