import assert from 'node:assert/strict';
import { parseDecision } from './fixtures/decision-wire.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { keyedFixture as fixture } from './fixtures/gls2-runtime.mjs';
import { openStepToken, safariTrace } from './fixtures/gsfo1-safari-replay.mjs';
import { promptTurns } from './fixtures/authenticated-prompt.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import shipping from './fixtures/gdec-safari-shipping.json' with { type: 'json' };

// gint34 ss G1 and sh G3. The shipping fixture holds G3's written address
// and rates page. Its shop differs from ss only in URL and native IDs.
const smoke = safariTrace('smoke-red');
const shop = smoke.landed.replaceAll('smoke-red', 'shipping-link')
  .replace('7302250D-16F2-45FB-AE7F-15CCDC0064BA', 'A1DD0580-18EE-42C8-9DD0-7C96D795B9DA')
  .replace('WebViewProcessID=83868', 'WebViewProcessID=2156');
const recorded = process.env.GDEC_SAFARI_REPLAY === '1';

function landing(text, op, url) {
  const results = text.split('\n').filter(line => line.startsWith('{') && line.endsWith('}'))
    .filter(line => line.startsWith('{"v":1,')).map(parseDecision);
  const pages = results.filter(result => result.state?.url === url);
  assert.equal(pages.length, 1, JSON.stringify(results.map(row => [row.op, row.status, row.state?.url])));
  const [page] = pages;
  assert.deepEqual(results.filter(row => row.op === op).map(row => row.status), ['done']);
  assert.ok(page.op === op || page.op === 'getAXState' && results[results.indexOf(page) - 1]?.op === op);
  assert.equal(page.state.settled, true);
  assert.equal(page.needRead, false);
  assert.doesNotMatch(text, /^Window: .*Tidewell|^\t+\d+ web area .*Tidewell/m);
  return page;
}

