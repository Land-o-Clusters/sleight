import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { classify, parseMacCounts, parseMap, render, tapCounts } from '../scripts/linux-tier.mjs';
import { readTierList, tierFiles } from '../scripts/test-tiers.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

test('every Linux-clean file exists in the check tier, once, in order', () => {
  const listed = readTierList('linux.txt');
  assert.ok(listed.length > 0, 'linux.txt names no files');
  const check = new Set(tierFiles('check'));
  for (const file of listed) assert.ok(check.has(file), `linux.txt names a file outside the check tier: ${file}`);
  assert.equal(new Set(listed).size, listed.length, 'linux.txt repeats a file');
  assert.deepEqual(listed, [...listed].sort((a, b) => a < b ? -1 : a > b ? 1 : 0), 'linux.txt is not sorted');
  assert.match(readFileSync(ROOT + 'tests/tiers/linux.txt', 'utf8'), /^# base [0-9a-f]{40}$/m);
});

test('a file qualifies only when it passes and counts the same tests and skips as the Mac', () => {
  const tap = {
    'tests/a.test.mjs': 'ok 1 - a\n',
    'tests/b.test.mjs': '# Subtest: b\n    ok 1 - b1\n    ok 2 - b2 # SKIP needs macOS\nok 1 - b\n',
    'tests/c.test.mjs': 'ok 1 - c1\n',
    'tests/d.test.mjs': 'ok 1 - d1\nok 2 - d2 # SKIP needs macOS\n',
    'tests/e.test.mjs': 'not ok 1 - e\n',
    'tests/f.test.mjs': 'ok 1 - name with   inside # SKIP host runner\n',
  };
  const mac = parseMacCounts('file\ttests\tskips\ntests/a.test.mjs\t1\t0\ntests/b.test.mjs\t3\t1\n'
    + 'tests/c.test.mjs\t2\t0\ntests/d.test.mjs\t2\t0\ntests/e.test.mjs\t1\t0\ntests/f.test.mjs\t1\t1\n');
  const map = parseMap(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name, i) =>
    `tests/${name}.test.mjs\t${name === 'e' ? 1 : 0}\t${i + 1}.0\t1\t${name === 'e' ? 1 : 0}\t${'bdf'.includes(name) ? 1 : 0}\t0\t0`).join('\n'));
  tap['tests/g.test.mjs'] = 'ok 1 - g\n';
  const decided = classify(map, file => tap[file], mac);
  assert.deepEqual(decided.map(row => [row.file.slice(6, 7), row.clean, row.why]), [
    ['a', true, undefined], ['b', true, undefined], ['c', false, 'test count differs from the Mac'],
    ['d', false, 'skip count differs from the Mac'], ['e', false, 'fails on Linux'], ['f', true, undefined],
    ['g', false, 'no Mac count'],
  ]);
  assert.deepEqual(tapCounts(tap['tests/b.test.mjs']), { tests: 3, skips: 1 });
  const text = render(decided, 'f'.repeat(40));
  assert.match(text, /^tests\/b\.test\.mjs +# 2\.0 s, 3 tests, 1 skips as on the Mac$/m);
  assert.match(text, /^tests\/a\.test\.mjs +# 1\.0 s, 1 tests$/m);
  assert.doesNotMatch(text, /tests\/[cdeg]\.test\.mjs/);
});
