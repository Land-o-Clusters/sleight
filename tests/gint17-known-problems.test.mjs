import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Documentation coverage only. Runtime guard and delivery evidence live in
// GDS1, the registrar and the native client suites, not this text contract.
const limits = source => {
  const lines = source.split('\n');
  const semantic = lines.find(line => line.startsWith("- Glide's semantic field input"));
  assert.ok(semantic, 'case 16 needs its own known-problems line');
  for (const text of ['setValue', 'selectText', 'AXDescription -25200', 'AXTextArea', 'Keyboard input']) assert.ok(semantic.includes(text), text);
  assert.match(semantic, /same batch reports AXTextArea.*password label.*don't identify secure input|refuses AXDescription -25200 on AXTextArea.*TextEdit/);
  const keys = lines.find(line => line.startsWith('- TextEdit key failures remain unexplained:'));
  assert.ok(keys, 'unexplained key failures need their own known-problems line');
  for (const text of ['4 active-interval', '1 target-budget', 'AXDescription', 'unverified']) assert.ok(keys.includes(text), text);
  const lease = lines.find(line => line.startsWith('- A reused PID (process ID)'));
  assert.ok(lease, 'the reused process ID delay needs its own known-problems line');
  for (const text of ["dead holder's input lease", 'until it expires', 'up to 30 s']) assert.ok(lease.includes(text), text);
  return [semantic, keys, lease];
};
const path = new URL('../docs/known-problems.md', import.meta.url);
test('GINT17 f: case 16 and residual key failures have separate measured limits', async () => limits(await readFile(path, 'utf8')));
test('GINT17 f: deleting either limit fails the same documentation oracle', async t => {
  const source = await readFile(path, 'utf8');
  for (const [index, line] of limits(source).entries()) await t.test(['case 16', 'key-failure', 'reused PID'][index] + ' deletion mutant', () => {
    assert.throws(() => limits(source.replace(line, '')), assert.AssertionError);
    t.diagnostic('documentation deletion mutant=' + index + ' coverage oracle=FAIL control=PASS');
  });
});
test('GINT18 e: the AX terms have plain glosses and the limits stay in one list', async t => {
  const source = await readFile(path, 'utf8');
  const oracle = text => {
    const [semantic, keys, lease] = limits(text), lines = text.split('\n'), start = lines.indexOf(semantic);
    assert.ok(semantic.includes('AXDescription -25200 (an unavailable accessibility description)'));
    assert.ok(semantic.includes('AXTextArea (a multiline text area)'));
    assert.equal(lines[start + 1], keys); assert.equal(lines[start + 2], lease);
    assert.ok(lines[start + 3].startsWith('- `typeText`'));
  };
  oracle(source);
  const [, keys, lease] = limits(source);
  for (const [name, from, to] of [
    ['description gloss', ' (an unavailable accessibility description)', ''],
    ['text area gloss', ' (a multiline text area)', ''],
    ['split list', keys + '\n' + lease, keys + '\n\n' + lease],
  ]) await t.test(name + ' mutant fails the same documentation oracle', () => {
    assert.ok(source.includes(from));
    assert.throws(() => oracle(source.replace(from, to)), assert.AssertionError);
    t.diagnostic('documentation mutant=' + name + ' oracle=FAIL production=PASS');
  });
});
