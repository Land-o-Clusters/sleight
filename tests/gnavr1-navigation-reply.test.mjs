import { assertCurrent } from './fixtures/legacy-read.mjs';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import recordedSafari from './fixtures/gspd3a/trees.json' with { type: 'json' };

const mutants = {
  'drop-person': ['diff.mjs', 'content: displayed, ...navigation', 'content: displayed.filter(item => !item.text.includes("PERSON_TOOK_OVER")), ...navigation'],
  'drop-payment': ['diff.mjs', 'content: displayed, ...navigation', 'content: displayed.filter(item => !item.text.includes("PAYMENT_APPROVAL_REQUIRED")), ...navigation'],
  'drop-future-notice': ['diff.mjs', 'content: displayed, ...navigation', 'content: displayed.filter(item => !item.text.includes("A new input fence")), ...navigation'],
  'drop-partial-ledger': ['navigation-reply.mjs', 'return needed.length ?', 'return false ?'],
};
const mutant = process.env.GNAVR1_MUTANT;
let applied = false;
const hook = mutant && registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  const [file, from, to] = mutants[mutant];
  if (url !== new URL(`../plugins/sleight/lib/mac-driver/${file}`, import.meta.url).href) return loaded;
  const source = String(loaded.source);
  assert.equal(source.split(from).length, 2);
  applied = true;
  return { ...loaded, source: source.replace(from, to) };
} });
const { createMacReadState } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const { leanNavigationLedger, projectNavigationTree } = await import('../plugins/sleight/lib/mac-driver/navigation-reply.mjs');
hook?.deregister();
if (mutant) assert.ok(applied);

const window = { windowId: '41', pid: 42, processStart: '100.25', bundleId: 'com.example.Browser',
  app: 'Browser', title: 'Example', identityVerified: true, bounds: { x: 0, y: 0, width: 800, height: 600 } };
const tree = (url, page = 'Open details', chrome = 'Go back') => [
  'Window: "Example", App: Browser.',
  '0 standard window Example, ID: window',
  '\t1 toolbar',
  '\t\t2 button ' + chrome + ', ID: back, Help: Show the previous page in the current tab',
  '\t3 scroll area',
  '\t\t4 web area Example, URL: https://example.test/' + url,
  '\t\t\t5 link ' + page + ', ID: details',
  '\t6 close button',
  'sleight: no element in this read reports focus.',
].join('\n');
const before = tree('index');
const after = tree('details', 'View complete details');
const item = text => ({ type: 'text', text });
const safetyNotices = [
  'sleight: PERSON_TOOK_OVER: Wait for the person to finish.',
  'sleight: PAYMENT_APPROVAL_REQUIRED: Ask the user before spending.',
  'sleight: TARGET_CHANGED: Observe the bound window before further input.',
  'sleight: partial delivery: Only 4 of 9 characters arrived.',
  'sleight: A new input fence applies. Stop before taking another action.',
];

// Chrome survives navigation. The web area and its contents get new objects.
function page(text, id) {
  const ids = [...text.matchAll(/^\t*(\d+) (.*)$/gm)].map(([,n,body]) =>
    n === '0' ? 1 : body === 'toolbar' && n === '1' ? 2 : body === 'scroll area' ? 4 :
    body === 'close button' ? 7 : n === '2' && !body.includes('Go forward') &&
    !text.includes('3 button Go back') ? 3 : id*10000 + Number(n));
  return {text, [Symbol.for('sleight.rowKeys')]: () => [ids]};
}
function run({ lean = true, current = after, read = {}, failedPrior = false, pendingPrior = false, content = [],
  projected = false, explicitFull = false, prior = before } = {}) {
  const reads = createMacReadState({ shift: true });
  const previous = reads.read({ window, ...page(prior, 1), readId: 1, truncated: false });
  const first = reads.prepareDisplay([item(prior)], [previous]);
  if (!pendingPrior) first.commit(failedPrior ? Error('write failed') : undefined);
  const snapshot = reads.read({ window, ...page(current, 2), readId: 2, truncated: false, ...read });
  const cap = snapshot.text.split('\n').slice(0, 6).concat('sleight: 3 tree lines omitted.').join('\n');
  const batch = reads.prepareDisplay([item(projected ? cap : snapshot.text), ...content.map(item)], [snapshot], {
    leanNavigation: lean ? { snapshot, before } : undefined,
    projections: projected ? new Map([[snapshot, cap]]) : undefined,
    forceFull: explicitFull ? new Set([snapshot]) : undefined,
  });
  batch.commit();
  return { batch, reads, snapshot, displayed: batch.content[0].text };
}

