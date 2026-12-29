import test from 'node:test';
import assert from 'node:assert/strict';
import { glideNumberDragInvocation } from '../plugins/sleight/lib/mac-driver/number-drag.mjs';

test('AB20 window drag r1 #9, #12 and #14 have quotes inside the strings', t => {
  const args = { app: 'TextEdit', from: '"the current text selection"', to: '"end of line 2"', windowId: 260667, toWindowId: 260673 };
  for (const change of [{}, { from: JSON.parse(args.from) }, { to: JSON.parse(args.to) }])
    assert.throws(() => glideNumberDragInvocation({ ...args, ...change }, []), e => {
      t.diagnostic(e.message);
      return e.code === 'ACTION_UNSUPPORTED' && e.delivery === 'not-sent' && /extra quotes/i.test(e.message);
    });
  assert.throws(() => glideNumberDragInvocation({ ...args, from: 'unknown', to: 'unknown' }, []), /cross-window endpoints/);
});
