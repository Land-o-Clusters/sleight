import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateMacDriverCompilerArguments } from '../plugins/sleight/lib/mac-driver/build.mjs';
test('placement protects secure fields before reading names', {
  skip: process.platform !== 'darwin', timeout: 180000,
}, async t => {
  const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'sleight-ggate-placement-'));
  t.after(() => removeTemp(directory));
  const nativeRead = name => readFile(new URL(name, native), 'utf8');
  const [placement, tree, fixture] = await Promise.all([
    nativeRead('DriverGatePlacement.swift'), nativeRead('DriverTree.swift'),
    readFile(new URL('./fixtures/ggate-placement.swift', import.meta.url), 'utf8'),
  ]);
  const secure = tree.match(/^func driverRoleIsSecure\([\s\S]+?^}$/m);
  const gate = await nativeRead('DriverGate.swift');
  const text = [`#sourceLocation(file: "DriverGate.swift", line: 1)\n${gate}\n#sourceLocation()`, fixture, placement.split('struct DriverGatePointerLocation')[0], secure[0]].join('\n');
  const input = join(directory, 'placement.swift'), binary = join(directory, 'placement');
  await writeFile(input, text, { flag: 'wx', mode: 0o600 });
  const args = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-D', 'SLEIGHT_DRIVER_GATE_MINIMAL', '-parse-as-library', '-module-cache-path', join(directory, 'modules'), input, '-o', binary];
  validateMacDriverCompilerArguments(args, { fixture: true });
  const compiled = spawnSync('/usr/bin/xcrun', ['swiftc', ...args], { encoding: 'utf8', timeout: 150000, killSignal: 'SIGKILL' });
  assert.ifError(compiled.error);
  assert.equal(compiled.status, 0, compiled.stderr);
  const run = spawnSync(binary, [], { killSignal: 'SIGKILL', encoding: 'utf8', timeout: 5000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const [protectedQueries, refused] = run.stdout.trim().split('\n').map(line => JSON.parse(line));
  await t.test('placement refuses a secure role or subrole returned with identity labels', () => {
    assert.deepEqual(refused, [true, true]);
  });
  await t.test('placement asks a secure old-page field for structural facts only', () => {
    assert.deepEqual(protectedQueries, []);
  });
});
