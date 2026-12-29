import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { windowCover } from '../bench/fowl/window-cover.mjs';
import { coverFacts } from '../bench/release-ab/v200/instrument.mjs';
import { runBank } from '../bench/release-ab/v200/queue.mjs';
import { lifecycle, saveSlot } from '../bench/release-ab/v200/slot.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = t => registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'glh2-cover-')));
// Installer overlap from gint21b-e5, title from glh2.prompt and lifetime from LAWS's November 18 ruling.
const title = 'Install Chrome Remote Desktop Host';
const processStartedAtMs = Date.parse('2026-11-15T02:43:59Z');
const fixture = { owner: 'Installer', title, layer: 0, fraction: 0.254, processStartedAtMs };
const graded = { passed: false, completeTrace: true };

async function cover(options) {
  return windowCover(4242, { ...options, binary: async () => 'fake-window-cover', run: async () =>
    JSON.stringify({ ok: true, covering: [fixture] }) });
}

test('the bank reports a cover title only in its private summary, with the matching process lifetime', async t => {
  const out = temp(t), away = join(out, 'away');
  writeFileSync(away, '');
  let first;
  const sample = await cover({ privateTitles: true });
  const code = await runBank({ smoke: true, smokeTarget: 'native-haiku/textedit-edit',
    untimed: true, out, candidateRoot: root, ownerAwayFile: away }, {
    print() {}, identity: () => ({ roots: { G: root }, builds: { G: 'replay' } }), readEngine: () => ({}),
    preflight: async () => {}, prepare: async () => ({}),
    execute: async (row, _root, dir, _away, { sweepStartedAtMs }) => {
      mkdirSync(dir);
      first ??= dir;
      const session = lifecycle(dir, { sweepStartedAtMs });
      session.sampleCover(sample);
      const { samples } = JSON.parse(readFileSync(join(dir, 'phases.json'), 'utf8'));
      return saveSlot(dir, row, { ...samples, graded });
    },
  });
  assert.equal(code, 1);
  const report = readFileSync(join(out, 'summary.md'), 'utf8');
  assert.match(report, /covered by Installer 'Install Chrome Remote Desktop Host' \(launched before the sweep, 25%\)/);
  assert.equal(statSync(join(out, 'summary.md')).mode & 0o777, 0o600);
  assert.equal(statSync(join(first, 'cover-summary.json')).mode & 0o777, 0o600);
  for (const file of [join(out, 'summary.json'), join(out, 'bank.json'), ...['slot.json', 'phases.json', 'receipt.json'].map(file => join(first, file))])
    assert.doesNotMatch(readFileSync(file, 'utf8'), /Install Chrome Remote Desktop Host/);
  const { cover: verdictCover } = JSON.parse(readFileSync(join(first, 'slot.json'), 'utf8')).verdict;
  assert.equal(verdictCover.processStartedAtMs, processStartedAtMs);
  assert.equal(verdictCover.launchedBeforeSweep, true);
  assert.doesNotMatch(JSON.stringify(sample), /Install Chrome Remote Desktop Host/);
  assert.doesNotMatch(JSON.stringify(await cover()), /Install Chrome Remote Desktop Host/);
});

test('the launch-before-sweep comparison rejects a boundary mutant', async t => {
  const sample = await cover({ privateTitles: true });
  const oracle = facts => assert.equal(facts.startCover.launchedBeforeSweep, false);
  const options = { sweepStartedAtMs: processStartedAtMs };
  oracle(coverFacts(sample, undefined, options));
  const url = new URL('../bench/release-ab/v200/cover.mjs', import.meta.url);
  const source = readFileSync(url, 'utf8');
  const guard = 'processStartedAtMs < sweepStartedAtMs';
  assert.equal(source.split(guard).length, 2);
  const mutated = source.replace(guard, 'processStartedAtMs <= sweepStartedAtMs')
    .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) => 'from ' + JSON.stringify(new URL(path, url).href));
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(mutated).toString('base64'));
  assert.equal(mutant.coverFacts(sample, undefined, options).startCover.launchedBeforeSweep, true);
  assert.throws(() => oracle(mutant.coverFacts(sample, undefined, options)), assert.AssertionError);
  t.diagnostic('mutant=inclusive-sweep-start originalOracle=FAIL');
});
