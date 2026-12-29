import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';

test('native window notices distinguish Finder row editors from windows', { skip: process.platform !== 'darwin' }, async t => {
  const replies = replay(t, 'wap1-window-notices', {}, source =>
    source.replace('let fixture: DriverObject?', 'var fixture: DriverObject?'));
  for (const mode of ['fill-late', 'fill-exact', 'fill-both', 'key', 'untitled', 'zoom', 'navigation']) await t.test(mode, () => {
    const result = replies[mode];
    const fill = mode.startsWith('fill');
    if (fill) assert.deepEqual(result.sent, ['open', ...'renamed.txt']);
    if (mode === 'fill-exact') assert.equal(result.match, 'pid-bounds');
    if (['fill-late', 'fill-both', 'zoom', 'navigation'].includes(mode)) assert.equal(result.match, 'pid-near');
    assert.deepEqual(result.read, []);
    if (mode === 'navigation' || (fill && mode !== 'fill-both')) return assert.deepEqual(result.action, []);
    assert.equal(result.action.length, 1, JSON.stringify(result.action));
    const [notice] = result.action;
    assert.equal(notice.windowId, '891667');
    assert.equal(notice.title, mode === 'untitled' ? '' : 'Document');
    assert.equal(notice.shownAgain, false);
    assert.equal(notice.attributed, true);
  });
});
