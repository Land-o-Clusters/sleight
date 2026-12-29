import { addresses, slots } from './fixtures/row-addresses.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { decisions, runtimeFixture as run, window, worker } from './fixtures/operation-runtime.mjs';

const opaque = 'secure text field <redacted>';
const masked = 'text field (settable) Password, Value: ••••••, ID: member-entry';
const login = 'text field (settable) Login name, Value: fixture-retained, ID: member-entry';
const publicField = 'text field (settable) City, Value: Portland';
const page = (field, { moved, focus, url = 'https://example.test/start' } = {}) => [
  'Window: "Shop", App: Safari.', '0 standard window Shop',
  '\t1 web area Description: Shop, URL: ' + url,
  '\t\t2 text ' + 'Introduction '.repeat(40),
  '\t\t3 ' + publicField, '\t\t4 checkbox Show, Value: 0',
  ...moved ? ['\t\t5 text Updated'] : [],
  '\t\t' + (moved ? 6 : 5) + ' ' + field,
  ...focus ? ['The focused UI element is 5 ' + focus] : [],
].join('\n');
const safe = value => assert.doesNotMatch(JSON.stringify(value), /fixture-(?:retained|changed|selection)/);
function fieldRead(reply) {
  if (!reply?.text || !/^0 /m.test(reply.text)) return reply;
  const order = slots(reply.text);
  // Updated is inserted before the field. A second test appends City after it.
  if (reply.text.includes('\t5 text Updated\n\t\t6 ')) [order[5], order[6]] = [6, 5];
  return { ...reply, ...addresses(reply.text, order) };
}
const runtimeFixture = (t, options) => run(t, options, fieldRead);
const read = (state, readId, text, extra) => state.read(fieldRead({ window, readId, text, truncated: false, ...extra }));
const full = 'await app.getAXState({disableDiffing:true})';

test('a native opaque field stays hidden in the compact diff and its reconstructed row', () => {
  const state = createMacReadState();
  const show = snapshot => {
    const display = state.prepareDisplay([{ type: 'text', text: snapshot.text }], [snapshot], { compact: true });
    display.commit();
    return display.content[0].text;
  };
  const first = show(read(state, 1, page(opaque)));
  const diff = show(read(state, 2, page(login)));
  assert.match(diff, /lines changed/);
  assert.match(diff, /Login name/);
  safe(diff);
  // Login replaces the secure role at native 5. Its new public number is 6.
  const changed = diff.split('\n').find(line => line.startsWith('+ ') && line.includes('6 text field'));
  assert.ok(changed, diff);
  const expanded = first.split('\n').slice(0, -1).concat(changed.slice(2)).join('\n');
  assert.match(expanded, /City.*hidden.*\n.*\n.*Login name.*hidden/);
  safe(expanded);
  assert.ok(state.displayContext(window).believed.has(5));
});

for (const [name, before, after, code] of [
  ['opaque to ordinary full read', [opaque], login, full],
  ['masked Password to Login name', [masked], login, full],
  ['public to secure to ordinary', [publicField, opaque], login, full],
  ['changed while hidden', [opaque, opaque], login.replace('retained', 'changed'), full],
  ['worker reprint', [opaque], login, 'let tree = await app.getAXState({disableDiffing:true, emit:false}); nodeRepl.write(tree);'],
  ['decision and choices', [opaque], login, 'await app.getAXState()'],
]) test(name, worker, async t => {
  const options = { tree: page(before[0]) };
  const f = await runtimeFixture(t, options);
  safe(f.acquired.content);
  for (const field of before.slice(1)) {
    options.tree = page(field);
    const hidden = await f.js(full);
    assert.equal(hidden.isError, false);
    assert.match(JSON.stringify(hidden.content), /<redacted>/);
  }
  options.tree = page(after);
  const reply = await f.js(code);
  assert.equal(reply.isError, false, JSON.stringify(reply.content));
  assert.match(JSON.stringify(reply.content), /Login name/);
  safe(reply.content);
  assert.match(JSON.stringify(reply.content), /hidden/);
  if (name === 'decision and choices') {
    const [decision] = decisions(reply);
    assert.ok(decision.choices.some(choice => choice.n === 6));
    safe(decision);
  }
});

for (const [kind, first] of [
  ['redacted value', page('text field Value: <redacted>')],
  ['unlabeled bullets', page('text field Value: ●●●')],
  ['focus-only evidence', page('text field', { focus: opaque })],
]) test(kind + ' protects both copies', () => {
  const state = createMacReadState();
  read(state, 1, first);
  const selection = login + ', Selected text: \x60fixture-selection\x60';
  const next = read(state, 2, page(login, { focus: selection }));
  assert.doesNotMatch(next.text, /Portland/);
  safe(next.text);
  assert.match(next.text, /The focused UI element is 5 .*hidden/);
});

