import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeSelection, lanePlan, laneSourceFile, requiredTestPlan, selectAffected, selectTests, runGates, REQUIRED_TESTS } from '../scripts/lane-gates.mjs';
import { gitPaths, nameOf, parse, sources, visit } from '../scripts/lib/lane-source.mjs';

test('includes a changed test and transitive importers through a barrel, a fixture and a cycle', () => {
  const files = new Map(Object.entries({
    'lib/core.mjs': '',
    'lib/barrel.mjs': "export { a } from './core.mjs'; export * from './cycle.mjs';",
    'lib/cycle.mjs': "export * from './barrel.mjs';",
    'tests/helper.mjs': "export * from '../lib/cycle.mjs';",
    'tests/transitive.test.mjs': "import './helper.mjs';",
    'tests/dynamic.test.mjs': "await import(new URL('../lib/core.mjs', import.meta.url).href);",
    'tests/direct.test.mjs': "import '../lib/core.mjs';",
    'bench/native-path/test/nested.test.mjs': "require('../../../lib/core.mjs');",
    'tests/unrelated.test.mjs': "const note = \"import '../lib/core.mjs'\";",
    'tests/changed.test.mjs': '',
  }));
  assert.deepEqual(selectTests(files, ['lib/core.mjs', 'tests/changed.test.mjs']), [
    'bench/native-path/test/nested.test.mjs', 'tests/changed.test.mjs', 'tests/direct.test.mjs',
    'tests/dynamic.test.mjs', 'tests/transitive.test.mjs', 'tests/unrelated.test.mjs',
  ]);
  const affected = selectAffected(files, ['lib/core.mjs']);
  assert.equal(affected.get('tests/direct.test.mjs'), 'depends on lib/core.mjs');
  assert.equal(affected.get('tests/unrelated.test.mjs'), 'text reference to lib/core.mjs');
  files.delete('lib/core.mjs');
  assert.ok(selectTests(files, ['lib/core.mjs']).includes('tests/transitive.test.mjs'), 'deleted dependency');
});

test('selects literal path and basename readers and their importing tests', () => {
  const files = new Map(Object.entries({
    'scripts/build.sh': '# compile native/Driver.swift',
    'bench/stub.mjs': "export const stub = 'Driver.swift';",
    'tests/path.test.mjs': "const source = 'native/Driver.swift';",
    'tests/stub.test.mjs': "import '../bench/stub.mjs';",
    'tests/unrelated.test.mjs': "const source = 'DriverOther.swift';",
  }));
  assert.deepEqual(selectTests(files, ['native/Driver.swift']), [
    'tests/path.test.mjs', 'tests/stub.test.mjs',
  ]);
  assert.equal(selectAffected(files, ['native/Driver.swift']).get('scripts/build.sh'), 'text reference to native/Driver.swift');
});

test('selects a corpus walker and its importers for a newly added nested fixture', () => {
  const files = new Map(Object.entries({
    'tests/corpus.mjs': `
      import { readdirSync } from 'node:fs';
      const root = new URL('./fixtures/', import.meta.url);
      function walk(dir) {
        for (const entry of readdirSync(dir)) if (entry.isDirectory()) walk(entry);
      }
      walk(root);
    `,
    'tests/corpus.test.mjs': "import './corpus.mjs';",
    'tests/other.test.mjs': "const example = './fixtures/';",
  }));
  assert.deepEqual(selectTests(files, ['tests/fixtures/nested/new.txt']), ['tests/corpus.test.mjs']);
  assert.deepEqual(selectTests(files, ['tests/fixtures-other/nested/new.txt']), []);
});

test('an empty diff still runs the four census tests', () => {
  const plan = requiredTestPlan(selectAffected(new Map(), []));
  for (const file of ['test-tiers', 'test-path-portability', 'temp-leftovers', 'gte1-diagnostics'])
    assert.equal(plan.get(`tests/${file}.test.mjs`), 'always run');
});

test('real repository walkers select the native driver census for edits and new files', () => {
  const readers = {
    'tests/mac-driver-core-contract.test.mjs': 'walks plugins/sleight/lib/mac-driver/native/',
    'tests/mac-driver-errors.test.mjs': 'walks plugins/sleight/lib/mac-driver/native/',
    'tests/native-launch-guard.test.mjs': 'reviewed directory scope plugins/sleight/lib/mac-driver/native/',
    'tests/jxa-count.test.mjs': 'walks plugins/sleight/lib/',
  };
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = sources(root, () => true, Object.keys(readers));
  for (const name of ['DriverStop.swift', 'DriverPerson.swift', 'DriverLaneGateNew.swift']) {
    const affected = selectAffected(files, [`plugins/sleight/lib/mac-driver/native/${name}`]);
    assert.deepEqual(Object.fromEntries(affected), readers, name);
  }
});

