import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { packageSkip } from './requirements.mjs';
import { sources } from '../scripts/lib/lane-source.mjs';

const parserSkip = packageSkip('typescript');
const ts = parserSkip ? undefined : (await import('typescript')).default;
const plugin = 'plugins/sleight/';
const legacy = plugin + 'lib/legacy-engine/';
const launcher = plugin + 'lib/launch.mjs';
const entry = './legacy-engine/start.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
// Only the launcher and setup (which imports it from the launcher) may name the runtime switch.
const switchUsers = new Set([launcher, plugin + 'lib/setup.mjs']);
// Folds string literals, + concatenations, parentheses and templates into text. A substitution becomes \u0000, so a
// template that spells the folder around an expression still shows it.
function folded(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return folded(node.expression);
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => (folded(span.expression) ?? '\u0000') + span.literal.text).join('');
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = folded(node.left), right = folded(node.right);
    return left === undefined && right === undefined ? undefined : (left ?? '\u0000') + (right ?? '\u0000');
  }
  return undefined;
}
const namesEngine = text => text.replaceAll('\u0000', '').split(/[/\\]/).includes('legacy-engine') ||
  text.split(/[/\\]/).includes('legacy-engine');

function checkBoundary(files) {
  const imports = [];
  const violations = [];
  for (const [file, text] of files) {
    if (file.startsWith(legacy)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isIdentifier(node) && node.text === 'loadLegacyEngine' && !switchUsers.has(file)) {
        violations.push(file + ':' + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1));
      }
      const parentFolds = node.parent && folded(node.parent) !== undefined && !ts.isCallExpression(node.parent);
      const text = parentFolds ? undefined : folded(node);
      if (text !== undefined && !ts.isStringLiteralLike(node) && namesEngine(text)) {
        violations.push(file + ':' + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1));
        return;
      }
      if (ts.isStringLiteralLike(node) && !parentFolds && node.text.split(/[/\\]/).includes('legacy-engine')) {
        const call = node.parent;
        const statement = call.parent;
        const fn = statement.parent?.parent;
        const allowed = file === launcher && node.text === entry &&
          ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword &&
          ts.isReturnStatement(statement) && statement.expression === call &&
          fn && ts.isFunctionDeclaration(fn) && fn.name?.text === 'loadLegacyEngine' && fn.parent === source;
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        (allowed ? imports : violations).push(file + ':' + line);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return { imports, violations };
}

test('the plugin imports legacy engine files only through the launcher runtime switch', { skip: parserSkip }, () => {
  const files = sources(root, file => /\.[cm]?[jt]sx?$/.test(file), [plugin + 'lib', plugin + 'hooks']);
  const { imports, violations } = checkBoundary(files);
  assert.deepEqual(violations, []);
  assert.equal(imports.length, 1, 'loadLegacyEngine must be the sole import into the engine directory');
  assert.ok(files.has(legacy + 'start.mjs'), 'the engine entry must ship in the plugin tree');
});

test('a Glide import fails the same boundary check used on the plugin', { skip: parserSkip }, () => {
  const glide = plugin + 'lib/runtime-select.mjs';
  for (const statement of [
    "import './legacy-engine/start.mjs';",
    "export * from './legacy-engine/start.mjs';",
    "import(`./legacy-engine/start.mjs`);",
    "require('./legacy-engine/start.mjs');",
    "import(new URL('../legacy-engine/start.mjs', import.meta.url).href);",
    // gcut8 review BLOCK: substitutions, concatenation and the switch itself.
    "import(`./legacy-engine/${name}.mjs`);",
    "import('./legacy-' + 'engine/start.mjs');",
    "import(new URL('../legacy-' + 'engine/start.mjs', import.meta.url).href);",
    "import(`./legacy-${'engine'}/start.mjs`);",
    "const { loadLegacyEngine } = await import('./launch.mjs');",
  ]) {
    assert.deepEqual(checkBoundary(new Map([[glide, statement]])).violations, [glide + ':1']);
  }
  assert.deepEqual(checkBoundary(new Map([[launcher, "import('./legacy-engine/start.mjs');"]])).violations, [launcher + ':1']);
  assert.deepEqual(checkBoundary(new Map([[legacy + 'start.mjs', "import('./legacy-engine/nested.mjs');"]])).violations, []);
});
