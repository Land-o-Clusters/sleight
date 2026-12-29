import test from 'node:test';
import assert from 'node:assert/strict';
import { engineConsent } from '../plugins/sleight/lib/consent-wall.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

// D157 (strip1b) deleted Glide's own cookie-consent refusal. The engine classifier (engineConsent) stays.
const { fixture } = await import('./fixtures/gls2-runtime.mjs');

const header = 'Window: "Calculator", App: Calculator.\n0 standard window Calculator';
const wall = (label = 'Reject all', words = 'We use cookies and tracking') => header +
  `\n\t1 HTML content Fixture\n\t\t2 dialog\n\t\t\t3 text ${words}\n\t\t\t4 button Accept all\n\t\t\t5 button ${label}\n\t\t\t6 button Manage preferences\n\t\t7 button Read recipe`;
const plain = result => result.content.filter(row => row.type === 'text').map(row => row.text).join('\n');

for (const wireClient of [false, true]) {
  for (const target of [4, 5, 6, 7]) {
    test(`a cookie wall's buttons all reach the app, target ${target}, real client=${wireClient}`, { skip: replWorkerSkip }, async t => {
      const f = await fixture(t, { initial: wall(), wireClient });
      await f.js('var app = await cua.getApp("Calculator");');
      const result = await f.js(`await app.click(${target}); void 0;`);
      assert.equal(result.isError, false, plain(result));
      assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
    });
  }
}

test('ordinary consent without cookie wording keeps the engine decision', { skip: replWorkerSkip }, async t => {
  const initial = wall('I consent', 'OAuth consent');
  assert.equal(engineConsent('click', [5], initial)?.blocked, undefined);
  const f = await fixture(t, { initial, wireClient: true });
  await f.js('var app = await cua.getApp("Calculator");');
  const result = await f.js('await app.click(5); void 0;');
  assert.equal(result.isError, false, plain(result));
  assert.equal(f.calls.filter(row => row.method === 'click').length, 1);
});

