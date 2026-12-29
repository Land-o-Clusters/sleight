import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

function run(command, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.end(input);
    let stdout = '', stderr = '';
    const interrupt = () => child.kill('SIGINT');
    process.once('SIGINT', interrupt);
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', error => { process.off('SIGINT', interrupt); reject(error); });
    child.once('close', code => { process.off('SIGINT', interrupt); resolve({ code, stdout, stderr }); });
  });
}
test('real Swift UTF-16 resolver, no host providers', { skip: process.platform !== 'darwin' && 'Swift core fixture needs macOS', timeout: 300000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-compound-native-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = await readFile(new URL('../plugins/sleight/lib/mac-driver/native/DriverCompound.swift', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /import (?:AppKit|ApplicationServices|CoreGraphics)|register\(|NSWorkspace|CGEvent\(/);
  const file = join(root, 'main.swift'), binary = join(root, 'compound');
  await writeFile(file, source + '\n' + await readFile(new URL('./fixtures/compound-native.swift', import.meta.url), 'utf8'));
  const built = await run('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(root, 'modules'), file, '-o', binary]);
  assert.equal(built.code, 0, built.stderr);
  t.diagnostic(`swiftc exit=${built.code}; binaryBytes=${(await stat(binary)).size}`);
  const result = await run('/usr/bin/nice', ['-n', '20', binary], '');
  assert.equal(result.code, 0, result.stderr);
  const rows = result.stdout.trim().split('\n').map(x => JSON.parse(x));
  assert.equal(rows.length, 12); assert.ok(rows.every(r => r.pass === true));
  t.diagnostic(`native assertions=${rows.length}; app/AX/input/clipboard/screen providers=0`);
});
