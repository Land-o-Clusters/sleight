#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { gitPaths, javascript, nameOf, parse, sources, testFile, textOf, visit } from './lib/lane-source.mjs';
import { checkLaneHygiene } from './lib/lane-hygiene.mjs';
import { directoryReferences } from './lib/lane-walks.mjs';
import { childScopes, componentTests, reviewedExternalWalk, walkScopes } from './lib/lane-walk-scopes.mjs';

export const REQUIRED_TESTS = Object.freeze([
  'tests/child-bounds.test.mjs', 'tests/prompt-budget.test.mjs', 'tests/action-outcomes.test.mjs',
  'tests/glide-startup.test.mjs', 'tests/gte1-diagnostics.test.mjs',
  'tests/lane-hygiene.test.mjs', 'tests/mac-driver-request-coverage.test.mjs',
  'tests/test-tiers.test.mjs', 'tests/test-path-portability.test.mjs', 'tests/temp-leftovers.test.mjs',
]);
const readerFile = /^(?:tests|bench|scripts)\//;
const laneTest = file => testFile.test(file) || /^scripts\/ggconvA-jobs\/[^/]+\.test\.mjs$/.test(file);
const nativeDriver = /^plugins\/sleight\/lib\/mac-driver\/native\/[^/]+\.swift$/;
export const laneSourceFile = file => javascript.test(file) || readerFile.test(file);
// An operator's live-queue marker, when the operator names one; public files carry no private paths.
const liveLocks = ['/tmp/sleight-hold', '/private/tmp/sleight-live.lock',
  ...process.env.LANE_GATES_LIVE_QUEUE_PATH ? [process.env.LANE_GATES_LIVE_QUEUE_PATH] : []];
const invariantArgs = ['scripts/invariants.mjs', '--only', 'F1,G2,K1,H1,H2,G1,B6',
  '--cases', '12', '--flags', 'all', '--concurrency', '1'];
// The stage suite combines its own 15-minute mutation check with independent
// native controls and fuzz tests, each with its own deadline.
const testFileTimeouts = { 'tests/hand-stage.test.mjs': 45 * 60_000 };

function sourceReferences(source, file) {
  const paths = new Set();
  const ast = parse(source, file);
  visit(ast, node => {
    const callee = nameOf(node.callee);
    const specifier = textOf(node.source) ??
      (node.type === 'CallExpression' && callee === 'require' ? textOf(node.arguments[0]) : undefined) ??
      (node.type === 'NewExpression' && nameOf(node.callee) === 'URL' &&
        node.arguments[1]?.object?.type === 'MetaProperty' && nameOf(node.arguments[1].property) === 'url'
        ? textOf(node.arguments[0]) : undefined);
    if (specifier?.startsWith('./') || specifier?.startsWith('../')) {
      const url = new URL(specifier, new URL(file, 'file:///'));
      paths.add(decodeURIComponent(url.pathname.slice(1)));
    }
  });
  const walks = readerFile.test(file) ? directoryReferences(ast, file) : {};
  for (const path of walks.fileRefs ?? []) paths.add(path);
  return { paths, ...walks };
}

export function analyzeSelection(files, changed) {
  try { return collectSelection(files, changed); }
  catch (error) { throw Error('full qualification required: ' + error.message, { cause: error }); }
}

