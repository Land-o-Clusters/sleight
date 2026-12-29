import { surveySlots } from './fixtures/row-addresses.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { DRIVER_ACTION_METHODS, DRIVER_CORE_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { glideJsDescription } from '../plugins/sleight/lib/tool-description.mjs';

const recording = JSON.parse(readFileSync(new URL('./fixtures/gspd6-p10-recording.json', import.meta.url)));
const options = { skip: replWorkerSkip, timeout: 20000 };
const score = 167, why = 176, support = 186, comments = 191;
const scoreBatch = 'await app.fillBatch([[167]]);';
const title = 'Customer survey · Tidewell';
const bundleId = 'org.mozilla.firefox';

function replaceRows(tree, { rows }) {
  for (const row of rows) {
    const numbered = row.slice(2);
    const number = Number(/^\s*(\d+) /.exec(numbered)[1]);
    tree[number + 1] = numbered;
  }
}

async function fixture(t, { revealed = false, alter = line => line, cut = false, reuse = false,
  initial, starDelivery = 'sent-verified', starChangesStatus = true,
  personAfter = Infinity, changeWindow = false, scoreClears } = {}) {
  let tree = [...(revealed ? recording.afterScore.rows : recording.beforeScore.rows)];
  if (initial) tree = [...initial];
  else if (!revealed) replaceRows(tree, recording.afterStar);
  const posts = [], reads = [], walks = [], reuses = [], revealGrants = [], requests = [];
  let readId = 0, retained;
  const runtime = await parityRuntime(t, {
    nativeError(method, params) {
      if (['click', 'setValue'].includes(method) && params.personToken === 'fixture-person') return {
        code: 'PERSON_TOOK_OVER', message: 'Person input was witnessed.', delivery: 'not-sent',
        next: DRIVER_CODES.PERSON_TOOK_OVER.next, retry: 'safe', unhealthy: false, personTookOver: true,
      };
    },
    nativeRequest(method, params, window, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'appModals', 'rendererRestore'] };
      if (method === 'appModals') return { modal: null, windows: 1 };
      if (method === 'personState') return posts.length >= personAfter
        ? { token: 'fixture-person', personTookOver: true }
        : { token: 'fixture', personTookOver: false };
      if (method === 'getAXState') {
        reads.push(posts.length);
        requests.push({ at: posts.length, reuseIfUnchanged: params.reuseIfUnchanged });
        if (reuse && retained && params.reuseIfUnchanged === retained.readId) {
          reuses.push(posts.length);
          return { ...retained, reused: true };
        }
        walks.push(posts.length);
        const read = { window, readId: ++readId, truncated: cut && posts.length > 0, text: tree.map(alter).join('\n') };
        read.rowKeys = [surveySlots(read.text).map(slot => slot + 1)];
        retained = params.reuseIfUnchanged === undefined ? undefined : read;
        return read;
      }
      if (method === 'pressKey') { // gint42: a key after a batch, for the cross-lane admission test
        retained = undefined;
        posts.push([method, undefined, params.args[0]]);
        return { window, readId: params.readId, delivery: 'sent-verified' };
      }
      if (method === 'click' || method === 'setValue') {
        const [row, value] = params.args;
        retained = undefined;
        posts.push([method, row, value]);
        if (params.revealPress !== undefined) revealGrants.push(row);
        if (row === score) {
          const starStatus = tree[155];
          tree = [...recording.afterScore.rows];
          tree[155] = starStatus;
          // The score's reveal also clears an earlier field (gbatch2 review finding 1).
          if (scoreClears !== undefined) tree[scoreClears + 1] = tree[scoreClears + 1].replace(/, Value: .*$/, '');
        }
        else if (row === 149 && starChangesStatus) replaceRows(tree, recording.afterStar);
        else if (row === why) replaceRows(tree, recording.afterWhy);
        else if (row === support) replaceRows(tree, recording.afterSupport);
        else if (row === comments) replaceRows(tree, recording.afterComments);
        else if (initial && method === 'setValue')
          tree[row + 1] = tree[row + 1].replace(/, Value: .*$/, '') + ', Value: ' + value;
        else if (initial && method === 'click' && /(?:radio button|checkbox) .*Value: 0$/.test(tree[row + 1]))
          tree[row + 1] = tree[row + 1].replace(/(radio button|checkbox) /, '$1 (checked) ').replace('Value: 0', 'Value: 1');
        else if (row !== 149) assert.fail(`Unexpected input on row ${row}`);
        return { window, readId: params.readId, delivery: row === 149 ? starDelivery : 'sent-verified',
          ...changeWindow && row === 149 ? { reason: 'window-changed' } : {}, ...method === 'click'
          ? { requiresRead: true, retry: 'read-first' }
          : { valueVerified: true, valueReadback: 'matched' } };
      }
    },
  });
  runtime.patch({ title, app: 'Firefox', bundleId });
  const js = async code => (await runtime.call('js', { code })).result;
  const acquired = await js('var app = await cua.getApp({windowId: "101"});');
  assert.equal(acquired.isError, false, plain(acquired));
  return { js, posts, reads, walks, reuses, revealGrants, requests };
}

