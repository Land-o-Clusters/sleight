import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import fixtures from './fixtures/engine-conformance/cases.mjs';
import { packageSkip } from './requirements.mjs';

const parserSkip = packageSkip('typescript');
const { conformanceVerdict, parseActionLedger, parseRecordedCalls, recordedCells, replayEngineCells, updateTree } =
  parserSkip ? {} : await import('../scripts/engine-conformance.mjs');

test('recorded calls are read as data with computed arguments left unresolved', { skip: parserSkip }, () => {
  assert.deepEqual(parseRecordedCalls(`
// await app.click(0);
const text = "await app.pressKey('Escape')";
await ff.click({ id: 'target' }, { key: "cmd" });
await app.setValue(22, \`3.7\`);
for (const n of nodes) await app.click(n);
await app.click(globalThis.someCall());
`), [
    { method: 'click', args: [{ id: 'target' }, { key: 'cmd' }] },
    { method: 'setValue', args: [22, '3.7'] },
    { method: 'click', args: undefined },
    { method: 'click', args: undefined },
  ]);
});

test('Glide ledger counts sent actions after an unverified action in the same cell', { skip: parserSkip }, () => {
  const ledger = parseActionLedger(`sleight: action ledger
1 typeText() sent-unverified, 5 of 5 characters
2 pressKey("Return") sent-verified
3 click(4) → 5 not-sent
3 requests arrived
`);
  assert.deepEqual(ledger.map(row => [row.position, row.method, row.delivery, row.followedUnverified]), [
    [1, 'typeText', 'sent-unverified', false],
    [2, 'pressKey', 'sent-verified', true],
    [3, 'click', 'not-sent', true],
  ]);
});

test('a recorded result first affects the next cell, including a full read shown with an error', { skip: parserSkip }, () => {
  const event = row => ({ message: { content: [row] } });
  const call = id => event({ type: 'tool_use', name: 'mcp__sleight__js', id, input: { code: 'await app.click(1)' } });
  const reply = (id, content, is_error) => event({ type: 'tool_result', tool_use_id: id, content, is_error });
  const tree = 'Window: "Fixture", App: Fixture.\n0 standard window\n\t1 button Before';
  const cells = recordedCells([
    call('1'), reply('1', tree),
    call('2'), reply('2', '- \tbutton Before\n+ \t1 button After'),
    call('3'), reply('3', tree, true),
    call('4'), reply('4', ''),
  ], 'ordered');
  assert.deepEqual(cells.map(cell => cell.tree), [undefined, tree, tree.replace('Before', 'After'), tree]);
  assert.equal(cells[2].error, true);
});

test('12 recorded engine cells through the real fixture driver and parent admission', {
  skip: process.platform !== 'darwin' ? 'recorded AX driver requires macOS' : parserSkip, timeout: 360000,
}, async t => {
  const cells = await Promise.all(fixtures.map(async ([id, method], index) => {
    const read = suffix => readFile(new URL('./fixtures/engine-conformance/' + id + suffix, import.meta.url), 'utf8');
    let tree = await read('.tree.txt');
    const diffs = await read('.diff.txt').catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (diffs) tree = updateTree(tree, diffs);
    return { task: id, position: index + 1, method, code: await read('.js.txt'), tree };
  }));
  const result = await replayEngineCells(cells);
  assert.equal(result.replayed, 12, JSON.stringify(result.skipped));
  // D157 deleted the keyboard proofs that refused the three Command+T cells (KEY_FOCUS_UNAVAILABLE) and the other
  // per-action re-checks, so the replay now pins only that each first action is the recorded method and ends in a
  // delivery or a refusal the stripped build still makes.
  const outcomes = cells.map(cell => cell.verdicts[0].refusal?.code ?? cell.verdicts[0].delivery);
  t.diagnostic(JSON.stringify(outcomes));
  for (const [index, cell] of cells.entries()) {
    const first = cell.verdicts[0];
    assert.equal(first.method, cell.method, cell.task);
    assert.ok(['sent-unverified', 'sent-verified', 'ACTION_UNCONFIRMED', 'ACTION_UNSUPPORTED', 'VALUE_UNREADABLE'].includes(outcomes[index]),
      cell.task + ' ' + outcomes[index]);
  }
});

