// GIV2: open ends with the page and opens tabs, open finds Firefox's field or the Open Location item, choose waits for a
// dependent select, follows its opener across its own list closing and hands long lists to pickFromList, find returns
// one handle. Trees come whole from fixtures/giv2-recorded-trees.json (each entry names its bank, slot and tool call)
// and fixtures/giv1-recorded-trees.json. A derived state changes only the lines it names.
import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import * as verbs from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import * as relay from '../plugins/sleight/lib/relay.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import * as api from '../plugins/sleight/lib/repl/client.mjs';
import { MAC_GLIDE_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { normalizeRuntimeCell } from '../plugins/sleight/lib/runtime-api.mjs';

const giv1 = JSON.parse(readFileSync(new URL('./fixtures/giv1-recorded-trees.json', import.meta.url), 'utf8'));
const giv2 = JSON.parse(readFileSync(new URL('./fixtures/giv2-recorded-trees.json', import.meta.url), 'utf8'));
const tree = name => (giv2[name] ?? giv1[name]).tree;
const edit = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `one recorded site for ${JSON.stringify(from.slice(0, 50))}`);
  return text.replace(from, to);
};
// A derived tree that adds rows is renumbered from 0, as the driver numbers every read.
const renumber = text => {
  const map = new Map();
  let next = 0;
  return text.split('\n').map(line => {
    const row = /^(\t*)(\d+) (.*)$/.exec(line);
    if (row) { map.set(row[2], String(next)); return `${row[1]}${next++} ${row[3]}`; }
    return line.replace(/^(The focused UI element is )(\d+) /, (all, lead, n) => lead + (map.get(n) ?? n) + ' ');
  }).join('\n');
};

// The giv1 harness (tests/giv1-intent-verbs.test.mjs) over the real parent read state, plus: a state change that comes
// after some reads with no input (a page that builds its tree late, a select that refills), and a press on a row that
// reads disabled refused as ACTION_UNSUPPORTED, sending nothing (cc-dropdown G, giv1 "the disabled Workshop select").
const CELL = 'cell-1';
const bundles = { Safari: 'com.apple.Safari', Firefox: 'org.mozilla.firefox' };
const windowOf = text => {
  const [, title, app] = /^Window: "(.*)", App: (.*)\.$/.exec(text.split('\n', 1)[0]);
  return { windowId: '29969', pid: 86201, processStart: '1795318755.572101', bundleId: bundles[app] ?? 'org.test.app', app, title, identityVerified: true };
};
function machine(trees, start, rules, { later, pick } = {}) {
  let state = start, clock = 0, pending = later && { ...later }, readId = 0, latest;
  const calls = [], lines = [], picks = [], stamps = [];
  let reads = 0, rearmed = 0, lastInput;
  const parent = createMacReadState();
  const binding = () => ({ windowId: '29969', processStart: '1795318755.572101', readId: latest });
  const observe = () => { const text = trees[state]; return parent.read({ window: windowOf(text), readId: ++readId, text, truncated: false }); };
  const shown = observe();
  parent.prepareDisplay([{ type: 'text', text: shown.text }], [shown], { projections: new Map([[shown, shown.text]]) }).commit();
  latest = shown.readId;
  const targeted = method => !['typeText', 'pressKey'].includes(method);
  const ops = {
    read: async () => {
      reads++;
      if (pending && --pending.reads <= 0) { state = pending.to; pending = undefined; }
      const snapshot = observe();
      parent.returnToCell(snapshot, CELL);
      latest = snapshot.readId;
      return snapshot.text;
    },
    act: async (method, ...args) => {
      let complete;
      if (targeted(method)) {
        latest = observe().readId;
        complete = assertCurrent(parent, method, { ...binding(), args: structuredClone(args) }, CELL);
        args = [complete.targets[0], ...args.slice(1)];
      }
      calls.push([method, ...args]); stamps.push(clock);
      const row = targeted(method) && trees[state].split('\n').find(line => new RegExp(`^\\t*${args[0]} `).test(line));
      if (method === 'click' && row && /^\t*\d+ [^\n(]*\((?:[^)]*, )?disabled[,)]/.test(row))
        throw Object.assign(Error('ACTION_UNSUPPORTED'), { code: 'ACTION_UNSUPPORTED', delivery: 'not-sent', retry: 'safe' });
      const rule = rules.find(r => !r.used && r.method === method && (r.args === undefined || isDeepStrictEqual(r.args, args)));
      if (!rule) throw Object.assign(Error(`unscripted ${method}(${JSON.stringify(args)}) in ${state}`), { code: 'TEST_UNSCRIPTED' });
      rule.used = true;
      complete?.();
      if (rule.to) state = rule.to;
      if (rule.then) pending = { ...rule.then };
      const result = rule.result ?? { delivery: 'sent-verified' };
      if (result.delivery !== 'not-sent') lastInput = result;
      return result;
    },
    resolve: async (method, target) => parent.resolveRef(method, { ...binding(), args: [structuredClone(target)] }, CELL),
    rebind: async handle => parent.rebind(handle, binding(), CELL),
    handles: async rows => parent.handlesFor(binding(), rows, CELL),
    isLastInput: result => result === lastInput,
    inputEpoch: async () => 0,
    envelope: async () => null,
    write: line => lines.push(line), rearm: () => { rearmed++; },
    scope: (name, args, operation) => operation(), sleep: async ms => { clock += ms; }, now: () => clock,
    ...pick ? { pick: async (number, label) => { picks.push([number, label]); return pick(number, label); } } : {},
  };
  return { ops, calls, lines, picks, stamps, final: () => trees[state], reads: () => reads, rearmed: () => rearmed, now: () => clock,
    readReply: async () => { await ops.read(); return { window: windowOf(trees[state]), text: trees[state], readId: latest, truncated: false }; } };
}
const CC = { closed: tree('safari-cc-closed'), regionOpen: tree('safari-cc-region-open') };
test('GIV2 relay: the empty menu under a collapsed select is not "a menu is open" (as3-safari-survey-p09 E, calls 5 and 7)', () => {
  const empty = tree('safari-survey-empty-select-menu'), expanded = tree('safari-survey-expanded-select-menu');
  assert.match(empty, /\t126 pop up button \(collapsed\) How many times\?[^\n]*\n\t+127 menu Secondary Actions: Cancel\n/);
  assert.equal(relay.openMenuRow(empty), undefined);
  assert.equal(relay.openMenuNote(empty, undefined, 0), undefined);
  // The same select read expanded: its menu is open, and the note stays.
  assert.equal(relay.openMenuRow(expanded), '129');
  assert.match(relay.openMenuNote(expanded, undefined, 0) ?? '', /a menu is open \(element 129\)/);
  // A root menu (no parent row) still counts.
  assert.equal(relay.openMenuRow('0 menu Secondary Actions: Cancel\n\t1 menu item Open'), '0');
});