function collectSelection(files, changed) {
  const reverse = new Map(), known = new Set([...files.keys(), ...changed]);
  const directories = new Set();
  const literalPaths = changed.map(file => [file, posix.basename(file)]);
  const affected = new Map(changed.map(file => [file, 'changed']));
  const readers = new Map();
  const scopedReaders = new Map();
  const unreviewedWalks = [];
  const problems = [];
  const swift = changed.filter(file => file.endsWith('.swift')).map(path => [path, posix.basename(path, '.swift')]);
  const assembled = swift.find(([path]) => nativeDriver.test(path))?.[0];
  let unresolvedReaders = 0;
  for (const file of changed) {
    if (posix.isAbsolute(file) || file.split('/').some(part => !part || part === '.' || part === '..'))
      throw Error('invalid changed path ' + file);
    directories.add('.');
    for (let dir = posix.dirname(file); dir !== '.'; dir = posix.dirname(dir)) directories.add(dir);
    for (const [pattern, names] of componentTests) if (pattern.test(file)) {
      for (const name of names) {
        const test = `tests/${name}.test.mjs`;
        if (!files.has(test)) problems.push(`missing component test ${test} for ${file}`);
        else readers.set(test, `component witness for ${file}`);
      }
    }
  }
  for (const [file, source] of files) {
    const { paths = [], directoryRefs = [], possibleDirectories = [], unresolvedWalks, fixtureRoots = [], unknownChild,
      childRefs = [], readRefs = [] } =
      javascript.test(file) ? sourceReferences(source, file) : {};
    if (unresolvedWalks) unresolvedReaders++;
    const scope = walkScopes.get(file);
    const covered = dir => scope?.directories.some(root => root === '.' || dir === root || dir.startsWith(`${root}/`));
    if (unresolvedWalks && !reviewedExternalWalk(file, source)) {
      const uncovered = [...possibleDirectories].filter(dir => !covered(dir) && !(scope?.dynamicRoot && dir === '.'));
      if (unresolvedWalks > (scope?.walks ?? (scope ? 1 : 0)) && !uncovered.length) uncovered.push('<unknown>');
      if (uncovered.length) unreviewedWalks.push([file, uncovered.sort()]);
    }
    if (unknownChild && !childScopes.has(file)) problems.push(`unmapped test child in ${file}`);
    for (const child of childRefs) if (!files.has(child)) problems.push(`missing test child ${child} in ${file}`);
    for (const root of childScopes.get(file) ?? []) {
      for (const path of known) if (laneTest(path) && path.startsWith(root + '/')) paths.add(path);
    }
    for (const path of paths) {
      const found = [path, ...['.mjs', '.js', '.cjs', '.json'].map(ext => path + ext),
        ...['index.mjs', 'index.js', 'index.cjs'].map(name => posix.join(path, name))]
        .find(candidate => known.has(candidate));
      if (!found) continue;
      if (!reverse.has(found)) reverse.set(found, new Set());
      reverse.get(found).add(file);
    }
    const directory = scope?.directories.find(dir => changed.some(path => (dir === '.' || path === dir || path.startsWith(`${dir}/`)) &&
      (!scope.extensions || scope.extensions.includes(posix.extname(path)))));
    if (directory && scope.tests) {
      scopedReaders.set(file, `reviewed directory scope ${directory}/`);
      if (!scope.tests.length) problems.push(`empty walk consumer list for ${file}`);
      for (const test of scope.tests) {
        if (!files.has(test) || !laneTest(test)) problems.push(`missing walk consumer ${test} for ${file}`);
        else if (!readers.has(test)) readers.set(test, `reviewed directory scope via ${file}`);
      }
    }
    if (!readerFile.test(file) || source.includes('\0') || affected.has(file)) continue;
    const read = [...readRefs].find(path => changed.includes(path));
    const literal = literalPaths.find(([path, basename]) => source.includes(path) || source.includes(basename));
    const inferred = [...directoryRefs].find(dir => !covered(dir) && directories.has(dir));
    const fixture = [...fixtureRoots].find(dir => !covered(dir) && directories.has(dir));
    // A splice may name a type (DriverGate) or form a filename from a
    // stem. Include the helper itself so its consumers follow transitively.
    const native = assembled && /\b(?:macDriver(?:Replay)?Source|macDriverBuildInfo|prepareMacDriver)\b/.test(source) ? assembled :
      swift.find(([path, stem]) => (nativeDriver.test(path) && /^Driver[A-Z]/.test(stem) && source.includes(stem)) ||
        ['"', "'", '`'].some(q => source.includes(q + stem + q)))?.[0];
    if (read) readers.set(file, `depends on ${read}`);
    else if (literal) readers.set(file, source.includes(literal[0]) || literal[1] === literal[0]
      ? `text reference to ${literal[0]}` : `text reference to ${literal[0]} (basename ${literal[1]})`);
    else if (directory && !scope.tests) readers.set(file, `reviewed directory scope ${directory}/`);
    else if (inferred) readers.set(file, `walks ${inferred}/`);
    else if (fixture) readers.set(file, `reads fixtures under ${fixture}/`);
    else if (native) readers.set(file, `assembles ${native}`);
  }
  // Prefer a parsed direct edge to a textual mention of the same path.
  for (const dependency of changed) {
    for (const importer of reverse.get(dependency) ?? []) {
      if (!affected.has(importer)) affected.set(importer, `depends on ${dependency}`);
    }
  }
  for (const [file, reason] of readers) {
    if (!affected.has(file)) affected.set(file, reason);
  }
  for (const [file] of affected) {
    for (const importer of reverse.get(file) ?? []) {
      if (!affected.has(importer)) affected.set(importer, `depends on ${file}`);
    }
  }
  // Report the scanned helper without turning its generic importers into walk consumers.
  for (const [file, reason] of scopedReaders) if (!affected.has(file)) affected.set(file, reason);
  // Name the fix: an edited reader drops out of the reviewed list until its line is re-reviewed.
  for (const [file, dirs] of unreviewedWalks)
    problems.push(`${file} has unreviewed directory scopes: ${dirs.join(', ')} (review the walk, then update its ` +
      '"path sha256" line in scripts/lib/lane-external-walks.txt or add a scope in scripts/lib/lane-walk-scopes.mjs)');
  return { affected: new Map([...affected.keys()].filter(file => files.has(file)).sort().map(file => [file, affected.get(file)])),
    unresolvedReaders, unreviewedWalks, problems, fullQualificationRequired: problems.length > 0 };
}

export function selectAffected(files, changed) {
  const { affected, problems } = analyzeSelection(files, changed);
  if (problems.length) throw Error('full qualification required: ' + problems.join('\n'));
  return affected;
}

export function selectTests(files, changed) {
  return [...selectAffected(files, changed).keys()].filter(laneTest);
}

