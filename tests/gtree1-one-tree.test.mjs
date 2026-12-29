// gtree1: a call that reads one window more than once shows one tree and stays under the host's limit.
// 16 of the 17 replies Claude Code refused in the 2026-11-19 canary banks (94,437 to 102,925 characters) were two
// copies of one capped tree; gabl1-C r1's MDN cell (open; waitFor; getAXState) was 95,370 and cost an error turn and a
// screenshot turn. The largest reply it accepted in those banks was 56,239.
// Firefox's open runs on gffx2's recorded probe call 0. Every read after its Return (or every read, for a cell that
// starts on the page) answers with the MDN tree from tests/fixtures/gtree1-mdn-418.json: the tree the model was shown,
// or that tree plus a stand-in for the 71 lines the live run cut before delivery (the fixture's standInNote).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { keyedRuntime as parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { objectKeys } from './fixtures/row-addresses.mjs';
import { recorded, replayRuntime } from './fixtures/gffx2-replay.mjs';
import { RESULT_LIMIT } from '../plugins/sleight/lib/result-budget.mjs';

const options = { skip: replWorkerSkip, timeout: 60000 };
const mdn = JSON.parse(readFileSync(new URL('./fixtures/gtree1-mdn-418.json', import.meta.url), 'utf8'));
const URL_418 = 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418';
const TREES = { delivered: `${mdn.tree}\n${mdn.focus}`, live: `${mdn.tree}\n${mdn.standInTail}\n${mdn.focus}` };
// The recorded shapes, each with the refused replies it produced.
const CELLS = {
  // gabl1-C r1 and r2, gint29x, gint29y, gint33b r1 and r2, gint34 r2, gid2, gspd3d.
  'open; waitFor; getAXState': { landed: false, code: () =>
    `await app.open(${JSON.stringify(URL_418)});\nawait app.waitFor({ text: "418" });\nawait app.getAXState();` },
  // gff2 survey and gid4 popup. Its acquisition tree plus a read is also the pair in gabl1-A r2 and r3, gfix30a,
  // gint29v and gspd4b (getApp; open; getAXState), which this fixture can't replay: an in-cell getApp takes record 0's
  // reads out of order, and its open then refuses STALE_READ.
  'getApp; getAXState full': { landed: true, code: id =>
    `var w2 = await cua.getApp({windowId: ${JSON.stringify(id)}});\nawait w2.getAXState({ disableDiffing: true });` },
};
const roots = result => (plain(result).match(/^Window: /gm) ?? []).length;
const heads = result => plain(result).split('\n').filter(line => /^(?:Window: |sleight: |open ->|waitFor ->)/.test(line)).join('\n');
// Claude Code counts the serialized content: 95,243 here for the recorded gabl1-C r1 reply it called 95,370.
const replySize = result => JSON.stringify(result.content).length;
// result-budget.mjs's own measures: characters, and the serialized text it aims to keep within RESULT_LIMIT + 2,500.
// The parent's display runs after the budget, so the second can end a few hundred over (47,601 on the base here).
const texts = result => result.content.filter(item => item.type === 'text');
const budgetSize = result => texts(result).reduce((n, item) => n + item.text.length, 0) + Math.max(0, result.content.length - 1);
const wireSize = result => texts(result).reduce((n, item) => n + Buffer.byteLength(JSON.stringify(item.text)) - 2, 0);
const HOST_ACCEPTED = 56239;

