import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageSkip } from './requirements.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { nightlyFiles, readTierList, suiteFiles, testSchedule, tierFiles } from '../scripts/test-tiers.mjs';
import { mergeFiles, mergeScope } from '../scripts/lib/merge-plan.mjs';
import { auditResults, reconcile } from '../scripts/lib/merge-report.mjs';
import { nightlyJobs } from '../scripts/qualification.mjs';
import { refusals } from './tiers/refusals.mjs';

const parserSkip = packageSkip('typescript');
const ts = parserSkip ? undefined : (await import('typescript')).default;
const ROOT = fileURLToPath(new URL('../', import.meta.url));

// gcut1 deleted these six files and their safety pins.
const minimumFastPins = 768 - [
  'tests/broker-live.test.mjs',
  'tests/compound-invariants.test.mjs',
  'tests/compound-menu.test.mjs',
  'tests/compound-replay.test.mjs',
  'tests/compound-review.test.mjs',
  'tests/lease-broker.test.mjs',
].length + 1; // The stateful stage split adds tests/hand-stage-stateful.test.mjs.

test('the Mac check includes the process witness suite', () => {
  assert.ok(tierFiles('check').includes('tests/runtime-probe-host.test.mjs'));
});

function assertPinnedFast(root = ROOT, minimumPins = minimumFastPins) {
  const pins = readTierList('must-run-fast.txt', root);
  assert.ok(pins.length >= minimumPins, `the must-run-fast list needs at least ${minimumPins} safety pins`);
  assert.equal(new Set(pins).size, pins.length, 'duplicate must-run-fast entry');
  const fast = new Set(tierFiles('fast', root));
  for (const file of pins) assert.ok(fast.has(file), `must run fast: ${file}`);
}

// Parse without importing or executing any harness. Follow local static imports, re-exports, literal dynamic
// imports and module URLs at every depth. Nonliteral runtime paths cannot be resolved by this static guard.
function pluginImportChain(entry, root = ROOT) {
  const seen = new Set();
  function visit(file, chain) {
    if (seen.has(file)) return;
    seen.add(file);
    const next = [...chain, relative(root, file)];
    if (relative(root, file).startsWith('plugins/')) return next;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const dependencies = [];
    function walk(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
        dependencies.push(node.moduleSpecifier);
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(node.expression) && node.expression.text === 'require')) dependencies.push(node.arguments[0]);
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL' &&
        node.arguments?.[1]?.getText(source) === 'import.meta.url') dependencies.push(node.arguments[0]);
      ts.forEachChild(node, walk);
    }
    walk(source);
    for (const node of dependencies) {
      if (!node || !(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) continue;
      const specifier = node.text;
      if (!specifier.startsWith('.') && !specifier.startsWith('file:')) continue;
      const path = specifier.startsWith('file:') ? fileURLToPath(specifier) : resolve(dirname(file), specifier);
      if (!/\.[cm]?[jt]sx?$/.test(path) || !existsSync(path) || !statSync(path).isFile()) continue;
      const found = visit(path, next);
      if (found) return found;
    }
  }
  return visit(resolve(root, entry), []);
}

test('check and bench split the suite, and fast is check without the full-only list', () => {
  const all = suiteFiles(), check = tierFiles('check'), bench = tierFiles('bench'), fast = tierFiles('fast');
  assert.deepEqual([...check, ...bench].sort(), [...all].sort());
  assert.equal(check.filter(file => bench.includes(file)).length, 0);
  assert.ok(fast.every(file => check.includes(file)));
  for (const name of ['bench.txt', 'full-only.txt']) {
    const list = readTierList(name);
    assert.equal(new Set(list).size, list.length, name);
  }
  const bench2 = new Set(readTierList('bench.txt'));
  assert.equal(readTierList('full-only.txt').filter(file => bench2.has(file)).length, 0);
});

