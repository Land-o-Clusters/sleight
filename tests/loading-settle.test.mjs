import { test } from 'node:test';
import { beforeGpay6 } from './fixtures/gpay6-guard.mjs';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { registerHooks } from 'node:module';
if (['loading', 'payment', 'consent', 'surface', 'glide-list'].includes(process.env.GPMI1_ENGINE_BYTES_MUTANT)) registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  const variants = { loading: ['loading-settle.mjs', '  const rows = value =>'],
    payment: ['payment-gate.mjs', '  const BUTTON ='],
    consent: ['consent-wall.mjs', '  const rows = [], stack = [], bodies = new Map();'],
    surface: ['consent-wall.mjs', '  const surfaces = [], stack = [];'],
    'glide-list': ['native-list-pick.mjs', '  const source = glide ? listPicker.toString() : engineListPickerSource();'] };
  const [file, anchor] = variants[process.env.GPMI1_ENGINE_BYTES_MUTANT];
  if (!url.endsWith('/' + file)) return loaded;
  const source = String(loaded.source);
  assert.equal(source.split(anchor).length, 2, 'engine-byte variant anchor occurs once');
  return { ...loaded, source: source.replace(anchor, process.env.GPMI1_ENGINE_BYTES_MUTANT === 'glide-list'
    ? '  const source = listPicker.toString();'
    : '  /* broken: serialized bytes changed */\n' + anchor) };
} });
const { guardedCode } = await import('../plugins/sleight/lib/document-scope.mjs');
const { listPicker } = await import('../plugins/sleight/lib/native-list-pick.mjs');
const { runtimeHelperSource } = await import('../plugins/sleight/lib/repl/helpers.mjs');
const { settleLoading } = await import('../plugins/sleight/lib/loading-settle.mjs');

test('the serialized engine guard preserves glint5 bytes outside the frozen guard edits', () => {
  // Generated from the named revision's modules. CI reads frozen data and
  // needs neither Git history nor the historical modules at runtime.
  const glint5 = JSON.parse(brotliDecompressSync(readFileSync(new URL('./fixtures/glint5-guards.json.br', import.meta.url))));
  assert.equal(glint5.revision, 'ce5c07c6e2a1ff90b4d664c22bf9fcffb2503e43');
  assert.deepEqual(glint5.cases.map(row => row.options), [{}, { prompt: 'lean' }, { dp1: false }]);
  // Frozen before/after spans cover only the exact role checks and URL parser
  // edited by PCARD2. Every other safety and loading-settle byte stays pinned.
  const edits = JSON.parse(readFileSync(new URL('./fixtures/pglide1-guard-edits.json', import.meta.url)));
  const paymentEdits = JSON.parse(readFileSync(new URL('./fixtures/pcard1-integrated-guard-edits.json', import.meta.url)));
  const pauseEdits = JSON.parse(readFileSync(new URL('./fixtures/gpause1-integrated-guard-edits.json', import.meta.url)));
  // lin160g: the list helper's early-timer top-up after its 600 ms repeat gap.
  const listEdits = JSON.parse(readFileSync(new URL('./fixtures/lin160g-guard-edits.json', import.meta.url)));
  // NL1 and NL1B change only Value parsing and embed the shared decoder. Restore
  // those exact spans before applying the older frozen edits.
  const valueEdits = JSON.parse(readFileSync(new URL('./fixtures/nl1-guard-edits.json', import.meta.url)));
  // C2 adds a Glide-only dialect tag. Reverse those two literal changes
  // before comparing the engine guard byte for byte with the reviewed build.
  const glidePaymentEdits = [
    { before: '!(checkoutLink(row) && !row.modal)',
      after: "!(payment.treeFormat !== 'driver-escaped-url-v2' && checkoutLink(row) && !row.modal)" },
    { before: "if (payment.treeFormat !== 'driver-escaped-url-v1') return '';",
      after: "if (!['driver-escaped-url-v1', 'driver-escaped-url-v2'].includes(payment.treeFormat)) return '';" },
  ];
  // GPG1 makes enginePayment the one checkout-link rule for both runtimes: one span of the gate, from d0ca6c8ac's
  // checkoutLink through its unresolved-target check. Reverse it before C2's tags.
  const gpg1Edits = JSON.parse(readFileSync(new URL('./fixtures/gpg1-guard-edits.json', import.meta.url)));
  // giv1g and giv1h adopted the shared AX field parser. These exact spans
  // restore all three gint28 guard arms before the older edits are reversed.
  const treeFieldEdits = JSON.parse(readFileSync(new URL('./fixtures/giv1-guard-edits.json', import.meta.url)));
  // Exact serialized deltas from 3ea025ffd through the GPAY4 guard: the linked
  // field name, explicit authorizers and a fresh observation on a bound stop.
  const gpayEdits = JSON.parse(readFileSync(new URL('./fixtures/gpay4-guard-edits.json', import.meta.url)));
  // GSFX4 shares the activation checks across payment and consent.
  const activationEdits = JSON.parse(readFileSync(new URL('./fixtures/gsfx4-guard-edits.json', import.meta.url)));
  // GSFX5 gives typed activations the same checks, with five exact serialized edits.
  const typedActivationEdits = JSON.parse(readFileSync(new URL('./fixtures/gsfx5-guard-edits.json', import.meta.url)));
  // strip2 F5 (D157) removed the field-name half of the embedded typing-field check (native-arguments.mjs). Its one
  // span is reversed first, which restores int1 6a8688f30's serialized bytes exactly.
  const fieldNameEdits = JSON.parse(readFileSync(new URL('./fixtures/strip2-f5-guard-edits.json', import.meta.url)));
  const comparable = (code, options) => {
    code = beforeGpay6(code);
    const payment = paymentEdits.find(row => JSON.stringify(row.options) === JSON.stringify(options));
    assert.ok(payment, 'each guard variant has exact frozen payment observations');
    const pause = pauseEdits.find(row => JSON.stringify(row.options) === JSON.stringify(options));
    assert.ok(pause, 'each guard variant has exact frozen quiet metadata edits');
    for (const { before, after } of [...fieldNameEdits, ...typedActivationEdits, ...activationEdits, ...gpayEdits]) {
      assert.equal(code.split(after).length, 2, 'exact safety edit occurs once');
      code = code.replace(after, () => before);
    }
    for (const { before, after } of [...treeFieldEdits, ...gpg1Edits, ...glidePaymentEdits, ...valueEdits, ...pause.edits, ...payment.edits, ...edits, ...listEdits]) {
      assert.ok(code.includes(after), 'exact frozen safety edit still present');
      code = code.replace(after, () => before);
    }
    return code;
  };
  for (const { options, serialized } of glint5.cases) {
    const actual = guardedCode(glint5.code, glint5.window, undefined, undefined, options);
    const loading = settleLoading.toString();
    assert.ok(serialized.includes(loading), 'glint5 loading function: ' + JSON.stringify(options));
    assert.ok(actual.includes(loading), 'current loading function: ' + JSON.stringify(options));
    assert.ok(Buffer.from(comparable(actual, options)).equals(Buffer.from(serialized)), 'guard outside frozen edits equals glint5 bytes: ' + JSON.stringify(options));
  }
});

