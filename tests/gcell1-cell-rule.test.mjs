import { assertCurrent } from './fixtures/legacy-read.mjs';
import { addresses, slots, surveyRead } from './fixtures/row-addresses.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// Recorded multi-action cells and retained target and sheet checks.
//
// The replay corpus (tests/fixtures/gcell1-recorded-cells.json, built by scripts/gcell1-extract-cells.py) is every
// cell with two or more inputs in the gint33b, gint34 and gabl1 A/B/C Glide banks whose first refusal was
// relay-outcome-read, ambiguous-basis or READ_FIRST_REQUIRED, with the full tree the model had been shown and the
// next full tree it read. Each replay runs the input that made the outcome pending, then the refused input, on the
// default build: the first acts on the shown tree and leaves the recorded next tree, which the second reads.

// Each broken variant runs this file in its own process with GCELL1_MUTANT=<name>, and must fail.
const mutations = {
  // gsafe10 G8.7: C1's check reads the current row by role only again.
  'check-secure': ['mac-driver/diff.mjs', '  if ((consequentialTarget(c, current) || !ctx.query && cellSecure(c)) &&', '  if ((consequentialTarget(c, current) || secureField(c.body)) &&'],
  // A handle rebind's query exemption applied to every bind, inputs included.
  'query-everywhere': ['mac-driver/diff.mjs', 'query: evidence.query === true };', 'query: true };'],
  'shift-secure': ['mac-driver/diff.mjs', 'consequentialTarget(c, current) || cellSecure(c) ||', 'consequentialTarget(c, current) || secureField(c.body) ||'],
  // gsafe16 G16.2: C1's ID anchor judges the current row by the role prefix only again.
  'idanchor-secure': ['mac-driver/diff.mjs', 'c.end - m !== d.end - n || cellSecure(c) || consequentialTarget(c, current)) return;',
    'c.end - m !== d.end - n || secureField(c.body) || consequentialTarget(c, current)) return;'],
  // gsafe10 G8.3: the parent never asks the helper to check for a sheet at the post.
  'no-sheet-flag': ['mac-safety.mjs', '!nativeModalRow.test(admissionSnapshot.text)) admitted.noSheet = true;', '!nativeModalRow.test(admissionSnapshot.text)) {}'],
  // Review round 1 (Astra 8, Sonnet 5): a popover row or a cut read turns the helper's check off again.
  'no-sheet-popover': ['mac-safety.mjs', '!nativeModalRow.test(admissionSnapshot.text)) admitted.noSheet = true;', '!/(?:sheet|dialog|alert|popover)\\b/m.test(admissionSnapshot.text)) admitted.noSheet = true;'],
  'no-sheet-cut': ['mac-safety.mjs', "if (admitted.ownSheet === undefined && typeof admissionSnapshot?.text === 'string' &&",
    "if (admitted.ownSheet === undefined && admissionSnapshot?.truncated === false && typeof admissionSnapshot?.text === 'string' &&"],
  'verb-write': ['mac-driver/diff.mjs', 'if (shownRows.length === 1 && fingerprintCount(current.lines, identity) === 1) evidence.push', 'if (false) evidence.push'],
  'verb-write-bare': ['mac-driver/diff.mjs', ' || bareRole(current.lines[row.to].body)) continue;', ') continue;'],
};
const mutant = process.env.GCELL1_MUTANT;
let hook;
if (mutant) {
  assert.ok(Object.hasOwn(mutations, mutant), 'known broken variant');
  const [file, ...pairs] = mutations[mutant];
  const target = new URL('../plugins/sleight/lib/' + file, import.meta.url).href;
  hook = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (url !== target) return result;
    let source = String(result.source);
    for (let i = 0; i < pairs.length; i += 2) {
      assert.equal(source.split(pairs[i]).length, 2, 'one mutation anchor: ' + pairs[i]);
      source = source.replace(pairs[i], pairs[i + 1]);
    }
    return { ...result, source };
  } });
}
const { macTargetSensitive } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
const { text, fixture, notDone } = await import('./fixtures/grf1-runtime.mjs');
hook?.deregister();

