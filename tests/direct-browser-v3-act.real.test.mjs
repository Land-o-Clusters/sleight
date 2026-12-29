import { testChromiumExecutable, launchTestChromium } from './fixtures/chromium-isolated.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionRunner } from '../plugins/sleight/lib/direct-browser/act.mjs';
import { createUserFileProvider } from '../plugins/sleight/lib/direct-browser/files.mjs';
import { loadPlaywrightCore } from '../plugins/sleight/lib/direct-browser/worlds.mjs';

const skip = process.env.SLEIGHT_LIVE_DOM_TEST !== '1' && 'real-page action qualification belongs to the host runner';
// Keep the real waits and page effects. Count requested settle time separately
// from CDP round trips and time the loaded host spends scheduling the test.
function settleClock(afterSleep = async () => {}) {
  let elapsed = 0;
  return { now: () => elapsed, sleep: async ms => {
    await new Promise(resolve => setTimeout(resolve, ms));
    elapsed += ms; await afterSleep();
  } };
}
async function fixture(t, html, runnerOptions = {}) {
  const sockets = new Set();
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end(req.url === '/next' ? '<button>New document</button>' : html);
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const socket of sockets) socket.destroy(); return new Promise(resolve => server.close(resolve)); });
  const spec = JSON.parse(readFileSync(new URL('../plugins/sleight/vendor/playwright-core/browsers.json', import.meta.url)))
    .browsers.find(b => b.name === 'chromium-headless-shell');
  const executablePath = testChromiumExecutable({ revision: spec.revision });
  // Missing dependencies fail the opt-in host run. They never turn qualification into a skip.
  const runtime = loadPlaywrightCore({ turbo: true });
  const browser = await launchTestChromium(runtime.inprocess.playwright.chromium, { headless: true, executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.goto('http://127.0.0.1:' + server.address().port);
  let number = 0; const history = new Map();
  // V3 is a separate parallel lane. This adapter exercises actual Playwright
  // refs and real DOM diffs without requiring that lane's unmerged module.
  const snapshot = async (p, { since, find } = {}) => {
    const raw = await p.ariaSnapshot({ mode: 'ai' }); const previous = history.get(since); history.set(++number, raw);
    let text = raw;
    if (find) text = raw.split('\n').filter(line => line.toLowerCase().includes(find.toLowerCase())).join('\n');
    else if (previous !== undefined) {
      const before = new Set(previous.split('\n')), after = new Set(raw.split('\n'));
      text = [...after].filter(line => !before.has(line)).map(line => '+ ' + line).join('\n') || 'No visible changes.';
    }
    return { text, number };
  };
  const tab = { page, state: { snapshotNo: (await snapshot(page)).number, submitUnconfirmed: false } };
  const checks = [], wheels = [], wheel = page.mouse.wheel.bind(page.mouse);
  page.mouse.wheel = async (dx, dy) => { wheels.push({ dx, dy }); return wheel(dx, dy); };
  const run = createActionRunner({ snapshot, check: (ctx, kind, target) => {
    checks.push({ kind, target });
    return target.submit && target.state.submitUnconfirmed ? { verdict: 'refuse', message: 'Read before resubmitting' } : { verdict: 'allow' };
  }, ...runnerOptions });
  const ref = async name => {
    const raw = await page.ariaSnapshot({ mode: 'ai' });
    const line = raw.split('\n').find(line => line.includes('"' + name + '"'));
    assert.ok(line, 'missing fixture control ' + name); return /\[ref=((?:f\d+)?e\d+)\]/.exec(line)?.[1];
  };
  return { page, tab, run, ref, checks, wheels };
}

test('real v3 actions fill, press, select, check, uncheck and hover, then refuse legacy drag', { skip }, async t => {
  const f = await fixture(t, `<label>Name<input id="name"></label><label>Choice<select id="choice"><option>A</option><option>B</option></select></label>
    <label><input id="toggle" type="checkbox">Enable</label><button id="hover" onmouseover="this.textContent='Hovered'">Hover here</button>
    <div id="from" draggable="true" role="button" style="padding:30px" ondragstart="event.dataTransfer.setData('text/plain','dragged')">Source</div>
    <div id="to" role="button" style="padding:30px" ondragover="event.preventDefault()" ondrop="event.preventDefault();this.textContent=event.dataTransfer.getData('text/plain')">Destination</div>`);
  const result = await f.run(f.tab, [{ do: 'type', ref: await f.ref('Name'), text: 'Example' },
    { do: 'press', ref: await f.ref('Name'), key: 'End' }, { do: 'select', ref: await f.ref('Choice'), values: ['B'] },
    { do: 'check', ref: await f.ref('Enable') }, { do: 'uncheck', ref: await f.ref('Enable') },
    { do: 'hover', ref: await f.ref('Hover here') }, { do: 'drag', ref: await f.ref('Source'), to: await f.ref('Destination') },
    { do: 'viewport', width: 390, height: 844 }, { do: 'wait', ref: await f.ref('Name') }], {});
  assert.equal(result.stoppedAt, 7, result.lines.join('\n'));
  assert.match(result.lines[6], /TRUSTED_TURN_REQUIRED/);
  assert.match(result.lines[7], /not reached/); assert.match(result.lines[8], /not reached/);
  assert.equal(await f.page.locator('#name').inputValue(), 'Example');
  assert.equal(await f.page.locator('#choice').inputValue(), 'B'); assert.equal(await f.page.locator('#toggle').isChecked(), false);
  assert.equal(await f.page.locator('#hover').textContent(), 'Hovered'); assert.equal(await f.page.locator('#to').textContent(), 'Destination');
  assert.deepEqual(f.page.viewportSize(), { width: 1000, height: 800 }); assert.ok(result.observe.text);
});

test('real v3 resize and wait complete in one batch after a delayed reveal', { skip }, async t => {
  const f = await fixture(t, '<button id="ready">Ready after resize</button>');
  const ref = await f.ref('Ready after resize');
  await f.page.evaluate(() => {
    const ready = document.querySelector('#ready'); ready.hidden = true;
    window.addEventListener('resize', () => setTimeout(() => { ready.hidden = false; }, 100), { once: true });
  });
  const result = await f.run(f.tab, [{ do: 'viewport', width: 390, height: 844 }, { do: 'wait', ref }], {});
  assert.equal(result.stoppedAt, null, result.lines.join('\n'));
  assert.equal(result.lines.length, 2);
  assert.match(result.lines[0], /viewport 390x844/);
  assert.doesNotMatch(result.lines[1], /not reached|not run|failed/);
  assert.deepEqual(await f.page.evaluate(() => [innerWidth, innerHeight]), [390, 844]);
  assert.equal(await f.page.locator('#ready').isVisible(), true);
  assert.deepEqual(f.checks.map(({ kind }) => kind), ['viewport', 'wait']);
});

test('real v3 navigation stops a batch before touching the next document', { skip }, async t => {
  const f = await fixture(t, '<a href="/next">Next page</a>');
  const result = await f.run(f.tab, [{ do: 'click', ref: await f.ref('Next page') }, { do: 'reload' }], {});
  assert.equal(result.stoppedAt, 1); assert.match(result.lines[0], /navigated|new document/); assert.match(result.lines[1], /not reached/);
  assert.match(f.page.url(), /\/next$/);
  const origin = new URL(f.page.url()).origin;
  for (const [op, url] of [['back', origin + '/'], ['forward', origin + '/next'], ['reload', origin + '/next']]) {
    const navigated = await f.run(f.tab, [{ do: op }], {});
    assert.equal(navigated.stoppedAt, 1, navigated.lines.join('\n')); assert.equal(f.page.url(), url);
  }
});

test('real v3 dialog returns promptly, stops the batch and accepts only an explicit answer', { skip }, async t => {
  const f = await fixture(t, '<button onclick="document.querySelector(\'output\').textContent=confirm(\'Continue?\')">Ask</button><output>waiting</output>');
  const result = await f.run(f.tab, [{ do: 'click', ref: await f.ref('Ask') }, { do: 'reload' }], {});
  assert.equal(result.stoppedAt, 1); assert.match(result.lines[0], /dialog confirm/); assert.ok(f.tab.state.dialog);
  const answer = await f.run(f.tab, [{ do: 'dialog', accept: true }], {});
  assert.equal(answer.stoppedAt, null, answer.lines.join('\n')); assert.equal(await f.page.locator('output').textContent(), 'true');
});

test('real v3 a delayed dialog survives its pending click deadline and is explicitly dismissed once', { skip, timeout: 30000 }, async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; }); t.after(() => release());
  const f = await fixture(t, `<button onclick="window.asks=(window.asks||0)+1;setTimeout(()=>{
    document.querySelector('output').textContent=confirm('Continue later?')},150)">Ask later</button>
    <button onclick="window.next=(window.next||0)+1">Next</button><output>waiting</output>`, {
    actionTimeoutMs: 25,
    // Hold only the completion reply after the real input. The native dialog
    // arrives from the page after the call deadline, with no test auto-answer.
    backgroundClick: async (tab, locator, click) => { await click({}); await held; },
  });
  const ask = await f.ref('Ask later'), next = await f.ref('Next');
  const waiting = f.page.waitForEvent('dialog', { timeout: 10000 });
  const first = await f.run(f.tab, [{ do: 'click', ref: ask }], {});
  assert.match(first.lines[0], /still pending/); assert.equal(f.tab.state.actionPending, true);
  const dialog = await waiting;
  assert.equal(f.tab.state.dialog, dialog);
  const answered = await f.run(f.tab, [{ do: 'dialog', accept: false }], {});
  assert.equal(answered.stoppedAt, null, answered.lines.join('\n'));
  assert.equal(f.tab.state.actionPending, true);
  assert.equal(await f.page.locator('output').textContent(), 'false');
  const blocked = await f.run(f.tab, [{ do: 'click', ref: next }], {});
  assert.match(blocked.lines[0], /not run:.*pending/);
  assert.equal(await f.page.evaluate(() => window.asks), 1);
  assert.equal(await f.page.evaluate(() => window.next || 0), 0);
  release();
  const deadline = Date.now() + 5000;
  while (f.tab.state.actionPending && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.tab.state.actionPending, false);
  for (const event of ['dialog', 'request', 'requestfinished', 'requestfailed', 'framenavigated', 'load', 'popup'])
    assert.equal(f.page.listenerCount(event), 0, event);
  const resumed = await f.run(f.tab, [{ do: 'click', ref: next }], {});
  assert.doesNotMatch(resumed.lines[0], /not run:/);
  await f.page.waitForFunction(() => window.next === 1);
  assert.equal(await f.page.evaluate(() => window.next), 1);
});