test('a repository root sweep reaches its importers even for a top-level file', () => {
  const files = new Map(Object.entries({
    'tests/tree.mjs': 'readdirSync(process.cwd());',
    'tests/tree.test.mjs': "import './tree.mjs';",
  }));
  for (const changed of ['plugins/new.mjs', 'tests/fixtures/new.txt', 'docs/new.md', 'README.md'])
    assert.deepEqual(selectTests(files, [changed]), ['tests/tree.test.mjs'], changed);
  files.set('tests/tree.mjs', 'export function scan(root) { return readdirSync(root); } readdirSync(process.cwd());');
  assert.throws(() => selectTests(files, ['README.md']), /full qualification required.*tree.mjs/);
});

test('a new unresolved repository walker is reported and needs a reviewed directory scope', () => {
  const files = new Map(Object.entries({
    'tests/new-reader.test.mjs': `
      const plugin = join(import.meta.dirname, '../plugins/sleight', selectedPlugin());
      readdirSync(plugin);
      readdirSync(new URL(\`./fixtures/\${fixtureGroup()}/\`, import.meta.url));
    `,
    'tests/temp-reader.test.mjs': 'readdirSync(join(tmpdir(), runId()));',
  }));
  const analysis = analyzeSelection(files, ['plugins/sleight/new.mjs', 'tests/fixtures/new.mjs']);
  assert.equal(analysis.unresolvedReaders, 2);
  assert.deepEqual(analysis.unreviewedWalks, [
    ['tests/new-reader.test.mjs', ['plugins/sleight', 'tests/fixtures']],
    ['tests/temp-reader.test.mjs', ['<unknown>']],
  ]);
  assert.equal(analysis.fullQualificationRequired, true);
  assert.deepEqual([...analysis.affected], []);
});

test('selects assembled Swift through helpers, source stems and spliced fixtures without a build script edit', () => {
  const files = new Map(Object.entries({
    'tests/fixture.mjs': 'export const text = macDriverReplaySource();',
    'tests/replay.test.mjs': "import './fixture.mjs';",
    'tests/build.test.mjs': 'const swift = macDriverSource();',
    'tests/fixtures/splice.mjs': "const names = ['DriverKeyboard']; names.map(name => readFile(name + '.swift'));",
    'tests/splice.test.mjs': "readFileSync(new URL('fixtures/splice.mjs', import.meta.url))",
    'tests/other.test.mjs': "readFile('DriverRenderer' + '.swift')",
  }));
  assert.deepEqual(selectTests(files, ['plugins/sleight/lib/mac-driver/native/DriverKeyboard.swift']),
    ['tests/build.test.mjs', 'tests/replay.test.mjs', 'tests/splice.test.mjs']);
});

test('host and rig edits select the headless Petdex decoder', () => {
  const petdex = 'tests/character-petdex.test.mjs';
  const files = new Map(['character-petdex', 'hand-area-protection', 'hand-sprite', 'hand-stage', 'hand-stage-stateful']
    .map(name => ['tests/' + name + '.test.mjs', '']));
  const native = 'plugins/sleight/lib/direct-browser/native/';
  const rig = 'plugins/sleight/characters/rigs/mabel.json';
  for (const path of [native + 'character-stage.swift', native + 'consent-host.swift', rig]) {
    assert.ok(selectTests(files, [path]).includes(petdex), path);
  }
  assert.deepEqual(selectTests(files, [native + 'unrelated.swift']), []);
  files.delete(petdex);
  assert.throws(() => selectTests(files, [rig]), /missing component test tests\/character-petdex/);
});