const CORPUS = JSON.parse(readFileSync(new URL('./fixtures/gcell1-recorded-cells.json', import.meta.url), 'utf8'));
const BUNDLES = { Safari: 'com.apple.Safari', Firefox: 'org.mozilla.firefox', Finder: 'com.apple.finder' };

// A tree as rows (number, depth, body, parent bodies), and back with consecutive numbers.
function parse(treeText) {
  const [header, ...lines] = treeText.split('\n'), rows = [], stack = [];
  let footer;
  for (const line of lines) {
    const match = /^(\t*)(\d+) (.*)$/.exec(line);
    if (!match) { footer = line; continue; }
    const depth = match[1].length;
    while (stack.length && stack.at(-1).depth >= depth) stack.pop();
    const row = { depth, body: match[3], parents: stack.map(parent => parent.body) };
    rows.push(row); stack.push(row);
  }
  return { header, rows, footer };
}
function render({ header, rows, footer }) {
  return [header, ...rows.map((row, n) => '\t'.repeat(row.depth) + n + ' ' + row.body),
    ...footer ? [footer.replace(/^The focused UI element is \d+ (.*)$/, (_, body) =>
      `The focused UI element is ${rows.findIndex(row => row.body === body)} ${body}`)] : []].join('\n');
}
// Identity, as C1 reads it: role and label and the parent chain, without state flags or the value.
const identity = body => body.replace(/^([a-z][a-z ]*?) \((?:[a-z ]+)(?:, [a-z ]+)*\)/, '$1')
  .replace(/,? ?Value: .*?(?=, (?:Description|Help|ID|URL|Placeholder|Secondary Actions|Selected text): |$)/, '').trim();
const fingerprint = row => JSON.stringify([row.depth, identity(row.body), ...row.parents.map(identity)]);
const focused = row => /^[a-z][a-z ]*? \((?:[a-z ]+, )*focused(?:, [a-z ]+)*\)/.test(row.body);

