import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { CHARACTER_ROWS, characterDecision } from '../plugins/sleight/lib/hand/character-decisions.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

const launchSource = fs.readFileSync(new URL('../plugins/sleight/lib/launch.mjs', import.meta.url), 'utf8');
function bank(t) {
  const root = fs.realpathSync(trackTemp(fs.mkdtempSync(join(tmpdir(), 'sleight-sa1s-'))));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function loggingFactory(root, source = launchSource, overrides = {}) {
  const body = source.slice(source.indexOf('function traceTo('), source.indexOf('// Asks about an app approval'))
    .replace('export function approvalLogging', 'function approvalLogging');
  const { default: ignored, ...filesystem } = fs;
  const lines = [];
  const bindings = { ...filesystem, CHARACTER_ROWS, characterDecision, join, homedir: () => root, createGrantAudit: () => undefined,
    process: { pid: process.pid, getuid: () => process.getuid(), stderr: { write: line => lines.push(line) } }, ...overrides };
  const logging = Function(...Object.keys(bindings), body + '\nreturn approvalLogging;')(...Object.values(bindings));
  return { start: setting => logging({ size: 0 }, { SLEIGHT_TRACE: setting }), lines };
}
function customTrace(t, mode, source = launchSource) {
  const root = bank(t), dir = join(root, 'custom');
  fs.mkdirSync(dir, { mode });
  fs.chmodSync(dir, mode);
  let changes = 0;
  const { start, lines } = loggingFactory(root, source, { fchmodSync: (...args) => { changes++; fs.fchmodSync(...args); } });
  const { trace } = start(dir);
  assert.equal(changes, 0, 'custom directory mode must never change');
  assert.equal(fs.lstatSync(dir).mode & 0o777, mode);
  if (mode === 0o700) {
    assert.equal(typeof trace, 'function');
    trace('sent', { fixture: true });
    assert.equal(fs.lstatSync(join(dir, `trace-${process.pid}.jsonl`)).mode & 0o777, 0o600);
  } else {
    assert.equal(trace, undefined);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.deepEqual(lines, ['sleight: tracing disabled; continuing without tracing.\n']);
  }
}
for (const mode of [0o700, 0o755, 0o750, 0o777])
  test(`SA1S custom trace mode ${mode.toString(8)} is preserved`, t => customTrace(t, mode));
function defaultTrace(t, explicit, source = launchSource) {
  const root = bank(t), dir = join(root, 'Library', 'Logs', 'sleight');
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  const { start } = loggingFactory(root, source);
  const { trace } = start(explicit ? dir : '1');
  assert.equal(typeof trace, 'function');
  assert.equal(fs.lstatSync(dir).mode & 0o777, 0o700);
}
for (const explicit of [false, true])
  test(`SA1S default trace directory tightens, explicit=${explicit}`, t => defaultTrace(t, explicit));
test('SA1S creates a missing custom trace directory at 0700', t => {
  const root = bank(t), dir = join(root, 'new');
  assert.equal(typeof loggingFactory(root).start(dir).trace, 'function');
  assert.equal(fs.lstatSync(dir).mode & 0o777, 0o700);
});

function replace(source, before, after) {
  assert.ok(before instanceof RegExp ? before.test(source) : source.includes(before), `mutation precondition: ${before}`);
  if (before instanceof RegExp) before.lastIndex = 0;
  return source.replace(before, after);
}
test('SA1S broken variant caught: custom directory chmod allowed', t => {
  const mutant = replace(launchSource, "if (dir !== defaultDir) throw Error('Unsafe trace directory');", '');
  assert.throws(() => customTrace(t, 0o755, mutant), { code: 'ERR_ASSERTION' });
});
test('SA1S broken variant caught: custom directory validation silently omitted', t => {
  const mutant = replace(launchSource, "if (dir !== defaultDir) throw Error('Unsafe trace directory');", 'if (dir === defaultDir)')
    .replace('(tightened.mode & 0o777) !== 0o700', 'false');
  assert.throws(() => customTrace(t, 0o755, mutant), { code: 'ERR_ASSERTION' });
});
test('SA1S broken variant caught: explicit default path treated as custom', t => {
  const mutant = replace(launchSource, "if (dir !== defaultDir)", "if (setting !== '1')");
  assert.throws(() => defaultTrace(t, true, mutant), { code: 'ERR_ASSERTION' });
});
