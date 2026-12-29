import assert from 'node:assert/strict';
import test from 'node:test';
import { decisions, keyedFixture as runtimeFixture, worker } from './fixtures/operation-runtime.mjs';

for (const interrupted of [false, true]) test(interrupted
  ? 'fillBatch reports the first failed row and the untouched suffix'
  : 'a sent fillBatch returns the reveal with a single done decision', worker, async t => {
  let attempts = 0;
  const options = {
    tree: [
      'Window: "Shop", App: Safari.',
      '0 standard window Shop',
      '\t1 web area Description: Shop, URL: https://example.test/start',
      '\t\t2 checkbox Details, Value: 0',
      '\t\t3 checkbox Updates, Value: 0',
      '\t\t4 checkbox Extras, Value: 0',
    ].join('\n'),
    beforePost() {
      if (++attempts === 2 && interrupted)
        throw Object.assign(Error('AX_UNAVAILABLE'), { code: 'AX_UNAVAILABLE', delivery: 'not-sent' });
      options.tree = options.tree.replace(/checkbox (\w+), Value: 0/, 'checkbox (checked) $1, Value: 1');
      if (attempts === 1) options.tree += '\n\t\t5 text field (settable) Comments';
    },
    result: () => ({ delivery: 'sent-unverified', requiresRead: true }),
  };
  const f = await runtimeFixture(t, options);
  assert.deepEqual(decisions(f.acquired)[0].choices.filter(row => row.batch).map(row => row.n), [2, 3, 4]);
  const result = await f.js('await app.fillBatch([[2], [3], [4]])');
  const output = result.content.map(item => item.text).join('\n');
  assert.equal(result.isError, interrupted, output);
  assert.deepEqual(f.posts, interrupted ? [['click', 2]] : [['click', 2], ['click', 3], ['click', 4]], output);
  const [batch, extra] = decisions(result);
  assert.equal(extra, undefined, output);
  assert.equal(batch.op, 'fillBatch', output);
  if (interrupted) {
    assert.deepEqual([batch.status, batch.code, batch.unresolved, batch.untouchedFrom], ['partial', 'AX_UNAVAILABLE', 2, 3]);
    assert.deepEqual(batch.steps, [[1, 2, 'sent'], [2, 3, 'refused'], [3, 4, 'untouched']]);
  } else {
    assert.deepEqual([batch.status, batch.unresolved, batch.prefix], ['done', 0, 0]);
    assert.deepEqual(batch.steps, [[1, 2, 'sent'], [2, 3, 'sent'], [3, 4, 'sent']]);
    assert.ok(batch.state.settled && batch.state.read > batch.basis);
    assert.ok(batch.choices.some(choice => choice.n === 5 && choice.label === 'Comments'));
    assert.equal(f.calls.filter(c => c.method === 'getAXState' && c.params.read === 'full').length, 1);
  }
});
