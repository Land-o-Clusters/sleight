import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';

// Check every folded suite. Change one existing assertion's expectation
// in row seven, then require the folded test to report that exact row's name.
const families = ['payment-figures', 'payment-gate', 'direct-browser-v3-terms',
  'sf6-root-focus', 'shell-guard',
  'ps5-review', 'mac-driver-diff-labels', 'mac-driver-diff', 'ps5-page-code', 'guard-reads',
  'direct-browser-page', 'app-policy', 'permissions', 'ca2r2-review',
  'app-policy-mac-safety',
  'code-ast-catch', 'job-motion-grade', 'code-line-terminators'];

const brokenAssert = `
let tsa3BreakNext = false;
function changeExpectation(method, args) {
  if (!tsa3BreakNext) return args;
  tsa3BreakNext = false;
  const message = 'TSA3 broken expectation';
  if (['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual'].includes(method))
    return [args[0], Symbol(message), message];
  if (['notEqual', 'notStrictEqual', 'notDeepEqual', 'notDeepStrictEqual'].includes(method))
    return [args[0], args[0], message];
  if (method === 'ok') return [false, message];
  if (method === 'match') return [args[0], /TSA3___never_matches___/, message];
  if (method === 'doesNotMatch') return [args[0], /(?:)/, message];
  if (method === 'throws') return [() => {}, args[1], message];
  if (method === 'rejects') return [async () => {}, args[1], message];
  if (method === 'doesNotThrow') return [() => { throw Error(message); }, args[1], message];
  if (method === 'doesNotReject') return [async () => { throw Error(message); }, args[1], message];
  if (method === 'ifError') return [Error(message)];
  throw Error('unsupported assertion in mutation: ' + String(method));
}
const assert = new Proxy(realAssert, {
  apply(target, receiver, args) { return Reflect.apply(target, receiver, changeExpectation('ok', args)); },
  get(target, method) {
    const value = Reflect.get(target, method);
    if (typeof value !== 'function') return value;
    return (...args) => Reflect.apply(value, target, changeExpectation(method, args));
  },
});
`;

test('folded families fail with the exact index and name of a broken row', t => {
  const started = performance.now();
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-table-mutations-')));
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(root, 'node_modules'), 'dir');
  for (const family of families) {
    const url = new URL(`./${family}.test.mjs`, import.meta.url);
    const source = readFileSync(url, 'utf8');
    let mutant = source.replace("import assert from 'node:assert/strict';",
      "import realAssert from 'node:assert/strict';\n" + brokenAssert);
    assert.notEqual(mutant, source, family + ': assertion import');
    const wrapper = /tableTest\(("[^"]+"), test => \{/;
    const table = mutant.match(wrapper)?.[1];
    assert.ok(table, family + ': folded table');
    mutant = mutant.replace(wrapper, `tableTest($1, registerRow => {
      let registered = 0;
      const test = (name, run) => {
        const broken = ++registered === 7;
        if (broken) console.log('TSA3_EXPECTED_ROW=' + Buffer.from(name).toString('base64'));
        registerRow(name, async () => {
          tsa3BreakNext = broken;
          try { await run(); } finally { tsa3BreakNext = false; }
        });
      };`);
    const child = runMutant(root, family, mutant,
      '^' + JSON.parse(table).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$');
    const output = child.stdout + child.stderr;
    assertChildStatus(child, 1, family + '\n' + output);
    const expected = output.match(/^# TSA3_EXPECTED_ROW=([A-Za-z0-9+/=]+)$/m)?.[1];
    assert.ok(expected, family + ': selected row name\n' + output);
    assert.ok(output.includes('row 7: ' + Buffer.from(expected, 'base64').toString()), family + ': original row name\n' + output);
    assert.match(output, /TSA3 broken expectation/, family);
    assert.match(output, /1\/\d+ table rows failed/, family);
    assert.match(output, /^# fail 1$/m, family);
    t.diagnostic(family + ': broken row 7 detected');
  }
  t.diagnostic(`${families.length} mutation children wall time=${(performance.now() - started).toFixed(1)} ms`);
});

function runMutant(root, family, source, pattern) {
  const url = new URL(`./${family}.test.mjs`, import.meta.url);
  // Keep resource URLs and real client imports when running a temporary copy.
  source = source.replaceAll('import.meta.url', JSON.stringify(url.href))
    .replace(/(from\s+|import\(\s*)(['"])(\.[^'"]+)\2/g,
      (_, lead, quote, path) => lead + quote + new URL(path, url).href + quote);
  const file = join(root, family + '.mjs');
  writeFileSync(file, source);
  const config = mkdtempSync(join(root, 'claude-'));
  return spawnSync('nice', ['-n', '20', process.execPath, '--test', '--test-reporter=tap',
    '--test-name-pattern', pattern, file], {
    cwd: new URL('..', import.meta.url), env: { ...process.env, NODE_TEST_CONTEXT: undefined, CLAUDE_CONFIG_DIR: config },
    encoding: 'utf8', timeout: 240_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024,
  });
}

test('emptying a real folded label table fails its original row count', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-table-empty-')));
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(root, 'node_modules'), 'dir');
  const family = 'mac-driver-diff-labels';
  const source = readFileSync(new URL(`./${family}.test.mjs`, import.meta.url), 'utf8');
  const mutant = source.replace(/(tableTest\("[^"]+", test => \{)/, '$1\nreturn;');
  assert.notEqual(mutant, source);
  const child = runMutant(root, family, mutant, '.*');
  const output = child.stdout + child.stderr;
  assertChildStatus(child, 1, output);
  assert.match(output, /expected 270 rows, collected 0/);
  assert.match(output, /^# fail 1$/m);
});
