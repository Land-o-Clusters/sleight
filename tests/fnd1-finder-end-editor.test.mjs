import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { getTasks } from '../bench/tasks.mjs';

// int2pair-20261215T040846Z/r1/native-haiku-finder-rename-G-r1: Glide's fill renamed alpha.txt, then the model's
// extra Return reopened Finder's name editor. That editor is an AXTextField parented to the application
// (GFN1, trace-47526), and Finder lists it in AXWindows beside the fixture window (gfn1b-live cleanup: index 0,
// a CFString role unequal to AXWindow). The end read threw on it and graded WORLD_WINDOW_UNOBSERVED.
const ax = { ObjC: { import() {} } };
runInNewContext(readFileSync(new URL('../bench/real-fixture.js', import.meta.url), 'utf8'), ax);
const task = getTasks('world').find(item => item.id === 'finder-rename');
const editorDetail = { roleReadCode: 0, roleState: 'other-string', roleNativeType: 'cf-string', roleNativeWindowEqual: 'no' };

function setup(t) {
  const ctx = { nonce: '85aa8973', dir: registerTemp(t, mkdtempSync(join(realpathSync(tmpdir()), 'fnd1-'))) };
  task.prepare(ctx);
  renameSync(join(ctx.folder, 'alpha.txt'), join(ctx.folder, 'renamed.txt'));
  const token = ctx.folder.split('/').at(-1), owned = { role: 'AXWindow' }, editor = { role: 'AXTextField' };
  const request = { bundle: 'com.apple.finder', mode: 'folder', target: ctx.folder, token, fixtureRoot: ctx.dir,
    finderOwnership: { windowNumber: 728852 } };
  const api = {
    equal: Object.is, path: value => value, windowNumber: () => 728852, windows: () => [editor, owned],
    text: (_, key) => key === 'AXTitle' ? token : ctx.folder,
    finderRole: (item, detail) => {
      if (item === owned) return 'AXWindow';
      Object.assign(detail, editorDetail);
      return null;
    },
  };
  // The helper's grade loop turns a throwing read into 'unobserved' (bench/real-fixture.js, stage 'grade').
  const grade = extra => {
    let endEvidence = 'unobserved';
    try { endEvidence = ax.fixtureEndState(owned, request, {}, { ...api, ...extra }); } catch {}
    return { endEvidence, result: task.check({ ...ctx, endEvidence }) };
  };
  return { ctx, owned, editor, api, grade };
}

test('a retained Finder window with an open name editor grades retained', t => {
  const { grade } = setup(t);
  assert.deepEqual(grade({}), { endEvidence: 'retained', result: true });
});

test('the end read still needs the fixture window itself, at its number and folder', t => {
  const { grade, editor, owned, api } = setup(t);
  assert.equal(grade({ windows: () => [editor] }).endEvidence, 'gone');
  assert.equal(grade({ windowNumber: () => 1 }).endEvidence, 'changed');
  assert.equal(grade({ text: (_, key) => key === 'AXTitle' ? 'Documents' : '/elsewhere' }).endEvidence, 'changed');
  // The fixture window's own role must still read as a window.
  assert.equal(grade({ finderRole: (item, detail) => item === owned ? null : api.finderRole(item, detail) }).endEvidence, 'unobserved');
  assert.equal(grade({}).result, true);
});

test('an unreadable or window-equal extra entry still leaves the end unobserved', t => {
  const { grade, owned } = setup(t);
  for (const detail of [
    { roleReadCode: -25202, roleNativeType: 'unavailable', roleNativeWindowEqual: 'unavailable' },
    { ...editorDetail, roleNativeWindowEqual: 'unavailable' },
    { ...editorDetail, roleNativeWindowEqual: 'yes' },
    { ...editorDetail, roleNativeType: 'other' },
    {},
  ]) {
    const role = (item, out) => { if (item === owned) return 'AXWindow'; Object.assign(out, detail); return null; };
    const { endEvidence, result } = grade({ finderRole: role });
    assert.equal(endEvidence, 'unobserved', JSON.stringify(detail));
    assert.equal(result, 'WORLD_WINDOW_UNOBSERVED');
  }
  assert.equal(grade({ windows: () => [owned, null] }).endEvidence, 'unobserved');
});

test('setup and validation keep the strict census for the same entry', t => {
  const { api, editor, owned } = setup(t);
  assert.throws(() => ax.finderRoleInventory({}, api), /non-window-or-stale/);
  assert.throws(() => ax.finderRoleInventory({}, api, null, 'validate'), /non-window-or-stale/);
  const listed = ax.finderRoleInventory({}, api, null, 'end-inventory');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].reference, owned);
  assert.ok(!Array.from(listed).some(item => item.reference === editor));
});
