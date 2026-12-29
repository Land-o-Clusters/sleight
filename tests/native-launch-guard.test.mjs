import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModule } from '../plugins/sleight/vendor/meriyah/dist/meriyah.min.mjs';
import { suiteFiles, testProcessOptions, testRunnerArgs } from '../scripts/test-tiers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const methods = new Set(['spawnSync', 'spawn', 'execFile', 'execFileSync', 'exec', 'execSync']);
const nativeTarget = /\b(?:consent-host|hand-host|appkit-host|offspace-probe|rt31-probe|input-witness-probe|cursor-narration-host|sleight-mac-driver)\b|--(?:hand(?:-dump)?|ring-plan-dump|stage(?:-producer(?:-reader)?)?-dump|perch-dump|channels-selftest|narration-selftest|call-host-selftest|cursor-menu-dump|pause-control-dump|selftest-hover-constructor)\b/;
const measuredFiles = ['tests/hand-ring.test.mjs', 'tests/hand-stage.test.mjs', 'tests/hand-sprite.test.mjs'];
const memberName = node => node?.property?.name ?? node?.property?.value;

function unprotectedLaunches(source, file, tiered) {
  const ast = parseModule(source, { next: true, loc: true, ranges: true });
  const imports = new Map();
  const localLimiter = ast.body.some(node => node.type === 'ImportDeclaration' &&
    node.source.value.endsWith('/helpers/native-launch.mjs'));
  for (const node of ast.body) {
    if (node.type !== 'ImportDeclaration' || !['node:child_process', 'child_process'].includes(node.source.value)) continue;
    for (const specifier of node.specifiers) {
      if (methods.has(specifier.imported?.name)) imports.set(specifier.local.name, specifier.imported.name);
    }
  }

  const findings = [];
  function visit(node) {
    if (node.type === 'CallExpression') {
      const name = memberName(node.callee) ?? node.callee.name;
      const method = imports.get(name) ?? name;
      const operands = node.arguments.map(arg => source.slice(arg.start, arg.end)).join(' ');
      const rawBinding = node.callee.object?.type === 'CallExpression' &&
        memberName(node.callee.object.callee) === 'binding' && node.callee.object.arguments[0]?.value === 'spawn_sync';
      const shell = method === 'exec' || method === 'execSync' || node.arguments.some(arg =>
        arg.type === 'ObjectExpression' && arg.properties.some(prop => prop.key?.name === 'shell' && prop.value?.value));
      const unavailable = !tiered.has(file) && !localLimiter;
      const rawImport = measuredFiles.includes(file) && imports.has(node.callee.name);
      if (rawBinding || (methods.has(method) && nativeTarget.test(operands) &&
          (shell || unavailable || rawImport))) {
        findings.push(file + ':' + node.loc.start.line + ': ' + name);
      }
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) if (child?.type) visit(child);
    }
  }
  visit(ast);
  return findings;
}

function* testSources(directory, suffix) {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const file = directory + '/' + entry.name;
    if (entry.isDirectory()) yield* testSources(file, suffix);
    else if (entry.isFile() && file.endsWith(suffix)) yield file;
  }
}

test('native helper tests use the launch preload and known helper calls have no direct bypass', () => {
  const launchPreload = '--import=' + new URL('./helpers/native-launch-preload.mjs', import.meta.url).href;
  assert.equal(testProcessOptions(), launchPreload);
  assert.equal(testProcessOptions('--no-warnings'), '--no-warnings ' + launchPreload);
  const setup = fileURLToPath(new URL('./helpers/file-deadline.mjs', import.meta.url));
  assert.deepEqual(testRunnerArgs(measuredFiles, 4, ['--test-reporter=tap']),
    ['--test', '--test-concurrency=4', '--test-global-setup=' + setup, '--test-reporter=tap', ...measuredFiles]);
  for (const option of ['--test-isolation=none', '--experimental-test-isolation=none', '--test-global-setup=other'])
    assert.throws(() => testRunnerArgs(measuredFiles, 4, [option]), /supervised/);
  const runner = readFileSync(join(root, 'scripts/test-tiers.mjs'), 'utf8');
  assert.match(runner, /NODE_OPTIONS: testProcessOptions\(process\.env\.NODE_OPTIONS\)/);
  assert.match(runner, /const args = testRunnerArgs\(files, workers, extra\)/);
  assert.match(runner, /spawn\(process\.execPath, args,/);
  const tiered = new Set(suiteFiles(root));
  for (const file of measuredFiles) assert.match(readFileSync(join(root, file), 'utf8'), /from '\.\/helpers\/native-launch\.mjs'/);
  const fixtures = [...testSources('tests/fixtures', '.mjs')];
  // Fixtures run inside a tier test or inherit the preload in its Node subprocesses.
  const preload = new Set([...tiered, ...fixtures]);
  const findings = [];
  for (const file of [...testSources('tests', '.test.mjs'), ...testSources('bench', '.test.mjs'), ...fixtures]) {
    const source = readFileSync(join(root, file), 'utf8');
    if (nativeTarget.test(source) || source.includes('spawn_sync')) {
      findings.push(...unprotectedLaunches(source, file, preload));
    }
  }
  assert.deepEqual(findings, []);
});

test('one direct consent-host launch added to a test fails the source scan', () => {
  const tiered = new Set(suiteFiles(root));
  const file = measuredFiles[0];
  const source = readFileSync(join(root, file), 'utf8');
  assert.deepEqual(unprotectedLaunches(source, file, tiered), []);
  const mutant = source + "\nimport { spawnSync as raw } from 'node:child_process';\n" +
    "test('direct launch mutant', t => raw(build(t), ['--ring-plan-dump'], { timeout: 3000, killSignal: 'SIGKILL' }));\n";
  assert.deepEqual(unprotectedLaunches(mutant, file, tiered), [file + ':' + (source.split('\n').length + 2) + ': raw']);

  const standalone = 'bench/standalone.test.mjs';
  const bare = "import { spawnSync } from 'node:child_process';\n" +
    "spawnSync('/fixture/consent-host', ['--ring-plan-dump'], { timeout: 3000, killSignal: 'SIGKILL' });";
  assert.deepEqual(unprotectedLaunches(bare, standalone, tiered), [standalone + ':2: spawnSync']);
});

test('the source scan catches a low-level launch that bypasses the tier preload', () => {
  const file = 'tests/hand-perch.test.mjs';
  const mutant = "process.binding('spawn_sync').spawn({ file: compiled, args: [compiled, '--perch-dump'] });";
  assert.deepEqual(unprotectedLaunches(mutant, file, new Set([file])), [file + ':1: spawn']);
});

test('the source scan rejects a known native helper hidden in a shell command', () => {
  const file = 'tests/hand-perch.test.mjs';
  const mutant = "import { execSync as run } from 'node:child_process'; run('/fixture/consent-host --perch-dump');";
  assert.deepEqual(unprotectedLaunches(mutant, file, new Set([file])), [file + ':1: run']);
});