export function requiredTestPlan(affected, named = []) {
  const selected = new Map([...affected].filter(([file]) => laneTest(file)));
  for (const file of REQUIRED_TESTS) {
    const reason = selected.get(file);
    selected.set(file, reason ? `${reason}; always run` : 'always run');
  }
  for (const file of named) if (!selected.has(file)) selected.set(file, 'named test');
  return selected;
}

export function lanePlan(files, changed, named = []) {
  const analysis = analyzeSelection(files, changed);
  const selected = requiredTestPlan(analysis.affected, named);
  const problems = [...analysis.problems];
  for (const file of selected.keys()) {
    if (!laneTest(file) || !files.has(file)) problems.push('missing or invalid required test ' + file);
  }
  if (problems.length) throw Error('full qualification required: ' + problems.join('\n'));
  return { ...analysis, selected };
}

async function waitForLoad() {
  while (liveLocks.some(lock => existsSync(lock)) || loadavg()[0] > 8) {
    console.log('Waiting for the live queue and machine hold to clear and one-minute load to fall to 8.');
    await delay(60000);
  }
}

export async function runGates(files, { run, waitForLoad: wait = waitForLoad, print = console.log }) {
  const jobs = files.map(file => [file, ['--test', '--test-concurrency=1', file]]);
  jobs.push([invariantArgs[0], invariantArgs]);
  let failed = false;
  for (const [label, args] of jobs) {
    await wait();
    const result = run('nice', ['-n', '15', process.execPath, ...args], label === invariantArgs[0]);
    print(`${label} exit=${result.status ?? 'none'}${result.signal ? ' signal=' + result.signal : ''}${result.error ? ' error=' + result.error.code : ''}`);
    if (result.status !== 0) failed = true;
    if (result.signal === 'SIGINT' || result.signal === 'SIGTERM') break;
  }
  return Number(failed);
}

export async function main(argv) {
  const planOnly = argv[0] === '--plan';
  const args = planOnly ? argv.slice(1) : argv;
  const baseArgs = args[0] === '--base' ? args.slice(1) : args;
  const [base] = baseArgs;
  if (!base || baseArgs.length !== 1 || base.startsWith('--')) {
    console.error('Usage: node scripts/lane-gates.mjs [--plan] [--base] BASE');
    return 2;
  }
  const root = fileURLToPath(new URL('..', import.meta.url));
  const [ref] = gitPaths(root, ['rev-parse', '--verify', '--end-of-options', base + '^{commit}']);
  const sha = ref.trim();
  const untracked = gitPaths(root, ['ls-files', '-z', '--others', '--exclude-standard']);
  const changed = [...new Set([...gitPaths(root, ['diff', '--no-renames', '--name-only', '-z', sha, '--']), ...untracked])].sort();
  const added = [...new Set([...gitPaths(root, ['diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', sha, '--']), ...untracked])];
  const files = sources(root, laneSourceFile);
  const { affected, unresolvedReaders, selected } = lanePlan(files, changed);
  const readers = [...affected].filter(([file, reason]) =>
    readerFile.test(file) && !laneTest(file) && /^(?:text reference |walks |reviewed directory scope |assembles |reads fixtures )/.test(reason));
  for (const file of changed) console.log(`${file} ${laneTest(file) ? 'changed test' : 'changed path'}`);
  for (const [file, reason] of readers) console.log(`${file} selected dependency (${reason})`);
  for (const [file, reason] of selected) console.log(`${file} selected (${reason})`);
  console.log(`Lane selection: ${selected.size} test files, ${readers.length} text or directory dependencies.`);
  console.log(`Directory walks with unresolved arguments: ${unresolvedReaders} reader files.`);
  console.log(invariantArgs.join(' ') + ' selected');
  if (planOnly) return 0;

  const issues = checkLaneHygiene(root, added.filter(laneTest));
  for (const issue of issues) console.error(issue);
  if (issues.length) return 1;
  console.log('Lane source checks exit=0');

  const scratch = join(root, '.dev');
  mkdirSync(scratch, { recursive: true });
  const owned = mkdtempSync(join(scratch, 'lane-gates-'));
  let tmp;
  try {
    const config = join(owned, 'config');
    mkdirSync(config);
    // Some benchmark tests require fixtures outside Git, and macOS observers
    // only admit fixture documents under the system temporary root.
    tmp = mkdtempSync(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'sleight-lane-gates-'));
    const env = { ...process.env, CLAUDE_CONFIG_DIR: config, TMPDIR: tmp };
    const invariantEnv = { ...env };
    // The invariant runner overlays each shard's flags, including an empty default shard.
    for (const key of ['DIRECT', 'BIND', 'ABSORB']) delete invariantEnv['SLEIGHT_GLIDE_' + key];
    const status = await runGates([...selected.keys()], {
      run: (command, args, invariant) => spawnSync(command, args, {
        cwd: root, stdio: 'inherit', timeout: testFileTimeouts[args.at(-1)] ?? 900000, killSignal: 'SIGKILL',
        env: invariant ? invariantEnv : env,
      }),
    });
    console.log(`Lane gates exit=${status}`);
    return status;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    rmSync(owned, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message.startsWith('full qualification required') ? error.message : 'full qualification required: ' + error.message);
    process.exitCode = 2;
  }
}
