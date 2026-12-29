import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { GUARD_END, GUARD_MARK, GUARD_OMIT_MARK, guardedCode, hasIdentifier, hasLabel, readCode, windowFromText, windowMatches } from '../plugins/sleight/lib/document-scope.mjs';

test('document guard setup and reuse allow browser calls when getApp is absent', async () => {
  const outputs = [];
  const cua = { getTab: async () => ({ getAXState: async () => 'browser tree' }) };
  const context = { cua, nodeRepl: { write: text => outputs.push(text) } };
  const code = 'const tab = await cua.getTab("1"); nodeRepl.write(await tab.getAXState());';
  for (const wrapped of [readCode(code), readCode(code, { reuseSetup: true }),
    guardedCode(code, undefined, undefined, undefined, { reuseSetup: true, browserCandidate: true })]) {
    await runInNewContext(`(async () => { ${wrapped} })()`, context);
  }
  assert.deepEqual(outputs, ['browser tree', 'browser tree', 'browser tree']);
  assert.equal('getApp' in cua, false);
});

test('setValue on a text area sends no modifier-only key, which the engine refuses', async () => {
  const window = { title: 'Fixture', app: 'Fixture Editor', url: null };
  const events = [];
  const raw = {
    getAXState: async () => 'Window: "Fixture", App: Fixture Editor.\n0 standard window Fixture\n\t1 text entry area (settable) ID: body\n\t2 text field (settable) ID: name',
    setValue: async (id, value) => { events.push(['write', id, value]); return 'written'; },
    pressKey: async key => events.push(['key', key]),
  };
  const context = { app: raw, cua: { getApp: async () => raw }, nodeRepl: { write() {} } };
  const result = await runInNewContext(`(async () => { ${guardedCode('const result = await app.setValue({ id: "body" }, "fixture"); await app.pressKey("super+s");', window)} return result; })()`, context);
  assert.equal(result, 'written');
  assert.deepEqual(events, [['write', 1, 'fixture'], ['key', 'super+s']]);
  events.length = 0;
  await runInNewContext(`(async () => { ${guardedCode('await app.setValue(2, "name");', window)} })()`, context);
  assert.deepEqual(events, [['write', 2, 'name']]);
});