test('window protection survives a move, a missing walk and a helper reset', () => {
  const state = createMacReadState();
  read(state, 1, page(masked));
  read(state, 2, page(opaque).split('\n').slice(0, -1).join('\n'), { truncated: true });
  state.reset();
  const result = read(state, 1, page(login, { moved: true }));
  safe(result.text);
  // The reset has no new helper identity. Updated takes 6 and member-entry keeps 5.
  assert.match(result.text, /5 text field .*hidden/);
});

test('a secure walk with no ID protects a formerly public field through a move', () => {
  const state = createMacReadState();
  read(state, 1, page(login.replace('fixture-retained', 'public')));
  read(state, 2, page(opaque));
  safe(read(state, 3, page(login, { moved: true })).text);
});

test('an ordinary password can change while hidden, then move with its ID', worker, async t => {
  const password = login.replace('Login name', 'Password');
  const options = { tree: page(password) };
  const f = await runtimeFixture(t, options);
  safe(f.acquired.content);
  options.tree = page(password.replace('retained', 'changed'));
  safe((await f.js(full)).content);
  options.tree = page(login.replace('retained', 'changed'), { moved: true });
  const reply = await f.js(full);
  // The password field keeps 5 when Updated appears above it.
  assert.match(JSON.stringify(reply.content), /5 text field .*Login name/);
  safe(reply.content);
});

test('a raw receipt cannot restore the value on a full display or a reuse', () => {
  const state = createMacReadState();
  read(state, 1, page(opaque));
  const raw = page(login);
  const snapshot = read(state, 2, raw);
  const shown = state.prepareDisplay([{ type: 'text', text: raw }], [snapshot], { forceFull: new Set([snapshot]) });
  safe(shown.content);
  assert.match(shown.content[0].text, /Login name.*hidden/);
  shown.commit();
  assert.ok(state.displayContext(window).believed.has(5));
  assert.equal(state.nativeSnapshot(snapshot).text, raw);
  safe(read(state, 2, raw, { reused: true }).text);
  assert.throws(() => read(state, 2, snapshot.text, { reused: true }), { code: 'DRIVER_PROTOCOL' });
});

test('a name-only password hides both replaced text and retained selection', () => {
  const state = createMacReadState();
  const selected = login + ', Selected text: \x60fixture-selection\x60';
  safe(read(state, 1, page(selected.replace('Login name', 'Password'))).text);
  safe(read(state, 2, page(selected)).text);
  const replacement = selected.replace('fixture-retained', 'public replacement');
  const next = read(state, 3, page(replacement, { focus: replacement }));
  safe(next.text);
  assert.doesNotMatch(next.text, /public replacement/);
  assert.match(next.text, /Login name, Value: \[value hidden\], ID: member-entry, Selected text: \[value hidden\]/);
});

test('a position shared by another window is independent and a missing URL does not release a field', () => {
  const state = createMacReadState();
  read(state, 1, page(opaque));
  const other = { ...window, windowId: '102' };
  assert.equal(read(state, 1, page(login), { window: other }).text, page(login));
  safe(read(state, 2, page(login).replace(', URL: https://example.test/start', '')).text);
  safe(read(state, 3, page(login)).text);
});

test('never protected fields and genuinely replaced public text on another page stay readable', () => {
  const state = createMacReadState();
  assert.equal(read(state, 1, page(login)).text, page(login));
  read(state, 2, page(opaque));
  const replacement = page(login.replace('fixture-retained', 'public replacement'), { url: 'https://example.test/profile' });
  // URL text alone is not evidence of replacement. Here a verified new
  // process owns the same window number.
  const newOwner = { ...window, pid: 121, processStart: '200.5' };
  assert.equal(read(state, 3, replacement, { window: newOwner }).text, replacement);
  assert.equal(read(createMacReadState(), 1, page(login)).text, page(login));
});

// Reconstruct these numbered trees independently, applying all removals
// before the additions that may reuse their numbers.
function expand(before, diff) {
  assert.match(diff, /lines changed/);
  const rows = before.split('\n').slice(1);
  for (const line of diff.split('\n')) if (line.startsWith('- ')) {
    const n = rows.findIndex(row => row?.replace(/^(\t*)\d+ /, '$1') === line.slice(2));
    assert.ok(n >= 0, line);
    rows[n] = undefined;
  }
  for (const line of diff.split('\n')) if (line.startsWith('+ ')) {
    // These recordings replace rows in place or extend the tail. The
    // new field's public number need not equal its insertion index.
    const n = rows.indexOf(undefined);
    rows[n < 0 ? rows.length : n] = line.slice(2);
  }
  return [before.split('\n')[0], ...rows.filter(Boolean)].join('\n');
}

