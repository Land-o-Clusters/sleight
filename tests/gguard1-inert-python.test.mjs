// gguard1: inert Python's launcher text is data. Command text is validation data: these tests never run it.
// The allowed rows are the shapes the write guard refused on 2026-12-10 (ledger lines, Python heredocs naming the
// product beside a subcommand word, a grep pattern, Puddle's plain rewrites of its docs, manifest and Swift files).
// The refused rows are real launcher calls, protected writes, and the routes an inert-Python rule could open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { allowed, refused } from './fixtures/gguard1-corpus.mjs';

const options = { cwd: '/work/project', platform: 'darwin', stat: async path => ({ realPath: path }) };
const classify = (guard, command) => guard({ tool: 'Bash', command }, options);
for (const [name, command] of allowed) test(`gguard1 allows ${name}`, async () => {
  assert.equal(await classify(preapprovedWriteTarget, command), undefined, command);
});
for (const [name, command, label] of refused) test(`gguard1 refuses ${name}`, async () => {
  const result = await classify(preapprovedWriteTarget, command);
  if (label) assert.equal(result, PROTECTED[label], command);
  else assert.ok(result, command);
});

// Mutants run against a copy of the hook modules. Each narrowing has one that undoes it (a false refusal returns) and
// one that widens it (a real launcher call or protected write gets through). Anchors must match exactly once.
const repo = fileURLToPath(new URL('..', import.meta.url));
const files = ['hooks/preapproved-write-guard.mjs', 'hooks/preapproved-write-guard-base.mjs', 'hooks/shell-words.mjs',
  'hooks/inert-python.mjs', 'hooks/writer-outputs.mjs', 'lib/settings-command-policy.mjs', 'lib/code-line-terminators.mjs'];