// res1 and strip1b: a batch reply lists each row's status, e.g. "fillBatch -> 44=verified, 48=verified".
const verifiedRows = rows => new RegExp('fillBatch -> ' + rows.map(row => row + '=verified').join(', ') + '\n');
const followupRows = [176, 186, 191];

const followupPosts = [
  ['setValue', why, 'The calendar sync is fast and reliable.'],
  ['click', support, undefined],
  ['setValue', comments, 'Love the new onboarding. The pricing page could be clearer about seats.'],
];

// Four new Why rows at native 173–176 take 206–209. The old paragraph
// and all controls below it keep their numbers four slots further down.
const revealedNumber = n => n < 173 ? n : n < 177 ? n + 33 : n - 4;
const revealedLine = line => line.slice(2).replace(/^(\t*)(\d+) /, (_, indent, n) => indent + revealedNumber(+n) + ' ');

test('GSPD6 recorded recommendation checkbox verifies and reveals the why field', options, async t => {
  const f = await fixture(t);
  const reply = await f.js(scoreBatch);
  assert.match(plain(reply), verifiedRows([167]));
  assert.deepEqual(f.posts, [['click', score, undefined]]);
  const shown = await f.js('await app.getAXState({disableDiffing: true});');
  for (const line of recording.reveal.rows) assert.ok(plain(shown).includes(revealedLine(line)));
  // D157 (strip1b) deleted the batch's checked-state proof, so a second batch is not checked here.
});

test('GSPD6 recorded individual verbs send the same inputs as the two batches', options, async t => {
  const f = await fixture(t);
  const calls = [recording.scoreCall, ...recording.followupSingles];
  const effects = [recording.reveal, recording.afterWhy, recording.afterSupport, recording.afterComments];
  for (const [index, { code }] of calls.entries()) {
    const reply = await f.js(code.replace(/\((176|186|191)\b/, (_, n) => '(' + revealedNumber(+n)));
    assert.equal(reply.isError, false, plain(reply));
    const read = await f.js('await app.getAXState({disableDiffing: true});');
    for (const line of effects[index].rows) assert.ok(plain(read).includes(revealedLine(line)));
  }
  assert.deepEqual(f.posts, [['click', score, undefined], ...followupPosts]);
});

test('GSPD6 recorded followup batch verifies both text areas and the support radio', options, async t => {
  const f = await fixture(t, { revealed: true });
  const reply = await f.js(recording.followupCall.code);
  assert.match(plain(reply), verifiedRows(followupRows));
  assert.deepEqual(f.posts, followupPosts);
});

// gint34 r1 survey-p10, trace-85292.jsonl:73–109. The next action uses the
// result's delivered numbers in a new cell. An internal batch read never
// becomes a numbered basis for a trailing click in the same cell.
test('survey-p10 observes once between verified batch inputs and carries the final observation to the next click', options, async t => {
  const f = await fixture(t, { revealed: true, reuse: true });
  const reply = await f.js(recording.followupCall.code);
  assert.match(plain(reply), verifiedRows(followupRows));
  assert.match(plain(reply), /191 text entry area .*The pricing page could be clearer/);
  assert.deepEqual(f.posts, followupPosts);
  // D157 (strip1b): the batch sends its rows with no read between them and shares one final observation.
  const fallback = await fixture(t, { revealed: true });
  const walked = await fallback.js(recording.followupCall.code);
  assert.deepEqual(walked.content, reply.content, 'the shared observation adds zero model-facing bytes');
  assert.deepEqual(fallback.posts, followupPosts);
  await f.js('await app.click(149);');
  assert.deepEqual(f.posts, [...followupPosts, ['click', 149, undefined]]);
});

// gint34 r1 L16 and gabl1-C r1/r3 L16: the opening answer group through the score.
// The positive control keeps the AX context stable until the score reveal and
// supplies a verified star receipt. Both archive-specific limits have controls.
const initialSurvey = recording.beforeScore.rows.map(row => row
  .replace(/^(\s*(44|48) text field .*), Value: .*$/, '$1')
  .replace(/^(\s*(70|85|102|113) radio button) \([^)]*\)(.*), Value: 1$/, '$1$3, Value: 0')
  .replace(/^(\s*154 text ).*$/, '$1No rating yet.'));
