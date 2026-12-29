import test from 'node:test';
import { menuReplay } from './helpers/recorded-menu-replay.mjs';

// gkb1d-live/native-haiku-textedit-notes-table-G-r1 T:74, word-brief T:54
const recordings = [
  ['gmb1-textedit-format.txt', 'Format', 'Table…'],
  ['gmb1-word-format.txt', 'Format', 'Paragraph...'],
  ['gmb1-word-format.txt', 'Format', 'Text Effects...'],
  ['gmb1-word-edit.txt', 'Edit', 'Find'],
];

test('GMD1 direct menu dispatch with an unknown enabled state through the real client',
  { skip: process.platform !== 'darwin', timeout: 900000 }, async t => {
    const run = await menuReplay(t);
    for (const recording of recordings) await t.test(recording[0] + ' ' + recording[2] + ' recorded path', () => run(recording, 'success'));
    const table = recordings[0];
    for (const scenario of ['disabled', 'open-disabled']) await t.test(scenario, () => run(table, scenario));
  });