test('real v3 cover outcome keeps the blocker\'s page text out of the harness line and includes its dismiss button refs', { skip }, async t => {
  const f = await fixture(t, `<button id="target" style="position:absolute;top:20px">Target</button>
    <div role="dialog" aria-label="Cookie notice" style="position:fixed;inset:0;background:white"><button>Accept cookies</button></div>`);
  const result = await f.run(f.tab, [{ do: 'click', ref: await f.ref('Target') }], {});
  assert.equal(result.stoppedAt, 1); assert.match(result.lines[0], /covering element/); assert.doesNotMatch(result.lines[0], /Cookie notice|Accept cookies/); // page text belongs in the labelled blocker read
  assert.match(result.observe.text, /Accept cookies.*ref=/);
});

function virtualList(height = 160, start = 20, count = 1000) {
  return `<div id="list" role="listbox" aria-label="Items" style="height:${height}px;overflow:auto">
    <div style="height:${count * 20}px;position:relative"></div></div><script>
    const list=document.querySelector('#list'), content=list.firstElementChild;
    function render(){const start=Math.floor(list.scrollTop/20);content.replaceChildren();for(let i=start;i<Math.min(start+Math.ceil(list.clientHeight/20)+1,${count});i++){
      const row=document.createElement('div');row.role='option';row.textContent='Item '+i;
      row.style='position:absolute;top:'+i*20+'px;height:20px';content.append(row);}}
    list.addEventListener('scroll',render);list.scrollTop=${start};render();</script>`;
}

