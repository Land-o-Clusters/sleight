import assert from 'node:assert/strict';
import { after } from 'node:test';
import { readFileSync, writeFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macDriverSource, validateMacDriverFixtureInvocation } from '../../plugins/sleight/lib/mac-driver/build.mjs';
import { nativeMutations, mutate } from './gxw1-mutants.mjs';
import { cachedSwiftc } from '../../bench/swift-cache.mjs';
import { batchChild } from '../helpers/batch-child.mjs';
let binary, root;
// One fixture process runs every clean row (tests/helpers/batch-child.mjs). A row naming a mutant runs in that mutant's
// own process, shared with no clean row and no other mutant; it ends when a row names another mutant.
const cleanProcess = batchChild(() => binary);
let mutantName, mutantProcess;
after(() => {
  cleanProcess.close(); mutantProcess?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});
export function prepareNativeMoveFixture() {
  if (!binary) {
    root = mkdtempSync(join(realpathSync(tmpdir()), 'sleight-gxw1-'));
    const source = macDriverSource().replace('final class DriverInventory {\n    let fixture:', 'final class DriverInventory {\n    var fixture:')
      // The build check allows this call only in an unchanged DriverInventory.swift. These rows never show an app.
      .replace('        _ = hidden.unhide()\n', '        _ = hidden.isHidden\n'), at = source.lastIndexOf('\ndriverMain()');
    assert.ok(at > 0);
    const file = join(root, 'move.swift'); binary = join(root, 'move');
    const original = readFileSync(new URL('../../plugins/sleight/lib/mac-driver/native/DriverCrossWindow.swift', import.meta.url), 'utf8');
    const body = original.slice(original.indexOf('enum DriverCrossWindowMove {'));
    const variants = Object.entries(nativeMutations).map(([name, change]) =>
      mutate(body, change).replaceAll('DriverCrossWindowMove', 'GXW1_' + name)).join('\n');
    const localSource = readFileSync(new URL('../../plugins/sleight/lib/mac-driver/native/DriverTools.swift', import.meta.url), 'utf8');
    const localBody = localSource.slice(localSource.indexOf('final class DriverLocalTools {'), localSource.indexOf('\nextension DriverRuntime'));
    // Reintroduce the unsafe delivery classification, keeping the real AX checks.
    const selectMutant = mutate(localBody, [/"identity": identity(?:, "delivery": "sent-verified")?\]/,
      '"identity": identity, "delivery": "sent-verified"]']).replaceAll('DriverLocalTools', 'GXW1_SelectReceipt');
    const invoke = 'switch row["mutant"] as? String {\n' + Object.keys(nativeMutations).map(name =>
      `case "${name}": transaction = GXW1_${name}.execute(params, request: request, core: core, backend: backend)`).join('\n') +
      '\ndefault: transaction = DriverCrossWindowMove.execute(params, request: request, core: core, backend: backend)\n}';
    writeFileSync(file, source.slice(0, at) + '\n' + variants + '\n' + selectMutant + '\n' + readFileSync(new URL('./gxw1.swift', import.meta.url), 'utf8').replace('GXW1_INVOKE', invoke), { flag: 'wx', mode: 0o600 });
    const compilerArgs = ['-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), file, '-o', binary];
    const built = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', ...compilerArgs],
      { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 },
      { validateInvocation: validateMacDriverFixtureInvocation });
    assert.equal(built.status, 0, built.stderr);
  }
}
export function nativeMove(row) {
  prepareNativeMoveFixture();
  let fixture = cleanProcess;
  if (row.mutant != null) {
    if (mutantName !== row.mutant) { mutantProcess?.close(); mutantName = row.mutant; mutantProcess = batchChild(() => binary); }
    fixture = mutantProcess;
  }
  const result = fixture.run([], JSON.stringify(row) + '\n', { timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  return { ...JSON.parse(result.stdout), nativeStderr: result.stderr };
}
