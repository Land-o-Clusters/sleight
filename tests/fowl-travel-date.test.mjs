import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { startGateForms } from '../bench/fowl/real-gate-sites.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';

// The date picker's rules in FowlBrowser 6a12d60 test/forms/site/travel.html, without its DOM.
const picker = `<script type="module">
const today = new Date(); today.setHours(0, 0, 0, 0);
let shown = new Date(today.getFullYear(), today.getMonth(), 1);
opens = [shown.getFullYear(), shown.getMonth()];
disabled = day => new Date(day) < today;
</script>`;

async function sites(t, html) {
  const root = trackTemp(mkdtempSync(join(tmpdir(), 'dates1-travel-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'site')); writeFileSync(join(root, 'site/travel.html'), html);
  const server = await startGateForms(root, { ports: [0], gradeToken: () => ({}) });
  t.after(() => server.close());
  return `http://127.0.0.1:${server.ports[0]}`;
}

test('the dates form-travel names stay selectable after they have passed', async t => {
  const { prompt } = JSON.parse(readFileSync(new URL('../bench/world/tasks/fowlbrowser.json', import.meta.url), 'utf8'))
    .find(task => task.name === 'form-travel');
  const named = [...prompt.matchAll(/check (?:in|out) (\w+ \d+ \d{4})/g)].map(match => match[1]);
  assert.equal(named.length, 2);
  const origin = await sites(t, picker);
  const script = /<script type="module">([\s\S]*)<\/script>/.exec(await (await fetch(origin + '/travel')).text())[1];
  for (const clock of ['2026-12-24T12:00', '2027-07-01T12:00', '2031-01-01T12:00']) {
    const page = { Date: class extends Date { constructor(...args) { super(...args.length ? args : [clock]); } } };
    runInNewContext(script, page);
    assert.deepEqual(named.map(day => page.disabled(day)), [false, false], clock);
    // October 2026, as when the task was written: two "Next month" presses to December.
    assert.deepEqual([...page.opens], [2026, 9], clock);
  }
});

test('a travel page whose date line moved stops the sites before any agent runs', async t => {
  await assert.rejects(sites(t, picker.replace('today.setHours', 'today.setUTCHours')), /BENCH_TRAVEL_TODAY_MOVED/);
});