const surveyEntries = [[44, 'p10'], [48, 'eli.vasquez-park@example.org'], [70], [85], [102], [113], [149], [167]];
const callBatch = entries => `await app.fillBatch(${JSON.stringify(entries)});`;

test('gbatch2 completes the eight-entry verified survey prefix with one new walk per post', options, async t => {
  const f = await fixture(t, { initial: initialSurvey, reuse: true });
  const reply = await f.js(callBatch(surveyEntries));
  assert.match(plain(reply), verifiedRows(surveyEntries.map(([row]) => row)));
  assert.match(plain(reply), /209 text entry area \(settable\) What do you like most\?/);
  assert.deepEqual(f.posts.map(([, row]) => row), surveyEntries.map(([row]) => row));
});

test('gint41: fillBatch clicks keep the pointer path, with no post-reveal AXPress grant', options, async t => {
  // AXPress after a reveal reports sent-unverified, and a batch stops on any click that is not sent-verified.
  const f = await fixture(t, { initial: initialSurvey, reuse: true });
  const reply = await f.js(callBatch(surveyEntries));
  assert.match(plain(reply), verifiedRows(surveyEntries.map(([row]) => row)));
  assert.ok(f.posts.some(([method]) => method === 'click'));
  assert.deepEqual(f.revealGrants, []);
});

// gint43 (gq2 with gint41's review fix): D49's image group proof needs the parent's revealPress grant for that image.
// A lone click on the recorded star image gets the grant; the same star inside fillBatch never does, so the batch's
// click keeps the pointer path and never reaches the group proof.

test('gbatch2 gabl1 C r2 posts ten intended actions in one call with the shown radio rows', options, async t => {
  const entries = [...surveyEntries.slice(0, 7), [166], [182], [187, followupPosts[2][2]]];
  const f = await fixture(t, { initial: initialSurvey, reuse: true });
  const reply = await f.js(callBatch(entries));
  assert.match(plain(reply), verifiedRows(entries.map(([row]) => row)));
  assert.deepEqual(f.posts.map(([, row]) => row), entries.map(([row]) => row));
  // D157 (strip1b) deleted the batch's role preflight, so the original archive rows (cell 84) are no longer refused here.
});

// D157 (strip1b) deleted the batch preflight for twin and consequential images. A secure field (protection 5) still
// takes no write.
for (const [label, pattern, replacement, code] of [
  ['a secure field', /48 text field/, '48 secure text field', /SECURE|BATCH_TARGET_UNPROVED/],
]) {
  test(`gbatch2 never writes ${label} in a mixed batch`, options, async t => {
    const positive = await fixture(t, { initial: initialSurvey, reuse: true });
    const entries = [[44, 'p10'], [48, 'eli.vasquez-park@example.org'], [149]];
    assert.match(plain(await positive.js(callBatch(entries))), verifiedRows([44, 48, 149]));
    const refused = await fixture(t, { initial: initialSurvey, alter: line => line.replace(pattern, replacement) });
    assert.match(plain(await refused.js(callBatch(entries))), code);
    assert.ok(!refused.posts.some(([, row]) => row === 48), JSON.stringify(refused.posts));
  });
}

