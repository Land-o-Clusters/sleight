import { testChromiumExecutable, launchTestChromium } from './fixtures/chromium-isolated.mjs';
// Explicitly opted-in Chromium headless shell only. No installed browser, model,
// native host, screenshot, visible window or benchmark runner is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '../plugins/sleight/vendor/playwright-core/index.mjs';
import { snapshot, acknowledgeSnapshot } from '../plugins/sleight/lib/direct-browser/snapshot.mjs';
import { createFillFields } from '../plugins/sleight/lib/direct-browser/fill.mjs';

const enabled = (process.env.SLEIGHT_PF7_HEADLESS_TEST ?? process.env.SLEIGHT_LIVE_DOM_TEST) === '1';
const spec = JSON.parse(readFileSync(new URL('../plugins/sleight/vendor/playwright-core/browsers.json', import.meta.url)))
  .browsers.find(b => b.name === 'chromium-headless-shell');
const executablePath = testChromiumExecutable({ revision: spec.revision });
const skip = enabled ? false : 'set SLEIGHT_PF7_HEADLESS_TEST=1 for the isolated offline proof';
const origin = 'http://127.0.0.1:1'; // Every request is fulfilled in memory, before network dispatch.

async function fixture(t, html) {
  assert.ok(existsSync(executablePath), 'pinned headless shell is required; no installed-browser fallback');
  const browser = await launchTestChromium(chromium, { headless: true, executablePath });
  t.after(async () => { await browser.close(); assert.equal(browser.isConnected(), false); t.diagnostic('PF7 cleanup: owned headless browser closed'); });
  const context = await browser.newContext();
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }));
  const page = await context.newPage();
  await page.goto(origin + '/fixture');
  return { page, context };
}

test('PF7 one fill handles independent fields and a delayed autocomplete last', { skip }, async t => {
  const { page } = await fixture(t, `<main><label>Project<input id="project"></label><label>Owner<input id="owner"></label>
    <label>Destination<input id="destination" role="combobox" aria-controls="choices" aria-expanded="false"></label><ul id="choices" role="listbox"></ul>
    <script>destination.addEventListener('input', () => { choices.replaceChildren(); destination.setAttribute('aria-expanded','true');
      setTimeout(() => { const item = document.createElement('li'); item.role='option'; item.textContent='Cedar Point, Zone 7';
        item.onclick=()=>{destination.value=item.textContent; choices.replaceChildren(); destination.setAttribute('aria-expanded','false');}; choices.append(item); }, 80); });</script></main>`);
  const first = await snapshot(page); acknowledgeSnapshot(page, first.number);
  const names = ['Project', 'Owner', 'Destination'];
  const refs = names.map(name => new RegExp('(?:textbox|combobox) "'+name+'" \\[ref=([^\\]]+)\\]').exec(first.text)[1]);
  const tab = { page, state: { snapshotNo: first.number } };
  const fill = createFillFields({ check: () => 'allow', runSteps: () => assert.fail('ordinary fields need no action replay') });
  const result = await fill(tab, refs.map((ref, i) => ({ ref, value: ['Cedar', 'Fixture Owner', 'Cedar Point, Zone 7'][i] })), {}, {});
  assert.deepEqual(result.rows.map(row => row.status), ['set', 'set', 'set'], JSON.stringify(result));
  assert.deepEqual(await page.locator('input').evaluateAll(nodes => nodes.map(n => n.value)), ['Cedar', 'Fixture Owner', 'Cedar Point, Zone 7']);
  t.diagnostic('PF7 form proof ' + JSON.stringify({ fillCalls: 1, fieldsSet: 3, autocompleteDelayMs: 80, modelBehaviorTested: false }));
});

test('PF7 observed listbox fill replaces a model scroll/read loop on a held-out virtual list', { skip }, async t => {
  const { page } = await fixture(t, `<main><div role="listbox" aria-label="Delivery depot" id="depots" style="height:100px;overflow:auto">
    <div id="items" style="height:10000px;position:relative"></div></div><output id="chosen"></output>
    <script>function paint() { items.replaceChildren(); const start=Math.floor(depots.scrollTop/25);
      for(let i=start;i<Math.min(start+5,400);i++){const row=document.createElement('div'); row.role='option';
        row.textContent='Depot '+String(i).padStart(3,'0'); row.style='position:absolute;top:'+i*25+'px;height:25px';
        row.onclick=()=>{chosen.textContent=row.textContent;row.setAttribute('aria-selected','true');}; items.append(row);}}
      depots.addEventListener('scroll',paint); paint();</script></main>`);
  const first = await snapshot(page); acknowledgeSnapshot(page, first.number);
  assert.doesNotMatch(first.text, /Depot 317/);
  const ref = /listbox "Delivery depot" \[ref=([^\]]+)\]/.exec(first.text)[1];
  const fill = createFillFields({ check: () => 'allow', runSteps: () => assert.fail('listbox search uses its existing guarded strategy') });
  const result = await fill({ page, state: { snapshotNo: first.number } }, [{ ref, value: 'Depot 317' }], {}, {});
  assert.equal(result.rows[0].status, 'set', JSON.stringify(result));
  assert.equal(await page.locator('output').textContent(), 'Depot 317');
  t.diagnostic('PF7 listbox proof ' + JSON.stringify({ fillCalls: 1, totalOptions: 400, renderedOptions: 5, targetInitiallyObserved: false, containerObserved: true }));
});