test('headers require one exact identity, including a document URL', () => {
  assert.deepEqual(windowFromText('Window: "", App: Chess.\n0 standard window'), { title: '', app: 'Chess', url: null });
  assert.deepEqual(windowFromText('Window: "a.txt", App: TextEdit\nURL: file:///tmp/a.txt'), { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' });
  assert.deepEqual(windowFromText('Window: "a.txt", App: TextEdit.\n0 standard window a.txt, URL: file:///tmp/a.txt, Secondary Actions: Raise\n\t1 text entry area'), { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' });
  assert.equal(windowFromText('Window: "a.txt", App: TextEdit\nURL: file:///tmp/a.txt\nWindow: "b.txt", App: TextEdit\nURL: file:///tmp/b.txt'), undefined);
  assert.equal(windowFromText('Window: "a.txt", App: TextEdit\nURL: file:///tmp/a.txt\nURL: file:///tmp/b.txt'), undefined);
  const file = windowFromText('Window: "a.txt", App: TextEdit\nURL: file:///tmp/a.txt');
  assert.equal(windowMatches({ title: 'a.txt' }, file), true);
  assert.equal(windowMatches({ title: 'a.txt', url: 'file:///tmp/a.txt' }, file), true);
  assert.equal(windowMatches({ title: 'b.txt' }, file), false);
  assert.equal(windowMatches({ title: 'a.txt', url: 'file:///tmp/b.txt' }, file), false);
});

// bestbuy.com, 2026-10-11: Safari's header kept the raw inch mark in 23.8" and had no URL line.
const bestBuyHeader = 'Window: "Personal — HP 24yh 23.8" IPS LED Full HD Monitor (VGA, DVI D, HDMI) Black - Best Buy", App: Safari.\n' +
  '0 standard window Personal — HP 24yh 23.8" IPS LED Full HD Monitor (VGA, DVI D, HDMI) Black - Best Buy, ID: SafariWindow, Secondary Actions: Raise\n' +
  '\t5 HTML content Description: HP monitor, URL: bestbuy.com/product/hp-24yh/JJ86HQ9R94';
const bestBuyWindow = {
  title: 'Personal — HP 24yh 23.8" IPS LED Full HD Monitor (VGA, DVI D, HDMI) Black - Best Buy',
  app: 'Safari', url: null,
};

test('a Safari title with a raw inch mark is one window, and a different title is not', () => {
  assert.deepEqual(windowFromText(bestBuyHeader), bestBuyWindow);
  assert.equal(windowMatches(bestBuyWindow, windowFromText('Window: "Personal — Other", App: Safari.\n0 standard window Other')), false);
  assert.equal(windowFromText(bestBuyHeader + '\nWindow: "Personal — Other", App: Safari.'), undefined);
});

test('file-only guard refuses another file while cached read and cancel paths remain usable', async () => {
  const writes = [];
  const raw = { getAXState: async () => 'Window: "b.txt", App: TextEdit\nURL: file:///tmp/b.txt\n0 standard window b.txt\n\t63 button Cancel, ID: CancelButton',
    typeText: async text => writes.push(text), click: async id => writes.push(id), pressKey: async key => writes.push(key) };
  const context = { app: raw, cua: { getApp: async () => raw }, nodeRepl: { write() {} } };
  const expected = { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await assert.rejects(run(guardedCode('await app.typeText("oops")', expected, 'stopped', undefined, { fileOnly: true })), /stopped/);
  await run(guardedCode('await app.click(63); await app.pressKey("Escape");', expected, 'stopped', undefined, { fileOnly: true }));
  await run(readCode('await app.getAXState();'));
  await assert.rejects(run(guardedCode('await app.typeText("oops")', expected, 'stopped', undefined, { fileOnly: true })), /stopped/);
  assert.deepEqual(writes, [63, 'Escape']);
});

test('Escape cancellation does not depend on a successful window read', async () => {
  let cancelled = false;
  const app = { getAXState: async () => { if (!cancelled) throw new Error('unreadable dialog'); return 'Window: "Open", App: TextEdit'; },
    pressKey: async () => { cancelled = true; } };
  const code = guardedCode('await app.pressKey("Escape")', { title: 'Open', app: 'TextEdit', url: null }, 'stopped', undefined, { fileOnly: true, cancelOnly: true });
  await runInNewContext(`(async () => { ${code} })()`, { app, cua: { getApp: async () => app }, nodeRepl: { write() {} } });
  assert.equal(cancelled, true);
});

test('the advisory guard checks the cached app before mutating it', async () => {
  for (const name of ['a.txt', 'b.txt']) {
    const writes = [];
    const app = {
      getAXState: async () => `Window: "${name}", App: TextEdit\nURL: file:///tmp/${name}`,
      typeText: async value => writes.push(value),
    };
    const context = { app, cua: { getApp: async () => app }, nodeRepl: { write() {} } };
    const code = guardedCode('await app.typeText("hello")', { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' });
    const action = runInNewContext(`(async () => { ${code} })()`, context);
    if (name === 'a.txt') { await action; assert.deepEqual(writes, ['hello']); }
    else { await assert.rejects(action, /Document scope stopped/); assert.deepEqual(writes, []); }
  }
});

test('a newly acquired app handle is guarded before its first action', async () => {
  const writes = [];
  const other = { getAXState: async () => 'Window: "b.txt", App: TextEdit\nURL: file:///tmp/b.txt', typeText: async text => writes.push(text) };
  const code = guardedCode('const other = await cua.getApp("TextEdit"); await other.typeText("oops")', { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' });
  await assert.rejects(runInNewContext(`(async () => { ${code} })()`, { cua: { getApp: async () => other }, nodeRepl: { write() {} } }), /Document scope stopped/);
  assert.deepEqual(writes, []);
});

test('const and alternate handles acquired by reads still receive the action guard', async () => {
  for (const binding of ['const te', 'const app', 'let app2', 'var chess']) {
    const writes = [];
    const raw = { getAXState: async () => 'Window: "b.txt", App: TextEdit\nURL: file:///tmp/b.txt',
      typeText: async value => writes.push(value) };
    const name = binding.split(' ')[1];
    const context = { cua: { getApp: async () => raw }, nodeRepl: { write() {} } };
    const code = readCode(binding + ' = await cua.getApp("TextEdit");') + '\n' +
      guardedCode('await ' + name + '.typeText("oops")', { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' });
    await assert.rejects(runInNewContext(`(async () => { ${code} })()`, context), /Document scope stopped/);
    assert.deepEqual(writes, []);
  }
});

test('a bare acquisition restores app and a later full read lets its guard recover', async () => {
  let title = 'a.txt';
  const writes = [];
  const raw = { getAXState: async () => `Window: "${title}", App: TextEdit\nURL: file:///tmp/${title}`,
    typeText: async value => writes.push(value) };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write() {} } };
  const expected = { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' };
  await runInNewContext(`(async () => { ${readCode('await cua.getApp("TextEdit")')} })()`, context);
  title = 'b.txt';
  await assert.rejects(runInNewContext(`(async () => { ${guardedCode('await app.typeText("blocked")', expected)} })()`, context), /Document scope stopped/);
  await runInNewContext(`(async () => { ${readCode('await app.getAXState({disableDiffing:true})')} })()`, context);
  await runInNewContext(`(async () => { ${guardedCode('await app.typeText("restored")', { ...expected, title, url: 'file:///tmp/b.txt' })} })()`, context);
  assert.deepEqual(writes, ['restored']);
});

test('a bare read works after const app, and post-action state follows the acted handle', async () => {
  const outputs = [];
  const raw = title => ({ getAXState: async () => `Window: "${title}", App: TextEdit`,
    typeText: async () => {} });
  const context = { cua: { getApp: async title => raw(title) }, nodeRepl: { write: text => outputs.push(text) } };
  const code = readCode('const app = await cua.getApp("first");') + '\n' +
    readCode('let te = await cua.getApp("second");') + '\n' +
    readCode('await cua.getApp("third");') + '\n' +
    readCode('await te.getAXState({disableDiffing:true});') + '\n' +
    guardedCode('await te.typeText("x")', { title: 'second', app: 'TextEdit', url: null });
  await runInNewContext(`(async () => { ${code} })()`, context);
  assert.equal(outputs.at(-1), GUARD_MARK + 'Window: "second", App: TextEdit' + GUARD_END);
});

test("Claude's read doubles as the guard's: one engine read per read, none extra after the call", async () => {
  const outputs = [], calls = [];
  const snapshot = 'Window: "a.txt", App: TextEdit\n0 standard window a.txt\n\t3 button Target';
  const raw = { getAXState: async options => { calls.push(options); return snapshot; }, click: async () => calls.push('click') };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write: text => outputs.push(text) } };
  const window = { title: 'a.txt', app: 'TextEdit', url: null };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('await cua.getApp("TextEdit");'));
  calls.length = 0;
  await run(guardedCode('await app.getAXState(); await app.click(3); await app.getAXState();', window));
  assert.deepEqual(calls.map(c => (c === 'click' ? c : `read diff=${!c.disableDiffing} emit=${c.emit}`)),
    ['read diff=false emit=false', 'click', 'read diff=false emit=false'], 'the pre-action check reused the first read and the guard skipped its own');
  assert.equal(outputs.filter(o => o.startsWith(GUARD_MARK)).length, 2);
  calls.length = 0; outputs.length = 0;
  await run(guardedCode('await app.click(3);', window));
  assert.deepEqual(calls.map(c => (c === 'click' ? c : 'read')), ['read', 'click', 'read'], 'a new call reads before and after');
  assert.equal(outputs.length, 1);
  calls.length = 0; outputs.length = 0;
  await run(guardedCode('const s = await app.getAXState({ emit: false }); nodeRepl.write(String(s.length));', window));
  assert.equal(calls.length, 1, 'an unemitted read needs no extra read');
  assert.deepEqual(outputs, [GUARD_OMIT_MARK + snapshot + GUARD_END, String(snapshot.length)]);
});

test('a window that only gains a URL mid-call stays the same window, unless document scope or change review is on', async () => {
  let url = null;
  const raw = { getAXState: async () => `Window: "Untitled 6", App: TextEdit.\n0 standard window Untitled 6${url ? `, URL: ${url}` : ''}\n\t2 text field (settable) Body`,
    setValue: async () => { url = 'file:///tmp/Untitled%206.txt'; }, pressKey: async () => {} };
  const window = { title: 'Untitled 6', app: 'TextEdit', url: null };
  // careful: these check the read before a key, which the default skips after the first action.
  for (const [options, ok] of [[{ adoptUrl: true, careful: true }, true], [{ adoptUrl: false, careful: true }, false]]) {
    url = null;
    const context = { cua: { getApp: async () => raw }, nodeRepl: { write: () => {} } };
    const run = code => runInNewContext(`(async () => { ${code} })()`, context);
    await run(readCode('await cua.getApp("TextEdit");'));
    const done = run(guardedCode('await app.setValue(2, "x"); await app.pressKey("super+s");', window, 'stopped', undefined, options));
    if (ok) await done; else await assert.rejects(done, /stopped/);
  }
  const other = { getAXState: async () => 'Window: "Other", App: TextEdit.\n0 standard window Other, URL: file:///tmp/o.txt', pressKey: async () => {} };
  const context = { cua: { getApp: async () => other }, nodeRepl: { write: () => {} } };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('await cua.getApp("TextEdit");'));
  await assert.rejects(run(guardedCode('await app.pressKey("a");', window, 'stopped', undefined, { adoptUrl: true })), /stopped/,
    'a different title is still a different window');
});

// h2h-3, 2026-10-10: "Cannot access 'app' before initialization" when a guarded call declared
// `let app` itself, because the guard's prelude read app before that declaration.
test('a guarded call that declares app itself runs, and its app is still guarded', async () => {
  const pressed = [];
  const raw = { getAXState: async () => 'Window: "a.txt", App: TextEdit.\n0 standard window a.txt, URL: file:///tmp/a.txt', pressKey: async key => { pressed.push(key); } };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write: () => {} } };
  const window = { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' };
  await runInNewContext(`(async () => { ${readCode('await cua.getApp("TextEdit");')} })()`, context);
  for (const declaration of ['let', 'const']) {
    await runInNewContext(`(async () => { ${guardedCode(`${declaration} app = await cua.getApp("com.apple.TextEdit"); await app.pressKey("a");`, window)} })()`, context);
  }
  assert.deepEqual(pressed, ['a', 'a']);
});

test('an element given by its AX ID is found in the read before each action, even after a renumber', async () => {
  let shifted = false; const clicked = [];
  const keys = [['AllClear', 'All Clear'], ['Seven', '7'], ['Equals', '=']];
  const tree = () => ['Window: "Calculator", App: Calculator.', '0 standard window Calculator',
    ...(shifted ? [] : ['\t1 list HistoryView']),
    ...keys.map(([id, label], i) => `\t${i + (shifted ? 1 : 2)} button Description: ${label}, ID: ${id}`),
    `\t${shifted ? 4 : 5} button Description: Seven Up, ID: SevenUp`].join('\n');
  const raw = { getAXState: async () => tree(), click: async n => { clicked.push(n); shifted = true; } };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write: () => {} } };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('await cua.getApp("Calculator");'));
  const window = { title: 'Calculator', app: 'Calculator', url: null };
  await run(guardedCode('for (const id of ["AllClear", "Seven", "Equals"]) await app.click({ id });', window));
  assert.deepEqual(clicked, [2, 2, 3], 'All Clear at 2, then Seven and Equals at their new numbers');
  await assert.rejects(run(guardedCode('await app.click({ id: "Eight" });', window)), /no element with ID "Eight"/);
  clicked.length = 0;
  await run(guardedCode('await app.click({ label: "=" }); await app.click({ label: "7" });', window));
  assert.deepEqual(clicked, [3, 2], 'labels match descriptions');
  raw.getAXState = async () => tree() + '\n\t9 button Description: 7, ID: Seven';
  await assert.rejects(run(guardedCode('await app.click({ id: "Seven" });', window)), /2 elements with ID "Seven"/);
});

test('a click given a bare name finds the one element with that label, else that ID', async () => {
  // calculator-click, 2026-10-10: `calc.click("Multiply")` failed in the engine, and Claude spent two
  // calls redoing the batch.
  const clicked = [];
  const tree = ['Window: "Calculator", App: Calculator.', '0 standard window Calculator',
    '\t2 button Description: =, ID: Equals', '\t3 button Description: ×, ID: Multiply', '\t4 button Description: 7, ID: Seven'].join('\n');
  const raw = { getAXState: async () => tree, click: async n => { clicked.push(n); } };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write: () => {} } };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('await cua.getApp("Calculator");'));
  const window = { title: 'Calculator', app: 'Calculator', url: null };
  await run(guardedCode('await app.click("×"); await app.click("Multiply"); await app.click("Seven");', window));
  assert.deepEqual(clicked, [3, 3, 4], 'by label, else by ID');
  await assert.rejects(run(guardedCode('await app.click("Eight");', window)), /no element with label or ID "Eight"/);
});