test('constructed child paths propagate transitive changes and new runtime fixture names', () => {
  const files = new Map(Object.entries({
    'tests/leaf.test.mjs': "import '../lib/changed.mjs';",
    'tests/parent.test.mjs': "const urls = ['leaf'].map(name => new URL('./' + name + '.test.mjs', import.meta.url)); spawnSync(process.execPath, ['--test', ...urls.map(fileURLToPath)]);",
    'tests/fixtures/read.mjs': "readFile(new URL('./corpus/' + choose() + '.json', import.meta.url))",
    'tests/consumer.test.mjs': "spawn('node', [join('tests', 'fixtures', 'read' + '.mjs')])",
  }));
  assert.deepEqual(selectTests(files, ['lib/changed.mjs']), ['tests/leaf.test.mjs', 'tests/parent.test.mjs']);
  assert.deepEqual(selectTests(files, ['tests/fixtures/corpus/new.json']), ['tests/consumer.test.mjs']);
  assert.deepEqual(selectTests(files, ['tests/fixtures/corpus-other/new.json']), []);
});

test('unknown scopes, selection errors and missing obligations block the plan', () => {
  const files = new Map(REQUIRED_TESTS.map(file => [file, '']));
  const named = 'tests/named.test.mjs';
  files.set(named, '');
  assert.equal(lanePlan(files, [], [named]).selected.get(named), 'named test');
  files.delete(named);
  assert.throws(() => lanePlan(files, [], [named]), /full qualification required.*named.test/);
  assert.throws(() => lanePlan(files, ['plugins/sleight/lib/repl/worker.mjs']), /full qualification required.*gsr1-read-batch/);
  files.set('bench/swift-cache.mjs', 'readdirSync(root)');
  assert.throws(() => lanePlan(files, ['plugins/new.swift']), /full qualification required.*swift-cache.test/);
  files.set(named, "spawn(process.execPath, ['--test', mystery()])");
  assert.throws(() => lanePlan(files, []), /full qualification required.*unmapped test child/);
  files.set(named, "spawn(process.execPath, ['--test', 'tests/gone.test.mjs', 'tests/named.test.mjs'])");
  assert.throws(() => lanePlan(files, []), /full qualification required.*missing test child/);
  files.set(named, "readdirSync(join('bench', choose()))");
  assert.throws(() => lanePlan(files, []), /full qualification required.*unreviewed/);
  files.set(named, 'const =');
  assert.throws(() => lanePlan(files, []), /full qualification required.*SOURCE_PARSE/);
  files.delete(named);
  files.delete(REQUIRED_TESTS[0]);
  assert.throws(() => lanePlan(files, []), /full qualification required.*required test/);
});

test('a new test or fixture selects both recursive scans via the dependency graph', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const bounds = 'tests/child-bounds.test.mjs', portability = 'tests/test-path-portability.test.mjs';
  const files = sources(root, () => true, [bounds, portability, 'tests/fixtures/child-bounds.mjs']);
  for (const path of ['tests/nested/new.test.mjs', 'tests/fixtures/nested/new.json'])
    assert.deepEqual(selectTests(files, [path]), [bounds, portability]);
  assert.deepEqual(selectTests(files, ['bench/direct-native/test/new.mjs']), [bounds]);
  assert.deepEqual(selectTests(files, ['tests-other/new.mjs']), []);
});

test('a Swift-only edit reaches the real source splices and assemblers', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const tests = ['gwc1-web-controls', 'gwc1c-pointer', 'mac-driver-keys-native']
    .map(name => 'tests/' + name + '.test.mjs');
  const files = sources(root, () => true, tests);
  assert.deepEqual(selectTests(files, ['plugins/sleight/lib/mac-driver/native/DriverKeyboard.swift']), tests);
});

