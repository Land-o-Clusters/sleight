import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeReport } from '../bench/release-ab/v200/queue.mjs';

const fixtures = new URL('../bench/release-ab/v200/fixtures/', import.meta.url);
// Timing and grade fields copied from gint26-run1's summary.json. The gcsum1
// smoke-red transcripts retain those slots' recorded model message IDs.
const rows = JSON.parse(readFileSync(new URL('gint26-run1-report-rows.json', fixtures), 'utf8'));

function recordedBank(t) {
  const temp = mkdtempSync(join(tmpdir(), 'gcsum2-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const out = join(temp, 'gint26-run1');
  for (const side of ['E', 'G']) {
    const slot = join(out, `as3-safari-smoke-red-${side}-r1`);
    mkdirSync(slot, { recursive: true });
    copyFileSync(new URL(`canary-smoke-red-${side}.jsonl`, fixtures), join(slot, 'transcript.jsonl'));
  }
  const state = { canary: true, paired: true, completed: Object.fromEntries(rows.map(row => [row.id, row])),
    identity: { builds: { G: 'bda51f139' } }, history: [], exclusions: [], slotAttempts: {} };
  return { out, state, read: () => readFileSync(join(out, 'summary.md'), 'utf8') };
}

test('the finished canary appends gint26 slot ratios to the existing report', t => {
  const { out, state, read } = recordedBank(t);
  writeReport(out, state, rows, undefined, undefined, { progress: true });
  const before = read();
  assert.match(before, /## Glide and engine scoreboard/);
  assert.doesNotMatch(before, /# Canary summary/);

  writeReport(out, state, rows);
  const after = read();
  assert.equal(after.slice(0, before.length), before);
  const added = after.slice(before.length);
  assert.match(added, /# Canary summary over 1 bank\(s\)/);
  assert.match(added, /\| as3-safari\/smoke-red \| 10\.2 \| 24\.9 \| 2\.43 \| 4 \| 10 \|/);
  assert.match(added, /Median per-slot ratio: 2\.29 on all 6 pairs/);
  // The 2.60 outlier-adjusted figure requires the six-bank cohort in gcsum1.
  assert.match(added, /Ratio of sums: 1\.69 \(row s 1\.67\); no marked pair\./);
});

test('a canary summary read failure leaves the old report and one diagnostic line', t => {
  const { out, state, read } = recordedBank(t);
  writeReport(out, state, rows, undefined, undefined, { progress: true });
  const before = read();
  mkdirSync(join(out, rows[0].id, 'transcript.jsonl'), { recursive: true });

  writeReport(out, state, rows);
  const after = read();
  assert.match(before, /## Glide and engine scoreboard/);
  assert.equal(after.slice(0, before.length), before);
  assert.match(after.slice(before.length), /^\nCanary summary failed: [^\r\n]*EISDIR[^\r\n]*\n$/);
});