test('labels match a description or a title, whole, never part of one', () => {
  assert.equal(hasLabel('button Multiply', 'Multiply'), true);
  assert.equal(hasLabel('toggle button Bold, Value: 0', 'Bold'), true);
  assert.equal(hasLabel('button Description: 7, ID: Seven', '7'), true);
  assert.equal(hasLabel('button Multiply Twice', 'Multiply'), false);
  assert.equal(hasLabel('button Description: 70, ID: X', '7'), false);
  assert.equal(hasLabel('text Description: Last Expression, Value: 7', '7'), false);
  assert.equal(hasLabel('text field (settable) Email', 'Email'), true, 'a state before the title');
  assert.equal(hasLabel('text field (settable) (focused) Email, Value: x', 'Email'), true);
  assert.equal(hasLabel('text field (settable) Emails', 'Email'), false);
  assert.equal(hasLabel('Edit', 'Edit'), true, 'a menu bar item named alone');
  assert.equal(hasLabel('Edit Mode', 'Edit'), false);
  assert.equal(hasIdentifier('button Description: Mode, ID: Mode: scientific; unitConversion: false, Secondary Actions: Raise', 'Mode: scientific; unitConversion: false'), true);
  assert.equal(hasIdentifier('button Description: 7, ID: SevenUp', 'Seven'), false);
  assert.equal(hasLabel('button Region Description: settings', 'settings'), false);
  assert.equal(hasLabel('button Region Description: settings', 'Region Description: settings'), true);
  assert.equal(hasIdentifier('button Region ID: Seven', 'Seven'), false);
  assert.equal(hasIdentifier('button ID: Seven, URL: https://example.com', 'Seven'), true);
  assert.equal(hasIdentifier('button Region, ID: Seven, Foo: bar', 'Seven'), false);
});

