// Compile the actual bench tools. Execute only non-drawing paths and invalid stdin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, statSync, realpathSync, mkdirSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { jsonChild } from '../bench/sitting-process.mjs';
const options = { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' };
test('all three real Swift tools build; probe selftest and unbound real protocol draw nothing', { skip: process.platform !== 'darwin' }, async t => {
  const bank = registerTemp(t, mkdtempSync(join(tmpdir(), 'gcs3b-native-')));
  for (const [name, sources, flags] of [
    ['witness', ['bench/runtime-probe-host.swift'], []],
    ['monitor', ['bench/fowl/host-monitor.swift'], []],
    ['probe', ['bench/offspace-probe.swift', 'plugins/sleight/lib/mac-driver/native/DriverPointer.swift',
      'plugins/sleight/lib/mac-driver/native/DriverRefusalSites.swift'], ['-D', 'SLEIGHT_POINTER_STANDALONE', '-parse-as-library']],
  ]) {
    const binary = join(bank, name);
    const compile = spawnSync('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), ...flags, ...sources, '-o', binary], options);
    assert.equal(compile.status, 0, compile.stderr); t.diagnostic(`${name}: ${statSync(binary).size} bytes`);
    const mode = name === 'probe' ? '--selftest' : name === 'monitor' ? '--self-test' : '--selftest-delivery-focus';
    const result = spawnSync(binary, [mode], { ...options, timeout: 15000 });
    assert.equal(result.status, 0, result.stderr); assert.ok(JSON.parse(result.stdout));
    if (name === 'witness') {
      const input = ['siblingReady', 'siblingButton', 'siblingFocus', 'consequence', 'mouseEntered', 'mouseMoved', 'mouseExited', 'tooltip-request', 'hover-reset', 'hover-state'].map(name => JSON.stringify({
        record: 'callback', timestamp: 1, name, target: 'W1', details: {},
      })).join('\n') + '\n';
      const replay = spawnSync(binary, ['--serve-events'], { ...options, timeout: 15000, input });
      assert.equal(replay.status, 0, replay.stderr);
    }
    if (name === 'probe') {
      // Real private bank, no application or window. Removing --bank validation
      // or treating a canonical private directory as invalid breaks this case.
      const privateBank = join(realpathSync(bank), 'fixtures'); mkdirSync(privateBank, { mode: 0o700 });
      const bankStart = spawnSync(binary, ['--serve', '--bank', privateBank], { ...options, timeout: 15000, input: '' });
      if (bankStart.status !== 0) {
        const pathProbe = join(bank, 'bank-path');
        const build = spawnSync('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), 'tests/fixtures/offspace-bank-path.swift', '-o', pathProbe], options);
        assert.equal(build.status, 0, build.stderr);
        const paths = spawnSync(pathProbe, [privateBank], { ...options, timeout: 15000 });
        t.diagnostic(paths.stdout);
      }
      assert.equal(bankStart.status, 0, `private bank startup: ${bankStart.stderr}`);
      for (const [label, path, expected] of [
        ['missing', join(privateBank, 'absent'), 'BANK_STAT_FAILED'],
        ['file', realpathSync(binary), 'BANK_DIRECTORY_REQUIRED'],
        ['relative', 'relative-bank', 'BANK_ABSOLUTE_PATH_REQUIRED'],
      ]) {
        const result = spawnSync(binary, ['--serve', '--bank', path], { ...options, timeout: 15000, input: '' });
        assert.equal(result.status, 64, label); assert.match(result.stderr, new RegExp(expected));
      }
      const alias = join(realpathSync(bank), 'bank-alias'); symlinkSync(privateBank, alias);
      const aliasStart = spawnSync(binary, ['--serve', '--bank', alias], { ...options, timeout: 15000, input: '' });
      assert.equal(aliasStart.status, 64); assert.match(aliasStart.stderr, /BANK_DIRECTORY_REQUIRED/);
      const parentAlias = join(alias, 'nested'); mkdirSync(join(privateBank, 'nested'), { mode: 0o700 });
      const parentStart = spawnSync(binary, ['--serve', '--bank', parentAlias], { ...options, timeout: 15000, input: '' });
      assert.equal(parentStart.status, 64); assert.match(parentStart.stderr, /BANK_CANONICAL_PATH_REQUIRED/);
      chmodSync(privateBank, 0o755);
      const publicStart = spawnSync(binary, ['--serve', '--bank', privateBank], { ...options, timeout: 15000, input: '' });
      assert.equal(publicStart.status, 64); assert.match(publicStart.stderr, /BANK_PRIVATE_MODE_REQUIRED/);
      chmodSync(privateBank, 0o700);
      const preflightClient = jsonChild(binary, ['--serve', '--bank', privateBank]);
      try {
        const readiness = await preflightClient.call({ op: 'preflight' });
        assert.equal(readiness.schema, 'sleight.offspace-readiness/1');
        assert.equal(typeof readiness.accessibility, 'boolean'); assert.equal(typeof readiness.screenRecording, 'boolean');
        for (const key of ['permissionRequests', 'input', 'capture']) assert.equal(readiness[key], 0);
        assert.equal(readiness.drawing, false);
        // Exact bind envelope, current process owned by this test, intentionally
        // not an allowlisted witness. Refusal occurs before any window read.
        await assert.rejects(preflightClient.call({ op: 'bind', pid: process.pid, windowNumber: 1 }), e =>
          e.reply.error === 'IDENTITY_UNVERIFIED' && e.reply.delivery === 'not-sent');
      } finally { await preflightClient.close(); }


      const focusClient = jsonChild(binary, ['--replay-focus']);
      try {
        for (const [request, reads, available] of [
          [{ available: [true, false] }, 1, true],
          [{ available: [false, true] }, 2, true],
          [{ available: [false, false, true] }, 2, false],
          [{ available: [false, true], expireAfterRead: true }, 1, false],
          [{ available: [true], expired: true }, 0, false],
        ]) {
          const result = await focusClient.call({ op: 'focus-read', ...request });
          assert.equal(result.reads, reads); assert.equal(result.available, available);
          assert.equal(result.posts, 0); assert.equal(result.drawing, false);
        }
      } finally { await focusClient.close(); }
      const textClient = jsonChild(binary, ['--replay-text']);
      try {
        await assert.rejects(textClient.call({ op: 'text', target: 'plain', text: 'sentinel', focusInRoot: false }), error =>
          error.reply.error === 'FOCUS_OUTSIDE_ROOT' && error.reply.delivery === 'not-sent' && error.reply.posts === 0);
        const accepted = await textClient.call({ op: 'text', target: 'plain', text: 'sentinel', focusInRoot: true });
        assert.equal(accepted.effects, 2); assert.equal(accepted.posts, 2); assert.equal(accepted.drawing, false);
      } finally { await textClient.close(); }
      // D112/D114 retire the standalone hover and click constructors, including M5 R3.
      const client = jsonChild(binary, ['--serve']);
      try {
        for (const [request, code] of [
          [{ op: 'hover', target: 'gcs-hover', membership: 'off' }, 'OFFSPACE_HOVER_RETIRED'],
          [{ op: 'click', target: 'plain' }, 'OFFSPACE_CLICK_RETIRED'],
          [{ op: 'app-trial', route: 'R3', text: 'sentinel' }, 'OFFSPACE_CLICK_RETIRED'],
        ]) {
          await assert.rejects(client.call(request), error => error.reply.error === code && error.reply.delivery === 'not-sent');
        }
      } finally { await client.close(); }
      const invalid = spawnSync(binary, ['--serve'], { ...options, timeout: 15000, input: '{"op":"membership"}\n' });
      assert.equal(invalid.status, 0, invalid.stderr); assert.equal(JSON.parse(invalid.stdout).error, 'IDENTITY_CHANGED');
    }
  }
});
