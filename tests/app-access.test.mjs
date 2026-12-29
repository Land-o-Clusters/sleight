// The one place that decides whether sleight may use an app now (app-access.mjs), on its own. The relay, both engines and the
// real list files around it are in tests/approvalcheck.test.mjs and tests/thread-approvals.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppAccess } from '../plugins/sleight/lib/app-access.mjs';
import { NOTIFICATIONS, PreapprovedApps } from '../plugins/sleight/lib/preapproved.mjs';

const EDIT = 'com.apple.TextEdit', TWIN = 'one.twin', OTHER = 'two.twin';
// Lists as the relay gets them: `rows` can change under the owner's feet, as when another process writes the file.
function setup({ rows = [], thread, blocked = [], names = { TextEdit: EDIT }, inThread = true } = {}) {
  let list, listeners = [];
  const set = apps => { const before = list?.list() ?? [], next = new PreapprovedApps({ version: 1, apps: apps.map(([app, riskLevel]) => ({ app, riskLevel })) }); list = next;
    const gone = before.filter(app => !next.list().includes(app)); if (gone.length) for (const listener of listeners) listener(gone); };
  set(rows);
  const saves = [], forgotten = [], used = [];
  const saved = { get size() { return list.size; }, list: () => list.list(), allows: (...a) => list.allows(...a), onRemoved: listener => { listeners.push(listener); } };
  const threads = thread && { source: 'thread', refresh() {}, size: thread.length, onRemoved() {}, has: (what, app, risk) => thread.some(row => row.what === what && row.app === app && row.risk === risk),
    allows: (what, app, risk, team) => thread.some(row => row.what === what && row.app === app && row.team === team), save: (...a) => { saves.push(a); }, forget: async app => { forgotten.push(app); } };
  const access = createAppAccess({ saved, threads, inThread: () => inThread, blocked: app => blocked.includes(app) && 'blocked', idOf: name => names[name] ?? (Object.values(names).includes(name) ? name : undefined) });
  return { access, set, saves, forgotten, used, note: { used: row => { used.push([row.app, row.source]); } } };
}

test('with no answer the person is asked, and a yes covers that app, tool and warning', () => {
  const { access } = setup();
  assert.deepEqual(access.may(EDIT, { risk: 'low' }), {}); assert.equal(access.empty, true);
  access.yes(EDIT, { risk: 'low' });
  assert.deepEqual(access.may(EDIT, { risk: 'low' }), { yes: true, by: 'session' });
  for (const ask of [{ what: 'drag', risk: 'low' }, { risk: 'low', warning: 'This app could be dangerous.' }, { risk: null }]) assert.deepEqual(access.may(EDIT, ask), {});
  assert.deepEqual(access.may(TWIN, { risk: 'low' }), {});
});

test('a yes covers a lower risk and never a higher or an unknown one', () => {
  const { access } = setup();
  access.yes(EDIT, { risk: 'medium' });
  for (const [risk, yes] of [['low', true], ['medium', true], ['high', undefined], [null, undefined], ['odd', undefined]]) assert.equal(access.may(EDIT, { risk }).yes, yes, String(risk));
  access.yes(TWIN, { risk: null });
  assert.equal(access.may(TWIN, { risk: null }).yes, true); assert.equal(access.may(TWIN, { risk: 'low' }).yes, undefined);
});

test('a no holds for the app and its tools until the next message, over an older yes and the Always list', () => {
  const { access, note, used } = setup({ rows: [[EDIT, 'high'], [TWIN, 'high']] });
  access.yes(EDIT, { risk: 'high' }); access.yes(EDIT, { what: 'drag', risk: 'high' }); access.no(EDIT);
  for (const ask of [{ risk: 'low' }, { risk: 'high' }, { what: 'drag', risk: 'high' }, { what: 'menu_bar', risk: 'high' }]) assert.deepEqual(access.may(EDIT, { ...ask, ...note }), { no: true });
  assert.deepEqual([access.allowed(), used], [[TWIN], []]);
  access.nextMessage();
  assert.deepEqual(access.may(EDIT, { risk: 'low' }), {}, 'the older yes is gone');
  assert.deepEqual(access.may(EDIT, { risk: 'low', ...note }), { yes: true, by: 'list', row: EDIT }, 'and the list counts again');
});

test('a yes that comes after the no is the newer answer', () => {
  const { access } = setup(); access.no(EDIT); access.yes(EDIT, { risk: 'low' });
  assert.equal(access.may(EDIT, { risk: 'low' }).yes, true); assert.deepEqual(access.allowed(), [EDIT]);
  // It counts for what it is about, and the no goes on for the rest. A typed yes names the whole app.
  for (const other of [{ risk: 'high' }, { what: 'drag', risk: 'high' }, { what: 'glide' }]) assert.equal(access.may(EDIT, other).no, true, JSON.stringify(other));
  access.yes(EDIT, { risk: 'low', typed: true }); assert.equal(access.may(EDIT, { what: 'glide' }).no, undefined);
});