test('a complete new page keeps page rows and the same C1 basis for every current number', () => {
  const base = run({ lean: false });
  const experiment = run();
  assert.equal(base.displayed, base.snapshot.text);
  assert.ok(Buffer.byteLength(experiment.displayed) < Buffer.byteLength(after));
  assert.match(experiment.displayed, /^\t\t\t8 link View complete details, ID: details$/m);
  assert.match(experiment.displayed, /^sleight: unchanged chrome rows: 2, 6\.$/m);
  assert.match(experiment.displayed, /^sleight: no element in this read reports focus\.$/m);
  assert.deepEqual(experiment.reads.displayContext(window), base.reads.displayContext(window));
  for (const row of [2, 8, 6]) {
    const params = { ...window, readId: 2, args: [row] };
    const binding = reads => {
      try {
        const request = structuredClone(params);
        const { notices, targets } = assertCurrent(reads, 'click', request, 'next');
        return { args: request.args, notices, targets };
      }
      catch (error) { return [error.code, error.message]; }
    };
    assert.deepEqual(binding(experiment.reads), binding(base.reads));
  }
});

test('the second navigation prints the chrome folded by the first', () => {
  for (const compact of [false, true]) {
    const first = run();
    assert.doesNotMatch(first.displayed, /^\t\t2 button Go back/m);
    assert.doesNotMatch(first.displayed, /^\t6 close button/m);
    const text = tree('shipping', 'View shipping details');
    const snapshot = first.reads.read({ window, ...page(text, 3), readId: 3, truncated: false });
    const second = first.reads.prepareDisplay([item(snapshot.text)], [snapshot], {
      compact, leanNavigation: { snapshot, before: after },
    });
    assert.equal(second.content[0].text, snapshot.text);
    second.commit();

    const next = tree('returns', 'View returns details');
    const nextSnapshot = first.reads.read({ window, ...page(next, 4), readId: 4, truncated: false });
    const third = first.reads.prepareDisplay([item(nextSnapshot.text)], [nextSnapshot], {
      leanNavigation: { snapshot: nextSnapshot, before: text },
    });
    assert.match(third.content[0].text, /^sleight: unchanged chrome rows: 2, 6\.$/m);
    third.commit();
  }
});

test('safety prose alongside a complete navigation reply survives verbatim', () => {
  const outcome = 'open -> loaded "https://example.test/details"';
  const extra = [outcome, ...safetyNotices];
  const { displayed, batch } = run({ content: extra });
  assert.notEqual(displayed, after);
  assert.deepEqual(batch.content.slice(1), extra.map(item));
});

test('folding a chrome row preserves continuation text that starts with its number', () => {
  const continuation = '\t\t2 hours remain before this offer expires.';
  const text = after.replace('\n\t6 close button', '\n' + continuation + '\n\t6 close button');
  const projected = projectNavigationTree(text, before, before, [item(text)]);
  assert.match(projected, /^sleight: unchanged chrome rows: 2, 6\.$/m);
  assert.ok(projected.split('\n').includes(continuation));
});

test('partial, unsettled, projected and explicitly full reads keep their original bytes', () => {
  for (const options of [
    { read: { truncated: true } },
    { read: { incompleteSubtrees: [{ reason: 'unreadable-node', count: 1, rows: [5] }] } },
    { current: after + '\nsleight: page may be incomplete, still changing' },
    { current: after.replace('View complete details', '(disabled) loading') + '\n\t7 progress indicator' },
    { content: ['sleight: page may be incomplete, still changing'] },
    { current: before.replace('/index', '/index#footnote') },
    { current: after + '\n\t7 web area Other, URL: https://example.test/other' },
    { projected: true },
    { explicitFull: true },
  ]) {
    const base = run({ ...options, lean: false });
    const experiment = run(options);
    assert.deepEqual(experiment.batch.content, base.batch.content);
    assert.equal(experiment.batch.leanNavigation, undefined);
  }
  assert.equal(run().batch.leanNavigation, true);
});

test('changed chrome, unacknowledged chrome and page-local toolbars stay visible', () => {
  for (const options of [{ failedPrior: true }, { pendingPrior: true }]) {
    const experiment = run(options);
    assert.equal(experiment.displayed, experiment.snapshot.text);
  }
  const current = tree('details', 'View complete details', 'Go forward');
  assert.match(run({ current }).displayed, /^\t\t7 button Go forward[, ]/m);
  assert.match(run({ current: after.replace('5 link View complete details, ID: details', '5 toolbar') }).displayed,
    /^\t\t\t8 toolbar$/m);
  assert.equal(run().batch.leanNavigation, true);
});