// `later` answers every read in the cell after its first with a different tree (the page changed between reads).
export async function replayMdn(t, tree, { landed: startLanded = false, code }, later) {
  const row = recorded(0);
  const window = row.wire.find(wire => wire.answer?.window)?.answer.window;
  const page = { ...structuredClone(window), title: mdn.title, focusedTextInput: false };
  const first = row.wire.find(wire => wire.method === 'getAXState')?.answer;
  let landed = startLanded, cellReads;
  const run = await replayRuntime(t, row, {
    ...startLanded ? { first: { ...structuredClone(first), text: tree, rowKeys: [objectKeys(tree)], window: structuredClone(page) } } : {},
    // The older probe predates tagged Cmd+T. Model a successful native receipt for this reply-budget test.
    act(method, params) {
      if (method === 'pressKey' && params.openLocation && params.args[0] === 'super+t')
        return { window: structuredClone(window), delivery: 'sent-verified', keysDelivered: 1, firefoxOpenTab: 'ready' };
    },
    read(reply, posts) {
      landed ||= posts.some(([method, key]) => method === 'pressKey' && key === 'Return');
      if (!landed) return reply;
      const text = later && cellReads !== undefined && cellReads++ > 0 ? later : tree;
      return { ...reply, text, rowKeys: [objectKeys(text)], window: structuredClone(page) };
    },
    answer(method) {
      return method === 'verifyWindowIdentity' && landed ? { window: structuredClone(page) } : undefined;
    },
  });
  assert.equal(run.acquired.isError, false, plain(run.acquired));
  cellReads = 0;
  const result = await run.js(code(window.windowId));
  return { ...run, result };
}

// Control: an earlier capped read that differs from the window's last read was already left out on the base.
test('getApp; getAXState full: a changed capped page shows only the last read', options, async t => {
  const changed = TREES.live.replace('697 text Writing guidelines ', '697 text Writing guidelines (updated) ');
  assert.notEqual(changed, TREES.live);
  const { result } = await replayMdn(t, TREES.live, CELLS['getApp; getAXState full'], changed);
  t.diagnostic(`gtree1-replay ${JSON.stringify({ shape: 'getApp; getAXState full', tree: 'live, changed', trees: roots(result),
    characters: replySize(result) })}`);
  assert.equal(roots(result), 1, heads(result));
  assert.match(plain(result), /697 text Writing guidelines \(updated\)/);
  assert.ok(replySize(result) <= HOST_ACCEPTED, `${replySize(result)} characters`);
});

// Read order on a capped tree: a shown number binds. D157 (strip1b) resolves numbers against the parent's whole map,
// so the cut-tail refusal is gone.
test('after the capped read, a shown number clicks', options, async t => {
  const { js, posts, result } = await replayMdn(t, TREES.live, CELLS['getApp; getAXState full']);
  assert.match(plain(result), /^\t+696 link Writing guidelines/m);
  const before = posts.length;
  const shown = await js('await w2.click(696);');
  assert.deepEqual(posts.slice(before).map(([method]) => method), ['click'], plain(shown));
});

for (const [shape, cell] of Object.entries(CELLS)) for (const [name, tree] of Object.entries(TREES)) {
  test(`${shape}: one tree under the limit (${name} tree, ${tree.length} characters)`, options, async t => {
    const { result, posts } = await replayMdn(t, tree, cell);
    t.diagnostic(`gtree1-replay ${JSON.stringify({ shape, tree: name, trees: roots(result), characters: replySize(result),
      budget: budgetSize(result), wire: wireSize(result), items: result.content.length, error: result.isError === true })}`);
    assert.equal(result.isError, false, plain(result).slice(0, 800));
    if (!cell.landed) {
      assert.ok(posts.some(([method, key]) => method === 'pressKey' && key === 'Return'), plain(result).slice(0, 600));
      // D157 (strip1b): open reports the send and, when its landing read shows it, the arrival.
      assert.match(plain(result), /^open -> (?:loaded |arrived|sent, destination unconfirmed)/m);
    }
    assert.equal(roots(result), 1, heads(result));
    assert.ok(budgetSize(result) <= RESULT_LIMIT, `${budgetSize(result)} characters`);
    assert.ok(replySize(result) <= HOST_ACCEPTED, `${replySize(result)} characters`);
  });
}