// The pending input as raw actions: fill is its write, and fillBatch its rows in order (each a write or a click).
function rawPrior(statement) {
  const batch = /^fillBatch\((.*)\)$/.exec(statement);
  if (batch) return JSON.parse(batch[1]).map(row => row.length === 2 ? `setValue(${row[0]}, ${JSON.stringify(row[1])})` : `click(${row[0]})`);
  return [statement.replace(/^fill\(/, 'setValue(')];
}
const callArgs = statement => {
  const inner = /^\w+\((.*)\)$/.exec(statement)[1];
  return Function(`return [${inner}]`)();
};

// Which recorded element the refused input names, and how many rows of the next tree carry its identity.
function expectation(cell) {
  const shown = parse(CORPUS.trees[cell.shown]), next = parse(CORPUS.trees[cell.next]);
  const [method] = /^\w+/.exec(cell.refused), [target] = callArgs(cell.refused);
  let row;
  if (['typeText', 'pressKey'].includes(method)) {
    const [priorMethod] = /^\w+/.exec(cell.prior ?? '') ?? [];
    const [priorTarget] = priorMethod && ['click', 'fill', 'setValue'].includes(priorMethod) ? callArgs(cell.prior) : [];
    row = Number.isInteger(priorTarget) ? shown.rows[priorTarget] : shown.rows.find(focused);
  } else if (Number.isInteger(target)) row = shown.rows[target];
  else if (target?.label) row = shown.rows.find(candidate => identity(candidate.body).includes(target.label));
  if (!row) return { matches: 0 };
  const key = fingerprint(row), found = next.rows.filter(candidate => fingerprint(candidate) === key);
  const key2 = ['typeText', 'pressKey'].includes(method) ? found.filter(focused) : found;
  // D1's detector on the shown row and on its match in the next tree.
  return { row, key, matches: key2.length, index: next.rows.indexOf(key2[0]),
    sensitive: macTargetSensitive(CORPUS.trees[cell.shown], shown.rows.indexOf(row)) ||
      key2.length === 1 && macTargetSensitive(CORPUS.trees[cell.next], next.rows.indexOf(key2[0])) };
}
// Where the rule applies: an input after an input in the same cell. A refusal on the cell's first input (an outcome
// from an earlier call) and an input after a command key (Cmd+T, Return: D40's own rule, gtab1's replay) are outside.
function scope(cell) {
  if (!cell.prior) return 'earlier-call';
  if (/^pressKey\("(?!super\+a")/.test(cell.prior)) return 'after-command';
  return 'cell';
}

async function replay(t, cell, { shownText, nextText, census, person, reply = {} } = {}) {
  const shown = shownText ?? CORPUS.trees[cell.shown], next = nextText ?? CORPUS.trees[cell.next];
  const [, title, app] = /^Window: "(.*)", App: (.*)\.$/.exec(shown.split('\n')[0]);
  let acted = 0;
  const hits = [], prior = rawPrior(cell.prior);
  const f = await fixture(t, { app, title, bundleId: BUNDLES[app], treeText: shown, census, person,
    act(method, params, tree) {
      acted++;
      // The rows before the last pending input act on the shown tree; the last leaves the recorded next tree.
      if (acted < prior.length) return { delivery: 'sent-verified', personTookOver: false };
      if (acted === prior.length) {
        tree.lines.splice(0, tree.lines.length, ...next.split('\n'));
        // The recorded refusal's precondition: an unread outcome (relay-outcome-read, READ_FIRST_REQUIRED), or a tree
        // returned to the cell's code (ambiguous-basis). Either way the reply carries the read it took.
        const verified = method === 'setValue' || cell.priorDelivery === 'sent-verified';
        return { delivery: verified ? 'sent-verified' : 'sent-unverified', ...cell.class === 'ambiguous-basis' ? {} : { requiresRead: true },
          personTookOver: false, read: true, ...reply };
      }
      const n = params.args?.[0];
      hits.push(Number.isInteger(n) ? n : 'focus');
      return { delivery: 'sent-verified', personTookOver: false, read: true };
    } });
  const code = [...prior, cell.refused].map(statement => `await app.${statement};`).join('\n');
  const out = text(await f.js(code));
  // The rule fired when the second input took the window census (only cellContinues asks for it here).
  return { f, out, hits, sent: f.inputs().length - prior.length, fired: f.calls.some(row => row.method === 'appModals') };
}

const inScope = CORPUS.cells.map((cell, i) => ({ cell, i, scope: scope(cell), expect: expectation(cell) }));
const eligible = inScope.filter(row => row.scope === 'cell' && row.expect.matches === 1 && !row.expect.sensitive);
// The eligible cells where the rule itself decided (filled by the 90% test, which runs first).
const fired = [];
const missing = inScope.filter(row => row.scope === 'cell' && row.expect.matches !== 1);

test('the corpus census matches the extraction', () => {
  assert.equal(CORPUS.cells.length, CORPUS.census.kept);
  assert.equal(CORPUS.census.multi, 171);
  assert.ok(eligible.length >= 20, `eligible ${eligible.length}`);
});

test('recorded cells: 90% or more of the eligible refused inputs now go to their exact element', { skip: replWorkerSkip }, async t => {
  const failures = [];
  for (const { cell, expect } of eligible) {
    const { out, hits, sent } = await replay(t, cell);
    const ok = sent === 1 && (hits[0] === 'focus' || hits[0] === expect.index);
    const again = await replay(t, cell);
    if (process.env.GCELL1_LIST) t.diagnostic(`cell ${cell.source} ${cell.prior} | ${cell.refused}: sent ${sent} fired ${again.fired}`);
    if (ok && again.fired) fired.push(eligible.find(row => row.cell === cell));
    if (!ok) failures.push(`${cell.source} ${cell.prior} | ${cell.refused}: sent ${sent} ${hits[0] ?? ''}\n${notDone(out).join('\n')}`);
  }
  const passed = eligible.length - failures.length;
  t.diagnostic(`eligible ${eligible.length}, passed ${passed} (${(100 * passed / eligible.length).toFixed(1)}%), ` +
    `rule decided ${fired.length}, outside the rule ${inScope.filter(row => row.scope !== 'cell').length}, missing ${missing.length}`);
  for (const failure of failures) t.diagnostic('miss: ' + failure.split('\n').slice(0, 2).join(' / '));
  assert.ok(passed / eligible.length >= 0.9, failures.join('\n\n'));
});

const { TREES, surveyAct, SURVEY } = await import('./fixtures/grf1-runtime.mjs');
const revealed = TREES.surveyAfterScore.text.replace(/(\d+ text) What do you like most\?/, '$1 Tell us more');
const revealAct = (method, params, tree) => {
  if (method === 'click' && params.args[0] === 167) {
    tree.lines.splice(0, tree.lines.length, ...revealed.split('\n'));
    return { delivery: 'sent-verified', requiresRead: true, personTookOver: false, read: true };
  }
  // A selector goes to the native driver as written (it binds it again in its own read); the parent's binding is
  // the ledger's "→ n".
  if (typeof params.args[0] === 'object') return { delivery: 'sent-verified', personTookOver: false, read: true };
  return surveyAct(method, params, tree);
};
for (const [name, code, sends] of [
  ['waitFor(null) then an exact label the shown tree lacks', 'await app.click(167);\nawait app.waitFor(null);\nawait app.click({label: "What do you like most?"});', true],
  // D157 deleted the D1 stops for a label the shown tree lacked and for a consequential label after a change.
]) test(`D1 chaining: ${name}`, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { ...SURVEY, act: revealAct, onRead: surveyRead });
  const out = text(await f.js(code));
  const inputs = f.inputs();
  assert.deepEqual(inputs[0], ['click', 167], out);
  if (sends) {
    assert.equal(inputs.length, 2, out);
    const bound = Number(/click\(\{"label":"What do you like most\?"\}\) → (\d+)/.exec(out)?.[1]);
    // The newly revealed field gets a fresh public number in the delivered tree.
    const row = out.split('\n').find(line => new RegExp(`^(?:\\+ )?\\t*${bound} `).test(line));
    assert.match(row, /text entry area \(settable\) What do you like most\?$/, out);
    assert.match(out, /→ \d+ sent-verified$/m, out);
    assert.doesNotMatch(out, /refused/, out);
  } else assert.equal(inputs.length, 1, out);
});