test('tier discovery includes nested suites once even below an explicit root', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-tiers-nested-')));
  for (const dir of ['tests/tiers', 'tests/adversarial', 'tests/atlas', 'bench/native-path/test', 'bench/direct-native/test'])
    mkdirSync(join(root, dir), { recursive: true });
  for (const file of ['tests/a.test.mjs', 'tests/adversarial/b.test.mjs', 'tests/atlas/c.test.mjs'])
    writeFileSync(join(root, file), '');
  for (const name of ['bench.txt', 'full-only.txt', 'must-run-fast.txt'])
    writeFileSync(join(root, 'tests/tiers', name), '');
  const expected = ['tests/a.test.mjs', 'tests/adversarial/b.test.mjs', 'tests/atlas/c.test.mjs'];
  assert.deepEqual([...suiteFiles(root)].sort(), expected);
  assert.deepEqual([...tierFiles('fast', root)].sort(), expected);
});

test('pinned safety files stay in the fast tier', () => assertPinnedFast());

test('deleting a safety pin at the required minimum fails the inventory guard', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-tier-pins-')));
  for (const dir of ['tests/tiers', 'tests/atlas', 'bench/native-path/test', 'bench/direct-native/test'])
    mkdirSync(join(root, dir), { recursive: true });
  const pins = readTierList('must-run-fast.txt').slice(0, minimumFastPins);
  for (const file of pins) mkdirSync(dirname(join(root, file)), { recursive: true });
  for (const file of pins) writeFileSync(join(root, file), '');
  for (const name of ['bench.txt', 'full-only.txt']) writeFileSync(join(root, 'tests/tiers', name), '');
  writeFileSync(join(root, 'tests/tiers/must-run-fast.txt'), pins.join('\n') + '\n');
  assertPinnedFast(root);
  for (const index of [0, Math.floor(pins.length / 2), pins.length - 1]) {
    writeFileSync(join(root, 'tests/tiers/must-run-fast.txt'), pins.filter((_, i) => i !== index).join('\n') + '\n');
    assert.throws(() => assertPinnedFast(root), { message: `the must-run-fast list needs at least ${minimumFastPins} safety pins` });
  }
});

test('merge checks the Glide source identity whenever the assembled Swift may change', () => {
  for (const path of ['native/DriverSettle.swift', 'protocol.mjs', 'build.mjs'])
    assert.ok(tierFiles('merge', ROOT, { changed: ['plugins/sleight/lib/mac-driver/' + path] }).includes('tests/rest-cache.test.mjs'), path);
});

test('bench-tier files import no plugin code transitively', { skip: parserSkip }, () => {
  const imports = [];
  for (const file of tierFiles('bench')) {
    const chain = pluginImportChain(file);
    if (chain) imports.push(chain.join(' -> '));
  }
  assert.deepEqual(imports, []);
});

test('the import guard follows re-exports, dynamic imports and module URLs through cycles', { skip: parserSkip }, t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-tier-imports-')));
  for (const dir of ['tests', 'bench', 'scripts', 'plugins']) mkdirSync(join(root, dir));
  writeFileSync(join(root, 'tests/a.test.mjs'), "import '../bench/a.mjs';");
  writeFileSync(join(root, 'bench/a.mjs'), "export * from '../scripts/b.mjs';");
  writeFileSync(join(root, 'scripts/b.mjs'), "import '../bench/a.mjs'; import('../plugins/product.mjs');");
  writeFileSync(join(root, 'plugins/product.mjs'), "throw Error('must never execute');");
  const expected = ['tests/a.test.mjs', 'bench/a.mjs', 'scripts/b.mjs', 'plugins/product.mjs'];
  assert.deepEqual(pluginImportChain('tests/a.test.mjs', root), expected);
  writeFileSync(join(root, 'scripts/b.mjs'), "new URL('../plugins/product.mjs', import.meta.url);");
  assert.deepEqual(pluginImportChain('tests/a.test.mjs', root), expected);
  writeFileSync(join(root, 'scripts/b.mjs'), "require('../plugins/product.mjs');");
  assert.deepEqual(pluginImportChain('tests/a.test.mjs', root), expected);
  writeFileSync(join(root, 'scripts/b.mjs'), "import '../bench/a.mjs'; // import '../plugins/product.mjs'\n");
  assert.equal(pluginImportChain('tests/a.test.mjs', root), undefined);
});