test('gff8 Firefox replay selects every missed reader before adding the always-run tests', t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const base = '4184b80b1bd6d8caf8039343cd43127647e61600', head = '3b4eabedf6dcf03e83e4085d027f9f56eef846ab';
  // Shallow CI checkouts still exercise the exact name-only delta.
  const recorded = [
    'bench/release-ab/v200/driver-probe-live.mjs',
    'bench/release-ab/v200/firefox-open-live.mjs',
    'bench/release-ab/v200/firefox-open-trace.swift',
    'bench/release-ab/v200/safari-tab-live.mjs',
    'plugins/sleight/lib/mac-driver/build.mjs',
    'plugins/sleight/lib/mac-driver/native/DriverGate.swift',
    'plugins/sleight/lib/mac-driver/native/DriverKeyboard.swift',
    'plugins/sleight/lib/mac-driver/native/DriverProtocol.swift',
    'plugins/sleight/lib/repl/cua.mjs',
    'plugins/sleight/lib/repl/intent-verbs.mjs',
    'tests/fixtures/gff8-trace.swift',
    'tests/fixtures/gffx2-replay.mjs',
    'tests/fixtures/ggate-core.swift',
    'tests/fixtures/operation-runtime.mjs',
    'tests/fixtures/safari-native-bg.swift',
    'tests/gdec-tab-proof.test.mjs',
    'tests/gff8-trace-native.test.mjs',
    'tests/gffx2-firefox-open.test.mjs',
    'tests/ggate-core.test.mjs',
    'tests/gopen3b-open-gate.test.mjs',
    'tests/gprobe1.test.mjs',
    'tests/safari-native-bg.test.mjs',
  ];
  const history = [base, head].every(sha => gitPaths(root, ['rev-parse', '--disambiguate=' + sha]).join('').trim() === sha);
  const changed = history ? gitPaths(root, ['diff', '--no-renames', '--name-only', '-z', base, head, '--']) : recorded;
  assert.deepEqual(changed, recorded);
  const files = sources(root, laneSourceFile);
  const { affected, selected } = lanePlan(files, changed);
  function verify(paths) {
    for (const name of ['mac-driver-keys-native', 'child-bounds', 'test-path-portability', 'gwc1-web-controls',
      'gwc1c-pointer', 'requirements', 'startup-handshake', 'runtime-parity-results', 'gcell1-ticket-delivery',
      'runtime-parity-rt19b', 'gsr1-read-batch', 'driver-client', 'operation-interrupt', 'gcc1d-cell-contract',
      'repl-darwin', 'operation-fill-batch', 'ggate-core', 'ggate-placement', 'safari-native-bg', 'gts1-target-steps',
      'prompt-budget', 'gffx2-firefox-open', 'gdec-tab-literal', 'ggconvA-keyboard-gate', 'invariants/boundaries'])
      assert.ok(paths.has('tests/' + name + '.test.mjs'), 'omitted ' + name);
    for (const job of ['gsel9-closed-select'])
      assert.ok(paths.has('scripts/ggconvA-jobs/' + job + '.test.mjs'), job);
  }
  verify(affected);
  verify(selected);
  const omitted = new Map(affected);
  omitted.delete('tests/mac-driver-keys-native.test.mjs');
  assert.throws(() => verify(omitted), /omitted mac-driver-keys-native/);
  t.diagnostic(`gff8 (${history ? 'git diff' : 'recorded'}): ${changed.length} changes, ${selected.size} tests including required`);
});

test('the real tree has a reviewed scope for each unresolved repository walk', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = sources(root, file => /\.[cm]?js$/.test(file), ['tests', 'scripts', 'bench']);
  const { unreviewedWalks } = analyzeSelection(files, []);
  assert.deepEqual(unreviewedWalks, []);
});

test('a reviewed helper scan selects its consumer and ordinary edits follow all importers', () => {
  const files = new Map(Object.entries({
    'bench/swift-cache.mjs': 'readdirSync(unknownRoot());',
    'tests/swift-cache.test.mjs': "import '../bench/swift-cache.mjs';",
    'tests/other-compiler.test.mjs': "import '../bench/swift-cache.mjs';",
  }));
  assert.deepEqual(selectTests(files, ['plugins/new.swift']), ['tests/swift-cache.test.mjs']);
  assert.deepEqual(selectTests(files, ['plugins/new.mjs', 'plugins-other/new.swift']), []);
  assert.deepEqual(selectTests(files, ['bench/swift-cache.mjs']), ['tests/other-compiler.test.mjs', 'tests/swift-cache.test.mjs']);
});

const intentPath = 'plugins/sleight/lib/repl/intent-verbs.mjs';
const operationPaths = ['card', 'decision', 'fill-batch', 'interrupt', 'window'].map(name => `tests/operation-${name}.test.mjs`);
const runtimePath = 'tests/fixtures/operation-runtime.mjs';
const selectionPath = 'plugins/sleight/lib/runtime-select.mjs';

