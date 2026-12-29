// giv1f: the verbs' remaining review items (Neon 10 second half, Neon 2a remainder, Neon 8e combo box) and ruling D12.
// Trees are the recorded Glide reads of fixtures/giv1-recorded-trees.json (each names its bank, slot and tool call);
// a derived tree changes only the line its comment names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import * as api from '../plugins/sleight/lib/repl/client.mjs';
import { parseTree, popupFor } from '../plugins/sleight/lib/repl/intent-verbs.mjs';

const recorded = JSON.parse(readFileSync(new URL('./fixtures/giv1-recorded-trees.json', import.meta.url), 'utf8'));
const tree = name => recorded[name].tree;
const edit = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `one recorded site for ${JSON.stringify(from.slice(0, 50))}`);
  return text.replace(from, to);
};

// A worker that speaks the client's IPC protocol and runs a scripted cell: the parent sees exactly the messages a
// compromised or buggy worker could send. Nothing here runs model code.
function scriptedWorker(script) {
  const child = new EventEmitter(), waiting = new Map();
  let nextId = 0;
  child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.connected = true;
  child.kill = () => { if (child.connected) { child.connected = false; setImmediate(() => child.emit('close', 0)); } return true; };
  const driver = (cell, method, params, extra = {}) => new Promise(resolve => {
    const id = ++nextId;
    waiting.set(id, resolve);
    child.emit('message', { type: 'driver', cell, id, method, params, ...extra });
  });
  child.send = (message, callback) => {
    callback?.();
    if (message.type === 'driver-result') { waiting.get(message.id)?.(message); waiting.delete(message.id); }
    if (message.type === 'evaluate') setImmediate(async () => {
      child.emit('message', { type: 'started', id: message.id });
      const result = await script((...args) => driver(message.id, ...args));
      child.emit('message', { type: 'result', id: message.id, result });
    });
    return true;
  };
  return child;
}
const refused = code => Object.assign(Error(code), { code, delivery: 'not-sent', retry: 'safe' });
function scriptedClient(t, script) {
  const sent = [];
  const repl = api.createReplClient({ platform: 'darwin', fullDocumentation: false, spawn: () => scriptedWorker(script),
    selectNode: () => ({ flags: new Set(['--permission', '--allow-net']) }), environment: () => ({}),
    dispatch: async (method, params) => {
      if (method === 'verbQuery') return params.kind === 'resolve' ? { handle: 'h-fill', row: 44, secure: false, sensitive: false } : { modal: null };
      sent.push([method, params.args]);
      throw refused('TARGET_CHANGED');
    } });
  t.after(() => repl.close());
  return { sent, run: () => repl.execute({ code: '1;' }) };
}
const text = result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
const fillTag = { verb: 'fill', verbId: 1, verbArgs: [44] };

test('GIV1F Neon 10: a refusal counts as a verb rung only when the parent issued its target to that verb', async t => {
  // A worker tags an ordinary click by number with a verb name and swallows its refusal. On e1e1871e5 the parent took
  // the tag and dropped the refusal from the cell's errors, so the cell ended without an error.
  const forged = scriptedClient(t, async driver => {
    await driver('click', { args: [44], windowId: '7', processStart: '1.2', readId: 1 }, fillTag);
    return { content: [{ type: 'text', text: 'fill 44 -> value set (none)' }], isError: false };
  });
  const result = await forged.run();
  assert.equal(result.isError, true, text(result));
  assert.match(result.content[0].text, /1 fill\(44\) stopped TARGET_CHANGED/);
  assert.doesNotMatch(result.content[0].text, /value set/);

  // The same tag on keyboard input of a verb the parent never answered: also no rung.
  const keys = scriptedClient(t, async driver => {
    await driver('typeText', { args: ['abc'], windowId: '7', processStart: '1.2', readId: 1 }, fillTag);
    return { content: [], isError: false };
  });
  assert.equal((await keys.run()).isError, true);

  // A handle the parent issued to another verb id of the cell is not this verb's target.
  const borrowed = scriptedClient(t, async driver => {
    await driver('verbQuery', { kind: 'resolve', method: 'setValue', args: [44], windowId: '7', processStart: '1.2', readId: 1 }, fillTag);
    await driver('click', { args: [{ handle: 'h-fill' }], windowId: '7', processStart: '1.2', readId: 1 }, { ...fillTag, verbId: 2 });
    return { content: [], isError: false };
  });
  assert.equal((await borrowed.run()).isError, true);

  // The verb's own rung: the target is the handle the parent issued to this verb, then its keyboard rung.
  const real = scriptedClient(t, async driver => {
    await driver('verbQuery', { kind: 'resolve', method: 'setValue', args: [44], windowId: '7', processStart: '1.2', readId: 1 }, fillTag);
    await driver('setValue', { args: [{ handle: 'h-fill' }, 'p10'], windowId: '7', processStart: '1.2', readId: 1 }, fillTag);
    await driver('typeText', { args: ['p10'], windowId: '7', processStart: '1.2', readId: 1 }, fillTag);
    return { content: [{ type: 'text', text: 'fill 44 -> not done: value is "" (set-value refused TARGET_CHANGED, type refused TARGET_CHANGED)' }], isError: false };
  });
  const ok = await real.run();
  assert.equal(ok.isError, false, text(ok));
  assert.deepEqual(real.sent.map(([method]) => method), ['setValue', 'typeText']);
});

test('GIV1F Neon 2a: a menu button is never an opener, so its command menu is never taken for a select list', () => {
  // Safari Region (cc-dropdown-safari, calls 2 and 3) records the BrowserView edge needed for a detached list.
  const closed = parseTree(tree('safari-region-closed'));
  const opening = tree('safari-region-open');
  const open = parseTree(opening);
  const opener = open.byNumber.get(13);
  assert.ok(opener);
  const menu = popupFor(closed, opener, open);
  assert.equal(menu?.role, 'menu', 'the recorded select list is found');
  // The same read with row 13 as a menu button (a command menu's control, like Safari's recorded row 12
  // "menu button ID: TabGroupPickerButton...") showing the same Value. On e1e1871e5 OPENER_ROLES held it.
  const command = parseTree(edit(opening,
    '13 pop up button (expanded) Region', '13 menu button (expanded) Region'));
  const commandOpener = command.byNumber.get(13);
  assert.equal(popupFor(closed, commandOpener, command), undefined);
});

test('GIV1F D12(b): Allow, Revoke, Disconnect and Disable bind the whole tree as consequential labels', async () => {
  const { compareMacElement } = await import('../plugins/sleight/lib/mac-driver/diff.mjs');
  const { consequentialWords, normalizeActionLabel } = await import('../plugins/sleight/lib/action-labels.mjs');
  // firefox-survey (as3-firefox survey-p10 G, call 7): tab button 6 relabeled; the later read changes only Email (48).
  const survey = tree('firefox-survey');
  const later = edit(survey, '48 text field (settable) Email\n', '48 text field (settable) Email, Value: a@example.com\n');
  assert.equal(compareMacElement(survey, later, 6).to, 6, 'the recorded "Close tab" follows an unrelated change');
  for (const label of ['Allow', 'Revoke', 'Disconnect', 'Disable', 'Revoke access']) {
    assert.match(normalizeActionLabel(label), consequentialWords, label);
    const from = edit(survey, '6 button Close tab\n', `6 button ${label}\n`), to = edit(later, '6 button Close tab\n', `6 button ${label}\n`);
    assert.equal(compareMacElement(from, from, 6).to, 6, label + ' unchanged');
    assert.equal(compareMacElement(from, to, 6).to, undefined, label + ' never remaps over a changed tree');
  }
});