test('tier lists refuse a missing file and an unknown tier, and new files default to check and fast', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-tiers-')));
  for (const dir of ['tests/tiers', 'tests/atlas', 'bench/native-path/test', 'bench/direct-native/test'])
    mkdirSync(join(root, dir), { recursive: true });
  for (const name of ['a', 'b', 'c', 'new']) writeFileSync(join(root, `tests/${name}.test.mjs`), '');
  writeFileSync(join(root, 'tests/helper.mjs'), '');
  writeFileSync(join(root, 'tests/tiers/bench.txt'), '# moved\ntests/a.test.mjs   # 1.0 s, reason\n');
  writeFileSync(join(root, 'tests/tiers/full-only.txt'), 'tests/b.test.mjs # 9 s\n');
  writeFileSync(join(root, 'tests/tiers/must-run-fast.txt'), 'tests/c.test.mjs\n');
  assert.deepEqual(tierFiles('bench', root), ['tests/a.test.mjs']);
  assert.deepEqual(tierFiles('check', root), ['tests/b.test.mjs', 'tests/c.test.mjs', 'tests/new.test.mjs']);
  assert.deepEqual(tierFiles('fast', root), ['tests/c.test.mjs', 'tests/new.test.mjs']);
  assertPinnedFast(root, 1);
  writeFileSync(join(root, 'tests/tiers/full-only.txt'), 'tests/b.test.mjs\ntests/c.test.mjs\n');
  assert.throws(() => assertPinnedFast(root, 1), /must run fast: tests\/c\.test\.mjs/);
  writeFileSync(join(root, 'tests/tiers/full-only.txt'), 'tests/b.test.mjs\n');
  writeFileSync(join(root, 'tests/tiers/bench.txt'), 'tests/a.test.mjs\ntests/c.test.mjs\n');
  assert.throws(() => assertPinnedFast(root, 1), /must run fast: tests\/c\.test\.mjs/);
  assert.throws(() => tierFiles('everything', root), /unknown test tier/);
  writeFileSync(join(root, 'tests/tiers/full-only.txt'), 'tests/gone.test.mjs\n');
  assert.throws(() => tierFiles('fast', root), /missing test file: tests\/gone/);
});

test('package scripts route check, bench and fast through the tier runner', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts.test, 'node scripts/test-tiers.mjs check');
  assert.equal(scripts['test:fast'], 'node scripts/test-tiers.mjs fast');
  assert.match(scripts['test:bench'], /^scripts\/wait-hold\.sh && node scripts\/test-tiers\.mjs bench$/);
  assert.match(scripts['check:fast'], /^scripts\/wait-hold\.sh && node scripts\/temp-sweep\.mjs && npm run test:fast && npm run validate && npm run test:mod$/);
  assert.match(scripts.check, /&& npm test && npm run validate && npm run test:mod$/);
});


test('Swift cache race witnesses run in check and fast', () => {
  for (const tier of ['check', 'fast']) assert.ok(tierFiles(tier).includes('tests/swift-cache.test.mjs'));
});

test('the safety tier runs the named files in full through the normal tier runner', () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(scripts['check:safety'], 'node scripts/test-tiers.mjs safety');
  assert.equal(scripts['check:conformance'], 'node scripts/engine-conformance.mjs --check');
  assert.equal(scripts['check:nightly'], 'node scripts/qualification.mjs nightly');
  assert.equal(scripts['check:merge'], 'scripts/wait-hold.sh && node scripts/temp-sweep.mjs && ' +
    'node scripts/qualification.mjs merge && npm run validate && npm run test:mod && npm run check:invariants');
  const safety = tierFiles('safety');
  const check = new Set(tierFiles('check'));
  assert.ok(safety.every(file => check.has(file)));
});

