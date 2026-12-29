import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { proposePins } from '../scripts/review-pins.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

test('the checkout already has both reviewed pins', () => {
  const result = spawnSync(process.execPath, ['scripts/review-pins.mjs'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8',
    timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 16 << 20,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '', 'Review the source and vocabulary changes with node scripts/review-pins.mjs');
  assert.match(result.stderr, /Both pins match\./);
});

test('one read-only proposal covers the physical gate and ordered diagnostics, then regenerates cleanly', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-review-pins-')));
  const build = join(root, 'plugins/sleight/lib/mac-driver/build.mjs');
  const gate = join(dirname(build), 'native/DriverGate.swift');
  const prompt = join(root, 'tests/fixtures/prompt-default.json');
  mkdirSync(dirname(gate), { recursive: true });
  mkdirSync(dirname(prompt), { recursive: true });
  const original = Buffer.from('let value = 1\n');
  const changed = Buffer.from('let value = 2\r\n');
  const before = [' step=a;', ' step=b;'], after = [...before].reverse();
  const oldGate = hash(original), oldSteps = hash(JSON.stringify(before));
  const pin = `const reviewedGateHash = '${oldGate}';\n`;
  const fixture = JSON.stringify({ macTargetDiagnostics: oldSteps, unrelated: oldSteps }, null, 2) + '\n';
  writeFileSync(gate, changed);
  writeFileSync(build, pin);
  writeFileSync(prompt, fixture);
  const propose = () => proposePins(root, original, before, after);
  const { review, patch } = propose();
  assert.deepEqual(propose(), { review, patch });
  assert.equal(readFileSync(build, 'utf8'), pin);
  assert.equal(readFileSync(prompt, 'utf8'), fixture);
  assert.ok(review.includes(oldGate + ' -> ' + hash(changed)));
  assert.ok(review.includes(oldSteps + ' -> ' + hash(JSON.stringify(after))));
  assert.match(review, /-let value = 1\n\+let value = 2\r\n/);
  assert.ok(review.includes('- [0] " step=a;"\n+ [0] " step=b;"\n- [1] " step=b;"\n+ [1] " step=a;"'));
  assert.equal(patch.match(/^diff --git /gm).length, 2);
  assert.ok(patch.startsWith(review.replace(/^/gm, '# ') + '\n\n'));
  execFileSync('/usr/bin/git', ['apply', '--no-index', '-'], {
    cwd: root, input: patch, timeout: 10000, killSignal: 'SIGKILL',
  });
  assert.equal(readFileSync(build, 'utf8'), pin.replace(oldGate, hash(changed)));
  assert.equal(readFileSync(prompt, 'utf8'), fixture.replace(oldSteps, hash(JSON.stringify(after))));
  assert.deepEqual(readFileSync(gate), changed);
  assert.equal(propose().patch, '');
  writeFileSync(build, pin + pin);
  assert.throws(propose, /Expected one pin/);
  writeFileSync(build, '');
  assert.throws(propose, /Expected one pin/);
});