const SHOP = 'http://127.0.0.1:5420/t/smoke-red/shop/';
const F = { loaded: tree('firefox-shop-loaded') };

test('GIV2 find returns one handle or null, findAll returns the list, and waitFor names rows the cell-end tree numbers', async () => {
  const run = machine(CC, 'closed', []);
  const app = verbs.createIntentVerbs(run.ops);
  const isHandle = value => Boolean(value) && !Array.isArray(value) && /^h[0-9a-f]{32}$/.test(value.handle);
  assert.ok(isHandle(await app.find({ role: 'pop up button', label: 'Region' })));
  assert.equal(await app.find({ role: 'pop up button' }), null);
  assert.match(run.lines[1], /^find -> not one: 2 matches \("pop up button Region", "pop up button Workshop"\); findAll returns them all$/);
  const all = await app.findAll({ role: 'pop up button' });
  assert.ok(Array.isArray(all) && all.length === 2 && all.every(isHandle));
  assert.equal(await app.find({ label: 'Atlantis' }), null);
  assert.equal(await app.findAll({ label: 'Atlantis' }), null);
  const del = { closed: CC.closed, open: edit(CC.regionOpen, '22 menu item (selectable, collapsed) Coast,', '22 menu item (selectable, collapsed) Delete my workshops,') };
  const wait = machine(del, 'closed', [], { later: { reads: 2, to: 'open' } });
  const hits = await verbs.createIntentVerbs(wait.ops).waitFor({ label: 'Delete my workshops' }, 3000);
  assert.ok(hits.length === 1 && isHandle(hits[0]));
  assert.equal(wait.rearmed(), 1);
  // findAll goes through the runtime's source check as find does.
  assert.equal(normalizeRuntimeCell('await app.findAll({ role: "button" });').fix, undefined);
});

// Keep newTab out until it is proved on Safari (gcf1 recorded "no new tab showed").
test('GIV2 checked-verb references: the default one is curated, direct has none', () => {
  assert.equal(Buffer.byteLength(MAC_GLIDE_DOCS), 1482);
  assert.match(MAC_GLIDE_DOCS, /await app\.waitFor\(\{ url: "<address>" \}\)/);
  assert.doesNotMatch(MAC_GLIDE_DOCS, /newTab|setTimeout|—/);
});

// The real client (giv1's harness): the worker, the cua wrapper and the parent's C1 queries.
function client(t, trees, start, rules) {
  const run = machine(trees, start, rules), contexts = [];
  const repl = api.createReplClient({ platform: 'darwin', fullDocumentation: false, environment: () => ({ LANE_FIXTURE: '1' }),
    dispatch: async (method, params, context) => {
      contexts.push({ method, postRead: context.postRead, cellEndRead: context.cellEndRead, emitsText: context.emitsText });
      if (['getApp', 'getAXState'].includes(method)) return run.readReply();
      if (method === 'verbQuery') {
        const binding = { windowId: params.windowId, processStart: params.processStart, readId: params.readId };
        if (params.kind === 'resolve') return run.parent?.resolveRef(params.method, { ...binding, args: params.args }, CELL);
        if (params.kind === 'handles') return { rows: [] };
        if (params.kind === 'envelope') return { modal: null };
        if (params.kind === 'rebind') return { row: null };
      }
      const result = await run.ops.act(method, ...params.args);
      return { window: windowOf(run.final()), ...result };
    } });
  t.after(() => repl.close());
  return { run, contexts, js: code => repl.execute({ code }) };
}
const shown = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');

test('GIV2 real client: open sends the URL once, even on the same page', { skip: replWorkerSkip }, async t => {
  const { js, run } = client(t, { loaded: F.loaded }, 'loaded', [
    { method: 'pressKey' }, { method: 'typeText' }, { method: 'pressKey' },
  ]);
  await js('let app = await cua.getApp("Firefox");');
  const result = await js(`await app.open(${JSON.stringify(SHOP)}); nodeRepl.write("after open");`);
  const text = shown(result);
  assert.equal(result.isError, false, text);
  assert.deepEqual(run.calls, [['pressKey', 'super+l'], ['typeText', SHOP], ['pressKey', 'Return']]);
  assert.match(text, /after open/);
});
