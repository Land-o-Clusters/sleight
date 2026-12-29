import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMacAction } from '../plugins/sleight/lib/repl/arguments.mjs';

test('wrong modifier or point explains the numbered Command click without accepting either', () => {
  for (const args of [[[388, 801], { modifiers: ['command'] }], [96, { modifiers: ['cmd'] }]]) {
    assert.throws(() => normalizeMacAction('click', args), {
      code: 'SLEIGHT_API_MISUSE', delivery: 'not-sent', message: /app\.click\(number, \{modifiers:\["command"\]\}\).*point/,
    });
  }
  assert.deepEqual(normalizeMacAction('click', [96, { modifiers: ['command'] }]).args, [96, { key: 'super' }]);
});

test('range guidance distinguishes Shift from Command and excludes combined options', () => {
  for (const options of [{ modifiers: ['shift'] }, { modifiers: ['control'] }, { modifiers: ['option'] },
    { modifiers: ['command'], clickCount: 2 }]) {
    assert.throws(() => normalizeMacAction('click', [5, options]), {
      code: 'SLEIGHT_API_MISUSE', delivery: 'not-sent',
      message: /Only Command-click.*no other options.*Shift.*Control.*Option.*range.*click the first row.*Command-click the others/,
    });
  }
});
