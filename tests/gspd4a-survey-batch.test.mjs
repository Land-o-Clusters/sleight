import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { DRIVER_CORE_METHODS, DRIVER_ACTION_METHODS, DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { calls } from '../plugins/sleight/lib/flow-rules.mjs';
import { sameGuardedCalls } from '../plugins/sleight/lib/dispatched-calls.mjs';
import { unawaitedAction } from '../plugins/sleight/lib/relay.mjs';
import { MAC_GLIDE_DOCS, MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { FILL_BATCH_LIMIT, BATCH_CHOICE_ROLES } from '../plugins/sleight/lib/repl/intent-verbs.mjs';
import { normalizeRuntimeCell } from '../plugins/sleight/lib/runtime-api.mjs';

const recordings = JSON.parse(readFileSync(new URL('./fixtures/gspd4a-survey-recordings.json', import.meta.url)));
const turn = JSON.parse(readFileSync(new URL('./fixtures/gturn1c-survey.json', import.meta.url)));
const ratings = [70, 85, 102, 113];
const fields = [[44, 'p10'], [48, 'eli.vasquez-park@example.org']];
const batch = [...fields, ...ratings.map(row => [row])];
const testOptions = { skip: replWorkerSkip, timeout: 20000 };
const callBatch = entries => `await app.fillBatch(${JSON.stringify(entries)});`;

async function fixture(t, recording, fault, timing = false) {
  const { fields: allowedFields = fields, ratings: allowedRatings = ratings } = recording;
  const posted = [], values = new Map(), selected = new Set();
  const title = 'Customer survey · Tidewell';
  const bundleId = 'org.mozilla.firefox';
  let readId = 0, focus = timing ? 44 : undefined;
  const activity = [];
  const runtime = await parityRuntime(t, {
    nativeError(method, params) {
      if (method === 'click' && (fault === 'person' && params.args[0] === 70 || fault === 'gref2b-person' && posted.length > 0))
        return { code: 'PERSON_TOOK_OVER', message: 'PERSON_TOOK_OVER', unhealthy: false, next: DRIVER_CODES.PERSON_TOOK_OVER.next,
          delivery: 'not-sent', retry: 'safe', personTookOver: true };
    },
    nativeRequest(method, params, window, request) {
      if (method === 'ping') return { protocol: request.protocol, apiVersion: 2, build: 'a'.repeat(64),
        methods: [...DRIVER_CORE_METHODS, ...DRIVER_ACTION_METHODS, 'inputGateState', 'personState', 'rendererRestore'] };
      if (method === 'personState') {
        const targetActive = fault === 'returned-person' && posted.at(-1)?.[1] === 70 && !activity.includes('active');
        if (posted.at(-1)?.[1] === 70) activity.push(targetActive ? 'active' : 'quiet');
        return { token: 'fixture', personTookOver: fault === 'gref2b-person' && posted.length > 0,
          targetActive, touchEpoch: 3, strictMode: false };
      }
      if (method === 'resolveApp') return {
        app: { id: bundleId, name: 'Firefox', pid: window.pid, processStart: window.processStart, path: '/Applications/Firefox.app' },
        windows: [window],
      };
      if (method === 'getAXState' || method === 'post-click-tree') {
        let tree = recording.before.split('\n').filter(line => /^\t*\d+ |^Window:/.test(line)).map(line => {
          const number = Number(/^\s*(\d+) /.exec(line)?.[1]);
          let row = selected.has(number) ? recording.checked[number].replace(/^\+ /, '') : line;
          if (values.has(number)) row = number === 44 && !timing ? recording.afterReferenceRow : row + ', Value: ' + values.get(number);
          row = row.replace('(focused, ', '(').replace(' (focused)', '');
          if (number === focus) row = row.replace(/^(\s*\d+ (?:text field|radio button))(?: \(([^)]*)\))?/, (_, role, flags) =>
            role + (flags ? ` (focused, ${flags})` : ' (focused)'));
          return row;
        });
        if (timing === 'plain-typing') {
          // Use the recorded field row without a group that could supply a
          // contextual label. This isolates the receiver-only continuation.
          tree = [tree[0], tree[1], tree.find(line => /^\s*44 /.test(line)).replace(/^\s*44 /, '\t1 ')];
        }
        return { window, readId: ++readId, truncated: false, text: tree.join('\n') };
      }
      if (timing && method === 'typeText') {
        posted.push([method, focus]);
        values.set(focus, (values.get(focus) ?? '') + params.args[0]);
        return { window, readId: params.readId, delivery: 'sent-verified', charactersDelivered: params.args[0].length };
      }
      if (method === 'setValue' || method === 'click') {
        const [nativeRow, value] = params.args;
        const row = nativeRow;
        activity.push(row);
        if (fault === 'returned-not-sent' && row === 70)
          return { window, readId: params.readId, delivery: 'not-sent', retry: 'safe' };
        assert.ok([...allowedFields.map(([number]) => number), ...allowedRatings].includes(row), `native input on ${nativeRow}`);
        assert.ok(!posted.some(([, earlier]) => earlier === row), `duplicate native input on ${row}`);
        posted.push([method, row, nativeRow]); focus = row;
        if (method === 'setValue') values.set(row, value);
        else selected.add(row);
        const delivery = row === 70 && fault === 'unknown-delivery' ? 'unknown'
          : row === 70 && fault === 'unverified' ? 'sent-unverified' : 'sent-verified';
        const attachedRead = fault?.startsWith('gref2b-') && method === 'click'
          ? this.nativeRequest('post-click-tree', params, window)
          : { window, readId: params.readId };
        return { ...attachedRead, delivery,
          ...fault === 'returned-person' && row === 70 ? { personTookOver: true } : {},
          ...(method === 'click' ? { requiresRead: true, retry: 'read-first' } : { valueVerified: true, valueReadback: 'matched' }) };
      }
    },
  });
  runtime.patch({ title, app: 'Firefox', bundleId });
  const js = async code => (await runtime.call('js', { code })).result;
  const acquired = await js('var app = await cua.getApp({windowId: "101"});');
  assert.equal(acquired.isError, false, plain(acquired));
  return { js, acquired, posted, activity, selected, values, calls: runtime.calls };
}

test('GTURN1C R2 sends the corrected survey rows in order', testOptions, async t => {
  const f = await fixture(t, recordings[0]);
  for (const row of turn.initialRows) assert.ok(plain(f.acquired).split('\n').includes(row));
  const recovered = await f.js(turn.correctedCall);
  assert.equal(recovered.isError, false, plain(recovered));
  assert.deepEqual(f.posted.map(([, row]) => row), batch.map(([row]) => row));
});

// In the recorded survey-p10 runs, the arm without batch guidance wrote no fillBatch in 50 calls (median 18 turns)
// and the arms with batch guidance wrote 13 (gint34 median 11, A 12). Its claims must match the verb.
test('GTURN1C the default reference states the batch rules fillBatch enforces; direct has none', () => {
  const docs = MAC_GLIDE_DOCS;
  assert.equal(Buffer.byteLength(docs), 1482);
  assert.match(docs, /^## Computer Use\n/);
  assert.match(docs, new RegExp(`up to ${FILL_BATCH_LIMIT} shown rows`));
  for (const role of ['radio button', 'checkbox', 'switch']) {
    assert.ok(BATCH_CHOICE_ROLES.includes(role), role);
    assert.ok(docs.includes(role), role);
  }
  assert.match(docs, /rating image/);
  assert.match(docs, /Submit only as requested and allowed\./);
  assert.match(docs, /not the number of its label text/);
  const code = /```javascript\n([\s\S]*?)```/.exec(docs)[1].trim();
  assert.equal(normalizeRuntimeCell(code).fix, undefined);
  const rows = JSON.parse(/fillBatch\((\[[\s\S]*\])\);$/.exec(code)[1]);
  assert.ok(rows.length >= 2 && rows.length <= FILL_BATCH_LIMIT);
  assert.ok(rows.every(row => Number.isSafeInteger(row[0]) && row.length <= 2));
  assert.ok(rows.some(row => row.length === 1) && rows.some(row => row.length === 2));
  // Placeholder numbers, not the recorded survey's (gint34 survey-p10 transcripts).
  const recorded = new Set([44, 48, 70, 84, 85, 102, 113, 149, 167, 176, 182, 186, 187, 191, 194]);
  assert.ok(rows.every(([row]) => !recorded.has(row)));
});

test('GTURN1C R3 verifies the three revealed fields in one call from the displayed tree', testOptions, async t => {
  const f = await fixture(t, { before: turn.revealedRead, fields: [[176], [191]], ratings: [186],
    checked: { 186: turn.revealedUpdates.find(line => /^\+ \t+186 /.test(line)) } });
  assert.match(plain(f.acquired), /^\t+186 radio button No, Value: 0$/m);
  const result = await f.js(turn.revealedCall);
  assert.equal(result.isError, false, plain(result));
  assert.deepEqual(f.posted.map(([method, row]) => [method, row]), [['setValue', 176], ['click', 186], ['setValue', 191]]);
});

test('gref2b a fresh attached radio outcome allows the next distinct radio in the recorded cell', testOptions, async t => {
  const trace = readFileSync(new URL('./fixtures/gref2b/trace-63473.jsonl', import.meta.url), 'utf8').trimEnd().split('\n').map(JSON.parse);
  const recorded = plain(trace[1].msg.result);
  assert.match(recorded, /click\(70\).*sent-verified/);
  assert.match(recorded, /click\(85\) refused TARGET_CHANGED/);
  const f = await fixture(t, recordings[0], 'gref2b-attached');
  const result = await f.js('await app.click(70); await app.click(85); await app.getAXState({disableDiffing:true});');
  assert.equal(result.isError, false, plain(result).split('\n').slice(0, 8).join('\n'));
  assert.deepEqual(f.posted.map(([, row]) => row), [70, 85]);
});

for (const [fault, next, code] of [
  ['gref2b-person', 85, /PERSON_TOOK_OVER/],
]) test(`gref2b ${fault} stops click ${next} before input`, testOptions, async t => {
  const f = await fixture(t, recordings[0], fault);
  const result = await f.js(`await app.click(70); await app.click(${next});`);
  assert.equal(result.isError, true);
  assert.match(plain(result).slice(0, 1400), code);
  assert.deepEqual(f.posted.map(([, row]) => row), [70]);
});

for (const [name, code, writes] of [
  ['fill', 'await app.fill(44, "p10");', 1],
  ['fillBatch 2 fields', callBatch(fields), 2],
  ['typeText x3', 'await app.typeText("p"); await app.typeText("1"); await app.typeText("0");', 3],
]) test(`GSPD7 sends each requested ${name} write`, testOptions, async t => {
  const f = await fixture(t, recordings[0], undefined, name === 'typeText x3' ? 'plain-typing' : true);
  const first = f.calls.length;
  const reply = await f.js(code);
  assert.equal(reply.isError, false, plain(reply));
  assert.equal(f.posted.length, writes, plain(reply));
  const calls = f.calls.slice(first);
  const sends = calls.filter(({ method }) => ['setValue', 'typeText'].includes(method));
  assert.equal(sends.length, writes);
});

for (const recording of recordings) {
  // The recording needed eight calls under the old binding and outcome fences.
  // The gate can send each of the six batch rows once in the first call.
  test(`GSPD4A ${recording.bank} first recorded call now sends each batch row once with no read-order stop`, testOptions, async t => {
    const f = await fixture(t, recording);
    assert.match(recording.ambiguousBasis, /step=ambiguous-basis/);
    assert.match(recording.outcomeFence, /step=relay-outcome-read/);
    assert.equal(recording.calls.length, 8);
    const reply = await f.js(recording.calls[0].code);
    // The batch rows go out once each, in order, with no read-order stop; the fixture serves no rows past them.
    assert.doesNotMatch(plain(reply), /step=(?:relay-outcome-read|ambiguous-basis)/, plain(reply).split('\n').slice(0, 9).join('\n'));
    assert.deepEqual(f.posted.map(([, row]) => row).slice(0, batch.length), batch.map(([row]) => row));
    assert.deepEqual([...f.values], fields);
    assert.deepEqual([...f.selected], ratings);
  });

  test(`GSPD4A ${recording.bank} verifies the recorded fields and four radio outcomes in one call`, testOptions, async t => {
    const f = await fixture(t, recording);
    const reply = await f.js(callBatch(batch));
    assert.equal(reply.isError, false, plain(reply));
    assert.match(plain(reply), /fillBatch -> 44=verified, 48=verified, 70=verified, 85=verified, 102=verified, 113=verified/);
    assert.deepEqual([...f.values], fields);
    assert.deepEqual([...f.selected], ratings);
    assert.deepEqual(f.posted.map(([, row]) => row), batch.map(([row]) => row));
    assert.ok(!f.acquired.content.some(item => item.text === '' ||
      /^## Computer Use$/m.test(item.text) && item.text !== MAC_REPL_DOCS));
  });
}

test('GSPD4A a native takeover error ends the batch without sending a later row', testOptions, async t => {
  const f = await fixture(t, recordings[0], 'person');
  const reply = await f.js(callBatch(batch));
  assert.equal(reply.isError, true);
  assert.match(plain(reply), /PERSON_TOOK_OVER/);
  assert.deepEqual(f.posted.map(([, row]) => row), [44, 48]);
});

test('GSPD4A refuses duplicate rows before input', testOptions, async t => {
  const f = await fixture(t, recordings[0]);
  assert.match(plain(await f.js(callBatch([[44, 'p10'], [44, 'again']]))), /INVALID_PARAMS/);
  assert.deepEqual(f.posted, []);
});

test('GSPD4A sees the batch as an input call and inspects each text value for flow rules', () => {
  const source = callBatch(batch);
  assert.equal(sameGuardedCalls(source, callBatch([[44, 'different'], [70]])), false);
  assert.equal(unawaitedAction(source.replace('await ', '') + ' void 0;', new Set(['app'])), 'app.fillBatch(');
  const fallback = { app: 'Firefox', host: 'example.org' };
  const inspected = calls(source, new Map(), fallback);
  assert.deepEqual(inspected.inputs.map(input => [input.method, input.target.app, input.value]),
    fields.map(([, value]) => ['setValue', 'Firefox', value]));
  assert.equal(calls('await app.fillBatch(entries);', new Map(), fallback).unknownInputs.length, 1);
});

test('GSPD4A2 continues only after the person is quiet', testOptions, async t => {
  const f = await fixture(t, recordings[0], 'returned-person');
  const reply = await f.js(callBatch(batch));
  assert.equal(reply.isError, false, plain(reply));
  assert.deepEqual(f.posted.map(([, row]) => row), batch.map(([row]) => row));
  const between = f.activity.slice(f.activity.indexOf(70) + 1, f.activity.indexOf(85));
  assert.equal(between[0], 'active');
  assert.ok(between.includes('quiet'));
});

for (const [fault, status, posts] of [
  ['unverified', 'sent', [44, 48, 70, 85, 102, 113]],
  ['returned-not-sent', 'not-sent', [44, 48]],
]) test(`GSPD4A2 reports the row receipt after ${fault}`, testOptions, async t => {
  const f = await fixture(t, recordings[0], fault);
  const reply = await f.js(callBatch(batch));
  const progress = plain(reply).split('\n').find(line => line.includes('fillBatch ->'));
  assert.ok(progress?.includes('44=verified, 48=verified, 70=' + status), plain(reply));
  for (const [, value] of fields) assert.ok(!progress.includes(value));
  assert.deepEqual(f.posted.map(([, row]) => row), posts);
});