test('an untitled sheet the call opened in the same app passes the lease, but not document scope', async () => {
  let sheet = false; const typed = [];
  const raw = { getAXState: async () => sheet ? 'Window: "", App: TextEdit.\n0 sheet Description: Go to Folder'
    : 'Window: "a.txt", App: TextEdit.\n0 standard window a.txt', pressKey: async () => { sheet = true; }, typeText: async t => typed.push(t) };
  const window = { title: 'a.txt', app: 'TextEdit', url: null };
  for (const [options, ok] of [[{ adoptUrl: true, careful: true }, true], [{ adoptUrl: false, careful: true }, false]]) {
    sheet = false; typed.length = 0;
    const context = { cua: { getApp: async () => raw }, nodeRepl: { write: () => {} } };
    const run = code => runInNewContext(`(async () => { ${code} })()`, context);
    await run(readCode('await cua.getApp("TextEdit");'));
    const done = run(guardedCode('await app.pressKey("super+shift+g"); await app.typeText("/tmp");', window, 'stopped', undefined, options));
    if (ok) { await done; assert.deepEqual(typed, ['/tmp']); } else await assert.rejects(done, /stopped/);
  }
});

test('a batch stops when an earlier action in the call renumbers its target', async () => {
  // A second "button 8" after the shift: two elements carry the line Claude saw, so the batch stops (FT1b keeps this).
  let shifted = false, extra = true; const clicked = [];
  const tree = () => ['Window: "Calculator", App: Calculator.', '0 standard window Calculator',
    ...(shifted ? [] : ['\t1 list HistoryView']), ...['7', '8', '9'].map((k, i) => `\t${i + (shifted ? 1 : 2)} button ${k}`),
    ...(shifted && extra ? ['\t4 button 8'] : [])].join('\n');
  const raw = { getAXState: async () => tree(), click: async n => { clicked.push(n); shifted = true; } };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write: () => {} } };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('await cua.getApp("Calculator");'));
  const window = { title: 'Calculator', app: 'Calculator', url: null };
  await assert.rejects(run(guardedCode('for (const i of [2, 3, 4]) await app.click(i);', window)),
    /stopped before click\(3\).*was "button 8", now "button 9"[\s\S]*\nWindow: "Calculator", App: Calculator\.\n0 standard window Calculator\n\t1 button 7\n\t2 button 8\n\t3 button 9\n\t4 button 8$/,
    'the stop carries the read it just took, header and tree');
  assert.deepEqual(clicked, [2], 'only the first click ran');
  // Without the second one, each line Claude saw is on one element, in the same place: the batch clicks 7, 8 and 9.
  shifted = false; extra = false; clicked.length = 0;
  await run(guardedCode('for (const i of [2, 3, 4]) await app.click(i);', window));
  assert.deepEqual(clicked, [2, 2, 3]);
  clicked.length = 0;
  await run(guardedCode('await app.click(1); await app.click(1);', window));
  assert.deepEqual(clicked, [1, 1], 'an unchanged target goes through');
});

