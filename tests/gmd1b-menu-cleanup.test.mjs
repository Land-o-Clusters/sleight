import test from 'node:test';
import { menuReplay } from './helpers/recorded-menu-replay.mjs';

test('GMD1B direct menu dispatch has no open parent to clean up', { skip: process.platform !== 'darwin' }, async t => {
  const run = await menuReplay(t);
  const table = ['gmb1-textedit-format.txt', 'Format', 'Table…'];
  for (const scenario of ['success', 'person', 'stop', 'decline']) {
    await t.test(scenario, () => run(table, scenario));
  }
});
