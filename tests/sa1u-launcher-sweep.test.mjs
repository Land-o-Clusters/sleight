import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { CHARACTER_ROWS, characterDecision } from '../plugins/sleight/lib/hand/character-decisions.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const benchSource = fs.readFileSync(new URL('../bench/run.mjs', import.meta.url), 'utf8');
const launchSource = fs.readFileSync(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url), 'utf8');
function replace(source, before, after) {
  assert.ok(source.includes(before), `mutation precondition: ${before}`);
  return source.replace(before, after);
}
// Only the trace-directory statements and logging functions execute, with real fs calls in a private bank.
function benchTrace(t, mode, source = benchSource) {
  const root = fs.realpathSync(trackTemp(fs.mkdtempSync(join(tmpdir(), 'sleight-sa1u-'))));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'bench-trace');
  if (mode !== undefined) { fs.mkdirSync(dir); fs.chmodSync(dir, mode); }
  const statements = source.match(/        mkdirSync\(dir, \{ recursive: true[^\n]*\n(?:        chmodSync\(dir, 0o700\);\n)?/)?.[0];
  assert.ok(statements, 'bench directory setup must exist');
  Function('mkdirSync', 'chmodSync', 'dir', statements)((path, config) => {
    assert.equal(config.mode, 0o700, 'bench bank must be private at creation, before chmod');
    fs.mkdirSync(path, config);
  }, fs.chmodSync, dir);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const body = launchSource.slice(launchSource.indexOf('function traceTo('), launchSource.indexOf('// Asks about an app approval'))
    .replace('export function approvalLogging', 'function approvalLogging');
  const { default: ignored, ...filesystem } = fs;
  const lines = [], bindings = { ...filesystem, CHARACTER_ROWS, characterDecision, join, homedir: () => root, createGrantAudit: () => undefined,
    process: { pid: process.pid, getuid: () => process.getuid(), stderr: { write: line => lines.push(line) } } };
  const logging = Function(...Object.keys(bindings), body + '\nreturn approvalLogging;')(...Object.values(bindings));
  const { trace } = logging({ size: 0 }, { SLEIGHT_TRACE: dir });
  assert.equal(typeof trace, 'function');
  trace('sent', { bench: true });
  const file = join(dir, `trace-${process.pid}.jsonl`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).msg.bench, true);
  assert.equal(lines.some(line => line.includes('disabled')), false);
}
for (const mode of [undefined, 0o755]) test(`SA1U bench trace works with initial mode ${mode?.toString(8) ?? 'absent'}`, t => benchTrace(t, mode));

test('SA1U broken variant caught: bench mkdir mode omitted', t => {
  const source = replace(benchSource, 'mkdirSync(dir, { recursive: true, mode: 0o700 });', 'mkdirSync(dir, { recursive: true });');
  assert.throws(() => benchTrace(t, undefined, source), { code: 'ERR_ASSERTION' });
});
test('SA1U broken variant caught: bench existing directory chmod omitted', t => {
  assert.throws(() => benchTrace(t, 0o755, replace(benchSource, '        chmodSync(dir, 0o700);\n', '')), { code: 'ERR_ASSERTION' });
});
