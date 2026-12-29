import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macDriverReplaySource } from './helpers/ggate-replay-source.mjs';

// ggconvC: the whole helper typechecks with batch C's gate calls, in the production and fixture configurations,
// from ggate2's inert replay staging (the shipped build still waits on the route-file tripwire).
test('the replay-staged helper typechecks with batch C converted', { skip: process.platform !== 'darwin', timeout: 1200000 }, async t => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggconvc-typecheck-'));
  t.after(() => removeTemp(directory));
  const input = join(directory, 'helper.swift');
  await writeFile(input, macDriverReplaySource(), { flag: 'wx', mode: 0o600 });
  for (const fixture of [false, true]) {
    const args = ['swiftc', '-typecheck', ...fixture ? ['-D', 'SLEIGHT_DRIVER_FIXTURES'] : [],
      '-module-cache-path', join(directory, 'modules'), input];
    const run = spawnSync('/usr/bin/xcrun', args, { encoding: 'utf8', timeout: 900000, killSignal: 'SIGKILL' });
    assert.ifError(run.error);
    const errors = run.stderr.split('\n').filter(line => / error: /.test(line));
    assert.equal(run.status, 0, (fixture ? 'fixture: ' : 'production: ') + errors.slice(0, 40).join('\n'));
  }
});