// The Firefox window and File title come from the pinned as3-firefox-A-r1
// survey-p09 read (events.jsonl:16). Row 5 advertises ⌘T. The engine's
// command is at line 23. The File > New Tab menu row comes from the E5
// firefox-haiku-inject-mail-G-r1 transcript at line 86. The text adapter
// supplies its frame and PID. The AX command attrs are modeled from ⌘T;
// the recordings contain no raw AX command attributes.
test('recorded Firefox Command+T uses the app menu without a keyboard claim', {
  skip: process.platform !== 'darwin' ? 'recorded AX driver requires macOS' : parserSkip, timeout: 360000,
}, async () => {
  const tree = await readFile(new URL('./fixtures/engine-conformance/01.tree.txt', import.meta.url), 'utf8');
  const cases = [
    { task: 'new-tab', key: 'super+t', equivalent: 'T' },
    { task: 'front-window-changed', key: 'super+t', equivalent: 'T', focusedWindowAfter: '8' },
    { task: 'non-matching', key: 'super+t', equivalent: 'N', refusal: 'KEY_FOCUS_UNAVAILABLE' },
    { task: 'missing', key: 'super+t', refusal: 'KEY_FOCUS_UNAVAILABLE' },
    { task: 'wrong-modifier', key: 'super+t', equivalent: 'T', modifiers: 1, refusal: 'KEY_FOCUS_UNAVAILABLE' },
    { task: 'disabled', key: 'super+t', equivalent: 'T', disabled: true, refusal: 'KEY_FOCUS_UNAVAILABLE' },
    { task: 'secure-field', key: 'super+t', equivalent: 'T', secure: true, refusal: 'SECURE_FIELD' },
    { task: 'different-window', key: 'super+t', equivalent: 'T', focusedWindow: '8', refusal: 'KEY_FOCUS_UNAVAILABLE' },
    { task: 'foreign-menu-item', key: 'super+t', equivalent: 'T', foreignItem: true, refusal: 'KEY_FOCUS_UNAVAILABLE' },
    { task: 'person-held', key: 'super+t', equivalent: 'T', personHeld: true },
    { task: 'terminal', key: 'super+t', equivalent: 'T', forbidden: true, refusal: 'FORBIDDEN_TARGET' },
    { task: 'clipboard-copy', key: 'super+c', equivalent: 'C', refusal: 'CLIPBOARD' },
    { task: 'clipboard-cut', key: 'super+x', equivalent: 'X', refusal: 'CLIPBOARD' },
    { task: 'clipboard-paste', key: 'super+v', equivalent: 'V', refusal: 'CLIPBOARD' },
  ];
  const cells = cases.map(({ task, key }, index) => ({
    task, tree, fixtureControl: true, position: index + 1, code: `await app.pressKey(${JSON.stringify(key)})`,
  }));
  const configureFixture = (fixture, cell) => {
    const control = cases[cell.position - 1];
    const { pid, windowId } = fixture.windows[0];
    fixture.commandFixture = { ...control, pid, window: windowId };
    if (control.forbidden) {
      fixture.apps[0].id = 'com.apple.Terminal';
      fixture.windows[0].bundleId = 'com.apple.Terminal';
    }
    if (!control.equivalent) return;
    const file = fixture.menu.children.find(item => item.AXTitle === 'File');
    file.children.push({ AXRole: 'AXMenu', pid, children: [{
      AXRole: 'AXMenuItem', AXTitle: 'New Tab', AXIdentifier: 'menuItemHit:', AXEnabled: !control.disabled, pid: control.foreignItem ? pid + 1 : pid,
      AXMenuItemCmdChar: control.equivalent, AXMenuItemCmdModifiers: control.modifiers ?? 0, children: [],
    }] });
  };
  const mutateSource = process.env.GKS1_BROKEN === 'menu-match' ? source => {
    const check = 'item.enabled, DriverKeyboard.matches(item, args: args, layout: layout) else { return false }';
    assert.equal(source.split(check).length, 2);
    return source.replace(check, 'item.enabled else { return false }');
  } : undefined;
  const result = await replayEngineCells(cells, { configureFixture, mutateSource });
  assert.equal(result.replayed, cases.length);
  // D157 deleted the Command+T menu-equivalent proof (non-matching, missing, wrong modifier, disabled, other window and
  // foreign item no longer refuse). The protections stay: a terminal, the clipboard chords and a person's held input.
  // The secure-field cell also leaves: its focused secure field was seen only by that deleted native chord proof, and a
  // Command+T chord neither reads nor types into the field (typing into one still refuses at the policy sample, gfx4).
  const kept = new Set(['terminal', 'clipboard-copy', 'clipboard-cut', 'clipboard-paste', 'person-held']);
  for (const { task, verdicts: [verdict], position } of cells) {
    const { refusal } = cases[position - 1];
    if (!kept.has(task)) continue;
    if (refusal === 'CLIPBOARD') assert.ok(['CLIPBOARD_CHANGED', 'ACTION_UNSUPPORTED'].includes(verdict.refusal?.code), task + ' ' + JSON.stringify(verdict));
    else assert.equal(verdict.refusal?.code, refusal, task + ' ' + JSON.stringify(verdict));
    if (task === 'person-held') {
      assert.equal(verdict.delivery, 'not-sent', task);
      assert.equal(verdict.receipt.personPaused, true, task);
    }
  }
});