// Firefox windows answered per window ID, with no recorded wire: `treeFor(windowId, nth)` gives each read's tree.
async function firefoxWindows(t, treeFor) {
  const base = { pid: 120, processStart: '100.25', app: 'Firefox', bundleId: 'org.mozilla.firefox', title: mdn.title,
    identityVerified: true, onScreen: true, minimized: false, bounds: { x: 4, y: 33, width: 1280, height: 854 } };
  const reads = new Map();
  let readId = 0;
  const f = await parityRuntime(t, { nativeRequest(method, params) {
    const id = String(params.windowId ?? params.selector?.windowId ?? '501'), window = { ...base, windowId: id };
    if (method === 'resolveApp') return { app: { id: base.bundleId, name: base.app, pid: base.pid,
      processStart: base.processStart, path: '/Applications/Firefox.app', running: true }, windows: [window] };
    if (method === 'verifyWindowIdentity') return { window };
    if (method === 'getAXState') {
      const nth = reads.get(id) ?? 0;
      reads.set(id, nth + 1);
      return { window, readId: ++readId, truncated: false, text: treeFor(id, nth) };
    }
    if (method === 'personState') return { window, token: 'inert', inputSource: 'session tap', touchEpoch: 1,
      personTookOver: false, reason: 'quiet' };
    return undefined;
  } });
  return async code => (await f.call('js', { code })).result;
}
// The live tree with its cut tail changed: the same shown prefix, a different parent tree.
const tailChanged = TREES.live.replace('741 link Guides,', '741 link Guides (new),');

// Control (Astra review 1, finding 3): the parent keeps one observation per window, so the earlier read is gone before
// the call-tree rule runs, on the base as here.
test('one window that changed only past the cap shows its last read once', options, async t => {
  assert.notEqual(tailChanged, TREES.live);
  // Reads 0 (getApp) and 1 answer the live tree, read 2 the changed one.
  const js = await firefoxWindows(t, (_, nth) => nth < 2 ? TREES.live : tailChanged);
  const acquired = await js('var a = await cua.getApp({windowId: 501});');
  assert.notEqual(acquired.isError, true, plain(acquired));
  const result = await js('await a.getAXState({ disableDiffing: true });\nawait a.getAXState({ disableDiffing: true });');
  t.diagnostic(`gtree1-replay ${JSON.stringify({ shape: 'getAXState twice', tree: 'live, tail changed', trees: roots(result),
    characters: replySize(result) })}`);
  assert.equal(result.isError, false, plain(result).slice(0, 800));
  assert.equal(roots(result), 1, heads(result));
  assert.ok(replySize(result) <= HOST_ACCEPTED, `${replySize(result)} characters`);
});

// Two same-titled windows whose reads both reach the cap keep a tree each, as on the base. Sonnet review 1, finding 1:
// trees that differ only past the cap print the same capped text. Astra review 2, finding 1: equal whole trees in two
// windows have two identities, so neither is the other's copy.
for (const [name, other] of [['cut above their difference', tailChanged], ['with equal trees', TREES.live]]) {
  test(`two same-titled windows ${name} keep both trees`, options, async t => {
    const js = await firefoxWindows(t, id => id === '501' ? TREES.live : other);
    const acquired = await js('var a = await cua.getApp({windowId: 501});\nvar b = await cua.getApp({windowId: 502});');
    assert.notEqual(acquired.isError, true, plain(acquired));
    const result = await js('await a.getAXState({ disableDiffing: true });\nawait b.getAXState({ disableDiffing: true });');
    t.diagnostic(`gtree1-replay ${JSON.stringify({ shape: 'two windows', tree: name, trees: roots(result),
      characters: replySize(result) })}`);
    assert.equal(result.isError, false, plain(result).slice(0, 800));
    assert.equal(roots(result), 2, heads(result));
    // Both blocks are capped and print the same text, so only their windows and source trees tell them apart.
    const blocks = result.content.filter(item => item.type === 'text' && item.text.startsWith('Window: ')).map(item => item.text);
    assert.ok(blocks.every(block => /\nsleight: \d+ tree lines omitted/.test(block)), heads(result));
    assert.equal(blocks[0], blocks[1]);
  });
}