async function replay(t, task) {
  const previous = process.env.SLEIGHT_GLIDE_DECISIONS;
  process.env.SLEIGHT_GLIDE_DECISIONS = recorded ? '0' : '1';
  t.after(() => {
    if (previous === undefined) delete process.env.SLEIGHT_GLIDE_DECISIONS;
    else process.env.SLEIGHT_GLIDE_DECISIONS = previous;
  });
  const ss = task === 'smoke-red';
  const url = 'http://127.0.0.1:5420/t/' + task + '/shop/';
  const written = ss ? smoke.written : shipping.written.join('\n');
  const [, title, gate] = /^Window: "(.*(Sleight Gate [^"]+))"/.exec(written);
  // The fixture keeps a fixed window descriptor across title changes.
  const inWindow = text => text.replace(/^Window: [^\n]+/, 'Window: "' + title + '", App: Safari.');
  const landed = inWindow(ss ? smoke.landed : shop);
  // Start with the address unfocused, then expose the empty, selected field
  // on Cmd+L. Only the inert receiver changes pages, on Return and link 20.
  const focused = written.replaceAll(', Value: ' + url + ',', ',')
    .replace(/^\t{3}19 scroll area [^\n]*\n(?:^\t{4,}.+\n)*/m, '')
    .replace(/^(\t*)(\d+) /gm, (_, indent, n) => indent + (n > 41 ? n - 23 : n) + ' ');
  const initial = focused.replace('(focused, settable)', '(settable)').replace(/^The focused UI element is .+$/m, '');
  const posts = [];
  const h = await fixture(t, { initial, wireClient: true, realPolicy: true, desktopTurns: true,
    localTools: { tools: [{ name: 'select_window', inputSchema: { type: 'object' } }],
      async call(name, args) {
        assert.equal(name, 'select_window');
        assert.equal(args.title, gate);
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true,
          target: { app: 'Safari', appId: 'com.apple.Safari', title },
          identity: { pid: 120, windowNumber: 101, processStart: '100.25' } }) }] };
      } },
    windowPatch: { app: 'Safari', bundleId: 'com.apple.Safari', title, windowSubrole: 'AXStandardWindow' },
    onRequest(method, params, { current, window, nextReadId }) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart, running: true }, windows: [window] };
      if (method === 'appModals') return { modal: null, windows: 1, ...(params.openEnvelope?.phase === 'start' && { openStepToken }) };
      if (method === 'personState') return { token: 'fixture', personTookOver: false, targetActive: false,
        touchEpoch: 0, strictMode: false, inputSource: 'hid state' };
      if (!['pressKey', 'typeText', 'setValue', 'click'].includes(method)) return;
      const [arg] = params.args;
      posts.push([method, ...params.args]);
      let next;
      if (method === 'pressKey' && arg === 'super+l' && current === initial) next = focused;
      else if (['typeText', 'setValue'].includes(method) && params.args.at(-1) === url && current === focused) next = written;
      else if (method === 'pressKey' && arg === 'Return' && current === written) next = landed;
      else if (!ss && method === 'click' && arg === 20 && current === landed) next = inWindow(shipping.rates.join('\n'));
      else assert.fail(JSON.stringify(posts));
      h.change(next);
      return { window, text: next, readId: nextReadId(), settled: true, truncated: false, personTookOver: false,
        delivery: 'sent-verified', ...(method === 'pressKey' && { keysDelivered: 1, requiresRead: arg === 'super+l' }) };
    },
  });
  const turns = await promptTurns(h.call);
  assert.equal((await turns.begin('Open ' + url + ' in Safari.')).isError, false);
  async function cell(code) {
    const start = h.calls.length, began = performance.now();
    const result = await h.js(code);
    const ms = performance.now() - began;
    const text = result.content.map(item => item.text).join('\n');
    const reads = h.calls.slice(start).filter(call => call.method === 'getAXState').length;
    t.diagnostic(JSON.stringify({ task, ms, reads, bytes: Buffer.byteLength(text), posts: posts.map(([method]) => method) }));
    assert.equal(result.isError, false, text.split('\n').filter(line => /^(sleight:|open ->|\d+ open|[A-Z_]+:)/.test(line)).join('\n'));
    return text;
  }
  const first = await cell('let app = await cua.getApp("Safari", {window: "' + gate + '"});\n' +
    'await app.open("' + url + '");' + (ss ? '\nconst state = await app.getAXState();\nstate;' : ''));
  assert.equal(posts.filter(([method, key]) => method === 'pressKey' && key === 'Return').length, 1, first.slice(-1200));
  assert.match(first, /red · \$16\.00/);
  if (!recorded) {
    const result = landing(first, 'open', url);
    assert.equal(result.status, 'done');
    // res1: the decision state lists the page rows themselves instead of the joined product line.
    const rows = result.state.text;
    assert.ok(rows.some(row => row.includes('Ember mug')) && rows.some(row => row.includes('red · $16.00')), JSON.stringify(rows).slice(0, 1500));
    // Shipping rates replaces the address suggestions at native 20 and prints as 90.
    assert.deepEqual(result.choices.filter(choice => choice.label === 'Shipping rates').map(c => [c.n, c.role, c.op]),
      [[90, 'link', 'click']]);
  }
  if (ss) return;
  assert.match(first, /Shipping rates/);
  // G3 T21–24, 06:52:36.117Z to 06:52:37.191Z. Keep the recorded wait
  // only on the fixed-argument replay, separate from the two-cell target.
  if (recorded) await delay(1074);
  const rates = await cell('await app.click(90);\n' + (recorded ? 'await app.waitFor({ text: "Express" });\n' : '') +
    'await app.getAXState();');
  assert.deepEqual(posts.filter(([method]) => method === 'click'), [['click', 20]]);
  assert.match(rates, /Express/);
  assert.match(rates, /\$12\.40/);
  if (!recorded) {
    const rows = landing(rates, 'click', url + 'shipping').state.text;
    assert.ok(rows.some(row => row.includes('Express')) && rows.some(row => row.includes('$12.40')), JSON.stringify(rows).slice(0, 1500));
  }
}

for (const task of ['smoke-red', 'shipping-link']) {
  test('Safari recorded first cell and landing, ' + task, { skip: replWorkerSkip }, t => replay(t, task));
}