// D157 (strip1b): a batch sends each primitive once with no per-row delivery or effect proof, so only the person stop
// (protection 2) still ends it early.
for (const [label, variant, code, expected] of [
  ['person input before score', { personAfter: 7 }, /PERSON_TOOK_OVER/, 7],
]) {
  test(`gbatch2 stops on ${label}`, options, async t => {
    const f = await fixture(t, { initial: initialSurvey, ...variant });
    assert.match(plain(await f.js(callBatch(surveyEntries))), code);
    assert.deepEqual(f.posts.map(([, row]) => row), surveyEntries.slice(0, expected).map(([row]) => row));
  });
}

test('gbatch2 preflights all sixteen distinct fields and refuses a seventeenth', options, async t => {
  const initial = ['Window: "Customer survey · Tidewell", App: Firefox.', '0 standard window Customer survey · Tidewell',
    '\t1 web area Survey, URL: https://example.org/survey',
    ...Array.from({ length: 17 }, (_, i) => `\t\t${i + 2} text field (settable) Field ${i + 1}`)];
  const entries = Array.from({ length: 17 }, (_, i) => [i + 2, `value ${i + 1}`]);
  const f = await fixture(t, { initial, reuse: true });
  assert.match(plain(await f.js(callBatch(entries))), /INVALID_PARAMS/);
  assert.deepEqual(f.posts, []);
  assert.match(plain(await f.js(callBatch(entries.slice(0, 16)))), verifiedRows(entries.slice(0, 16).map(([row]) => row)));
  assert.equal(f.posts.length, 16);
});

test('gbatch2 advertises the batch shapes on one default description line', () => {
  const lines = glideJsDescription().split('\n').filter(line => line.includes('fillBatch'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /fillBatch\(\[\[\d+,"x"\],\[\d+\]\]\)/);
});

// gint42 cross-lane: fillBatch writes by setValue, so gsfx4's write marker covers it. A Return in the same cell takes a
// fresh admission walk, never the batch's retained observation. gsfx5's typeText rules never see batch text: a value
// with a space is a plain setValue, and a submit or other control character is refused before any input.
test('gint42: a Return after fillBatch in the same cell sends after both writes', options, async t => {
  const f = await fixture(t, { initial: initialSurvey, reuse: true });
  const reply = await f.js(callBatch([[44, 'p10 west'], [48, 'eli.vasquez-park@example.org']]) + ' await app.pressKey("Return");');
  assert.equal(reply.isError, false, plain(reply));
  assert.deepEqual(f.posts.map(([method, row]) => [method, row]), [['setValue', 44], ['setValue', 48], ['pressKey', undefined]]);
  assert.equal(f.posts[0][2], 'p10 west');
});

test('gint42: fillBatch refuses submit and control characters before any input', options, async t => {
  const f = await fixture(t, { initial: initialSurvey, reuse: true });
  for (const text of ['p10\n', 'p10\r', 'p10\u0003', 'p10\t']) {
    const reply = await f.js(callBatch([[44, text]]));
    assert.match(plain(reply), /INVALID_PARAMS/);
  }
  assert.deepEqual(f.posts, []);
});

const semanticPlan = `await app.run([
  {form:[["How likely are you to recommend Tidewell to a friend?", "9"]]},
  {form:[["What do you like most?", "The calendar sync is fast and reliable."],
    ["Have you contacted our support team in the last 3 months?", "No"],
    ["Anything else you'd like to tell us?", "Love the new onboarding. The pricing page could be clearer about seats."]]}
]);`;

test('bbatch1 resolves the revealed fields through the real plan and held batch paths', options, async t => {
  const f = await fixture(t);
  const reply = await f.js(semanticPlan);
  assert.equal(reply.isError, false, plain(reply));
  assert.deepEqual(f.posts, [['click', score, undefined], ...followupPosts]);
});

test('bbatch1 a touch between forms blocks the follow-up inputs', options, async t => {
  const f = await fixture(t, { personAfter: 1 });
  const reply = await f.js(semanticPlan);
  assert.match(plain(reply), /PERSON_TOOK_OVER|person.*input|person.*took over/i);
  assert.deepEqual(f.posts, [['click', score, undefined]]);
});