test('the safety tier rejects empty, duplicate and missing selections', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-safety-tier-')));
  for (const dir of ['tests/tiers', 'tests/atlas', 'bench/native-path/test', 'bench/direct-native/test'])
    mkdirSync(join(root, dir), { recursive: true });
  const list = join(root, 'tests/tiers/safety.txt');
  const file = 'tests/safety.test.mjs';
  writeFileSync(join(root, file), '');
  for (const [contents, error] of [['', /no test files/], [file + '\n' + file, /repeats/],
    ['tests/missing.test.mjs', /missing test file/]]) {
    writeFileSync(list, contents);
    assert.throws(() => tierFiles('safety', root), error);
  }
  writeFileSync(list, file + ' # secure-field witness\n');
  assert.deepEqual(tierFiles('safety', root), [file]);
});

test('the V5 floor retains safety, lane obligations, native controls and both graph misses', () => {
  const pins = readTierList('merge.txt'), safety = tierFiles('safety'), check = new Set(tierFiles('check'));
  assert.equal(pins.length, 282);
  for (const file of ['tests/gpause1.test.mjs', 'tests/gpause1-recorded.test.mjs'])
    assert.ok(safety.includes(file) && pins.includes(file), file);
  const scope = { changed: ['plugins/sleight/lib/repl/worker.mjs', 'plugins/sleight/lib/mac-driver/native/DriverGate.swift'] };
  const files = tierFiles('merge', ROOT, scope);
  assert.equal(new Set(files).size, files.length);
  for (const file of [...pins, ...safety]) assert.ok(files.includes(file), file);
  for (const name of ['safety-tier-mutants', 'gds1-label-fault', 'gls4a-native', 'runtime-parity-rt19b',
    'repl-darwin', 'gsr1-read-batch', 'driver-client', 'gcc1d-cell-contract', 'operation-interrupt',
    'operation-fill-batch', 'ggate-core', 'ggate-placement', 'safari-native-bg', 'gts1-target-steps',
    'prompt-budget', 'gffx2-firefox-open', 'gdec-tab-literal', 'ggconvA-keyboard-gate', 'invariants/boundaries',
    'ggconvA-route-replay', 'gsel9-closed-select', 'gbr3-keys', 'requirements', 'startup-handshake', 'native-launch-guard'])
    assert.ok(files.includes('tests/' + name + '.test.mjs'), name);
  const plan = list => mergeFiles(ROOT, list, safety, check, scope);
  for (const lost of ['safety-tier-mutants', 'gls4a-native', 'operation-interrupt', 'startup-handshake', 'gdec-cart'])
    assert.throws(() => plan(pins.filter(file => file !== 'tests/' + lost + '.test.mjs')), /missing merge witness|inventory/);
  assert.throws(() => plan([...pins, pins[0]]), /repeats/);
  assert.throws(() => plan([...pins, 'tests/gone.test.mjs']), /missing merge check file/);
  assert.throws(() => plan(pins.map(file => file.endsWith('/gdec-cart.test.mjs') ? 'tests/hand-stage.test.mjs' : file)), /inventory/);
  for (const platform of ['darwin', 'linux']) for (const cpus of [1, 6, 32])
    assert.deepEqual(testSchedule('merge', files, platform, cpus), testSchedule('check', files, platform, cpus));
});

test('integration includes changed, untracked and named tests, with hand edges and full qualification for unknown scope', () => {
  const old = 'tests/ci-environment.test.mjs', added = 'tests/test-file-deadline.test.mjs';
  const scope = mergeScope(ROOT, 'base', (_, args) => {
    if (args[0] === 'rev-parse') return ['base-sha\n'];
    if (args[0] === 'ls-files') {
      assert.ok(args.includes('--others') && args.includes('--exclude-standard'));
      return [added];
    }
    assert.ok(args.includes('--no-renames') && args.includes('base-sha') && args.includes('-z'));
    return args.includes('--diff-filter=A') ? [] : [old];
  });
  assert.deepEqual(scope.changed, [old, added]);
  assert.deepEqual(scope.added, [added]);
  assert.throws(() => mergeScope(ROOT, 'base', (_, args) => args[0] === 'rev-parse' ? ['base'] : []), /No integration diff/);
  const named = ['tests/sim-savelock-config.test.mjs'];
  const files = tierFiles('merge', ROOT, { changed: [...scope.changed, 'plugins/sleight/lib/hand/runtime-hand.mjs'], named });
  for (const file of [old, added, ...named, 'tests/hand-stage.test.mjs', 'tests/hand-sprite.test.mjs',
    'tests/hand-area-protection.test.mjs']) assert.ok(files.includes(file), file);
  assert.throws(() => tierFiles('merge', ROOT, { changed: ['unknown/source.c'] }), /full qualification/);
  assert.throws(() => tierFiles('merge', ROOT, { changed: ['tests/gone.test.mjs'] }), /invalid merge test/);
  const runner = tierFiles('merge', ROOT, { changed: ['scripts/test-tiers.mjs'] });
  for (const name of ['test-file-deadline', 'sim-savelock-config', 'ci-environment', 'consent-compile-latency'])
    assert.ok(runner.includes('tests/' + name + '.test.mjs'), name);
});

