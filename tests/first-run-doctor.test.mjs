import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';
import { runtimeDoctor } from '../plugins/sleight/lib/runtime-doctor.mjs';

const build = 'a'.repeat(64);
const diagnose = options => runtimeDoctor({
  env: { SLEIGHT_RUNTIME: 'own' }, platform: 'darwin', exists: () => false,
  selectNode: () => ({ execPath: '/fixture/node', version: 'v26.0.0' }),
  buildState: () => ({ build, status: 'not compiled for this source' }),
  compilerState: () => 'found', lastProbe: () => 'none', rendererRecords: () => '0', consentRecipe: () => 'default',
  grantState: () => ({ unavailable: 'DRIVER_PREPARE_TIMEOUT' }), ...options,
});

for (const status of ['not compiled for this source', 'cached build invalid or unreadable', 'compile failed']) {
  test('doctor skips preparation and names setup for ' + status, async () => {
    let probes = 0;
    const result = await diagnose({ buildState: () => ({ build, status }),
      grantState: () => { probes++; return { unavailable: 'DRIVER_PREPARE_TIMEOUT' }; } });
    assert.equal(probes, 0);
    assert.equal(result.ok, false);
    assert.match(result.lines.join('\n'), /^PROBLEM +.*Glide.*sleight-mcp['"]? setup/m);
    assert.doesNotMatch(result.lines.join('\n'), /DRIVER_PREPARE_TIMEOUT/);
  });
}
test('doctor names both missing prerequisites before setup', async () => {
  const result = await diagnose({ compilerState: () => 'not found', selectNode: () => undefined });
  const problems = result.lines.filter(line => line.startsWith('PROBLEM')).join('\n');
  assert.match(problems, /xcode-select --install/);
  assert.match(problems, /Node 25 or later/);
  assert.equal(result.ok, false);
});
test('doctor probes matching helpers once, cache only, without compiler files', async t => {
  const probes = [];
  const result = await diagnose({ compilerState: () => 'not found', buildState: () => ({ build, status: 'compiled (fixture)' }),
    grantState: options => { probes.push(options); return { build, accessibility: true, screenRecording: true }; } });
  assert.equal(result.ok, true);
  assert.equal(probes.length, 1);
  const prepare = probes[0]?.driverOptions?.hostOptions?.prepare;
  assert.equal(typeof prepare, 'function');
  if (process.platform !== 'darwin') return;
  // Eviction after the initial inspection must never fall through to compilation.
  const sourceRoot = registerTemp(t, trackTemp(realpathSync(mkdtempSync(join(tmpdir(), 'sleight-doctor-cache-')))));
  const sources = { 'peer-host': 'peer-host.c', 'glide-engine': 'glide-engine.swift' };
  const files = Object.values(sources).map(name => {
    writeFileSync(join(sourceRoot, name), name, { mode: 0o600 });
    return { path: 'native/' + name, sha256: createHash('sha256').update(name).digest('hex') };
  });
  let calls = 0;
  const missing = await prepare({ sourceRoot, cacheRoot: join(sourceRoot, 'cache'),
    inventory: { accepted: true, protocol: 1, helperMode: 'source', node: process.version, files },
    compile() { calls++; } }, sources);
  assert.equal(calls, 0);
  assert.equal(missing.code, 'HOST_RECIPE_NOT_CACHED');
});
