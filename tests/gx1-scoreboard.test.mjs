import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, runBank } from '../bench/release-ab/v200/queue.mjs';
import { canaryVerdict, scoreboard, measureTranscript, reachableAdmission, transcriptStats } from '../bench/release-ab/v200/scoreboard.mjs';
import { plan, summary, markdown } from '../bench/release-ab/v200/plan.mjs';

const fixture = side => readFileSync(new URL(`../bench/release-ab/v200/fixtures/smoke-red-${side}.jsonl`, import.meta.url), 'utf8');

const transcriptResult = result => JSON.stringify({ type: 'user', message: { content: [result] } });

test('canary types each recorded stop once, including prefixed and zero-input results', () => {
  const cases = JSON.parse(readFileSync(new URL('./fixtures/gref2e-scoreboard.json', import.meta.url)));
  for (const { result, code, round, task, line } of cases) {
    const stats = transcriptStats(transcriptResult(result), { verifyAfter: true });
    assert.deepEqual(stats.refusals, { [code]: 1 }, `r${round} ${task}:${line}`);
    assert.equal(stats.toolErrors, 1);
  }
});

test('a receipt counts independently stopped rows, keeps opaque failures, and ignores tree text', () => {
  const stats = transcriptStats(transcriptResult({ type: 'tool_result', is_error: true, content:
    '1 click(4) refused PAYMENT_REQUIRED\n2 typeText() stopped PERSON_TOOK_OVER\n' +
    'sleight: action 2 typeText: PERSON_TOOK_OVER: Input may have arrived.\n' +
    'Window: "Fixture"\n3 text field stopped FORBIDDEN_TARGET' }), { verifyAfter: true });
  assert.deepEqual(stats.refusals, { PAYMENT_REQUIRED: 1, PERSON_TOOK_OVER: 1 });
  assert.equal(stats.refusalClasses.core, 2);
  assert.deepEqual(transcriptStats(transcriptResult({ type: 'tool_result', is_error: true, content:
    '0 input requests arrived; no later action request reached sleight.\nTypeError: plain failure' })).refusals, { ERROR: 1 });
  assert.deepEqual(transcriptStats(transcriptResult({ type: 'tool_result', content:
    'Window: "Fixture"\n1 text heading refused PAYMENT_REQUIRED' })).refusals, {});
});

test('recorded AS-3 Safari smoke-red slots preserve calls, errors and timing', () => {
  // gint23-e5c Glide and validation-150f-rel3 B-r2 engine. Fixture projection
  // retains the call shapes, timestamps and refusal codes with tree text redacted.
  const glide = measureTranscript(fixture('glide'));
  const engine = measureTranscript(fixture('engine'));
  assert.equal(glide.calls, 14);
  assert.equal(engine.calls, 3);
  assert.equal(glide.errors, 5);
  assert.equal(engine.errors, 0);
  assert.equal(glide.toolMs.length, 14);
  assert.equal(engine.toolMs.length, 3);
  assert.ok(glide.actions > 0 && engine.actions > 0);
  assert.ok(glide.reads > engine.reads);
});

