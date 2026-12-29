import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchCheck, launchCheckOptions } from '../bench/gpr6-launch-check.mjs';

const options = { app: 'com.apple.TextEdit', ownerAwayFile: '/fixture/away' };
test('dry run has one allowlisted acquisition and starts no process or lock', async () => {
  const result = await launchCheck({ ...options, dryRun: true }, { open() { assert.fail('process'); }, admit() { assert.fail('lock'); }, away() { assert.fail('marker'); } });
  assert.equal(result.launches, 1); assert.equal(result.capture, false);
  assert.equal(result.leavesLaunchedAppOpen, true);
  assert.deepEqual(launchCheckOptions(['--app', options.app, '--owner-away-file', options.ownerAwayFile, '--dry-run']), { ...options, dryRun: true });
  assert.throws(() => launchCheckOptions(['--app', 'com.apple.Terminal', '--owner-away-file', '/fixture/away']));
});
test('one live adapter acquisition, turn report and exact client cleanup use inert boundaries', async t => {
  const config = mkdtempSync(join(tmpdir(), 'lane-claude-'));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
    rmSync(config, { recursive: true, force: true });
  });
  const calls = [];
  const result = await launchCheck(options, { away: () => true, admit: async () => ({ check() {}, release() { calls.push('unlock'); } }),
    open: async () => ({ call(name, args) { calls.push([name, args]); return { content: [{ type: 'text', text: name === 'turn_ended'
      ? 'sleight gave the front back to Fixture after the launch' : 'No apps.' }] }; },
    close() { calls.push('close'); return true; } }) });
  assert.equal(result.status, 'restored-and-continued');
  assert.equal(calls.filter(row => Array.isArray(row) && row[1].code?.includes('cua.getApp')).length, 1);
  assert.deepEqual(calls.slice(-2), ['close', 'unlock']);
});