for (const dy of [undefined, 100]) test(`real v3 scroll until finds a newly rendered virtual-list row, dy=${dy ?? 'default'}`, { skip }, async t => {
  const positions = [], clock = settleClock(async () => {
    // A wheel acknowledgment does not mean that its scroll event has painted.
    // Observe the next painted window before sending another wheel.
    positions.push(await f.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
      resolve(document.querySelector('#list').scrollTop))))));
  });
  // A 120 px phase makes 500 px wheels skip Item 80 between mounted windows.
  const f = await fixture(t, virtualList(160, dy === undefined ? 120 : 20), clock);
  assert.equal(await f.page.getByRole('option', { name: 'Item 80', exact: true }).count(), 0, 'the wanted row is not mounted before scrolling');
  const result = await f.run(f.tab, [{ do: 'scroll', ref: await f.ref('Items'), until: 'Item 80', ...(dy === undefined ? {} : { dy }) }], {});
  t.diagnostic(JSON.stringify({ scrollPositions: positions, settleMs: clock.now() }));
  assert.match(result.lines[0], /found .*"Item 80".*ref=/, result.lines.join('\n'));
  assert.equal(result.stoppedAt, null);
  assert.ok(f.wheels.length > 0 && f.wheels.every(({ dy }) => Math.abs(dy) <= 96), JSON.stringify(f.wheels));
  assert.equal(await f.page.getByRole('option', { name: 'Item 80', exact: true }).count(), 1);
  assert.ok(await f.page.locator('#list').evaluate(el => el.scrollTop) > 0);
});

