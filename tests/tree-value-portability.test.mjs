import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

test('historical Value policy oracles load with Git queries disabled', { timeout: 45000 }, t => {
  const folder = new URL('./fixtures/nl1-safety/', import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('sources.json', folder), 'utf8'));
  assert.equal(manifest.length, 4);
  for (const entry of manifest) {
    const source = readFileSync(new URL(entry.file, folder));
    assert.equal(source.length, entry.bytes, entry.file);
    assert.equal(createHash('sha256').update(source).digest('hex'), entry.sha256, entry.file);
  }
  const bank = trackTemp(mkdtempSync(join(tmpdir(), 'sleight-value-portability-')));
  t.after(() => rmSync(bank, { recursive: true, force: true }));
  const source = [
    "import child from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "for (const name of ['execFileSync', 'execFile', 'spawnSync', 'spawn', 'execSync', 'exec']) {",
    "  const original = child[name];",
    "  child[name] = function(command, ...args) {",
    "    if (typeof command === 'string' && /(?:^|[\\s/])git(?:$|\\s)/.test(command)) throw Error('Git query forbidden in portability check');",
    "    return original.call(this, command, ...args);",
    "  };",
    "}",
    "syncBuiltinESMExports();",
    'await import(' + JSON.stringify(new URL('./tree-value.test.mjs', import.meta.url).href) + ');',
  ].join('\n');
  const env = { ...process.env, PATH: bank };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
    cwd: bank, env, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message || result.stdout);
  assert.match(result.stdout, /(?:#|ℹ) pass 21(?:\s|$)/);
  assert.match(result.stdout, /(?:#|ℹ) fail 0(?:\s|$)/);
  t.diagnostic('Git-disabled child: 21 policy and codec tests passed; 4 frozen source hashes matched');
});
