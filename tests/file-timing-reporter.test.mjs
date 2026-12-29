import test from 'node:test';
import assert from 'node:assert/strict';
import fileTiming from './fixtures/file-timing-reporter.mjs';

test('timing includes top-level suite durations without adding nested time twice', async () => {
  const file = new URL('./example.test.mjs', import.meta.url).pathname;
  async function* events() {
    for (const [nesting, type, ms] of [[1, 'test', 10], [1, 'test', 20], [0, 'suite', 35], [0, 'test', 5]])
      yield { type: 'test:pass', data: { file, nesting, details: { type, duration_ms: ms } } };
  }
  let result = '';
  for await (const text of fileTiming(events())) result += text;
  assert.match(result, /tests\/example.test.mjs\t3\t40.000\t0\t0/);
});
