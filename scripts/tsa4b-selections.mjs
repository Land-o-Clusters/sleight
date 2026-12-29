// Read-only static selection. Never import a bench runner to discover dependencies.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { suiteFiles, tierFiles } from './test-tiers.mjs';
const root = process.cwd(), memo = new Map();
function closure(file, active = new Set()) {
  if (memo.has(file)) return memo.get(file);
  if (active.has(file)) return new Set();
  active.add(file);
  const result = new Set([file]);
  if (!existsSync(file)) return result;
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true), specs = [];
  function walk(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) specs.push(node.moduleSpecifier);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require')) specs.push(node.arguments[0]);
    if (ts.isNewExpression(node) && node.expression.getText(source) === 'URL' && node.arguments?.[1]?.getText(source) === 'import.meta.url') specs.push(node.arguments[0]);
    ts.forEachChild(node, walk);
  }
  walk(source);
  for (const node of specs) {
    if (!node || !(ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) || !node.text.startsWith('.')) continue;
    const path = resolve(dirname(file), node.text);
    if (!/\.[cm]?[jt]sx?$/.test(path) || !existsSync(path)) continue;
    for (const dependency of closure(path, new Set(active))) result.add(dependency);
  }
  memo.set(file, result); return result;
}
const changed = ['bench/swift-cache.mjs', 'scripts/measure-test-plumbing.mjs', 'tests/fixtures/file-timing-reporter.mjs',
  'tests/fixtures/swift-compile-metrics.mjs', 'scripts/test-tiers.mjs'].map(file => resolve(file));
const all = suiteFiles(), check = new Set(tierFiles('check'));
const importers = all.filter(file => [...closure(resolve(file))].some(path => changed.includes(path)));
const compiling = all.filter(file => check.has(file) && [...closure(resolve(file))].some(path => /\bswiftc\b|\bcachedSwiftc\b|\bcompileSwiftHelper\b/.test(readFileSync(path, 'utf8'))));
const slow = ['sitpres2', 'sealed-settings-mutations', 'hand-stage', 'hand-stage-resume', 'direct-browser-mc1', 'character-rebuild',
  'direct-browser-whole.real', 'consent-legal.real', 'character-stage-native', 'consent-guard-probe', 'hand-cost',
  'direct-browser-submit-fence.real', 'direct-browser-pdf-fonts', 'sitting-system-overlay', 'person-checks-1-5',
  'direct-browser-point-geometry.real', 'mac-driver-read-reuse', 'direct-browser-points.real', 'shell-card-probe', 'person-checks-click-events']
  .map(name => `tests/${name}.test.mjs`);
const required = ['tests/swift-cache.test.mjs', 'tests/test-tiers.test.mjs', 'tests/file-timing-reporter.test.mjs',
  'tests/child-bounds.test.mjs', 'tests/prompt-budget.test.mjs', 'tests/action-outcomes.test.mjs'];
for (const [name, files] of Object.entries({ importers, compiling, slow, combined: [...new Set([...importers, ...compiling, ...slow, ...required])].sort() })) {
  writeFileSync(`/private/tmp/tsa4b-${name}.txt`, files.join('\n') + '\n'); console.log(name, files.length);
}