test('real v3 scroll until travels ten thousand pixels before a clean deadline miss', { skip, timeout: 15000 }, async t => {
  const f = await fixture(t, virtualList()), ref = await f.ref('Items');
  const started = Date.now();
  const result = await f.run(f.tab, [{ do: 'scroll', ref, until: 'Item 900' }], {});
  const elapsedMs = Date.now() - started;
  t.diagnostic(JSON.stringify({ row: 900, elapsedMs, wheels: f.wheels.length,
    forward: f.wheels.filter(w => w.dy > 0).length, reverse: f.wheels.filter(w => w.dy < 0).length,
    distance: f.wheels.reduce((sum, w) => sum + w.dy, 0) }));
  assert.match(result.lines[0], /text not found within 500 wheel steps or 4 s/);
  assert.doesNotMatch(result.lines[0], /stopped at the end|not run|failed/);
  assert.equal(result.stoppedAt, null);
  assert.ok(await f.page.locator('#list').evaluate(el => el.scrollTop) >= 10000);
  assert.ok(elapsedMs >= 3900 && elapsedMs < 5500, `travel took ${elapsedMs} ms`);
});

// The tsu1b review's lazy-loading probe: 160 px, 20 px rows, pages of 50,
// append requested within 40 px of the end. No app or Glide tree is involved.
for (const delay of [150, 400, 1500]) {
  const target = delay === 1500 ? 70 : 120;
  test(`real v3 lazy-loading scroll finds Item ${target} with ${delay} ms appends`, { skip, timeout: 15000 }, async t => {
    const f = await fixture(t, `<div id="list" role="listbox" aria-label="Items" style="height:160px;overflow:auto"></div><script>
      const list=document.querySelector('#list');let count=0,pending=false;
      function append(){for(let n=0;n<50;n++){const row=document.createElement('div');row.role='option';
        row.textContent='Item '+count++;row.style.height='20px';list.append(row);}pending=false;}
      append();list.addEventListener('scroll',()=>{if(!pending&&count<150&&list.scrollHeight-list.clientHeight-list.scrollTop<=40){
        pending=true;setTimeout(append,${delay});}});</script>`);
    const started = Date.now();
    const result = await f.run(f.tab, [{ do: 'scroll', ref: await f.ref('Items'), until: 'Item ' + target }], {});
    t.diagnostic(JSON.stringify({ delay, target, elapsedMs: Date.now() - started, wheels: f.wheels.length }));
    assert.match(result.lines[0], new RegExp('found .*"Item ' + target + '".*ref='), result.lines.join('\n'));
  });
}

test('real v3 horizontal scroll until finds Col 30', { skip }, async t => {
  const f = await fixture(t, `<div id="list" role="listbox" aria-label="Columns"
    style="width:300px;height:160px;overflow-x:auto;overflow-y:hidden"><div style="position:relative;width:10000px;height:100px"></div></div>
    <script>const list=document.querySelector('#list'),content=list.firstElementChild;
    function render(){content.replaceChildren();const start=Math.floor(list.scrollLeft/100);
      for(let i=start;i<Math.min(100,start+3);i++){const row=document.createElement('div');row.role='option';row.textContent='Col '+i;
        row.style='position:absolute;left:'+i*100+'px;width:100px';content.append(row);}}
    list.addEventListener('scroll',render);render();</script>`);
  assert.equal(await f.page.getByRole('option', { name: 'Col 30', exact: true }).count(), 0);
  const result = await f.run(f.tab, [{ do: 'scroll', ref: await f.ref('Columns'), until: 'Col 30', dx: 1700, dy: 0 }], {});
  assert.match(result.lines[0], /found .*"Col 30".*ref=/, result.lines.join('\n'));
  assert.ok(await f.page.locator('#list').evaluate(el => el.scrollLeft) > 0);
  assert.ok(f.wheels.length > 3 && f.wheels.every(w => w.dx > 0 && w.dx <= 180 && w.dy === 0));
});

