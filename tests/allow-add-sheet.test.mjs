// The Touch ID sheet for allowing apps by name: both hosts name every app they are given, and refuse a list they can't show.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cachedSwiftc, swiftModuleCache } from '../bench/swift-cache.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';
import { macCommandSkip } from './requirements.mjs';

const native = name => readFileSync(new URL('../plugins/sleight/lib/direct-browser/native/' + name, import.meta.url), 'utf8');
const id = n => 'com.fixture.' + 'x'.repeat(n);
const KEY = 'allow-add';
const NAMED = ['com.apple.Safari', 'com.apple.Safari, org.mozilla.firefox', id(88)];
const REFUSED = [undefined, '', 'Safari', 'com.apple.Safari,org.mozilla.firefox', 'com.apple.Safari, ', 'com.apple.Safari, Firefox', id(89),
  `${id(50)}, ${id(50)}`, 'com.apple.Safari\n', 'com.apple.Safari and more', 'com.apple.Safari\u202e', 'Google Chrome'];

test('Swift: the sheet names every app, or there is no sheet', { skip: macCommandSkip('xcrun') }, t => {
  const block = native('consent-host.swift').match(/\/\/ BEGIN PERSON CONFIRM\n([\s\S]*?)\/\/ END PERSON CONFIRM/)[1];
  const dir = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-allow-sheet-')))), source = join(dir, 'main.swift'), binary = join(dir, 'fixture');
  writeFileSync(source, 'import Foundation\nimport LocalAuthentication\n' + block + `
let rows = try! JSONSerialization.jsonObject(with: Data(CommandLine.arguments[1].utf8)) as! [[String]]
print(String(data: try! JSONSerialization.data(withJSONObject: rows.map { personConfirmReason($0) ?? "nil" }), encoding: .utf8)!)
`);
  const built = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', swiftModuleCache(), source, '-o', binary],
    { encoding: 'utf8', timeout: 600000, killSignal: 'SIGKILL' });
  assertChildStatus(built, 0, built.stderr);
  const run = spawnSync(binary, [JSON.stringify([...NAMED, ...REFUSED].map(subject => subject === undefined ? [KEY] : [KEY, subject]))], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
  assertChildStatus(run, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [...NAMED.map(subject => 'always let sleight use ' + subject), ...REFUSED.map(() => 'nil')]);
});
test('Windows: the table has the same sentence, and takes the same lists', () => {
  const source = native('win/PersonHello.cs');
  assert.ok(source.includes(`{ "${KEY}", new[] { "always let sleight use an app", "always let sleight use {0}" } }`));
  const rule = new RegExp(`if \\(args\\[0\\] == "${KEY}"\\) return args\\.Length == 2 && args\\[1\\]\\.Length <= (\\d+) &&\\s+` +
    'System\\.Text\\.RegularExpressions\\.Regex\\.IsMatch\\(args\\[1\\], @"\\\\A(.+?)\\\\z"\\)').exec(source);
  assert.ok(rule);
  const takes = subject => subject !== undefined && subject.length <= Number(rule[1]) && new RegExp('^(?:' + rule[2] + ')$').test(subject);
  assert.deepEqual([NAMED.map(takes), REFUSED.map(takes)], [NAMED.map(() => true), REFUSED.map(() => false)]);
});