// Fable's probe cells, offline and verbatim, on the recorded survey-p10 trees (grf1's driver applies each recorded
// effect). The recording reaches its end because its last target stays put. D157 deleted the STALE_READ stop that
// the other recording (gabl1-C-r1, the old number of the No radio) pinned.
for (const [source, code, clicks, moved] of [
  ['gint34-glide-r1/as3-firefox-survey-p10-G-r1 L16',
    'await app.fillBatch([[44, "p10"], [48, "eli.vasquez-park@example.org"], [70], [85], [102], [113]]);\nawait app.click(149);\n' +
    'await app.click(167);\nawait app.getAXState();',
    [70, 85, 102, 113, 149, 167]],
]) test(`Fable probe cell offline: ${source}`, { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { ...SURVEY, act: surveyAct, onRead: surveyRead });
  const out = text(await f.js(code));
  assert.deepEqual(f.inputs().filter(([method]) => method === 'click').map(([, n]) => n), clicks, out);
  assert.deepEqual(f.inputs().filter(([method]) => method === 'setValue').map(([, n]) => n), [44, 48], out);
  if (moved) {
    assert.match(out, /click\(182\) refused STALE_READ[\s\S]*delivery=not-sent/);
    assert.match(text(await f.js('await app.getAXState({disableDiffing:true});')), /\b186 radio button .*No/);
    const resumed = text(await f.js('await app.click(186);'));
    assert.doesNotMatch(resumed, /refused|not done \(/, resumed);
    assert.deepEqual(f.inputs().filter(([method]) => method === 'click').map(([, n]) => n), [...clicks, 186], resumed);
  } else assert.doesNotMatch(out, /refused|not done \(/, out);
});

// The rule's own fences, on the recorded survey tree: a command key, a repeat of the pending input while its outcome
// is unread, and an unverified pending delivery each stop the cell with nothing more sent.
const keyAct = (delivery, keyDelivery = 'sent-verified') => (method, params, tree) => {
  if (method === 'click' && params.args[0] === 44) { tree.focus(44, 'text field'); return { delivery: 'sent-verified', requiresRead: true, personTookOver: false, read: true }; }
  if (['typeText', 'pressKey'].includes(method)) return { delivery: keyDelivery, requiresRead: true, personTookOver: false, read: true };
  if (method === 'click') return { ...surveyAct(method, params, tree), delivery };
  return surveyAct(method, params, tree);
};
const { recorded } = await import('./fixtures/grf1-runtime.mjs');

// gsafe8 G8.8: a verb's handle write lends its write to the shown record's numbers only on a field with a label of its
// own. At the read-state level: the write's read returns to the cell, then click(70) binds by its literal number.
const { createMacReadState } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
// D157 deleted the ambiguous-basis refusal the bare-field case pinned.
for (const [name, shownText, binds] of [['a labeled field', TREES.surveyShown.text, true]]) {
  test(`a verb's write on ${name} ${binds ? 'lends' : 'does not lend'} its write to the next number`, () => {
    const window = { windowId: '39424', processStart: '100.25', pid: 120, bundleId: 'org.mozilla.firefox', app: 'Firefox',
      title: 'Customer survey · Tidewell', identityVerified: true, onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 900 } };
    const binding = { windowId: window.windowId, processStart: window.processStart };
    // The helper prints a labeled field's value after its label and a bare field's right after its flags
    // ("44 text field (settable) Value: p10"), so the write reads back as the driver would show it.
    const written = shownText.replace(/(\t+44 text field \(settable\))((?: [^\n]*)?)$/m,
      (all, row, label) => label ? `${row}${label}, Value: p10` : `${row} Value: p10`);
    assert.match(written, binds ? /\t44 text field \(settable\) Reference code, Value: p10$/m : /\t44 text field \(settable\) Value: p10$/m);
    const reads = createMacReadState({ shift: true });
    const first = reads.read({ window, text: shownText, readId: 1 });
    reads.endCell([{ type: 'text', text: shownText }], [first]);
    const verbRead = reads.read({ window, text: shownText, readId: 2 });
    const named = reads.handle(verbRead, 44, undefined, 'c');
    assertCurrent(reads, 'setValue', { ...binding, readId: 2, args: [{ handle: named }, 'p10'] }, 'c')('sent-verified');
    reads.returnToCell(reads.read({ window, text: written, readId: 3 }), 'c', { read: true });
    reads.read({ window, text: written, readId: 4 });
    const click = () => assertCurrent(reads, 'click', { ...binding, readId: 4, args: [70] }, 'c', undefined, { method: 'click', numbers: [70] });
    if (binds) assert.equal(typeof click(), 'function');
    else assert.throws(click, /ambiguous-basis/);
  });
}