// Check the extra edges independently of the selector's reasons. Require both
// a call and its reviewed operand in the AST, then follow the target's imports.
// Ordinary new consumers still need an import witness, even at the same count.
const intentEdges = new Map([
  ['tests/bench-plugin-arm.test.mjs', ['execFileSync', 'bench/approve.mjs']],
  ['tests/bench-runtime-options.test.mjs', ['spawnSync', 'bench/replay/safari-address-repro.mjs']],
  ['tests/cursor-character.test.mjs', ['spawnSync', 'plugins/sleight/lib/launch.mjs']],
  ['tests/engine-update.test.mjs', ['spawn', 'tests/fixtures/restart-launcher.mjs', 'fixtures/restart-launcher.mjs']],
  ['tests/lease-launcher.test.mjs', ['spawn', 'tests/fixtures/lease-launcher.mjs', 'fixtures/lease-launcher.mjs']],
  ['tests/startup-handshake.test.mjs', ['spawn', 'tests/fixtures/deferred-startup-launcher.mjs', 'fixtures/deferred-startup-launcher.mjs']],
  ['tests/glide-preapproved-mutations.test.mjs', ['spawnSync', 'tests/mac-safety-relay.test.mjs']],
  ['tests/helpers/ggconvA-route-replays.mjs', ['spawnSync', 'tests/gsel9-closed-select.test.mjs', 'gsel9-closed-select']],
  ['tests/requirements.test.mjs', ['spawnSync', 'tests/prompt-budget.test.mjs', 'prompt-budget']],
  ['tests/safety-tier-mutants.test.mjs', ['spawnSync', 'tests/runtime-parity-gpr5.test.mjs', 'runtime-parity-gpr5']],
  ['tests/temp-leftovers.test.mjs', ['leftoverAfter', 'tests/open-file.test.mjs', './open-file.test.mjs']],
  ['tests/turbo-v3-server.test.mjs', ['spawnSync', 'bench/turbo/v3-server.mjs']],
  ['tests/sitpres2.test.mjs', ['moduleFor', 'bench/double-keys-client.mjs', 'double-keys-client']],
  ['tests/fixtures/windows-confinement-behavior.mjs', ['mutatedModule', 'plugins/sleight/lib/driver-safety.mjs', 'driver-safety.mjs']],
  ['tests/legacy-engine-imports.test.mjs', ['sources', intentPath, 'plugins/sleight/']],
  ['tests/mac-driver-request-coverage.test.mjs', ['sources', intentPath, 'plugins/sleight/lib']],
  ['scripts/live-dom-runner.mjs', ['command', 'tests/gdec-safari-landing.test.mjs', '--test']],
  ['scripts/runtime-parity-results.mjs', ['spawn', 'tests/gdec-safari-landing.test.mjs', '--test']],
]);

function checkConsumers(files, selected, reviewed, operations) {
  const imports = new Map();
  function edges(file) {
    if (!imports.has(file)) {
      const paths = new Set();
      const [call, target, operand = target] = intentEdges.get(file) ?? [];
      let called = false, referenced = false;
      if (files.has(file) && /\.[cm]?js$/.test(file)) visit(parse(files.get(file), file), node => {
        if (call && node.type === 'CallExpression' && nameOf(node.callee) === call) called = true;
        if (target && node.type === 'Literal' && node.value === operand) referenced = true;
        if (!['ImportDeclaration', 'ImportExpression', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type)) return;
        const path = node.source?.value;
        if (path?.startsWith('.')) paths.add(posix.join(posix.dirname(file), path));
      });
      if (called && referenced) paths.add(target);
      imports.set(file, paths);
    }
    return imports.get(file);
  }
  function reachesIntent(file, seen = new Set()) {
    if (seen.has(file)) return false;
    seen.add(file);
    return edges(file).has(intentPath) || [...edges(file)].some(path => reachesIntent(path, seen));
  }
  const prior = new Set(reviewed);
  assert.equal(prior.size, reviewed.length);
  assert.ok(prior.size <= 750, 'prior intent consumer bound');
  for (const file of [...reviewed, ...operations]) assert.ok(selected.includes(file), 'missing consumer ' + file);
  for (const file of operations) {
    // The interrupt tests exercise the evaluator directly since the permit-age cases retired.
    const [first, second] = file === 'tests/operation-interrupt.test.mjs'
      ? ['plugins/sleight/lib/repl/worker.mjs', 'plugins/sleight/lib/repl/cua.mjs']
      : [runtimePath, selectionPath];
    assert.ok(edges(file).has(first) && edges(first).has(second) && edges(second).has(intentPath),
      'missing operation import chain ' + file);
  }
  for (const file of selected) {
    if (!prior.has(file)) assert.ok(reachesIntent(file), 'unexplained intent consumer ' + file);
  }
}