test('the Glide guard and REPL worker preserve the full Safari list matcher', () => {
  const window = { title: 'Fixture', app: 'Safari' };
  const source = listPicker.toString();
  const glide = guardedCode('void 0;', window, undefined, undefined, { nativeDialect: 'glide' });
  assert.ok(glide.includes(source));
  assert.ok(runtimeHelperSource().includes(source));
  assert.ok(!guardedCode('void 0;', window).includes(source));
});

const header = 'Window: "Dependent", App: Fixture.';
const tree = row => `${header}\n0 standard window Dependent\n\t1 pop up button Parent\n\t${row}`;
const ready = tree('2 pop up button Choose an option');
const loading = tree('2 pop up button (disabled) Loading options…');

function fixture(states, { before = ready, readMs = 0 } = {}) {
  let acted = false, now = 0, index = 0;
  const output = [], delays = [], clicks = [];
  const raw = {
    getAXState: async () => { now += readMs; return acted ? states[Math.min(index++, states.length - 1)] : before; },
    click: async n => { clicks.push(n); acted = true; },
  };
  const context = { app: raw, cua: { getApp: async () => raw }, nodeRepl: { write: s => output.push(s) },
    performance: { now: () => now },
    setTimeout: (fn, ms) => setImmediate(() => { delays.push(ms); now += ms; fn(); }), clearTimeout: clearImmediate };
  const run = code => runInNewContext(`(async () => { ${guardedCode(code, { title: 'Dependent', app: 'Fixture', url: null })} })()`, context);
  return { run, output, delays, clicks, get now() { return now; }, get reads() { return index; } };
}

test('a parent selection returns the settled dependent control without another caller read', async () => {
  const f = fixture([loading, loading, ready]);
  await f.run('await app.click(1);');
  assert.equal(f.output.join('').includes(loading), false);
  assert.match(f.output.join(''), /pop up button Choose an option/);
  assert.deepEqual(f.delays, [300, 300]);
  await f.run('await app.click(2);');
  assert.deepEqual(f.clicks, [1, 2]);
});