test('a yes kept under a name, from before the app list was there, ends with a no to the app or its removal', () => {
  for (const end of ['no', 'removal']) {
    const names = {}, { access, set } = setup({ names, rows: [[EDIT, 'low']] }), ask = { what: 'select_window', risk: 'high' };
    access.yes('TextEdit', ask); names.TextEdit = EDIT;
    assert.equal(access.may('TextEdit', ask).yes, true, 'the list alone changes nothing');
    if (end === 'no') { access.no(EDIT); assert.deepEqual([access.may('TextEdit', ask), access.may(EDIT, ask)], [{ no: true }, { no: true }]); access.nextMessage(); }
    else set([]);
    assert.deepEqual([access.may('TextEdit', ask), access.may(EDIT, ask)], [{}, {}], end);
  }
});

test('a blocked app is refused whatever was said, and Turbo never hears of it', () => {
  const { access, note } = setup({ rows: [[EDIT, 'high']], blocked: [EDIT] });
  access.yes(EDIT, { risk: 'high' });
  assert.deepEqual(access.may(EDIT, { risk: 'low', ...note }), { no: true, blocked: 'blocked' }); assert.deepEqual(access.allowed(), []);
});

test('a removal ends every older yes at the next question, also one for a tool, and says so once', () => {
  const { access, set, note } = setup({ rows: [[EDIT, 'low'], [TWIN, 'low']] }), heard = [];
  access.onEnded((apps, removed) => heard.push([apps, removed]));
  access.yes(EDIT, { risk: 'high' }); access.yes(EDIT, { what: 'drag', risk: 'high' }); access.yes(EDIT, { once: 'a' });
  set([[TWIN, 'low']]);
  for (const ask of [{ risk: 'low' }, { what: 'drag', risk: 'high' }, { once: 'a' }]) assert.deepEqual(access.may(EDIT, { ...ask, ...note }), {});
  assert.deepEqual([heard, access.allowed()], [[[[EDIT], true]], [TWIN]]);
});

test("an app is the one macOS found, so a row or a yes under its name counts for its ID and for no other app with that name", () => {
  const names = { Twin: TWIN }, { access, note, set } = setup({ rows: [['TextEdit', 'low']], names: Object.assign(names, { TextEdit: EDIT }) });
  assert.equal(access.may(EDIT, { risk: 'low', rows: [EDIT, 'TextEdit'], ...note }).row, 'TextEdit');
  access.yes('Twin', { what: 'drag', risk: 'high' });
  assert.equal(access.may(TWIN, { what: 'drag', risk: 'high' }).yes, true);
  assert.deepEqual(access.may(OTHER, { what: 'drag', risk: 'high' }), {});
  access.yes(EDIT, { risk: 'low' }); set([]);
  assert.deepEqual(access.may(EDIT, { risk: 'low' }), {}, 'a removal of the name ends the yes to the ID');
});

test('the removal of a name that two apps share, or that no app has, ends every yes', () => {
  const { access, set } = setup({ rows: [['Twin', 'low'], [EDIT, 'low']] });
  access.yes(TWIN, { risk: 'low' }); access.yes(OTHER, { what: 'drag', risk: 'high' }); access.yes('Twin', { risk: 'low' }); access.no('com.fixture.other'); set([[EDIT, 'low']]);
  assert.deepEqual([access.may(TWIN, { risk: 'low' }), access.may(OTHER, { what: 'drag', risk: 'high' }), access.may('com.fixture.other').no], [{}, {}, true]);
});

test("a list's yes counts only once it is written down, and never for a warned app", () => {
  const { access, note, used } = setup({ rows: [[EDIT, 'high'], [NOTIFICATIONS, 'high']] });
  assert.deepEqual(access.may(EDIT, { risk: 'low' }), {});
  assert.throws(() => access.may(EDIT, { risk: 'low', used() { throw Error('disk full'); } }), /disk full/);
  assert.deepEqual(access.may(EDIT, { risk: 'low', warning: 'This app could be dangerous.', ...note }), {});
  assert.deepEqual([access.may(EDIT, { risk: 'low', ...note }).by, used.length], ['list', 1]);
  assert.deepEqual(access.may(NOTIFICATIONS, { risk: 'low', ...note }), {});
});