test('a missing refusal, mutant, skip, TODO, failure or cancellation blocks even with the file present', () => {
  const rows = Object.entries(refusals).flatMap(([stem, names]) => names.map(name =>
    ({ file: 'tests/' + stem + '.test.mjs', path: [name], type: 'test', outcome: 'passed' })));
  const files = [...new Set(rows.map(row => row.file))];
  assert.equal(files.length, 26);
  assert.equal(rows.length, 78);
  auditResults(files, rows);
  for (const row of rows) assert.throws(() => auditResults(files, rows.filter(other => other !== row)), /missing/);
  for (const outcome of ['skipped', 'todo', 'failed', 'cancelled'])
    assert.throws(() => auditResults(files, [...rows, { ...rows[0], outcome }]), new RegExp(outcome));
  const merge = { files, rows, flags: { default: true } };
  reconcile(merge, { ...merge, rows: [...rows].reverse() });
  assert.throws(() => reconcile(merge, { ...merge, flags: {} }), /flags/);
  assert.throws(() => reconcile(merge, { ...merge, rows: [{ ...rows[0], reason: 'host only' }, ...rows.slice(1)] }), /result differs/);
  assert.throws(() => reconcile(merge, { ...merge, rows: [...rows, rows[0]] }), /test ID/);
  assert.throws(() => reconcile(merge, { ...merge, rows: [{ ...rows[0], path: ['different parent', ...rows[0].path] }, ...rows.slice(1)] }), /test ID/);
});

test('the qualification reporter records nested IDs and real skips, ignoring pasted TAP', t => {
  const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-merge-reporter-')));
  writeFileSync(join(root, 'example.test.mjs'), [
    "import test from 'node:test';",
    "test('outer', async t => { console.log('ok 17 - fake # SKIP'); await t.test('inner', () => {}); });",
    "test('other', { skip: 'host only' }, () => {});",
  ].join('\n'));
  const env = { ...process.env, SLEIGHT_TIER_REPORT: root };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=' +
    new URL('../scripts/lib/merge-report.mjs', import.meta.url).href, 'example.test.mjs'],
  { cwd: root, env, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 0, result.stderr);
  const rows = JSON.parse(readFileSync(join(root, result.pid + '.json')));
  assert.deepEqual(rows.map(row => [row.file, row.path, row.type, row.outcome, row.reason]), [
    ['example.test.mjs', ['outer', 'inner'], 'test', 'passed', undefined],
    ['example.test.mjs', ['outer'], 'test', 'passed', undefined],
    ['example.test.mjs', ['other'], 'test', 'skipped', 'host only'],
  ]);
});

test('nightly runs bench separately even after a check failure and preserves either failure', async () => {
  const full = new Set([...nightlyFiles('check'), ...nightlyFiles('bench')]);
  for (const file of tierFiles('merge', ROOT, { changed: ['bench/release-ab/v200/runner.mjs'] }))
    assert.ok(full.has(file), file);
  for (const [check, bench] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
    const calls = [];
    const status = await nightlyJobs(script => { calls.push(script); return script === 'check' ? check : bench; });
    assert.deepEqual(calls, ['check', 'test:bench']);
    assert.equal(status, check || bench);
  }
});