const grouped = (field, insert) => page(opaque).split('\n').slice(0, -1).concat(
  '\t\t5 group Account, ID: account', ...insert ? ['\t\t\t6 text Validation'] : [],
  '\t\t\t' + (insert ? 7 : 6) + ' ' + field).join('\n');
const away = url => page(opaque, { url }).split('\n').slice(0, -1).join('\n');
const noId = login.split(', ID:')[0];
const pair = (a, b) => page(a) + '\n\t\t6 ' + b;
const city = publicField + ', ID: member-entry';
const alternate = login.replace('member-entry', 'alternate');
const cases = [
  ['disappearing duplicate ID', page(masked), pair(city, login), pair(city, alternate)],
  ['second password while the first is missing', page(masked),
    pair('text Validation', alternate.replace('Login name', 'Password')), pair(masked, alternate)],
  ['first reveal moves with a new ID', page(opaque), page(login, { moved: true })],
  ['first reveal moves without an ID', page(opaque), page(noId, { moved: true })],
  ['same Account group, moved child', grouped(opaque, false), grouped(login, true)],
  ['fragment change', page(masked), page(login, { url: 'https://example.test/start#show' })],
  ['intermediate blank', page(masked), away('about:blank'), page(login)],
  ['switch away and back', page(masked), away('https://example.test/other'), page(login)],
  ['URL text alone', page(opaque), page(login, { url: 'https://example.test/profile' })],
];
for (const [name, ...sequence] of cases) {
  test(name + ' in compact and expanded output', () => {
    const state = createMacReadState();
    const snapshots = sequence.map((tree, i) => {
      const snapshot = read(state, i + 1, tree);
      const batch = state.prepareDisplay([{ type: 'text', text: snapshot.text }], [snapshot], { compact: true });
      batch.commit();
      return { tree: snapshot.text, shown: batch.content[0].text };
    });
    const { shown, tree } = snapshots.at(-1);
    const expanded = expand(snapshots.at(-2).tree, shown);
    assert.equal(expanded, tree);
    assert.match(shown, /Login name/);
    safe([shown, expanded]);
  });

  for (const [path, code] of [
    ['decision', 'await app.getAXState()'],
    ['full', full],
    ['reprint', 'const tree = await app.getAXState({disableDiffing:true,emit:false}); nodeRepl.write("copy=" + tree.split("Login name").at(-1));'],
  ]) test(name + ' in ' + path, worker, async t => {
    const options = { tree: sequence[0] };
    const f = await runtimeFixture(t, options);
    for (const middle of sequence.slice(1, -1)) {
      options.tree = middle;
      const result = await f.js(full);
      assert.equal(result.isError, false);
      assert.match(JSON.stringify(result.content), /standard window Shop/);
      safe(result.content);
    }
    options.tree = sequence.at(-1);
    const result = await f.js(code);
    assert.equal(result.isError, false, JSON.stringify(result.content));
    const output = JSON.stringify(result.content);
    assert.match(output, path === 'reprint' ? /copy=, Value:/ : /Login name/);
    if (path === 'decision') assert.ok(decisions(result)[0]?.state);
    safe(result.content);
    assert.match(output, /hidden/);
  });
}

test('an unrelated field taking the old number cannot resolve the missing field', () => {
  const state = createMacReadState();
  read(state, 1, page(opaque));
  const other = publicField + ', ID: city';
  read(state, 2, page(other));
  safe(read(state, 3, page(other) + '\n\t\t6 ' + login).text);
});

test('a returning unique ID cannot release the other fields', () => {
  const state = createMacReadState();
  read(state, 1, page(masked));
  safe(read(state, 2, page(noId, { moved: true })).text);
  const next = read(state, 3, page(login, { moved: true }) + '\n\t\t7 ' + publicField);
  safe(next.text);
  assert.match(next.text, /7 text field .*hidden/);
  assert.doesNotMatch(next.text, /Portland/);
});

test('ordinary pages stay readable without a protection event', () => {
  const state = createMacReadState();
  for (const [i, tree] of [page(publicField), page(login, { moved: true }), page(noId)].entries())
    // The new status prints as 6, above the surviving field numbered 5.
    assert.equal(read(state, i + 1, tree).text, tree.replace('5 text Updated', '6 text Updated').replace('6 text field', '5 text field'));
});

for (const kind of ['duplicate', 'partial', 'earlier duplicate']) {
  test(kind + ' ID evidence cannot establish a unique match', () => {
    const state = createMacReadState();
    const twin = '\n\t\t6 text field Member, ID: member-entry';
    read(state, 1, page(masked) + (kind === 'earlier duplicate' ? twin : ''));
    const candidate = page('text field Member, ID: member-entry') + (kind === 'duplicate' ? twin : '');
    const n = kind === 'duplicate' ? 7 : 6;
    safe(read(state, 2, candidate + '\n\t\t' + n + ' ' + noId, { truncated: kind === 'partial' }).text);
  });
}