test('ambiguous chrome and guarded toolbar controls keep their complete rows', () => {
  const duplicate = before.split('\n').find(line => /^\t\t2 /.test(line)).replace('2 button', '3 button');
  const prior = before.replace(/^(\t*)([3-6]) /gm, (_, tabs, number) => tabs + (Number(number) + 1) + ' ')
    .replace('\n\t4 scroll area', '\n' + duplicate + '\n\t4 scroll area');
  assert.match(run({ prior }).displayed, /^\t\t8 button Go back/m);
  const approve = 'Allow payment';
  assert.match(run({ prior: tree('index', 'Open details', approve), current: tree('details', 'View details', approve) }).displayed,
    /^\t\t2 button Allow payment/m);
});

test('the ledger removes verified rows and preserves every uncertain or guarded delivery instruction', () => {
  const header = 'sleight: action ledger';
  const verified = ['1 typeText() sent-verified, 56 of 56 characters', '2 pressKey("Return") sent-verified'];
  const count = '2 requests arrived; no later action request reached sleight.';
  // strip1b shortened the ledger's effects notice (GLIDE_ACCOUNTING_NOTICES[3]).
  const advice = 'Effects may have occurred.';
  const allVerified = [header, ...verified, count, advice].join('\n');
  assert.equal(leanNavigationLedger(allVerified, true), '');
  assert.equal(leanNavigationLedger(allVerified), allVerified);
  for (const required of [
    '2 typeText() sent-partial, 4 of 9 characters',
    '2 typeText() sent-verified, 4 of 9 characters',
    '2 pressKey("Return") sent-unverified',
    '2 waitFor() not done: no input sent [1 reads, 0 keys]',
    '2 late: click(5) refused (cell ended)',
    '2 click(5) refused (PAYMENT_APPROVAL_REQUIRED)',
    '2 click(5) refused (PERSON_TOOK_OVER)',
    '2 click(5) → 7 sent-verified',
    '2 more rows',
    'Try app.pickFromList.',
  ]) {
    assert.equal(leanNavigationLedger([header, verified[0], required, count, advice].join('\n')),
      [header, required, count, advice].join('\n'));
  }
  const stop = [header, verified[0], '2 click(5) refused', count, 'next=stop-tell-user: Wait for the person.'].join('\n');
  assert.equal(leanNavigationLedger(stop), stop);
});

test('recorded Safari arrival keeps every numbered target and rejects the cut arrival for lean display', () => {
  const replay = (text, truncated, flag) => {
    const reads = createMacReadState({ shift: true });
    const windowFor = text => {
      const [, title, app] = /^Window: "(.*)", App: (.*)\.$/m.exec(text);
      return { ...window, title, app };
    };
    // Safari's toolbar moves up three slots on arrival.
    const keys = (text, start) => ({ [Symbol.for('sleight.rowKeys')]: () => [
      [...text.matchAll(/^\t*(\d+) /gm)].map(([,n]) => n >= start ? 100 + Number(n) - start : Number(n)+1)
    ] });
    const prior = reads.read({
      window: windowFor(recordedSafari.departure), text: recordedSafari.departure, readId: 1, truncated: false,
      ...keys(recordedSafari.departure, 18),
    });
    reads.prepareDisplay([item(prior.text)], [prior]).commit();
    const snapshot = reads.read({ window: windowFor(text), text, readId: 2, truncated, ...keys(text, 15) });
    const batch = reads.prepareDisplay([item(snapshot.text)], [snapshot], { leanNavigation: flag ? { snapshot, before: prior.text } : undefined });
    batch.commit();
    return { batch, snapshot, basis: reads.displayContext(snapshot.window) };
  };
  const base = replay(recordedSafari.arrival, false, false);
  const lean = replay(recordedSafari.arrival, false, true);
  assert.equal(lean.batch.leanNavigation, true);
  assert.deepEqual(lean.basis, base.basis);
  assert.match(lean.batch.content[0].text, /^\t+\d+ button .*Confirm arrival/m);
  assert.match(lean.batch.content[0].text, /^sleight: unchanged chrome rows(?: \(current <- previous\))?: /m);
  assert.ok(Buffer.byteLength(lean.batch.content[0].text) < Buffer.byteLength(base.batch.content[0].text));
  const cut = replay(recordedSafari.cutArrival, true, true);
  assert.deepEqual(cut.batch.content, [item(cut.snapshot.text)]);
  assert.equal(cut.batch.leanNavigation, undefined);
});
