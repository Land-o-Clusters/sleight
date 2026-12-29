import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileSwiftHelper } from '../bench/swift-cache.mjs';

test('the private Firefox observer compiles without launching it', { skip: process.platform !== 'darwin' }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'gff8-trace-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = fileURLToPath(new URL('../bench/release-ab/v200/firefox-open-trace.swift', import.meta.url));
  const binary = await compileSwiftHelper(source, { home });
  assert.ok(binary.startsWith(join(home, 'Library', 'Caches')) && existsSync(binary));
  assert.equal(await compileSwiftHelper(source, { home, run: () => assert.fail('expected a cache hit') }), binary);
});

test('Firefox observer rejects protected paths before requesting content', { skip: process.platform !== 'darwin' }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'gff8-sample-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = readFileSync(new URL('../bench/release-ab/v200/firefox-open-trace.swift', import.meta.url), 'utf8');
  const fixture = readFileSync(new URL('./fixtures/gff8-trace.swift', import.meta.url), 'utf8');
  const start = source.indexOf('func attr('), end = source.indexOf('// Start observing');
  assert.ok(start > 0 && end > start);
  const file = join(home, 'replay.swift');
  writeFileSync(file, fixture.replace('// INSERT OBSERVER SAMPLE', () => source.slice(start, end)));
  const binary = await compileSwiftHelper(file, { home });
  for (const mode of ['ancestor', 'protected-bar', 'protected-web', 'secure', 'protection-fault', 'missing',
    'subrole-fault', 'unsupported', 'other', 'allowed', 'page-combo', 'repeat-fault']) await t.test(mode, () => {
    const calls = execFileSync(binary, [mode], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' });
    if (mode === 'ancestor') assert.equal(calls, '');
    if (mode === 'protected-web') assert.doesNotMatch(calls, /web /);
    if (mode === 'allowed') assert.match(calls, /web AXURL/);
    // F3c: a refused element stays refused when the same sample lists it again.
    if (mode === 'repeat-fault') assert.doesNotMatch(calls, /web AXURL/);
    // F3a and F3b: no toolbar, page content or combo is ever walked, and no value or description is ever requested.
    assert.doesNotMatch(calls, /^(bar|combo|page) /m);
    assert.deepEqual(calls.match(/^\w+ AX(Value|Description)$/gm) ?? [], []);
  });
});