test('real v3 scroll until keeps a smaller caller dy in a tall list, in either direction', { skip }, async t => {
  const f = await fixture(t, virtualList(600)), ref = await f.ref('Items');
  for (const [dy, until] of [[120, 'Item 80'], [-120, 'Item 3']]) {
    f.wheels.length = 0;
    const result = await f.run(f.tab, [{ do: 'scroll', ref, until, dy }], {});
    assert.match(result.lines[0], /found /, result.lines.join('\n'));
    assert.ok(f.wheels.length > 0 && f.wheels.every(wheel => wheel.dy === dy), JSON.stringify(f.wheels));
  }
});

test('real v3 scroll until a missing row ends near its four-second wall-clock deadline', { skip, timeout: 15000 }, async t => {
  // Keep the end beyond the search budget, separately from the three-wheel end stop.
  const f = await fixture(t, virtualList(160, 20, 100000)), ref = await f.ref('Items');
  const started = Date.now();
  const result = await f.run(f.tab, [{ do: 'scroll', ref, until: 'Never mounted' }], {});
  const elapsedMs = Date.now() - started;
  t.diagnostic(JSON.stringify({ missingElapsedMs: elapsedMs, wheels: f.wheels.length }));
  assert.match(result.lines[0], /text not found.*try a smaller dy/, result.lines.join('\n'));
  assert.ok(elapsedMs >= 3900 && elapsedMs < 5500, `missing row took ${elapsedMs} ms`);
});

for (const refSource of ['child', 'pointer', 'page']) test(`real v3 scroll until measures the scroller from ${refSource}`, { skip }, async t => {
  const f = await fixture(t, virtualList(160, 120));
  let ref;
  if (refSource === 'child') ref = await f.ref('Item 6');
  else if (refSource === 'pointer') await f.page.locator('#list').hover();
  else await f.page.evaluate(() => {
    const list = document.querySelector('#list');
    list.style.height = 'auto'; list.style.overflow = 'visible';
    document.scrollingElement.scrollTop = 120;
    list.removeEventListener('scroll', render);
    window.addEventListener('scroll', () => { list.scrollTop = 0; content.replaceChildren();
      const start = Math.floor(scrollY / 20);
      for (let i = start; i < Math.min(start + Math.ceil(innerHeight / 20) + 1, 1000); i++) {
        const row = document.createElement('div'); row.role = 'option'; row.textContent = 'Item ' + i;
        row.style = 'position:absolute;top:' + i * 20 + 'px;height:20px'; content.append(row);
      }
    });
  });
  const result = await f.run(f.tab, [{ do: 'scroll', ...(ref ? { ref } : {}), until: '"Item 80"' }], {});
  assert.match(result.lines[0], /found .*"Item 80".*ref=/, result.lines.join('\n'));
  const expected = refSource === 'page' ? 480 : 96;
  assert.equal(f.wheels[0]?.dy, expected);
  assert.ok(f.wheels.every(({ dy }) => Math.abs(dy) === expected), JSON.stringify(f.wheels));
  assert.equal(f.wheels.filter(({ dy }) => dy < 0).length, 0, 'the serial search sends no reverse wheels');
  assert.equal(await f.page.getByRole('option', { name: 'Item 80', exact: true }).count(), 1);
});

// Window-scrolled shape from tsu1-review.md: 800 px viewport, 20 px rows,
// innerHeight + 20 or + 60 mounted, fresh document per repetition, real clock.
function windowList(phase, extra, label = 'Row #', suffix = '.') {
  return `<style>body{margin:0}</style><div id="rows" style="height:20000px;position:relative"></div><script>
    const rows=document.querySelector('#rows');
    function render(){rows.replaceChildren();const start=Math.floor(scrollY/20);
      for(let i=start;i<Math.min(1000,start+Math.ceil((innerHeight+${extra})/20));i++){
        const row=document.createElement('div');row.role='option';row.textContent=${JSON.stringify(label)}+i+${JSON.stringify(suffix)};
        row.style='position:absolute;top:'+i*20+'px;height:20px';rows.append(row);
      }}window.addEventListener('scroll',render);window.scrollTo(0,${phase});render();</script>`;
}