test('intent growth needs an import witness even if another consumer disappears', () => {
  const prior = 'tests/prior.test.mjs', extra = 'tests/extra.test.mjs', helper = 'tests/helper.mjs';
  const files = new Map([[intentPath, ''], [prior, `import '../${intentPath}';`],
    [extra, "import './helper.mjs';"], [helper, `import './extra.test.mjs'; export * from '../${intentPath}';`]]);
  const selected = selectTests(files, [intentPath]);
  assert.deepEqual(selected, [extra, prior]);
  checkConsumers(files, selected, [prior], []);
  assert.throws(() => checkConsumers(files, [extra], [prior], []), /missing consumer/);
  files.set(helper, `import './extra.test.mjs'; // import '../${intentPath}';`);
  assert.deepEqual(selectTests(files, [intentPath]), selected);
  assert.throws(() => checkConsumers(files, selected, [prior], []), /unexplained intent consumer/);
});

test('the production selector keeps native consumers and bounds the intent change', t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = sources(root, file => /\.(?:[cm]?js|json|swift|txt|ts|sh)$/.test(file), ['plugins', 'tests', 'scripts', 'bench']);
  const swift = selectTests(files, ['plugins/sleight/lib/mac-driver/native/DriverStop.swift']);
  if (swift.length > 80) t.diagnostic(`Warning: DriverStop.swift selected ${swift.length} files (above 80)`);
  for (const name of ['mac-driver-core-contract', 'mac-driver-errors', 'native-launch-guard', 'gte1-diagnostics'])
    assert.ok(swift.includes(`tests/${name}.test.mjs`), name);
  const reviewed = readFileSync(new URL('./fixtures/intent-consumers.txt', import.meta.url), 'utf8').trim().split('\n');
  const intent = selectTests(files, [intentPath]);
  checkConsumers(files, intent, reviewed, operationPaths);
  // Both Safari landing suites (GB2) reach intent-verbs through runtime-select and must stay selected.
  for (const file of ['tests/gdec-safari-landing.test.mjs', 'tests/gdec-safari-replay.test.mjs'])
    assert.ok(intent.includes(file), file);
  t.diagnostic(`intent consumers: ${reviewed.length} reviewed, ${intent.length - reviewed.length} witnessed`);
});

test('resolves a reassigned path passed to a local helper', () => {
  const files = new Map([['tests/walker.test.mjs', `
    let root;
    root = fileURLToPath(new URL('../', import.meta.url));
    function visit(directory = 'bench/default') {
      return readdirSync(join(root, directory));
    }
    visit('tests/one');
    visit();
  `]]);
  for (const directory of ['tests/one', 'bench/default']) {
    assert.equal(selectAffected(files, [directory + '/new.txt']).get('tests/walker.test.mjs'), `walks ${directory}/`);
  }
  assert.deepEqual(selectTests(files, ['plugins/new.mjs']), []);
});

test('retains a reviewed directory scope when the base path comes from a caller', () => {
  const files = new Map([['bench/windows/run-checks.mjs', `
    export function scan(root) { return readdirSync(join(root, 'tests')); }
  `]]);
  assert.equal(selectAffected(files, ['tests/new.txt']).get('bench/windows/run-checks.mjs'), 'reviewed directory scope tests/');
  assert.deepEqual([...selectAffected(files, ['plugins/new.mjs'])], []);
});

test('executes each test in a separate niced command and preserves a failing status', async () => {
  const calls = [], lines = [];
  const status = await runGates(['tests/failing.test.mjs', ...REQUIRED_TESTS], {
    run(command, args) { calls.push([command, ...args]); return { status: calls.length === 1 ? 7 : 0 }; },
    async waitForLoad() {},
    print(line) { lines.push(line); },
  });
  assert.equal(status, 1);
  assert.equal(calls.length, REQUIRED_TESTS.length + 2);
  for (const [i, file] of ['tests/failing.test.mjs', ...REQUIRED_TESTS].entries())
    assert.deepEqual(calls[i], ['nice', '-n', '15', process.execPath, '--test', '--test-concurrency=1', file]);
  assert.deepEqual(calls.at(-1), ['nice', '-n', '15', process.execPath, 'scripts/invariants.mjs',
    '--only', 'F1,G2,K1,H1,H2,G1,B6', '--cases', '12', '--flags', 'all', '--concurrency', '1']);
  assert.match(lines.join('\n'), /tests\/failing\.test\.mjs.*exit=7/);
  assert.match(lines.at(-1), /invariants.*exit=0/);
});
