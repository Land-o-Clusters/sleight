// ab20: the 2.0 bank pauses for another project's window and stops (resumably) on a system alert at admission.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { plan } from '../bench/release-ab/v200/plan.mjs';
import { parseArgs, runBank } from '../bench/release-ab/v200/queue.mjs';
import { ROOT } from '../bench/release-ab/v200/runner.mjs';

const fixture = t => registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'ab20-')));
const options = out => ({ out, bank: 'validation-200test', smoke: false, candidateRoot: ROOT, baselineRoot: ROOT,
  ownerAwayFile: join(out, 'away') });
const sample = row => ({ ...row, passed: true, seconds: 10, turns: 2, ...(row.side === 'G' ? { glideServed: true } : { noGlideLeak: true }) });
const deps = (extra = {}) => ({ print: () => {}, identity: () => ({ roots: { A: ROOT, E: ROOT, G: ROOT }, builds: { A: 'a', E: 'c', G: 'c' } }),
  readEngine: () => ({ version: 'fixture', build: '1' }), prepare: async () => ({ status: 'ready' }), preflight: async () => {}, ...extra });
const bank = out => JSON.parse(readFileSync(join(out, 'bank.json'), 'utf8'));

test('--stop-at takes a UTC minute and is refused in any other form', () => {
  const base = ['--bank', 'validation-200x', '--owner-away-file', '/tmp/away', '--baseline-root', ROOT, '--out', join(tmpdir(), 'ab20-none')];
  assert.equal(parseArgs([...base, '--stop-at', '2026-12-18T05:30Z']).stopAt, '2026-12-18T05:30Z');
  for (const bad of ['05:30', '2026-12-18 05:30Z', '2026-12-18T05:30', 'tomorrow']) assert.throws(() => parseArgs([...base, '--stop-at', bad]), /--stop-at/);
});

test('the bank starts no slot at or after --stop-at and a --resume continues from the next slot', async t => {
  const out = fixture(t), seen = [];
  let now = Date.parse('2026-12-18T05:00Z');
  const execute = async (row, _root, dir) => { seen.push(row.id); mkdirSync(dir); now += 10 * 60_000; return sample(row); };
  const stopAt = '2026-12-18T05:30Z';
  assert.equal(await runBank({ ...options(out), stopAt }, deps({ execute, now: () => now })), 2);
  assert.equal(seen.length, 3);
  const paused = bank(out);
  assert.match(paused.stop.cause, /^PAUSED: stop-at 2026-12-18T05:30Z$/);
  assert.equal(paused.stop.step, plan()[3].id);
  assert.equal(Object.keys(paused.completed).length, 3);
  // No slot directory for the paused step: nothing started.
  assert.equal(readdirSync(out).includes(plan()[3].id), false);
  // Without --resume the stop still needs clearing, as before.
  assert.equal(await runBank(options(out), deps({ execute })), 2);
  assert.equal(seen.length, 3);
  assert.equal(await runBank({ ...options(out), resume: true }, deps({ execute })), 0);
  assert.equal(seen.length, 510);
  assert.equal(seen[3], plan()[3].id);
  assert.ok(bank(out).history.some(event => event.type === 'stop-cleared' && event.by === 'restart' && /^PAUSED/.test(event.cause)));
});

test('a system alert at admission stops the bank instead of skipping every later slot, and the slot reruns on --resume', async t => {
  const out = fixture(t), seen = [], target = plan()[2];
  let alert = true;
  const preflight = async (_away, { row } = {}) => {
    if (alert && row?.id === target.id) throw Error('SYSTEM_DIALOG: UserNotificationCenter codex is requesting to bypass the system private window picker');
  };
  const execute = async (row, _root, dir) => { seen.push(row.id); mkdirSync(dir); return sample(row); };
  assert.equal(await runBank(options(out), deps({ preflight, execute })), 2);
  const stopped = bank(out);
  assert.equal(seen.length, 2);
  assert.match(stopped.stop.cause, /^SYSTEM_DIALOG: UserNotificationCenter/);
  assert.equal(stopped.stop.step, target.id);
  assert.equal(stopped.completed[target.id], undefined);
  assert.equal(Object.values(stopped.completed).some(row => row.class === 'harness-skip'), false);
  assert.match(readFileSync(join(out, target.id, 'stop.json'), 'utf8'), /SYSTEM_DIALOG/);
  // The alert is still up: the resume stops again at the same slot without classing it.
  assert.equal(await runBank({ ...options(out), resume: true }, deps({ preflight, execute })), 2);
  assert.equal(seen.length, 2);
  alert = false;
  assert.equal(await runBank({ ...options(out), resume: true }, deps({ preflight, execute })), 0);
  assert.equal(seen[2], target.id);
  assert.equal(seen.length, 510);
  assert.equal(bank(out).completed[target.id].class, 'pass');
});

test('a safety stop still needs the exact slot cleared under --resume', async t => {
  const out = fixture(t), seen = [];
  const execute = async row => { seen.push(row.id); throw Error('FOREIGN_INPUT'); };
  assert.equal(await runBank(options(out), deps({ execute })), 2);
  assert.equal(await runBank({ ...options(out), resume: true }, deps({ execute })), 2);
  assert.equal(seen.length, 1);
  assert.match(bank(out).stop.cause, /FOREIGN_INPUT/);
});

test('a round does not start while one of its native apps is open, and records nothing', async t => {
  const out = join(fixture(t), 'bank'), printed = [], asked = [];
  let open = ['com.apple.TextEdit', 'com.microsoft.Word'];
  const execute = async (row, _root, dir) => { mkdirSync(dir); return sample(row); };
  const appsRunning = async bundles => { asked.push(bundles); return bundles.filter(bundle => open.includes(bundle)); };
  await assert.rejects(runBank(options(out), deps({ execute, appsRunning, print: line => printed.push(line) })),
    { message: 'Not started. Close these apps first: TextEdit, Word' });
  assert.deepEqual(asked[0].toSorted(), ['com.apple.TextEdit', 'com.microsoft.Word'], 'Finder and the browsers are not asked about');
  assert.equal(existsSync(out), false);
  open = [];
  assert.equal(await runBank(options(out), deps({ execute, appsRunning })), 0);
});

test('a resumed round asks only about the apps its remaining slots need, and keeps its saved stop', async t => {
  const out = fixture(t), asked = [];
  let now = Date.parse('2026-12-18T05:00Z');
  const execute = async (row, _root, dir) => { mkdirSync(dir); now += 10 * 60_000; return sample(row); };
  assert.equal(await runBank({ ...options(out), stopAt: '2026-12-18T05:30Z' }, deps({ execute, now: () => now })), 2);
  const before = bank(out);
  await assert.rejects(runBank({ ...options(out), resume: true }, deps({ execute, appsRunning: async bundles => bundles })), /Close these apps first/);
  assert.deepEqual(bank(out), before);
  const state = bank(out);
  for (const row of plan()) if (/^(?:textedit|word)-/.test(row.task)) state.exclusions.push({ kind: row.kind, task: row.task });
  writeFileSync(join(out, 'bank.json'), JSON.stringify(state));
  await runBank({ ...options(out), resume: true }, deps({ execute, appsRunning: async bundles => { asked.push(bundles); return []; } })).catch(() => {});
  assert.deepEqual(asked, [], 'no native app is left to ask about');
});