// G16.2 asked a retained field's number to refuse after its row moved or turned masked or protected. D157 deleted
// that re-check: a number names the newest read's row. Reading a password field's value stays refused elsewhere
// (protection 5: gtv1-secure-field, gint12b-value-guards).
{
  const window = { windowId: '39424', processStart: '100.25', pid: 120, bundleId: 'org.mozilla.firefox', app: 'Firefox',
    title: 'Customer survey · Tidewell', identityVerified: true, onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 900 } };
  const binding = { windowId: window.windowId, processStart: window.processStart };
  const base = TREES.surveyShown.text;
  const withId = base.replace(/(\t+44 text field \(settable\) Reference code)$/m, '$1, ID: ref-code');
  const renumber = text => text.split('\n').map(line => line.replace(/^(\t*)(\d+) /, (m, tabs, n) => Number(n) >= 44 ? `${tabs}${Number(n) + 1} ` : m)).join('\n');
  const insertAbove = text => renumber(text).replace(/^(\t+)(45 text field \(settable\))/m, (m, tabs, rest) => `${tabs}44 text Hint\n${tabs}${rest}`);
  const field = /(\t+\d+ text field \(settable\) Reference code[^\n]*)$/m;
  const variants = [
    ['a plain value', t => t.replace(field, '$1, Value: p10'), true],
    ['a masked value', t => t.replace(field, '$1, Value: ••••••••'), false],
    ['a protected flag', t => t.replace(/(\t+\d+ text field) \(settable\)( Reference code[^\n]*)$/m, '$1 (settable, protected)$2'), false],
    ['a protected ancestor', t => t.replace(/^(\t+)41 container$/m, '$141 container (protected)').replace(/^(\t+)42 container$/m, '$142 container (protected)'), false],
  ];
  for (const [fallback, shown, change] of [['the ID anchor', withId, t => t], ['a moved row', base, insertAbove]])
    for (const [name, edit] of variants) {
      const binds = true;
      test(`${fallback}: a field that turned to ${name} after a click binds on the newest read (D157)`, () => {
        const reads = createMacReadState({ shift: true });
        const objects = addresses(shown);
        reads.endCell([{ type: 'text', text: shown }], [reads.read({ window, text: shown, readId: 1, ...objects })]);
        reads.read({ window, text: shown, readId: 2, ...objects });
        assertCurrent(reads, 'click', { ...binding, readId: 2, args: [44] }, 'c')('sent-verified');
        const text = edit(change(shown)), order = slots(text);
        if (change === insertAbove) order.splice(44, 0, order.pop());
        reads.read({ window, text, readId: 3, ...addresses(text, order) });
        const next = () => assertCurrent(reads, 'doubleClick', { ...binding, readId: 3, args: [44] }, 'c');
        if (binds) assert.equal(typeof next(), 'function');
        else assert.throws(next, /STALE_READ/);
      });
    }
}