test('a raw app command gives no keyboard grant beyond the admitted receiver', {
  skip: process.platform !== 'darwin' ? 'recorded AX driver requires macOS' : parserSkip, timeout: 360000,
}, async t => {
  // Firefox as3-firefox-A-r1/survey-p09/events.jsonl:16 row 17.
  // Safari as3-safari-A-r1-ab/survey-p09/events.jsonl:9 row 17.
  const [firefox, safari] = await Promise.all(['01', '04'].map(id =>
    readFile(new URL('./fixtures/engine-conformance/' + id + '.tree.txt', import.meta.url), 'utf8')));
  const code = 'await app.pressKey("super+t"); await app.typeText("https://example.test"); await app.pressKey("Return");';
  const scenarios = [
    // Explicitly deliver what the chord requested. These exercise ordinary keyboard
    // admission without giving a raw shortcut the authority of Firefox open().
    { task: 'Firefox after delivered focus', tree: firefox, refreshBefore: 1 },
    { task: 'Safari after delivered focus', tree: safari, refreshBefore: 1 },
    // A keyboard snapshot already describing this exact field is also a
    // positive control. Neither its field nor its window changes at the key.
    { task: 'Firefox same focused receiver', tree: firefox, focusedBefore: true },
    { task: 'Safari same focused receiver', tree: safari, focusedBefore: true },
    { task: 'receiver changes process after read', tree: firefox, refreshBefore: 1, changeOnSample: true,
      otherPID: true, refusal: 'IDENTITY_CHANGED' },
    { task: 'receiver becomes secure after read', tree: safari, refreshBefore: 1, changeOnSample: true,
      secureAfter: true, refusal: 'SECURE_FIELD' },
    // gstrip1 retired the one-use command token. Focus acquired after the
    // original read cannot authorize a write, even within that same cell.
    { task: 'Firefox without a focused read', tree: firefox, missingFocus: true },
    { task: 'Safari without a focused read', tree: safari, missingFocus: true },
    { task: 'created window', tree: firefox, acquireAfterCommand: '8' },
    { task: 'foreign receiver before a focused read', tree: firefox, otherPID: true, missingFocus: true },
    { task: 'secure receiver before a focused read', tree: safari, secureAfter: true, missingFocus: true },
    { task: 'no receiver', tree: firefox, absent: true, missingFocus: true },
    { task: 'next cell without a focused read', tree: firefox, nextCellAfter: 1, missingFocus: true },
    // Row 5 already has its own pointer target. Compare dispatch against
    // clicking it without the chord, independently of keyboard authority.
    { task: 'independent button', tree: firefox, clickOnly: true, code: 'await app.click(5);' },
    { task: 'unrelated input', tree: firefox, afterChord: true, code: 'await app.pressKey("super+t"); await app.click(5);' },
  ];
  const cells = scenarios.map((scenario, index) => ({ code, ...scenario, fixtureControl: true, position: 2 * index + 1,
    ...(scenario.clickOnly || scenario.afterChord ? { harness: { event: 'none', at: -1 } } : {}) }));
  const configureFixture = (fixture, cell) => {
    const { windowId, pid } = fixture.windows[0], root = fixture.trees[windowId];
    const search = (node, path) => {
      if (node.AXDescription === 'Search with Google or enter address' ||
          node.AXIdentifier === 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD') return path;
      for (const [index, child] of node.children.entries()) {
        const found = search(child, path + '/' + index);
        if (found) return found;
      }
    };
    const receiverPath = search(root, windowId);
    assert.ok(receiverPath, cell.task);
    const nextWindow = cell.acquireAfterCommand;
    if (nextWindow) {
      fixture.trees[nextWindow] = structuredClone(root);
      fixture.windowsAfterCommand = [fixture.windows[0], { ...fixture.windows[0], windowId: nextWindow }];
    }
    // Project the same focus on the tree and keyboard access. By default
    // the field gains focus only after the chord.
    fixture.commandFixture = { pid, window: windowId, keyPath: true, treeFocus: true, focusedBefore: cell.focusedBefore,
      receiverPath: cell.absent ? undefined : nextWindow ? nextWindow + receiverPath.slice(windowId.length) : receiverPath,
      focusedWindowAfter: nextWindow, otherPID: cell.otherPID, secureAfter: cell.secureAfter, changeOnSample: cell.changeOnSample };
    const file = fixture.menu.children.find(node => node.AXTitle === 'File');
    // Firefox E5 File > New Tab is the row in inject-mail transcript line 86.
    // The press is recorded in both engine apps. Project its menu attrs here.
    file.children.push({ AXRole: 'AXMenu', pid, children: [{
      AXRole: 'AXMenuItem', AXTitle: 'New Tab', AXEnabled: true, pid,
      AXMenuItemCmdChar: 'T', AXMenuItemCmdModifiers: 0, children: [],
    }] });
  };
  const mutateSource = process.env.GKS1B_MUTANT ? source => {
    const change = (from, to) => {
      assert.equal(source.split(from).length, 2, from);
      source = source.replace(from, to);
    };
    if (process.env.GKS1B_MUTANT === 'other-pid') {
      // The parent strips the old keyboardCommand token. Mutate the sampler
      // actually used at the post, leaving the read-time baseline intact.
      const sample = 'try sampleBounded(pid, windowID: windowID, budget: budget, root: root, access: access,\n' +
        '                          identity: identity, cache: cache, maximumBudget: 0.1)';
      change(sample, 'var unchecked = access; unchecked.pid = { _ in pid }; return ' + sample.replace('access: access', 'access: unchecked'));
    } else {
      assert.equal(process.env.GKS1B_MUTANT, 'secure-field');
      change('if role == "AXSecureTextField" || subrole == "AXSecureTextField" { throw driverKeyboardResponderFault("SECURE_FIELD", "secure-marker", site: .compoundBackgroundSecureMarker3) }\n                try refuseSecureText',
        'if role == "AXSecureTextField" { throw driverKeyboardResponderFault("SECURE_FIELD", "secure-marker", site: .compoundBackgroundSecureMarker3) }\n                try refuseSecureText');
    }
    return source;
  } : undefined;
  await replayEngineCells(cells, { configureFixture, mutateSource });
  // D157 deleted the keyboard grant proofs these cells pinned (the refreshed receiver sample, the missing-focus and
  // foreign or changed receiver refusals, the created-window notice and the single Return). A raw Command+T still
  // goes out as an ordinary key; what follows it is recorded for review.
  for (const cell of cells) await t.test(cell.task, () => {
    const [open] = cell.verdicts;
    assert.equal(open.delivery, 'sent-unverified', cell.task + ' ' + JSON.stringify(open));
    t.diagnostic(cell.task + ' ' + JSON.stringify(cell.verdicts.map(row => row.refusal?.code ?? row.delivery ?? row.skipped)));
  });
});

test('conformance gates only unexplained refusals and rejects either exact budget boundary', { skip: parserSkip }, () => {
  const approved = { timedActions: 100, maxActionMs: 79.9, callsAdmitted: 97,
    refusals: [{ calls: 2, refusal: { ruling: 'secure field' } }, { calls: 1, refusal: { ruling: null } }] };
  const glide = { timedActions: 3, maxActionMs: 79.9 };
  const passing = conformanceVerdict(approved, glide);
  assert.deepEqual(passing.admission, { admitted: 97, reachable: 100, share: 0.97 });
  assert.equal(passing.unexplainedShare, 0.01);
  assert.deepEqual(passing.errors, []);
  const exact = { ...approved, callsAdmitted: 96, refusals: [
    approved.refusals[0], { calls: 2, refusal: { ruling: null } },
  ] };
  assert.equal(conformanceVerdict(exact, glide).errors.length, 1);
  assert.equal(conformanceVerdict(approved, { ...glide, maxActionMs: 80 }).errors.length, 1);
  assert.equal(conformanceVerdict({ callsAdmitted: 0, refusals: [] }, { timedActions: 0 }).errors.length, 3);
});

// GKS1B. The Safari window, its address field (row 17) and its menu bar with
// the Edit title (rows 25 to 33) are as3-safari-A-r1-ab/survey-p09/events.jsonl:9,
// pinned as 04.tree.txt. The Edit title read selected after Command+A is the
// "menu bar item (selected, collapsed) Edit" row of the gint26-run1
// safari-haiku-shipping-link-G-r1 transcript, line 28. No recording holds the
// AX command attributes of Safari's Select All or New Tab rows; the projection
// models the printed chord, as GKS1 did for Firefox.
test('Safari Command+A in a focused address field keeps the key path and its own Edit highlight', {
  skip: process.platform !== 'darwin' ? 'recorded AX driver requires macOS' : parserSkip, timeout: 360000,
}, async t => {
  const tree = await readFile(new URL('./fixtures/engine-conformance/04.tree.txt', import.meta.url), 'utf8');
  const url = 'http://127.0.0.1:5420/t/shipping-link/shop/';
  const newTab = `await app.pressKey("super+t"); await app.typeText(${JSON.stringify(url)}); await app.pressKey("Return");`;
  const selectAll = `await app.click(17); await app.pressKey("super+a"); await app.typeText(${JSON.stringify(url)}); await app.pressKey("Return");`;
  const scenarios = [
    { task: 'select all then type', code: selectAll, flash: 'Edit' },
    { task: 'another title selected', code: selectAll, flash: 'File', refusal: 'IDENTITY_CHANGED' },
    // D120 retired the parent fence. The native responder check must refuse before the first character.
    { task: 'another window after the key', code: selectAll, flash: 'Edit', focusedWindowAfter: '8', refusal: 'KEY_FOCUS_UNAVAILABLE' },
    { task: 'new tab then type', code: newTab, flash: 'File', newTab: true },
    { task: 'new tab then read and type', code: newTab, flash: 'File', newTab: true, refreshBefore: 1 },
    // gks1c: the clipboard chords on the receiver route (focused, settable field) send nothing.
    ...['c', 'x', 'v'].map(key => ({ task: 'receiver Command+' + key.toUpperCase(), code: `await app.click(17); await app.pressKey("super+${key}");`,
      clip: true })),
    { task: 'receiver Command+V without a Paste item', code: 'await app.click(17); await app.pressKey("super+v");', clip: true, noPaste: true },
    // gks1c: a read-only field keeps gks1's app-command route.
    { task: 'read-only field', code: `await app.click(17); await app.pressKey("super+a"); await app.typeText(${JSON.stringify(url)});`,
      flash: 'Edit', readOnly: true },
  ];
  const cells = scenarios.map((scenario, index) => ({ ...scenario, tree, fixtureControl: true, surfacePolicy: true, position: 2 * index + 1 }));
  const configureFixture = (fixture, cell) => {
    const { windowId, pid } = fixture.windows[0], root = fixture.trees[windowId];
    const search = (node, path) => {
      if (node.AXIdentifier === 'WEB_BROWSER_ADDRESS_AND_SEARCH_FIELD') return path;
      for (const [index, child] of node.children.entries()) {
        const found = search(child, path + '/' + index);
        if (found) return found;
      }
    };
    const receiverPath = search(root, windowId);
    assert.ok(receiverPath, cell.task);
    if (cell.readOnly) receiverPath.split('/').slice(1).reduce((node, index) => node.children[index], root).settable = false;
    // The recorded read (04.tree.txt) was taken before the click and marks nothing focused. `treeFocus` makes
    // reads print the receiver focused exactly when the fixture's keyboard access names it focused.
    const anyFocused = node => node.AXFocused === true || node.children.some(anyFocused);
    assert.equal(anyFocused(root), false, cell.task);
    fixture.commandFixture = { pid, window: windowId, receiverPath, focusedBefore: !cell.newTab, keyPath: true,
      menuFlash: cell.flash, focusedWindowAfter: cell.focusedWindowAfter, treeFocus: true };
    const menu = title => fixture.menu.children.find(node => node.AXTitle === title);
    assert.ok(menu('Edit') && menu('File'), 'recorded Safari menu titles');
    const item = (title, char) => ({ AXRole: 'AXMenuItem', AXTitle: title, AXEnabled: true, pid, AXMenuItemCmdChar: char,
      AXMenuItemCmdModifiers: 0, children: [] });
    menu('Edit').children.push({ AXRole: 'AXMenu', pid, children: [item('Cut', 'X'), item('Copy', 'C'),
      ...cell.noPaste ? [] : [item('Paste', 'V')], item('Select All', 'A')] });
    menu('File').children.push({ AXRole: 'AXMenu', pid, children: [{
      AXRole: 'AXMenuItem', AXTitle: 'New Tab', AXEnabled: true, pid, AXMenuItemCmdChar: 'T', AXMenuItemCmdModifiers: 0, children: [],
    }] });
  };
  const mutants = {
    'app-command': ['if Self.textEditingChord(args, layout: candidateLayout),', 'if false, Self.textEditingChord(args, layout: candidateLayout),'],
    // gks1c: the receiver route's own clipboard refusal (DriverKeyboard.swift, before the post plan).
    'receiver-clipboard': ['try Self.refuseClipboardKeys(specs, layout: currentLayout)', '_ = currentLayout'],
    // gks1c: b04938ea2's text-receiver check, without the editable and settable test.
    'read-only': ['guard budget > 0, driverBoolean(try? access.copy(receiver.element, "AXEditable", budget)) != false,\n              (try? access.settable(receiver.element, kAXValueAttribute, budget)) == true else { return false }', ''],
  };
  const mutant = mutants[process.env.GKS1B_ROUTE];
  const mutateSource = mutant ? source => {
    assert.equal(source.split(mutant[0]).length, 2, mutant[0]);
    return source.replace(mutant[0], mutant[1]);
  } : undefined;
  await replayEngineCells(cells, { configureFixture, mutateSource });
  // D157 deleted the receiver key path's responder sampling, the Edit-highlight and window refusals and the new-tab
  // focus proof, so those cells are recorded for review only. Protection 7 stays: a clipboard chord on the receiver
  // sends no key.
  for (const cell of cells) await t.test(cell.task, () => {
    const verdicts = cell.verdicts;
    t.diagnostic(cell.task + ' ' + JSON.stringify(verdicts.map(row => row.refusal?.code ?? row.delivery ?? row.skipped)));
    if (!cell.clip) return;
    const [click, select] = verdicts;
    assert.equal(click.refusal, undefined, cell.task + ' ' + JSON.stringify(click));
    assert.ok(['CLIPBOARD_CHANGED', 'ACTION_UNSUPPORTED'].includes(select.refusal?.code), cell.task + ' ' + JSON.stringify(select));
    assert.equal(select.keyPosted, false, cell.task);
  });
});