// Review tsu1d SHOULD-FIX 2: a 60 px horizontal strip above a vertical page.
// Keep it under the pointer after every wheel so watching it alone cannot see page progress.
for (const refSource of ['pointer', 'ref']) test(`real v3 vertical page ignores a horizontal strip from ${refSource}`, { skip }, async t => {
  const f = await fixture(t, windowList(0, 20) + `<div id="strip" role="listbox" aria-label="Strip"
    style="position:fixed;top:0;left:0;width:300px;height:60px;overflow-x:auto;overflow-y:hidden">
    <div style="width:3000px;height:40px">Horizontal content</div></div>`);
  const ref = refSource === 'ref' ? await f.ref('Strip') : undefined;
  await f.page.locator('#strip').hover();
  // Model a delayed wheel acknowledgement, keeping the target two screens down.
  // On tsu1d the page moves while the fixed strip's 2 s grace expires.
  const wheel = f.page.mouse.wheel.bind(f.page.mouse);
  f.page.mouse.wheel = async (...args) => { await wheel(...args); await new Promise(resolve => setTimeout(resolve, 80)); };
  const result = await f.run(f.tab, [{ do: 'scroll', ...(ref ? { ref } : {}), until: 'Row #100.' }], {});
  t.diagnostic(JSON.stringify({ refSource, wheels: f.wheels.length, scrollY: await f.page.evaluate(() => scrollY) }));
  assert.match(result.lines[0], /found .*"Row #100\.".*ref=/, result.lines.join('\n'));
  assert.equal(f.wheels[0]?.dy, 480, 'vertical page height, not the strip height, sets the cap');
  assert.ok(await f.page.evaluate(() => scrollY) >= 1200);
  assert.equal(await f.page.locator('#strip').evaluate(el => el.scrollLeft), 0);
});

for (const until of ['80', '3']) test(`real v3 numeric until ${until} ignores snapshot refs`, { skip }, async t => {
  const f = await fixture(t, '<button>Save</button>'.repeat(90));
  const result = await f.run(f.tab, [{ do: 'scroll', until }], {});
  assert.match(result.lines[0], /text not found.*stopped at the end/);
  assert.ok(f.wheels.length >= 3, 'metadata cannot return a row at wheel zero');
});

for (const extra of [20, 60]) for (const phase of [0, 20, 60, 120])
  test(`real v3 window-scrolled narrow mount extra=${extra} phase=${phase} finds all ten rows`, { skip, timeout: 60000 }, async t => {
    const f = await fixture(t, windowList(phase, extra)), samples = [];
    for (let run = 0; run < 10; run++) {
      if (run) await f.page.reload();
      await f.page.evaluate(async phase => {
        history.scrollRestoration = 'manual'; scrollTo(0, phase); render();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }, phase);
      assert.equal(await f.page.evaluate(() => scrollY), phase);
      assert.equal(await f.page.getByRole('option', { name: 'Row #80.', exact: true }).count(), 0);
      f.wheels.length = 0;
      const started = Date.now();
      const result = await f.run(f.tab, [{ do: 'scroll', until: 'Row #80.' }], {});
      samples.push({ elapsedMs: Date.now() - started, wheels: f.wheels.length, line: result.lines[0] });
    }
    t.diagnostic(JSON.stringify({ extra, phase, samples }));
    assert.equal(samples.filter(s => /found .*"Row #80\.".*ref=/.test(s.line)).length, 10, JSON.stringify(samples));
  });

