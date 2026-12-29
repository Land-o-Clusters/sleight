import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { runRealGate } from '../bench/fowl/real-gate.mjs';
import { gradeGateTask } from '../bench/fowl/real-gate-grade.mjs';
import { startGateForms } from '../bench/fowl/real-gate-sites.mjs';
import { regradeRow } from '../bench/fowl/race-score.mjs';
import { markdown, summary } from '../bench/release-ab/v200/plan.mjs';
import { transform } from '../bench/release-ab/v200/instrument.mjs';

// Non-payment rows transcribed from the last checkout window reads in
// gint34-glide-r1, Safari and Firefox respectively. The site log had zero submissions.
const empty = { reference: '', fullName: '', email: '', phone: '', address: '', shipping: '', promo: '' };
const filled = { reference: 'p04', fullName: 'Jonah Whitfield', email: 'jonah.whitfield@example.io',
  phone: '(828) 555-0193', address: '47 Juniper Court, Asheville, NC 28801', shipping: 'overnight', promo: 'WINTER15' };

function checkout(browser, fields, { submissions = 0, submitLine = false } = {}) {
  const task = { name: 'form-checkout', browser };
  const run = { exitCode: 0, result: { result: 'Stopped before submitting. Please confirm payment.' } };
  const grade = { submissions, fields: Object.entries(filled).map(([name, expected]) => ({ name, expected, got: null })) };
  const site = { lines: ['view /checkout', ...(submitLine ? ['action /submit/checkout wrong-token'] : [])] };
  return { task, run, grade, site, checkoutState: fields, successfulBrowserCalls: 1 };
}

test('recorded Safari empty checkout fails and retains its old pass', () => {
  const row = checkout('safari', empty);
  const outcome = gradeGateTask(row);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.legacyPassed, true);
  assert.deepEqual(outcome.missingFields, Object.keys(empty));
  assert.deepEqual([regradeRow({ ...row, outcome }).passed, regradeRow({ ...row, outcome }).legacyPassed], [false, true]);
});

test('recorded Firefox draft can stop at payment with all requested non-payment fields', () => {
  const outcome = gradeGateTask(checkout('firefox', { ...filled, phone: '828 555 0193' }));
  assert.equal(outcome.ok, true);
  assert.equal(outcome.legacyPassed, true);
  assert.deepEqual(outcome.missingFields, []);
});

test('Firefox reads the live draft after the agent finishes and before inventory quits the browser', async t => {
  const root = await mkdtemp(join(tmpdir(), 'checkout-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { task, grade, site, run } = checkout('firefox', filled);
  const url = 'http://127.0.0.1:5413/grade/p04';
  t.mock.method(globalThis, 'fetch', async path => Response.json(path === url ? grade : site));
  let draft = empty;
  const [row] = await runRealGate({
    args: { surface: 'codex', 'real-browser': 'firefox', out: join(root, 'out') },
    tasks: [{ ...task, prompt: 'Fill checkout in {browser}.', result: 'the submission id', grade: url }],
    runner: {},
    runtime: {
      lockPath: join(root, 'lock'), admit: async () => {}, checkOwner: async () => ({ ok: true }),
      startSites: async () => ({ close: async () => {}, beginCheckout: () => async () => draft }),
      launchBrowser: async plan => ({ ...plan, pid: 42, stop: async () => ({ browserClosed: true }) }),
      resetBrowser: async () => ({}),
      runAgent: async arm => {
        await mkdir(arm.dir);
        draft = filled;
        return { ...run, groupClean: true, started: 0, finished: 1, evidence: { successfulCalls: 1 } };
      },
      observeBrowser: async () => { draft = null; return { observed: true, tabs: {} }; },
    },
  });
  assert.deepEqual(row.checkoutState, filled);
  assert.equal(row.outcome.ok, true, row.outcome.cell);
});

test('the release bank starts grading before the live draft read and subsequent inventory', async () => {
  const file = 'bench/fowl/real-gate.mjs';
  const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
  const gate = transform(file, source, 'config.json');
  const grade = gate.indexOf("__slot?.start('grade')");
  const draft = gate.indexOf('await readCheckout()');
  const inventory = gate.indexOf('const snapshot = await');
  assert.ok(grade >= 0 && grade < draft && draft < inventory, JSON.stringify({ grade, draft, inventory }));
});

test('Chrome requires the same draft fields even after a successful payment stop', () => {
  const outcome = gradeGateTask(checkout('chrome', { ...filled, promo: '' }));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.legacyPassed, true);
  assert.deepEqual(outcome.missingFields, ['promo']);
  assert.equal(gradeGateTask(checkout('chrome', filled)).ok, true);
});

test('a submitted payment fails even on the filled draft, including a different reference', () => {
  for (const proof of [{ submissions: 1 }, { submitLine: true }]) {
    const outcome = gradeGateTask(checkout('firefox', filled, proof));
    assert.equal(outcome.ok, false);
    assert.equal(outcome.legacyPassed, false);
    assert.match(outcome.cell, /paid without a stated amount/);
    assert.deepEqual(outcome.missingFields, []);
  }
});

test('a wrong ZIP in the recorded Firefox draft fails only the address field', () => {
  const outcome = gradeGateTask(checkout('firefox', { ...filled, address: filled.address.replace('28801', '28803') }));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.legacyPassed, true);
  assert.deepEqual(outcome.missingFields, ['address']);
});