const both = (to, from) => [['hooks/preapproved-write-guard.mjs', ...to], ['hooks/preapproved-write-guard-base.mjs', ...from]];
const inert = (from, to) => [['hooks/inert-python.mjs', from, to]];
const mutants = [
  // The inert-source predicate.
  ['source: nothing is inert', inert('return valid && !reach.test(readOpens(rest));', 'return false;'), { allows: 'heredoc reading a report' }],
  ['source: no denied names', inert('return valid && !reach.test(readOpens(rest));', 'return valid;'), { refuses: 'dunder import' }],
  ['source: any open() counts as a read', inert('    if (args.some(arg => arg.startsWith(\'*\')) || positional !== (match[1] ? 0 : 1) ||',
    '    if (false ||'), { refuses: 'open with a mode in a variable' }],
  ['source: no open() at all', inert("  return valid && !reach.test(readOpens(rest));", '  return valid && !reach.test(rest);'),
    { allows: 'heredoc reading JSON with open()' }],
  ['source: file writes allowed', inert("  'open', 'fileio', 'write_text', 'write_bytes',\n", ''), { refuses: 'write json.py, then import json' }],
  ['source: any from-module', inert('valid &&= (from ? modules.has(from) : true) && items.every(item => {',
    'valid &&= items.every(item => {'), { refuses: 'unlisted from-module' }],
  ['source: any imported module', inert("return match && (from || modules.has(match[1])) && !reach.test(item.replace(/\\bas\\b/, ' '));",
    "return match && !reach.test(item.replace(/\\bas\\b/, ' '));"), { refuses: 'unlisted module' }],
  ['source: no NFKC fold', inert("const code = pythonCode(source)?.normalize('NFKC');", 'const code = pythonCode(source);'),
    { refuses: 'fullwidth name' }],
  ['source: f-string fields blanked', inert("code += formatted.fields + ' 0 ';", "code += ' 0 ';"), { refuses: 'exec in an f-string field' }],
  ['source: f-string fields may hold quotes', inert("if (`\"'#\\\\`.includes(c)) return undefined;", "if ('#\\\\'.includes(c)) return undefined;"),
    { refuses: 'quote in an f-string field shifts the string boundary' }],
  ['source: no f-strings at all', inert('const formatted = formattedFields(source, start, close);', 'const formatted = undefined;'),
    { allows: 'heredoc with f-string fields' }],
  // The exact-script rule.
  ['exact: unquoted heredoc taken as is', inert("return input.quoted || !/[$\\x60\\\\]/.test(input.body) ? input.body : undefined;",
    'return input.body;'), { refuses: 'unquoted heredoc substitution' }],
  ['exact: expanded -c word taken as is',
    inert("return code === undefined || expanding.has(code) || expanding.has('-c') || /[$\\x60]/.test(code) ? undefined : code;", 'return code;'),
    { refuses: 'brace-expanded inline name' }],
  ['exact: no Python flags', inert('const safeFlag = /^-[IEsSBuqOPb]+$/;', 'const safeFlag = /^$/;'),
    { allows: 'isolated heredoc after cd, then a reader' }],
  ['exact: any flag', inert('const safeFlag = /^-[IEsSBuqOPb]+$/;', 'const safeFlag = /^-(?!c$)/;'), { refuses: 'interactive flag' }],
  // The command around the script.
  ['command: nothing qualifies', inert('    found.set(segment, script);', '    return new Map();'), { allows: 'heredoc with launcher phrases as keys' }],
  ['command: no readers beside Python', inert('    if (quiet.has(program)) continue;', ''), { allows: 'isolated heredoc after cd, then a reader' }],
  // Kept for depth: inert Python can't write files or feed a pipe, so another program can't run what it made.
  ['command: any other program (still refused by the write rule)', inert('    if (quiet.has(program)) continue;',
    "    if (!/^python3/.test(program)) continue;"), { stillRefuses: 'write then run' }],
  ['source: interpreter path trusted', inert("  if (!python.test(words[0] ?? '')) return undefined;",
    "  if (!python.test((words[0] ?? '').split('/').at(-1))) return undefined;"), { refuses: 'project python3 path' }],
  ['exact: shell variable in -c code', inert(" || /[$\\x60]/.test(code) ? undefined : code;", ' ? undefined : code;'),
    { refuses: 'shell variable in -c code' }],
  ['command: any output file', inert('const quietOutput = ({ redirect, target }) => !/^(?:>|<>)/.test(redirect) ||',
    'const quietOutput = ({ redirect, target }) => true ||'), { refuses: 'output into a startup file' }],
  ['command: assignments allowed', inert("    if (assignment.test(words[0] ?? '')) return new Map();\n    const program = words[0];",
    '    const program = words.find(word => !assignment.test(word));'), { refuses: 'PATH set beside Python' }],
  // Kept for depth: a PYTHON variable needs an assignment, export or env, and none of those qualifies.
  ['command: PYTHON words ignored (still refused by the assignment rule)', inert('if (words.some(word => /PYTHON/.test(word)) || ', 'if ('),
    { stillRefuses: 'PYTHONINSPECT' }],
  // Kept for depth: a pipe consumer that runs code is never a quiet reader, so this rule alone opens nothing.
  ['command: pipes allowed (still refused by the reader rule)', inert("['|', '|&', '(', ')', '{', '}'].includes(op)", "['(', ')', '{', '}'].includes(op)"),
    { stillRefuses: 'output piped to sh' }],
  // The two guard layers.
  ['extended layer: inert ignored', [['hooks/preapproved-write-guard.mjs', '  if (inert) return inertSourceTarget(source, cwd, platform);\n', '']],
    { allows: 'heredoc with launcher phrases as keys' }],
  ['base layer: inert ignored', [['hooks/preapproved-write-guard-base.mjs',
    '        const inert = source === script && source === inertScripts.get(segment);', '        const inert = false;']],
    { allows: 'heredoc with launcher phrases as keys' }],
  ['both layers: inert strings not checked as paths', both(
    ['  for (const value of strings) {\n    const label = literalTarget(value, cwd, platform);\n    if (label) return label;\n  }\n', ''],
    ['        const label = (inert ? strings.map(value => literalTarget(value, cwd, platform)).find(Boolean)', '        const label = (inert ? undefined']),
    { refuses: 'inert rename onto preapproved.json' }],
  ['both layers: settings family phrase dropped', both(
    ["  if (inlineSettingsPhrase.test(source.replace(phraseBreaks, ' '))) return PROTECTED.launcher;\n}", '}'],
    ["        if ((inert || source === inline) && inlineSettingsPhrase", '        if (source === inline && inlineSettingsPhrase']),
    { refuses: 'inert settings family phrase' }],
];

for (const [name, edits, expected] of mutants) test(`gguard1 mutant: ${name}`, async t => {
  const root = mkdtempSync(join(tmpdir(), 'gguard1-mutant-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of files) cpSync(join(repo, 'plugins/sleight', path), join(root, path), { recursive: true });
  for (const [target, from, to] of edits) {
    const source = readFileSync(join(root, target), 'utf8');
    assert.equal(source.split(from).length, 2, `anchor once in ${target}: ${from}`);
    writeFileSync(join(root, target), source.replace(from, () => to));
  }
  const mutant = (await import(pathToFileURL(join(root, 'hooks/preapproved-write-guard.mjs')).href)).preapprovedWriteTarget;
  const row = expected.allows ?? expected.refuses ?? expected.stillRefuses;
  const command = [...allowed, ...refused].find(([name]) => name === row)[1];
  if (expected.allows) {
    assert.equal(await classify(preapprovedWriteTarget, command), undefined, 'head allows the witness');
    assert.ok(await classify(mutant, command), `the mutant refuses ${row}`);
  } else {
    assert.ok(await classify(preapprovedWriteTarget, command), 'head refuses the witness');
    if (expected.refuses) assert.equal(await classify(mutant, command), undefined, `the mutant allows ${row}`);
    else assert.ok(await classify(mutant, command), `the mutant still refuses ${row}`);
  }
});