test('real v3 scroll until Row 80 never returns Row 800', { skip, timeout: 60000 }, async t => {
  const f = await fixture(t, windowList(0, 20, 'Row ', '')), samples = [];
  for (let run = 0; run < 10; run++) {
    if (run) await f.page.reload();
    await f.page.evaluate(async () => {
      history.scrollRestoration = 'manual'; scrollTo(0, 0); render();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(await f.page.getByRole('option', { name: 'Row 80', exact: true }).count(), 0);
    const result = await f.run(f.tab, [{ do: 'scroll', until: 'Row 80' }], {});
    samples.push(result.lines[0]);
    assert.doesNotMatch(result.lines[0], /found .*"Row 800"/, result.lines[0]);
    assert.match(result.lines[0], /found .*"Row 80"|text not found/, result.lines[0]);
  }
  t.diagnostic(JSON.stringify({ samples }));
});

test('real v3 scroll until an already visible row sends zero wheels', { skip }, async t => {
  const f = await fixture(t, windowList(0, 20));
  const result = await f.run(f.tab, [{ do: 'scroll', until: 'Row #3.' }], {});
  assert.match(result.lines[0], /found .*"Row #3\."/);
  assert.equal(f.wheels.length, 0);
});

test('real v3 scroll until already at the end misses in 2 to 3 seconds', { skip }, async t => {
  const f = await fixture(t, virtualList(160, 20000)), ref = await f.ref('Items');
  const started = Date.now();
  const result = await f.run(f.tab, [{ do: 'scroll', ref, until: 'Missing' }], {});
  const elapsedMs = Date.now() - started;
  t.diagnostic(JSON.stringify({ endMissMs: elapsedMs, wheels: f.wheels.length }));
  assert.match(result.lines[0], /stopped at the end of the list.*try a smaller dy/);
  assert.ok(f.wheels.length >= 3);
  assert.ok(elapsedMs >= 2000 && elapsedMs < 3000, `end miss took ${elapsedMs} ms`);
});

test('real v3 upload consumes exact user-file bytes and unknown submit never repeats', { skip }, async t => {
  const f = await fixture(t, `<label>Resume<input type="file" id="file"></label><form onsubmit="event.preventDefault();window.sends=(window.sends||0)+1">
    <button>Submit</button></form>`);
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'v4-file-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'resume.txt'); writeFileSync(path, 'user-owned example bytes');
  const fileRef = await f.ref('Resume'), event = {};
  const identity = { browserIncarnation: 'fixture', brokerEpoch: 1, clientSession: 'fixture', turn: 'turn', leaseGeneration: 1,
    target: 'fixture', frame: 'main', document: 1, origin: new URL(f.page.url()).origin };
  const provider = createUserFileProvider({ readUserMessage: e => e === event ? { session: 'fixture', text: `Upload "${path}" to Resume` } : null,
    current: () => identity, resolveInput: ref => ref === fileRef ? { ...identity, ref, name: 'Resume' } : null });
  t.after(() => { assert.equal(provider.dispose().retained, 0); });
  const uploaded = await f.run(f.tab, [{ do: 'upload', ref: fileRef, paths: [path] }],
    { files: { provider, event, binding: { ...identity, operation: 'upload', ref: fileRef } } });
  assert.equal(uploaded.stoppedAt, null, uploaded.lines.join('\n'));
  assert.equal(await f.page.locator('#file').evaluate(async el => el.files[0].text()), 'user-owned example bytes');
  const submitRef = await f.ref('Submit');
  const result = await f.run(f.tab, [{ do: 'click', ref: submitRef }, { do: 'click', ref: submitRef }], {});
  assert.equal(result.stoppedAt, 2, result.lines.join('\n')); assert.match(result.lines[0], /unconfirmed/);
  assert.equal(await f.page.evaluate(() => window.sends), 1); assert.ok(f.tab.state.submitUnconfirmed.settledAt >= f.tab.state.submitUnconfirmed.startedAt + 1000);
});

test('real v3 viewport step resizes the page, reports the old size, and gives the original size back', { skip }, async t => {
  const f = await fixture(t, '<button>Only button</button>');
  const size = () => f.page.evaluate(() => [innerWidth, innerHeight]);
  assert.deepEqual(await size(), [1000, 800]);
  const set = await f.run(f.tab, [{ do: 'viewport', width: 390, height: 844 }], {});
  assert.equal(set.stoppedAt, null, set.lines.join('\n'));
  assert.match(set.lines[0], process.env.SLEIGHT_MT === '0' ? /viewport 390x844 \(was 1000x800\); a viewport step with no size restores 1000x800/ : /viewport 390x844 \(was 1000x800; a viewport step with no size restores it\)\. \[offscreen\] means outside this viewport; \[partly offscreen\] means cut off by it\./);
  assert.deepEqual(await size(), [390, 844]);
  const second = await f.run(f.tab, [{ do: 'viewport', width: 768, height: 1024 }], {});
  assert.match(second.lines[0], /viewport 768x1024 \(was 390x844[;)]/);
  const restored = await f.run(f.tab, [{ do: 'viewport' }], {});
  assert.match(restored.lines[0], /viewport restored to 1000x800/);
  assert.deepEqual(await size(), [1000, 800]);
  assert.match((await f.run(f.tab, [{ do: 'viewport' }], {})).lines[0], /unchanged/);
});

test('real v3 twelve repeated key presses settle once at the end and every press reaches the slider', { skip }, async t => {
  const clock = settleClock();
  const f = await fixture(t, '<label>Volume<input id="v" type="range" min="0" max="100" step="1" value="0"></label>', clock);
  const key = 'ArrowRight', started = Date.now();
  const result = await f.run(f.tab, [{ do: 'click', ref: await f.ref('Volume') }, ...Array.from({ length: 11 }, () => ({ do: 'press', key }))], {});
  const took = Date.now() - started;
  assert.equal(result.stoppedAt, null, result.lines.join('\n')); assert.equal(await f.page.locator('#v').inputValue(), '61', 'the click lands on 50 and 11 presses add 11');
  assert.equal(f.checks.length, 12); t.diagnostic('12-step key batch took ' + took + ' ms');
  assert.ok(clock.now() < 3000, 'settles requested ' + clock.now() + ' ms');
});

test('real v3 a submit that only opens a confirm dialog settles in about a second, and a silent submit keeps the full wait', { skip, timeout: 30000 }, async t => {
  const clock = settleClock();
  const f = await fixture(t, `<form onsubmit="event.preventDefault();document.querySelector('#confirm').showModal()"><input aria-label="Note"><button type="submit">Save</button></form>
    <dialog id="confirm"><p>Save these settings?</p><button type="button" onclick="document.querySelector('#confirm').close()">Save settings</button></dialog>`, clock);
  let started = Date.now();
  const result = await f.run(f.tab, [{ do: 'click', ref: await f.ref('Save') }], {});
  const took = Date.now() - started; t.diagnostic('dialog submit settled in ' + took + ' ms');
  assert.match(result.lines[0], /the page answered with a dialog or panel \(below\) and no request has started/);
  assert.ok(clock.now() >= 1000 && clock.now() < 2500, 'settles requested ' + clock.now() + ' ms');
  assert.ok(f.tab.state.submitUnconfirmed, 'the submit stays unconfirmed until a read is delivered');
  const silentClock = settleClock();
  const quiet = await fixture(t, '<form onsubmit="event.preventDefault()"><input aria-label="Note"><button type="submit">Save</button></form>', silentClock);
  started = Date.now();
  const silent = await quiet.run(quiet.tab, [{ do: 'click', ref: await quiet.ref('Save') }], {});
  assert.match(silent.lines[0], /unconfirmed after 5 s/); assert.ok(silentClock.now() >= 5000);
  assert.ok(Date.now() - started >= 5000, 'the real five-second silent-submit wait is preserved');
});

// A visually hidden radio or checkbox sits under its own label, so Playwright's hit test always lands on the label (form-checkout,
// gate round 2026-10-16). check acts at the control's own point, which placeClear proved is the label, and a sticky bar is moved off.
const hidden = 'position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0';
test('real v3 check reaches a visually hidden radio under its own label, clear of a sticky bottom bar', { skip }, async t => {
  const f = await fixture(t, `<div style="height:900px">Top</div><fieldset><legend>Delivery</legend>
    <label style="display:block;padding:12px"><input type="radio" name="d" id="std" style="${hidden}" checked>Standard</label>
    <label style="display:block;padding:12px"><input type="radio" name="d" id="ovn" style="${hidden}">Overnight</label></fieldset>
    <div style="height:900px">Bottom</div><div style="position:sticky;bottom:0;height:120px;background:#eee"><button>Pay now</button></div>`);
  const result = await f.run(f.tab, [{ do: 'check', ref: await f.ref('Overnight') }], {});
  assert.equal(result.stoppedAt, null, result.lines.join('\n'));
  assert.equal(await f.page.locator('#ovn').isChecked(), true);
});

test('real v3 check through an own label never presses a link nested in that label', { skip }, async t => {
  const f = await fixture(t, `<label style="display:inline-block;padding:4px"><input type="checkbox" id="agree" style="${hidden}">I agree to
    the <a href="/next">terms of service and the privacy policy of this shop</a></label>`);
  const line = (await f.page.ariaSnapshot({ mode: 'ai' })).split('\n').find(row => row.includes('checkbox'));
  const result = await f.run(f.tab, [{ do: 'check', ref: /\[ref=(e\d+)\]/.exec(line ?? '')?.[1] }], {});
  assert.doesNotMatch(f.page.url(), /\/next$/, 'the nested link was pressed');
  if (result.stoppedAt === null) assert.equal(await f.page.locator('#agree').isChecked(), true);
});

test('real v3 click reaches a visually hidden radio under its own label, clear of a sticky bottom bar', { skip }, async t => {
  const f = await fixture(t, `<div style="height:900px">Top</div><fieldset><legend>Delivery</legend>
    <label style="display:block;padding:12px"><input type="radio" name="d" id="std" style="${hidden}" checked>Standard</label>
    <label style="display:block;padding:12px"><input type="radio" name="d" id="ovn" style="${hidden}">Overnight</label></fieldset>
    <div style="height:900px">Bottom</div><div style="position:sticky;bottom:0;height:120px;background:#eee"><button>Pay now</button></div>`);
  const result = await f.run(f.tab, [{ do: 'click', ref: await f.ref('Overnight') }], {});
  assert.equal(result.stoppedAt, null, result.lines.join('\n'));
  assert.equal(await f.page.locator('#ovn').isChecked(), true);
});