test("what the person allowed earlier in the T3 thread needs the same signer, and only where the question may rest on it", () => {
  const { access, note, used } = setup({ thread: [{ what: 'app', app: EDIT, risk: 'low', team: 'apple' }] });
  assert.deepEqual(access.may(EDIT, { risk: 'low', thread: false, ...note }), {});
  assert.deepEqual(access.may(EDIT, { risk: 'low', ...note }), { signer: true });
  assert.deepEqual(access.may(EDIT, { risk: 'low', team: 'ABCDE12345', ...note }), {}); assert.deepEqual(access.may(EDIT, { risk: 'low', team: null, ...note }), {});
  assert.deepEqual(access.may(EDIT, { risk: 'low', team: 'apple', ...note }), { yes: true, by: 'thread' }); assert.deepEqual(used, [[EDIT, 'thread']]);
  assert.equal(access.may(EDIT, { risk: 'low' }).by, 'session', 'and from then on it is this session\'s yes');
  assert.deepEqual(setup({ thread: [{ what: 'app', app: EDIT, risk: 'low', team: 'apple' }], inThread: false }).access.may(EDIT, { risk: 'low', team: 'apple', ...note }), {});
});

test('a yes is kept for the thread only with a signer and without a warning, and a no goes to the disk', async () => {
  const { access, saves, forgotten } = setup({ thread: [] }), team = Promise.resolve('apple');
  access.yes(EDIT, { risk: 'low' }); access.yes(EDIT, { risk: 'low', warning: 'This app could be dangerous.', team });
  assert.deepEqual(saves, []);
  access.yes(EDIT, { risk: 'low', team }); assert.deepEqual(saves.map(save => save.slice(0, 4)), [['app', EDIT, 'low', team]]);
  await access.no(EDIT); assert.deepEqual(forgotten, [EDIT]);
});

test('a yes to one request is used up, ends with the turn, and opens the app to nobody else', () => {
  const { access } = setup();
  access.yes(EDIT, { once: 'a' }); assert.deepEqual(access.allowed(), []);
  assert.deepEqual(access.may(EDIT, { risk: 'low', once: 'b' }), {});
  assert.deepEqual(access.may(EDIT, { risk: 'low', once: 'a' }), { yes: true, by: 'once' }); assert.deepEqual(access.may(EDIT, { once: 'a' }), {});
  access.yes(EDIT, { once: 'a' }); access.yes(EDIT, { risk: 'low' }); access.turnOver();
  assert.equal(access.may(EDIT, { what: 'card', once: 'a' }).yes, undefined); assert.equal(access.may(EDIT, { risk: 'low' }).yes, true, 'the session keeps its own');
});

test("Turbo is told of the app's own yes, not of a tool's", () => {
  const { access } = setup({ rows: [[TWIN, 'low']] });
  access.yes(EDIT, { what: 'drag', risk: 'high' }); assert.deepEqual(access.allowed(), [TWIN]);
  access.yes(EDIT, { risk: 'low' }); assert.deepEqual(access.allowed(), [EDIT, TWIN]);
});

test("Glide's yes is for the programs it was given for, and one that can't be used after all is dropped", () => {
  const { access } = setup(), glide = more => ({ what: 'glide', ...more });
  access.yes(EDIT, glide({ programs: ['running', 'on disk'] }));
  assert.deepEqual(access.may(EDIT, glide({ program: 'on disk' })), { yes: true, by: 'session', program: 'running' });
  assert.deepEqual(access.may(EDIT, glide({ program: 'another' })), {}); assert.deepEqual(access.may(EDIT, glide({ session: false })), {});
  assert.deepEqual(access.allowed(), [EDIT], 'Turbo hears of it');
  access.yes(EDIT, glide({ programs: ['another'] })); assert.deepEqual(access.may(EDIT, glide({ program: 'running' })), {}, 'the newer program replaces the older ones');
  access.yes(EDIT, { risk: 'low', typed: true }); access.drop(EDIT);
  assert.deepEqual([access.may(EDIT, glide()), access.may(EDIT, { risk: 'low' }).by], [{}, 'typed']);
});

test('a yes to a warned app covers the app, and a yes to the app no warning', () => {
  const { access } = setup();
  access.yes(EDIT, { risk: 'low', warning: 'This app could be dangerous.' }); assert.equal(access.may(EDIT, { risk: 'low' }).yes, true);
  assert.equal(access.may(EDIT, { risk: 'low', warning: 'Another warning.' }).yes, undefined);
  access.yes(TWIN, { risk: 'low' }); assert.equal(access.may(TWIN, { risk: 'low', warning: 'This app could be dangerous.' }).yes, undefined);
});

test('with the signer measured, a row counts only for that signer, and one without a signer is named', () => {
  const rows = new PreapprovedApps({ version: 1, apps: [{ app: EDIT, riskLevel: 'low', launchTeam: 'apple' }, { app: TWIN, riskLevel: 'low' }] });
  const access = createAppAccess({ saved: rows }), ask = team => ({ what: 'glide', risk: 'low', session: false, team, used() {} });
  assert.deepEqual([access.may(EDIT, ask('apple')).by, access.may(EDIT, ask('ABCDE12345')).by, access.may(EDIT, ask(null)).by, access.may(TWIN, ask('apple')).by], ['list', undefined, undefined, undefined]);
  assert.deepEqual([access.unsigned(EDIT), access.unsigned(TWIN)], [false, true]);
});
