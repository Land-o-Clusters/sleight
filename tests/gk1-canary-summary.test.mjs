import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { main } from '../bench/release-ab/v200/canary-summary.mjs';

// gint26-run1/firefox-haiku-handoff-G-r1/transcript.jsonl: 67 shows checkout at row 61,
// 72 clicks it, and 74 contains the refusal and recovery tree. Only Reload's state changes.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/gk1-firefox-handoff.json', import.meta.url), 'utf8'));
test('a bank counts tagged refusals by arm and slot without counting the legacy receipt', t => {
  const dir = mkdtempSync(join(tmpdir(), 'gk1-bank-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const glide = { id: 'firefox-haiku-handoff-G-r1', side: 'G', kind: 'firefox-haiku', task: 'handoff', round: 1, passed: false };
  const engine = { id: 'as3-safari-smoke-red-E-r1', side: 'E', kind: 'as3-safari', task: 'smoke-red', round: 1, passed: true };
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ rows: [glide, engine] }));
  for (const { id } of [glide, engine]) mkdirSync(join(dir, id));
  // Projection of the matching receipt.json. It only has aggregate refusal codes.
  writeFileSync(join(dir, glide.id, 'receipt.json'), JSON.stringify({
    transcript: { refusals: { TARGET_CHANGED: 1, ERROR: 1, STALE_READ: 2 } },
  }));
  copyFileSync(new URL('../bench/release-ab/v200/fixtures/canary-smoke-red-E.jsonl', import.meta.url),
    join(dir, engine.id, 'transcript.jsonl'));

  const transcript = join(dir, glide.id, 'transcript.jsonl');
  const writeEvents = events => writeFileSync(transcript, events.map(event => JSON.stringify(event)).join('\n') + '\n');
  const summary = () => JSON.parse(main([dir, '--json'])).banks[0].consequentialTreeRefusals;
  const zero = { count: 0, slots: [] };
  writeEvents(fixture.events);
  assert.deepEqual(summary(), { G: zero, E: zero, total: 0 });

  // Render the new diagnostic inside the copied result. The original bank did not emit this step.
  const [call, result] = structuredClone(fixture.events);
  const [block] = result.message.content;
  const tagged = 'STALE_READ step=belief: legacy refusal binding=consequential-tree';
  block.content = [{ type: 'text', text: block.content.replace(/^sleight: action 1 click: STALE_READ step=belief:.*$/m,
    `sleight: action 1 click: ${tagged}`) }, { type: 'text', text: `sleight: action 1 click: ${tagged}` }];
  writeEvents([call, result, result]);
  assert.deepEqual(summary(), { G: { count: 1, slots: [{ slot: 'firefox-haiku/handoff', round: 1, count: 1 }] }, E: zero, total: 1 });
  assert.match(main([dir]), /Consequential-tree refusals recorded: Glide 1 \(firefox-haiku\/handoff: 1\), engine 0\. Total 1\./);
});
