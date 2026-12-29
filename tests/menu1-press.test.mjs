import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

// In a background TextEdit, a click on a menu item by its number did nothing for the document's commands: Save 0 of 2,
// Wrap to Page 0 of 2, Select All 0 of 6 (2026-12-25). Opening the menu inside the active interval first made them work.
test('a menu item works in an app that is not in front', { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const edit = ['Edit'], cases = {
    'a document command': { labels: ['Select All'], options: { menuRequests: edit } },
    'an item left enabled by an earlier opening': { labels: ['Left on'], options: { menuRequests: edit } },
    'the same item twice': { labels: ['Edit', 'Select All', 'Edit', 'Select All'] },
    'an item in a submenu': { labels: ['Edit', 'Transformations', 'Make Upper Case'] },
    'a submenu alone': { labels: ['Edit', 'Transformations'] },
    'a menu built anew on opening': { labels: ['Target.txt'], options: { menuRequests: ['Window'], rebuilds: true } },
    'two rows of one name after opening': { labels: ['Target.txt'], options: { menuRequests: ['Window'], rebuilds: true, twins: true } },
    'a truly disabled item': { labels: ['Never'], options: { menuRequests: edit } },
    'an app that answers the opening late': { labels: ['Select All'], options: { menuRequests: edit, lateAnswer: true } },
    'a submenu in front': { labels: ['Edit', 'Transformations'], options: { front: true, stopAt: 1 } },
    'one of two rows of a name, the other left': { labels: ['Twin.txt#0'], options: { menuRequests: ['Window'], rebuilds: true, renames: true } },
    'a row renamed since the read': { labels: ['Target.txt'], options: { menuRequests: ['Window'], rebuilds: true, renames: true, drifts: true } },
    'a submenu whose app comes ahead before the press': { labels: ['Edit', 'Transformations'], options: { frontAt: 2 } },
    'a submenu whose app comes ahead before the interval': { labels: ['Edit', 'Transformations'], options: { frontAt: 3 } },
    'an item whose app comes ahead before the interval': { labels: ['Left on'], options: { menuRequests: edit, frontAt: 3 } },
    'the person while a modifier is held': { labels: ['Select All'], options: { menuRequests: edit, held: 3, personAt: 1 } },
    'an item that turns into a submenu': { labels: ['Zoom'], options: { menuRequests: ['Window'], rebuilds: true, turnsIntoSubmenu: true } },
    'a menu of 300 rows': { labels: ['Never'], options: { menuRequests: ['Long'] } },
    'the person before the menu opens': { labels: ['Select All'], options: { menuRequests: edit, personAt: 1 } },
    'the person while the menu is open': { labels: ['Never'], options: { menuRequests: edit, personAt: 4 } },
    'the person after the press': { labels: ['Select All'], options: { menuRequests: edit, personAt: 3 } },
    'the app in front': { labels: ['Left on'], options: { menuRequests: edit, front: true } },
    'Copy': { labels: ['Copy'], options: { menuRequests: edit } },
  };
  for (const stopAt of [1, 2, 3, 6]) cases['Stop at step ' + stopAt] = { labels: ['Never'], options: { menuRequests: edit, stopAt } };
  const rows = replay(t, 'menu1-press', cases);
  const is = (name, check) => t.test(name, () => check(rows[name], JSON.stringify(rows[name])));
  for (const [name, row] of Object.entries(rows)) await t.test(name + ': no menu stays open and the app is not left active', () => {
    assert.deepEqual(row.leftOpen, [], JSON.stringify(row)); assert.equal(row.active, / in front$/.test(name));
  });
  await is('a document command', (row, all) => {
    assert.deepEqual(row.ran, ['Select All'], all); assert.equal(row.semantics, 'menu-accessibility'); assert.equal(row.delivery, 'sent-unverified');
    assert.deepEqual(row.events, ['7/menu/0:AXPress', '7/menu/0/0:AXCancel', '7/menu/0/0/0:AXPress'], all);
    assert.ok(row.shownMs <= 20 && row.ms <= 170, all);
  });
  await is('an item left enabled by an earlier opening', (row, all) => assert.deepEqual(row.ran, ['Left on'], all));
  await is('the same item twice', (row, all) => assert.deepEqual(row.ran, ['Select All', 'Select All'], all));
  await is('an item in a submenu', (row, all) => { assert.deepEqual(row.ran, ['Make Upper Case'], all); assert.ok(row.shownMs <= 60, all); });
  await is('a submenu alone', (row, all) => {
    assert.deepEqual(row.ran, [], all); assert.ok(row.listed.includes('Make Upper Case'), all); assert.equal(row.delivery, 'sent-unverified');
  });
  await is('a menu built anew on opening', (row, all) => assert.deepEqual(row.ran, ['Target.txt'], all));
  await is('two rows of one name after opening', (row, all) => { assert.equal(row.code, 'done', all); assert.deepEqual(row.ran, [], all); });
  // No refusal: it is pressed as before, and nothing happens. The menu isn't up for longer than 100 ms.
  await is('a truly disabled item', (row, all) => { assert.equal(row.code, 'done', all); assert.deepEqual(row.ran, [], all); assert.ok(row.shownMs <= 100, all); });
  await is('an app that answers the opening late', (row, all) => { assert.equal(row.code, 'done', all); assert.deepEqual(row.ran, ['Select All'], all); });
  // Stop could leave a menu open there, because no interval ends. So nothing is opened, and the next read lists the items.
  for (const name of ['a submenu in front', 'a submenu whose app comes ahead before the press', 'a submenu whose app comes ahead before the interval']) await is(name, (row, all) => {
    assert.equal(row.code, 'done', all); assert.deepEqual(row.events, [], all); assert.equal(row.semantics, 'menu-inspection'); assert.equal(row.delivery, 'not-sent');
    assert.ok(row.listed.includes('Make Upper Case'), all);
  });
  // The row left with the name can be another window. The old row is pressed, as before, and nothing happens.
  for (const [name, old] of [['one of two rows of a name, the other left', '7/menu/1/0/2'], ['a row renamed since the read', '7/menu/1/0/0'], ['an item that turns into a submenu', '7/menu/1/0/1'], ['a menu of 300 rows', '7/menu/2/0/299']])
    await is(name, (row, all) => { assert.equal(row.code, 'done', all); assert.equal(row.events.at(-1), old + ':AXPress', all); assert.deepEqual(row.ran, [], all); });
  const presses = (row, path) => row.events.filter(event => event === path + ':AXPress').length;
  await is('an item whose app comes ahead before the interval', (row, all) => assert.deepEqual(row.events, ['7/menu/0/0/1:AXPress'], all));
  await is('the person while a modifier is held', (row, all) => { assert.deepEqual(row.ran, ['Select All'], all); assert.equal(presses(row, '7/menu/0/0/0'), 1, all); });
  await is('the person before the menu opens', (row, all) => { assert.deepEqual(row.ran, ['Select All'], all); assert.equal(presses(row, '7/menu/0/0/0'), 1, all); });
  await is('the person while the menu is open', (row, all) => { assert.equal(presses(row, '7/menu/0'), 2, all); assert.equal(presses(row, '7/menu/0/0/2'), 1, all); });
  await is('the person after the press', (row, all) => { assert.equal(presses(row, '7/menu/0'), 1, all); assert.equal(presses(row, '7/menu/0/0/0'), 1, all); });
  await is('the app in front', (row, all) => { assert.deepEqual(row.events, ['7/menu/0/0/1:AXPress'], all); assert.deepEqual(row.ran, ['Left on'], all); assert.equal(row.ms, 0); });
  await is('Copy', (row, all) => { assert.equal(row.code, 'ACTION_UNSUPPORTED', all); assert.equal(row.delivery, 'not-sent'); assert.deepEqual(row.events, []); });
  for (const stopAt of [1, 2, 3, 6]) await is('Stop at step ' + stopAt, (row, all) => { assert.equal(row.code, 'USER_STOPPED', all); assert.deepEqual(row.ran, [], all); });
});