test('a lease stop for a retitled window carries the header it read, except under document scope', async () => {
  // Chess renames its window when a game starts, on each move and on save (2026-10-08).
  let title = 'Game 2 (White to Move)';
  const raw = { getAXState: async () => `Window: "${title}", App: Chess.\n0 standard window ${title}\n\t1 button e2`,
    click: async () => { title = 'Game 2 (Black to Move)'; } };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write: () => {} } };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('await cua.getApp("Chess");'));
  const window = { title: 'Game 2 (White to Move)', app: 'Chess', url: null };
  const reason = 'Input lease stopped this action: window or URL changed. Read the intended window again before acting.';
  await assert.rejects(run(guardedCode('await app.click(1); await app.click(1);', window, reason, undefined, { adoptUrl: true })),
    /window or URL changed[\s\S]*\nWindow: "Game 2 \(Black to Move\)", App: Chess\.\n0 standard window Game 2 \(Black to Move\)\n\t1 button e2$/);
  title = 'Game 2 (White to Move)';
  await assert.rejects(run(guardedCode('await app.click(1); await app.click(1);', window, undefined, undefined, {})),
    error => /Document scope stopped/.test(error.message) && !/\nWindow: /.test(error.message), 'document scope keeps the plain stop');
});

test('an un-awaited action that fails leaves no unhandled rejection, and the call says it failed', async () => {
  const output = [], unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const app = { getAXState: async () => 'Window: "a.txt", App: TextEdit\nURL: file:///tmp/a.txt\n0 standard window a.txt\n\t9 button Target',
      click: async () => { throw new Error('element 9 is gone'); }, pressKey: async () => {} };
    const code = guardedCode('app.click(9); await new Promise(r => setTimeout(r, 5)); await app.pressKey("a");', { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' });
    await runInNewContext(`(async () => { ${code} })()`, { app, cua: { getApp: async () => app }, setTimeout, nodeRepl: { write: text => output.push(text) } });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(unhandled, []);
    assert.match(output.join(''), /an action in this call failed.*click: element 9 is gone/);
    // An awaited failure still throws to the caller.
    const awaited = guardedCode('await app.click(9);', { title: 'a.txt', app: 'TextEdit', url: 'file:///tmp/a.txt' });
    await assert.rejects(runInNewContext(`(async () => { ${awaited} })()`, { app, cua: { getApp: async () => app }, nodeRepl: { write() {} } }), /element 9 is gone/);
  } finally { process.off('unhandledRejection', onUnhandled); }
});

for (const stale of [
  { title: 'Other', app: 'Other Editor', url: null },
  { title: 'report.txt', app: 'Fixture Editor', url: 'file:///b/report.txt' },
]) test(`acquisition prior belongs only to its handle, not a stale ${stale.app} handle`, async () => {
  const expected = { title: 'report.txt', app: 'Fixture Editor', url: 'file:///a/report.txt' };
  const tree = window => `Window: "${window.title}", App: ${window.app}.\n0 standard window${window.url ? `, URL: ${window.url}` : ''}`;
  const inputs = [];
  const raw = window => ({ getAXState: async () => tree(window), pressKey: async key => inputs.push(key) });
  const apps = { stale: raw(stale), selected: raw(expected) };
  const context = { cua: { getApp: async name => apps[name] }, nodeRepl: { write() {} } };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('globalThis.app = await cua.getApp("stale");'));
  await run(readCode('globalThis.editor = await cua.getApp("selected");'));
  await assert.rejects(run(guardedCode('await app.pressKey("Super+C");', expected, 'stopped', undefined,
    { adoptUrl: true, firstOff: true, focused: true, prior: { text: tree(expected), windows: null } })), /stopped/);
  assert.deepEqual(inputs, []);
});

test('two aliases of the acquired handle may reuse its prior read', async () => {
  const expected = { title: 'report.txt', app: 'Fixture Editor', url: null };
  const text = 'Window: "report.txt", App: Fixture Editor.\n0 standard window';
  const inputs = [];
  let reads = 0;
  const raw = { getAXState: async () => { reads++; return text; }, pressKey: async key => inputs.push(key) };
  const context = { cua: { getApp: async () => raw }, nodeRepl: { write() {} } };
  const run = code => runInNewContext(`(async () => { ${code} })()`, context);
  await run(readCode('globalThis.app = await cua.getApp("fixture");'));
  await run(readCode('globalThis.editor = await cua.getApp("fixture");'));
  await run(guardedCode('await app.pressKey("Super+C");', expected, 'stopped', undefined,
    { prior: { text, windows: null } }));
  assert.deepEqual(inputs, ['Super+C']);
  assert.equal(reads, 1, 'only the post-action read is needed for the same proxy');
});
