import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { CHARACTER_ROWS, characterDecision } from '../plugins/sleight/lib/hand/character-decisions.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const launchSource = fs.readFileSync(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url), 'utf8');
function bank(t) {
  const dir = fs.realpathSync(trackTemp(fs.mkdtempSync(join(tmpdir(), 'sleight-sa1n-'))));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function loggingFactory(source = launchSource, overrides = {}) {
  const body = source.slice(source.indexOf('function traceTo('), source.indexOf('// Asks about an app approval'))
    .replace('export function approvalLogging', 'function approvalLogging');
  const { default: ignored, ...filesystem } = fs;
  const lines = [];
  const bindings = { ...filesystem, CHARACTER_ROWS, characterDecision, join, homedir: () => '/unused', createGrantAudit: () => undefined,
    process: { pid: process.pid, getuid: () => process.getuid(), stderr: { write: line => lines.push(line) } }, ...overrides };
  const logging = Function(...Object.keys(bindings), body + '\nreturn approvalLogging;')(...Object.values(bindings));
  return { start: dir => logging({ size: 0 }, { SLEIGHT_TRACE: dir }), lines };
}
function tightenedTrace(t, source = launchSource) {
  const root = bank(t), dir = join(root, 'Library', 'Logs', 'sleight');
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  const { start, lines } = loggingFactory(source, { homedir: () => root });
  const { trace } = start('1');
  assert.equal(typeof trace, 'function');
  assert.equal(fs.lstatSync(dir).mode & 0o777, 0o700);
  trace('sent', { fixture: true });
  const file = join(dir, `trace-${process.pid}.jsonl`);
  assert.equal(fs.lstatSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).msg.fixture, true);
  assert.equal(lines.length, 1);
}
test('SA1N startup tightens the owned 0755 default trace directory and records', t => tightenedTrace(t));
function declinedTrace(t, kind, source = launchSource) {
  const root = bank(t), dir = join(root, 'Library', 'Logs', 'sleight');
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  const overrides = { homedir: () => root };
  let path = dir, changes = 0;
  if (kind === 'unowned') overrides.lstatSync = name => {
    const info = fs.lstatSync(name); info.uid = process.getuid() + 1; return info;
  };
  if (kind === 'symlink') {
    const target = join(root, 'trace'); fs.renameSync(dir, target); fs.symlinkSync(target, dir);
  }
  if (kind === 'chmod denied') overrides.fchmodSync = () => { changes++; throw Error('fixture chmod denied\nprivate detail'); };
  if (kind === 'existing file') fs.writeFileSync(join(dir, `trace-${process.pid}.jsonl`), 'unchanged', { mode: 0o600 });
  const { start, lines } = loggingFactory(source, overrides);
  let result;
  assert.doesNotThrow(() => { result = start(path); });
  assert.equal(result.trace, undefined);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].split('\n').length, 2, 'one diagnostic line');
  assert.match(lines[0], /trac.*disabled|continuing without trac/i);
  if (kind === 'chmod denied') assert.equal(changes, 1);
  if (kind !== 'existing file') {
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o755);
  } else assert.equal(fs.readFileSync(join(dir, `trace-${process.pid}.jsonl`), 'utf8'), 'unchanged');
}
for (const kind of ['unowned', 'symlink', 'chmod denied', 'existing file'])
  test(`SA1N startup continues untraced for ${kind}`, t => declinedTrace(t, kind));

function replace(source, before, after) {
  assert.ok(before instanceof RegExp ? before.test(source) : source.includes(before), `mutation precondition: ${before}`);
  if (before instanceof RegExp) before.lastIndex = 0;
  return source.replace(before, after);
}
test('SA1N broken variant caught: owned directory not tightened', t => {
  const mutant = replace(launchSource, 'fchmodSync(directoryFd, 0o700)', 'undefined');
  assert.throws(() => tightenedTrace(t, mutant), { code: 'ERR_ASSERTION' });
});
test('SA1N broken variant caught: unowned trace directory admitted', t => {
  const mutant = replace(launchSource, 'directory.uid !== process.getuid()', 'false');
  assert.throws(() => declinedTrace(t, 'unowned', mutant), { code: 'ERR_ASSERTION' });
});
test('SA1N broken variant caught: trace directory symlink followed', t => {
  const mutant = replace(launchSource, 'const directory = lstatSync(dir);', 'const directory = statSync(dir);')
    .replace('constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK', 'constants.O_RDONLY | constants.O_NONBLOCK')
    .replace('current = lstatSync(dir)', 'current = statSync(dir)');
  assert.throws(() => declinedTrace(t, 'symlink', mutant), { code: 'ERR_ASSERTION' });
});
for (const kind of ['unowned', 'symlink', 'chmod denied', 'existing file'])
  test(`SA1N broken variant caught: ${kind} aborts startup`, t => {
    const mutant = replace(launchSource, "catch { process.stderr.write('sleight: tracing disabled; continuing without tracing.\\n'); }", 'catch (error) { throw error; }');
    assert.throws(() => declinedTrace(t, kind, mutant), { code: 'ERR_ASSERTION' });
  });