test('an anonymous entry survives repeated reflow and a fresh focus selection', () => {
  const state = createMacReadState();
  read(state, 1, page(opaque));
  safe(read(state, 2, page(login, { moved: true })).text);
  const focused = noId + ', Selected text: \x60fixture-retained\x60';
  const moved = page(login, { moved: true }).replace('3 ' + publicField, '3 ' + focused)
    .replace('6 ' + login, '6 ' + publicField) + '\nThe focused UI element is 3 ' + focused;
  safe(read(state, 3, moved).text);
});

test('a focus-only value on an otherwise unchanged public row is uncertain', () => {
  const state = createMacReadState();
  read(state, 1, page(opaque));
  const text = page('text Updated') + '\nThe focused UI element is 3 ' + login;
  safe(read(state, 2, text).text);
});

test('a root change and helper restart alone cannot release a returning page', () => {
  const state = createMacReadState();
  read(state, 1, page(opaque), { rootGeneration: 1, helperIncarnation: 'a' });
  read(state, 2, away('about:blank'), { rootGeneration: 2, helperIncarnation: 'a' });
  state.reset();
  safe(read(state, 1, page(login), { rootGeneration: 0, helperIncarnation: 'b' }).text);
});

test('a duplicate of a newly protected ID stays masked in either order', () => {
  for (const [a, b] of [[login, masked], [masked, login]]) {
    const state = createMacReadState();
    safe(read(state, 1, page(a) + '\n\t\t6 ' + b).text);
  }
});

const selected = 'Value: fixture-retained, Selected text: \x60fixture-selection\x60';
const fields = ['text field', 'text entry area', 'search field', 'combo box', 'text area', 'search text field'];
const mixed = [
  page('heading Contact'),
  '\t\t6 text Address, Value: readable',
  '\t\t7 link Terms, Value: details',
  ...fields.map((kind, i) => '\t\t' + (8 + i) + ' ' + kind + ' (settable) ' + selected),
  'The focused UI element is 8 text field (settable) ' + selected,
].join('\n');
test('all fields hide together on the first protected walk, even when partial', () => {
  const state = createMacReadState();
  const first = mixed.replace('5 heading Contact', '5 ' + opaque);
  const check = snapshot => {
    safe(snapshot.text);
    assert.doesNotMatch(snapshot.text, /Portland/);
    assert.equal(snapshot.text.split('[value hidden]').length - 1, 1 + 2 * (fields.length + 1));
    assert.match(snapshot.text, /City, Value: \[value hidden\]/);
    assert.match(snapshot.text, /text Address, Value: readable\n\t\t7 link Terms, Value: details/);
    assert.match(snapshot.text, /checkbox Show, Value: 0/);
  };
  check(read(state, 1, first, { truncated: true }));
  const after = read(state, 2, mixed, { attributeFaults: 1 });
  check(after);
  assert.match(after.text, /heading Contact/);
  assert.equal(read(state, 1, mixed, { window: { ...window, windowId: '102' } }).text, mixed);
  assert.equal(read(createMacReadState(), 1, mixed).text, mixed);
});

test('a partial walk with only a focused field can establish and retain protection', () => {
  const state = createMacReadState();
  const partial = page('heading Contact').split('\n').slice(0, 3).join('\n') + '\nThe focused UI element is 5 ';
  read(state, 1, partial + opaque, { truncated: true });
  safe(read(state, 2, partial + 'text field ' + selected, { truncated: true }).text);
  safe(read(state, 3, mixed).text);
});

test('the transition to protection never repeats public values in diff removals', () => {
  const state = createMacReadState();
  for (const [i, tree] of [page(login), page(opaque)].entries()) {
    const snapshot = read(state, i + 1, tree);
    const batch = state.prepareDisplay([{ type: 'text', text: snapshot.text }], [snapshot], { compact: true });
    const text = batch.content[0].text;
    if (i === 0) assert.equal(text, tree);
    else {
      safe(text);
      assert.doesNotMatch(text, /Portland/);
      assert.match(text, /<redacted>/);
    }
    batch.commit();
  }
});

for (const [path, code] of [
  ['full', full], ['decision', 'await app.getAXState()'],
  ['worker reprint', 'nodeRepl.write((await app.getAXState({disableDiffing:true,emit:false})).split("City").at(-1));'],
]) test('unchanged City, selection and focus stay private in ' + path, worker, async t => {
  const options = { tree: page(opaque) };
  const f = await runtimeFixture(t, options);
  options.tree = mixed;
  const result = await f.js(code);
  assert.equal(result.isError, false);
  const text = JSON.stringify(result.content);
  safe(text);
  assert.doesNotMatch(text, /Portland/);
  assert.match(text, /hidden/);
  assert.match(text, /Contact/);
  assert.match(text, /readable/);
  assert.match(text, /Terms/);
});
