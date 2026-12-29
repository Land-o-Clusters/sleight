import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadBank, main, markEngineTrials, summarize, summaryMarkdown } from '../bench/release-ab/v200/canary-summary.mjs';

// canary-banks-gsg1.json is loadBank's output over the six recorded canary banks study GSG1 used (gint25-run1,
// gint25-run2, gint26-run1, gint27-run1, speed3-verify, speed3-verbs). canary-smoke-red-{E,G}.jsonl project the
// gint26-run1 as3-safari smoke-red transcripts: message and call ids, error flags, timestamps, result duration.
const fixtures = new URL('../bench/release-ab/v200/fixtures/', import.meta.url);
const recorded = () => JSON.parse(readFileSync(new URL('canary-banks-gsg1.json', fixtures), 'utf8')).banks;
const bank = (summary, name) => summary.banks.find(row => row.bank === name);

test('six recorded banks: gint26 reads 1.69, and 2.60 without the slow engine textedit pair', () => {
  const summary = summarize(recorded());
  const gint26 = bank(summary, 'gint26-run1');
  assert.equal(gint26.sumsRatio.toFixed(2), '1.69');
  assert.equal(gint26.rowSumsRatio.toFixed(2), '1.67');
  assert.equal(gint26.withoutMarked.sumsRatio.toFixed(2), '2.60');
  assert.deepEqual(gint26.withoutMarked.droppedSlots, ['native-haiku/textedit-edit']);
  assert.equal(gint26.pairs.length, 6);
  assert.equal(gint26.medianRatio.toFixed(2), '2.29');
  assert.equal(gint26.G.per100.toFixed(1), '35.3');
  assert.equal(gint26.E.per100.toFixed(1), '11.0');
  assert.deepEqual([gint26.turns.G, gint26.turns.E, gint26.turns.pairs], [83, 42, 6]);
  assert.equal(bank(summary, 'gint27-run1').sumsRatio.toFixed(2), '2.62');
  assert.equal(bank(summary, 'gint27-run1').withoutMarked.dropped, 0);
});

test('only the 48.2 s and 56.0 s engine textedit trials are marked', () => {
  const marks = markEngineTrials(recorded());
  assert.deepEqual(marks.map(mark => [mark.bank, mark.slot, mark.seconds.toFixed(1), mark.trials]), [
    ['gint25-run2', 'native-haiku/textedit-edit', '48.2', 6],
    ['gint26-run1', 'native-haiku/textedit-edit', '56.0', 6],
  ]);
  assert.equal(marks[0].slotMedian.toFixed(1), '15.0');
  // Twice the median cannot be passed with fewer than three trials.
  assert.deepEqual(markEngineTrials(recorded().slice(1, 3)), []);
});

test('the fixed slot set is the timed joint pairs every bank shares, or the slots given', () => {
  const summary = summarize(recorded());
  assert.deepEqual(summary.fixedSlots, ['as3-firefox/smoke-red', 'firefox-haiku/mdn', 'native-haiku/textedit-edit']);
  for (const row of summary.banks) assert.equal(row.fixedSet.slots.length, 3);
  const given = summarize(recorded(), { slots: ['firefox-haiku/mdn'] });
  const mdn = bank(given, 'gint26-run1').pairs.find(pair => pair.slot === 'firefox-haiku/mdn');
  assert.equal(bank(given, 'gint26-run1').fixedSet.medianRatio, mdn.ratio);
  assert.equal(given.fixedSlotsSource, 'given');
  const text = summaryMarkdown(summary);
  assert.match(text, /Fixed slot set \(timed joint pair in every bank\): as3-firefox\/smoke-red, firefox-haiku\/mdn, native-haiku\/textedit-edit\./);
  assert.match(text, /- gint26-run1 native-haiku\/textedit-edit: 56\.0 s, slot median 15\.0 s over 6 trials/);
  assert.match(text, /Ratio of sums: 1\.69 \(row s 1\.67\); 2\.60 without native-haiku\/textedit-edit\./);
  assert.match(text, /Errors per 100 calls: Glide 35\.3 \(53\/150\), engine 11\.0 \(10\/91\)\./);
  assert.match(text, /Turn ratio: 1\.98 \(83\/42 model turns on 6 pairs\)\./);
});

test('a bank folder is read only, and transcripts fill missing agent time, calls and turns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gcsum1-bank-'));
  try {
    // Row values recorded in gint26-run1 summary.json, without agentSeconds and scoreboardMetrics.
    const rows = [
      { id: 'as3-safari-smoke-red-E-r1', side: 'E', kind: 'as3-safari', task: 'smoke-red', round: 1, passed: true, seconds: 10.892, turns: 4 },
      { id: 'as3-safari-smoke-red-G-r1', side: 'G', kind: 'as3-safari', task: 'smoke-red', round: 1, passed: true, seconds: 25.451, turns: 10 },
      { id: '..', side: 'G', kind: 'x', task: 'y', round: 1, passed: false, seconds: 1, turns: 1 },
    ];
    writeFileSync(join(dir, 'summary.json'), JSON.stringify({ identity: { builds: { G: 'bda51f139a62' } }, rows }));
    for (const side of ['E', 'G']) {
      mkdirSync(join(dir, `as3-safari-smoke-red-${side}-r1`));
      copyFileSync(new URL(`canary-smoke-red-${side}.jsonl`, fixtures), join(dir, `as3-safari-smoke-red-${side}-r1`, 'transcript.jsonl'));
    }
    const before = JSON.stringify(readdirSync(dir, { recursive: true }).sort());
    const loaded = loadBank(dir);
    const [E, G, outside] = loaded.rows;
    assert.deepEqual([E.agentSeconds, E.modelTurns, E.calls, E.errors], [10.244, 4, 3, 0]);
    assert.deepEqual([G.agentSeconds, G.modelTurns, G.calls, G.errors], [24.877, 10, 9, 2]);
    assert.deepEqual([outside.modelTurns, outside.calls], [null, null]);
    const json = JSON.parse(main(['--json', dir]));
    assert.equal(json.banks[0].sumsRatio, 24.877 / 10.244);
    assert.deepEqual(json.fixedSlots, ['as3-safari/smoke-red']);
    assert.match(main([dir]), /## gcsum1-bank-\w+ \(G bda51f139\)/);
    assert.equal(JSON.stringify(readdirSync(dir, { recursive: true }).sort()), before);
    assert.throws(() => main(['--slots']), /--slots needs/);
    assert.throws(() => main([]), /Usage/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