// Sonnet final re-review 2 and Neon gsafe16 G16.5: the document clause alone. C1 checks the target's own rows, so a
// toolbar button above the web area binds whatever the page below it does, and a window title the tree doesn't print
// isn't C1's to check. A page whose URL changed under a toolbar target, or a window whose title alone changed, stops
// the next input at the rule (the document mutant lets both through).
const windowOf = title => ({ windowId: '39424', processStart: '100.25', pid: 120, bundleId: 'org.mozilla.firefox', app: 'Firefox',
  title, identityVerified: true, onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 1200, height: 900 } });
test('a window whose title alone changed stops the next input', { skip: replWorkerSkip }, async t => {
  let clicked = false;
  const f = await fixture(t, { ...SURVEY, act: (method, params, tree) => { clicked = true; return surveyAct(method, params, tree); },
    onRead: read => clicked ? { ...read, window: windowOf('Customer survey · Tidewell (2)') } : read });
  const out = text(await f.js('await app.click(70);\nawait app.click(85);'));
  assert.deepEqual(f.inputs().map(([, n]) => n), [70], out);
});

for (const [reason, code, next] of [
  ['own-reveal', 'await app.click(70);\nawait app.click(149);', 'click'],
  ['person-after-effect', 'await app.click(44);\nawait app.typeText("ab");', 'typeText'],
]) test(`The gate accepts the proved ${reason} checkpoint`, { skip: replWorkerSkip }, async t => {
  const effects = [];
  let requestedResume = false;
  const f = await fixture(t, { ...SURVEY, resume: (method, params) => {
    if (method !== next || next === 'click' && params.args[0] !== 149) return false;
    requestedResume = true;
    return reason;
  }, act: (method, params, tree) => {
    effects.push(method);
    return next === 'click' ? surveyAct(method, params, tree) : keyAct('sent-verified')(method, params, tree);
  } });
  const out = text(await f.js(code));
  assert.equal(requestedResume, true, out);
  assert.deepEqual(effects, ['click', next], out);
  assert.doesNotMatch(out, /PERSON_TOOK_OVER/);
});