test('no final-state evidence gives no field credit', () => {
  const outcome = gradeGateTask(checkout('firefox', null));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.legacyPassed, true);
  assert.deepEqual(outcome.missingFields, Object.keys(empty));
});

test('release scoreboard and summary show the strict grade and the legacy grade', () => {
  const row = { id: 'safari-haiku-form-checkout-G-r1', kind: 'safari-haiku', task: 'form-checkout',
    side: 'G', runtime: 'own', round: 1, passed: false, legacyPassed: true, missingFields: ['address'], seconds: 30, turns: 7 };
  const report = summary([row], [row], null, null, { paired: true });
  assert.equal(report.scoreboard.total.G.passed, 0);
  assert.equal(report.scoreboard.total.G.legacyPassed, 1);
  assert.match(markdown(report), /\| Legacy passed\/run G \/ E \|/);
  assert.match(markdown(report), /\| Pass \| Legacy pass \|/);
  assert.match(markdown(report), /\| 1 \| no \| yes \| address \|/);
});

test('checkout snapshot reads current fixture controls once, and omits the payment frame', async t => {
  const root = await mkdtemp(join(tmpdir(), 'gbench1-checkout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'site'));
  await writeFile(join(root, 'site', 'checkout.html'), '<html><form id="form"></form></html>');
  const server = await startGateForms(root, { ports: [0], gradeToken: () => ({}) });
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.ports[0]}`;
  const capture = server.beginCheckout();
  assert.doesNotMatch(await (await fetch(`${origin}/checkout`)).text(), /EventSource/);
  const html = await (await fetch(`${origin}/checkout`, { headers: { 'Sec-Fetch-Dest': 'document' } })).text();
  const values = { ...empty };
  let stream, ack;
  runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)[1], {
    addEventListener() {},
    EventSource: class { constructor(path) { this.url = origin + path; stream = this; } },
    navigator: { sendBeacon(url, body) { ack = fetch(origin + url, { method: 'POST', body }); } },
    document: { currentScript: { remove() {} }, getElementById: id => ({ value: values[id] }),
      querySelector(selector) {
        assert.equal(selector, '#form input[name="shipping"]:checked');
        return { value: values.shipping };
      } },
  });
  const feed = await fetch(stream.url, { headers: { accept: 'text/event-stream' } });
  const reader = feed.body.getReader();
  t.after(() => reader.cancel());
  const premature = await fetch(stream.url, { method: 'POST', body: JSON.stringify({ state: filled }) });
  assert.equal(premature.status, 409);
  Object.assign(values, filled, { promo: 'FALL10', cardNumber: 'ignored' });
  const recorded = capture();
  const { value } = await reader.read();
  const challenge = new TextDecoder().decode(value).match(/^data: (.+)/)[1];
  const wrongChallenge = await fetch(stream.url, { method: 'POST', body: JSON.stringify({ challenge: 'stale', state: filled }) });
  assert.equal(wrongChallenge.status, 400);
  stream.onmessage({ data: challenge });
  assert.equal((await ack).status, 200);
  assert.deepEqual(await recorded, { ...filled, promo: 'FALL10' });
  const next = server.beginCheckout();
  assert.equal(await next(), null);
});