test('an explicit trailing read also returns the settled tree', async () => {
  const f = fixture([loading, ready]);
  await f.run('await app.click(1); globalThis.observed = await app.getAXState();');
  assert.deepEqual(f.delays, [300]);
  assert.doesNotMatch(f.output.join(''), /Loading options/);
});

for (const row of ['2 busy indicator Updating', '2 progress indicator Fetching', '2 progress bar Fetching']) {
  test(`changed ${row} settles without loading text`, async () => {
    const f = fixture([tree(row), ready]);
    await f.run('await app.click(1);');
    assert.deepEqual(f.delays, [300]);
    assert.match(f.output.join(''), /Choose an option/);
  });
}

test('a control still loading at 1.5 seconds returns its latest tree', async () => {
  const f = fixture([loading]);
  await f.run('await app.click(1);');
  assert.equal(f.now, 1500);
  assert.equal(f.reads, 6);
  assert.match(f.output.join(''), /Loading options/);
});

test('settling counts read time toward its 1.5 second budget', async () => {
  const f = fixture([loading], { readMs: 200 });
  await f.run('await app.click(1);');
  assert.ok(f.delays.length > 0);
  assert.ok(f.now <= 1900, 'initial reads plus the bounded polling budget');
});

test('an engine read already in flight finishes even when the polling deadline passes', async () => {
  let now = 0, finish, resolved = false, reads = 0;
  const read = () => { reads++; return new Promise(resolve => { finish = resolve; }); };
  const pending = settleLoading(read, ready, loading, text => text.split('\n')[0], () => now).then(text => { resolved = true; return text; });
  // The helper's first 300 ms wait completes before its controlled engine read.
  await new Promise(resolve => setTimeout(resolve, 320));
  now = 2000;
  assert.equal(reads, 1);
  assert.equal(resolved, false, 'IN2 forbids abandoning a read at the deadline');
  finish(ready);
  assert.equal(await pending, ready);
  assert.equal(reads, 1);
});

for (const [name, before, after] of [
  ['unchanged loading control', loading, loading],
  ['enabled text mentioning loading', ready, tree('2 button Loading guide')],
  ['unrelated existing progress control', ready + '\n\t3 progress indicator Sync', ready.replace('Parent', 'Selected') + '\n\t3 progress indicator Sync'],
  ['different window', ready, loading.replace('Dependent",', 'Other",')],
]) test(`${name} adds no polling`, async () => {
  const f = fixture([after], { before });
  await f.run('await app.click(1);');
  assert.deepEqual(f.delays, []);
});

// Review of X5: settling compares rows without their digits, keeps the last good tree when a poll read throws, and
// spends at most 3 s per call.
test('a ticking progress value matches its baseline and adds no wait', async () => {
  const mk = row => `Window: "W", App: A.\n0 standard window W\n\t1 button Pay\n\t2 ${row}`;
  let reads = 0;
  const out = await settleLoading(async () => { reads++; return mk('progress indicator 12%'); }, mk('progress indicator 10%'), mk('progress indicator 11%'), t => t.split('\n')[0]);
  assert.equal(out, mk('progress indicator 11%'));
  assert.equal(reads, 0);
});

test('a poll read that throws returns the last good tree', async () => {
  const mk = row => `Window: "W", App: A.\n0 standard window W\n\t1 button Pay${row}`;
  const loading = mk('\n\t2 button (disabled) Loading');
  assert.equal(await settleLoading(async () => { throw new Error('window gone'); }, mk(''), loading, t => t.split('\n')[0]), loading);
});

test('settling spends at most 3 s in one call however many actions start a load', async () => {
  let now = 0, acted = 0;
  const tree = `Window: "W", App: A.\n0 standard window W\n\t1 button Go\n\t2 button Go too\n\t3 button Go three`;
  const raw = { getAXState: async () => acted ? tree + `\n\t4 button (disabled) Loading ${'ABC'[acted - 1] ?? 'C'}` : tree, click: async () => { acted++; } };
  const code = guardedCode('await app.click(1); await app.click(2); await app.click(3); await app.getAXState();', { title: 'W', app: 'A', url: null });
  await runInNewContext(`(async () => { ${code} })()`, { app: raw, cua: { getApp: async () => raw }, nodeRepl: { write() {} },
    performance: { now: () => now }, setTimeout: (fn, ms) => setImmediate(() => { now += ms; fn(); }), clearTimeout: clearImmediate });
  assert.ok(now <= 3000, `settled for ${now} ms`);
  assert.ok(now >= 1500);
});