test('scoreboard takes sums on joint passes and excludes harness losses from grades', () => {
  const scheduled = plan({ smoke: true, paired: true, canary: true }).slice(0, 6);
  const rows = scheduled.map((row, i) => ({
    ...row, passed: i !== 4, ...(i === 2 ? { skipped: true } : {}),
    seconds: row.side === 'G' ? 12 : 6, turns: row.side === 'G' ? 4 : 3,
    scoreboardMetrics: measureTranscript(fixture(row.side === 'G' ? 'glide' : 'engine')),
  }));
  const report = summary(rows, scheduled, undefined, undefined, { paired: true });
  const total = report.scoreboard.total;
  assert.equal(total.sharedPasses, 1);
  assert.equal(total.timeRatio, 2);
  assert.equal(total.turnsRatio, 4 / 3);
  assert.equal(total.G.lost + total.E.lost, 1);
  assert.equal(total.E.ran + total.G.ran, 5);
  assert.match(markdown(report), /## Glide and engine scoreboard/);
  assert.deepEqual(scoreboard([], scheduled).total.E.ran, 0);
});

test('canary schedules only the twelve specified slots in alternating order', () => {
  const rows = plan({ smoke: true, paired: true, canary: true });
  assert.deepEqual(rows.filter((_, i) => i % 2 === 0).map(r => r.task), [
    'textedit-edit', 'finder-rename', 'shipping-link', 'form-travel', 'mdn', 'handoff',
    'cc-new-tab-safari', 'cc-dropdown-safari', 'smoke-red', 'survey-p09', 'smoke-red', 'survey-p10',
  ]);
  assert.deepEqual(rows.filter((_, i) => i % 2 === 0).map(r => r.side), Array.from({ length: 12 }, (_, i) => i % 2 ? 'G' : 'E'));
});

test('result text counts base64 and explicit core markers take precedence', () => {
  const call = id => ({ type: 'tool_use', id, name: 'mcp__sleight__js', input: { code: '.click(' } });
  const reply = (id, text) => ({ type: 'tool_result', tool_use_id: id, is_error: true,
    content: [{ type: 'text', text }, { type: 'image' }] });
  const a = '1 click() refused PAYMENT_REQUIRED site=7\ndata:image/png;base64,ZG9n🌱';
  const b = '1 click() refused TARGET_CHANGED site=8';
  const events = [
    { type: 'assistant', message: { content: [call('first'), call('second')] } },
    { type: 'user', message: { content: [reply('second', b), reply('first', a)] } },
  ].map(row => JSON.stringify(row)).join('\n');
  const stats = measureTranscript(events, { expectsPaymentClick: true, sites: { 7: { core: false }, 8: { core: true } } });
  assert.equal(stats.errors, 2);
  assert.equal(stats.coreErrors, 1);
  assert.equal(stats.wrongCoreStops, 1);
  assert.equal(stats.resultChars, [...a + b].length + 12);
});

test('canary retries a harness loss once and emits both reports', async t => {
  // queue.mjs refuses an output under a symlink (OUTPUT_SYMLINK), and macOS's temp folder sits under /var.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gx1-scoreboard-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, 'bank'), messages = [], attempts = new Map();
  const opts = parseArgs(['--canary', '--out', out, '--owner-away-file', join(dir, 'away')], true);
  const scheduled = plan(opts);
  const repeat = scheduled[0].id, recover = scheduled[1].id;
  const deps = {
    preflight: async () => {}, prepare: async () => ({}), print: line => messages.push(line),
    identity: () => ({ roots: { E: 'fixture', G: 'fixture' }, builds: { E: 'fixture', G: 'fixture' },
      harnessHash: 'fixture', canaryScheduleHash: 'fixture' }),
    readEngine: () => ({ version: 'fixture', build: '1' }),
    execute: async (row, _root, trial) => {
      mkdirSync(trial);
      const count = (attempts.get(row.id) ?? 0) + 1;
      attempts.set(row.id, count);
      if (row.id === repeat || row.id === recover && count === 1)
        return { ...row, class: 'harness-skip', skipped: true, reason: 'fixture failure' };
      return { ...row, class: 'pass', passed: true, seconds: 1, turns: 1 };
    },
  };
  assert.equal(await runBank(opts, deps), 1);
  assert.equal(attempts.get(repeat), 2);
  assert.equal(attempts.get(recover), 2);
  assert.equal([...attempts.values()].reduce((a, b) => a + b, 0), 26);
  const report = JSON.parse(readFileSync(join(out, 'summary.json')));
  assert.deepEqual([report.ran, report.passed, report.failed, report.skipped], [23, 23, 0, 1]);
  assert.equal(report.scoreboard.total.E.lost, 1);
  assert.equal(report.scoreboard.total.sharedPasses, 11);
  assert.match(readFileSync(join(out, 'summary.md'), 'utf8'), /lost \(harness\)/);
  assert.ok(messages.some(line => line.includes('Canary verdict: Incomplete canary')));
  assert.throws(() => parseArgs(['--canary', '--untimed', '--out', out, '--owner-away-file', 'away'], true), /timing result/);
});

test('canary verdict checks the engine pin and detects group pass loss', () => {
  const scheduled = plan({ smoke: true, paired: true, canary: true });
  const rows = scheduled.map(row => ({ ...row, passed: true, seconds: 1, turns: 1 }));
  const baseline = { canary: true, notRun: 0, enginePin: { build: '1' },
    identity: { canaryScheduleHash: 'schedule', builds: { G: 'base' } }, scoreboard: scoreboard(rows, scheduled) };
  assert.equal(canaryVerdict(baseline), 'Baseline recorded');
  assert.match(canaryVerdict(baseline, baseline), /Compared with base.*G\/E time 1\.00x/);
  assert.match(canaryVerdict({ ...baseline, enginePin: { build: '2' } }, baseline), /Comparison unavailable/);
  const changed = rows.map((row, i) => i === 1 ? { ...row, passed: false } : row);
  assert.match(canaryVerdict({ ...baseline, scoreboard: scoreboard(changed, scheduled) }, baseline), /Regression vs base/);
});

test('conformance share counts only admitted and refused reachable calls', () => {
  assert.deepEqual(reachableAdmission({ callsAdmitted: 476, refusals: [{ calls: 408 }],
    callsSkipped: { 'after-refusal-or-unknown': 744 } }), { admitted: 476, reachable: 884, share: 476 / 884 });
});
