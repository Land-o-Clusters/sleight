import { surveyRead } from './fixtures/row-addresses.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decisions, runtimeFixture, worker } from './fixtures/operation-runtime.mjs';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { createCua } from '../plugins/sleight/lib/repl/cua.mjs';

// short43d, survey-p10 lines 16, 38 and 48. Use the recorded full AX
// trees, the real parent, and a deterministic operation transport.
const recording = JSON.parse(readFileSync(new URL('./fixtures/gspd6-p10-recording.json', import.meta.url)));
const opening = [[44, 'p10'], [48, 'eli.vasquez-park@example.org'], [70], [85], [102], [113], [149], [167], [182]];
const remaining = [[176, 'The calendar sync is fast and reliable.'], [186],
  [191, 'Love the new onboarding. The pricing page could be clearer about seats.']];
const initial = recording.beforeScore.rows.map(line => line
  .replace(/^(\s*(44|48) text field .*), Value: .*$/, '$1')
  .replace(/^(\s*(70|85|102|113) radio button) \([^)]*\)(.*), Value: 1$/, '$1$3, Value: 0'));
const reveal = recording.afterScore.rows.map(line => line.replace('No rating yet.', 'You rated 2 out of 5.'));
const completed = [...reveal];
for (const change of [recording.afterWhy, recording.afterSupport, recording.afterComments]) {
  for (const line of change.rows) completed[Number(line.match(/\d+/)[0]) + 1] = line.slice(2);
}
const window = { windowId: '101', processStart: '100.25', pid: 120, identityVerified: true,
  app: 'Firefox', bundleId: 'org.mozilla.firefox', title: 'Customer survey · Tidewell' };

for (const [mode, grouped] of [['0', true], ['1', true], ['0', false]])
test(`recorded survey, decisions=${mode}, operationBatch=${grouped}`, worker, async t => {
  let tree = [...initial], observed;
  const attempts = [], walks = [];
  const f = await runtimeFixture(t, { firefox: true, create(options) {
    const { driver } = options;
    const { supports, respond } = driver;
    driver.supports = method => method === 'operationBatch' ? grouped : supports(method);
    driver.respond = async (method, params, request) => {
      if (method === 'getAXState') {
        walks.push(attempts.length);
        const read = await respond(method, params, request);
        observed = read.window;
        return surveyRead({ ...read, text: tree.join('\n').replaceAll(window.title, observed.title) });
      }
      if (!['setValue', 'click'].includes(method)) return respond(method, params, request);
      request.checkActive();
      const [row] = params.args;
      attempts.push(params.args);
      const prior = tree.length;
      if (row === 167) tree = [...reveal];
      else if (row === 149) tree[155] = reveal[155];
      else tree[row + 1] = (prior === initial.length ? reveal : completed)[row + 1];
      const proof = tree.length === prior ? 'matched' : 'changed';
      return { window: observed, delivery: 'sent-verified',
        ...grouped && { operationProof: proof }, clipboard: 'untouched',
        ...method === 'setValue' && { valueVerified: true, valueReadback: 'matched' } };
    };
    return createOwnRuntime({ ...options, decisions: mode });
  } });
  const batch = async entries => {
    const start = f.calls.length, groups = f.groups.length;
    const result = await f.js('await app.fillBatch(' + JSON.stringify(entries) + ');');
    const calls = f.calls.slice(start), operations = f.groups.length - groups;
    t.diagnostic(JSON.stringify({ first: entries[0][0], operations,
      requests: calls.filter(call => !call.live).length + operations,
      children: calls.filter(call => call.live).length,
      walks: calls.filter(call => call.method === 'getAXState').length }));
    return result;
  };
  // Reveal adds Why at 209 (native 176). Support and Comments keep 182 and 187, now at 186 and 191.
  const followup = remaining.map(([n, ...args]) => [n === 176 ? 209 : n - 4, ...args]);
  for (const entries of [opening.slice(0, -1), followup]) {
    const result = await batch(entries);
    assert.equal(result.isError, false, JSON.stringify(result.content).slice(0, 500));
  }
  assert.deepEqual(attempts, [...opening.slice(0, -1), ...remaining]);
});

for (const [name, code, delivery] of [
  ['Stop', 'USER_STOPPED', 'unknown'],
  ['person', 'PERSON_TOOK_OVER', 'not-sent'],
  ['provider', 'TARGET_CHANGED', 'not-sent'],
]) test('interrupted survey preserves the sent prefix on ' + name, async () => {
  const lines = [], posts = [], read = { text: initial.join('\n'), window, readId: 1, truncated: false };
  const failure = Object.assign(Error(code), { code, delivery, parentSafety: true, retry: 'read-first' });
  const describe = row => ({ row, handle: 'h' + row, batchOrdinary: true, batchClickAllowed: true });
  const cua = createCua({ platform: 'darwin', write: line => lines.push(line), async request(method, params) {
    if (method === 'getApp') return read;
    if (method === 'verbQuery') {
      if (params.kind === 'resolve') return describe(params.args[0]);
      if (params.kind === 'kept') return read;
      if (params.kind === 'rebind') return { row: describe(Number(params.handle.slice(1))) };
      if (params.kind === 'operationBatch') return { equal: [] };
      if (params.kind === 'operationEnd') return null;
    }
    assert.ok(['setValue', 'click'].includes(method), method);
    const row = params.args[0];
    if (row === 149) throw failure;
    posts.push(row);
    return { operationProof: 'matched', delivery: 'sent-verified' };
  } });
  const app = await cua.getApp('Firefox');
  await assert.rejects(app.fillBatch(opening), error => error === failure);
  assert.deepEqual(posts, [44, 48, 70, 85, 102, 113]);
  cua.cancelCell();
});
