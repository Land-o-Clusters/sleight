// An app's yes and no, seen from outside: the shipped relay and Glide's shipped runtime on list files of their real kind, with
// the engine, the native helper and the person as data. Each story crosses a border between two places that keep an answer:
// the call's turn, a new process, a removal by another process, another chat, another app with the same name.
import './fixtures/ordinary-user.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { allowCommand } from '../plugins/sleight/lib/launch.mjs';
import { NOTIFICATIONS, addPreapproved, listPreapproved, livePreapproved, loadPreapproved, preapprovedFile, removeAllPreapproved, removePreapproved, storedApps } from '../plugins/sleight/lib/preapproved.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { threadApprovals } from '../plugins/sleight/lib/thread-approvals.mjs';
import { card, consent, modMessage, offered, session, tick } from './fixtures/approval-session.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';

const EDIT = 'com.apple.TextEdit', TEXTEDIT = { app: EDIT, name: 'TextEdit' };
const ONE = { app: 'one.twin', name: 'Twin' }, TWO = { app: 'two.twin', name: 'Twin' };
const apps = [{ id: EDIT, name: 'TextEdit', path: '/System/Applications/TextEdit.app' }, { id: 'one.twin', name: 'Twin', path: '/Applications/Twin.app' },
  { id: 'two.twin', name: 'Twin', path: '/Applications/Twin 2.app' }];
const homeOf = t => registerTemp(t, trackTemp(fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'sleight-yesno-')))));
const until = async (done, what) => { for (let n = 0; !done(); n++) { assert.ok(n < 1000, what); await new Promise(resolve => setTimeout(resolve, 5)); } };
const THREADS = ['a', 'b'].map(end => '019a0000-0000-7000-8000-00000000000' + end);

// The person's two kinds of list, as another process sees them too.
const always = home => { const file = preapprovedFile(home), load = () => loadPreapproved(fs, { file }); return livePreapproved(load(), { file, load }); };
const thread = (home, n = 0, signer = async () => 'apple') => {
  const list = threadApprovals({ env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', CLAUDE_CODE_SESSION_ID: THREADS[n] }, home, signer }), work = [];
  for (const name of ['save', 'forget']) { const real = list[name]; list[name] = (...args) => { const done = real(...args); work.push(done); return done; }; }
  return Object.assign(list, { settled: async () => { await tick(); await Promise.all(work); await tick(); } });
};
const save = (home, app, risk = 'high') => { fs.mkdirSync(dirname(preapprovedFile(home)), { recursive: true, mode: 0o700 }); addPreapproved(app, risk, { home, launchTeam: 'apple' }); };

// ---- the ChatGPT engine -------------------------------------------------------------------------------------------------
const HOSTS = { T3: { hostShowsForms: true }, terminal: { panel: true, idleSeconds: 0 } };
// A chat is one process of sleight. Another chat, or the same one started again, is another call on the same home.
function chat(t, home, host = 'terminal', { n, signer, ...options } = {}) {
  const threads = host === 'T3' ? thread(home, n, signer) : undefined;
  const h = session(t, { apps, preapproved: always(home), threadApprovals: threads, ...HOSTS[host], ...options });
  let count = 0;
  // One request of the engine, in a call of its own or in the one that runs. Resolves when it is answered or a question opens.
  const ask = async (shape = TEXTEDIT, call) => {
    const id = `card-${++count}`, before = offered(h);
    if (!call) h.js('call-' + id);
    await tick(); h.engine(card(id, shape));
    await until(() => h.action(id) || offered(h) > before, 'an answer or a question');
    return { id, asked: offered(h) > before, get action() { return h.action(id); } };
  };
  return { ...h, ask, threads, allow: async shape => { const asked = await ask(shape); assert.ok(asked.asked); await h.answer(offered(h) - 1); await threads?.settled(); return asked; },
    refuse: async shape => { const asked = await ask(shape); assert.ok(asked.asked); await h.answer(offered(h) - 1, 'decline'); await threads?.settled(); return asked; } };
}

for (const host of ['T3', 'terminal']) {
  test(`${host}: a yes that comes after its call has ended counts for the next message, and is one question`, async t => {
    const h = chat(t, homeOf(t), host), next = await modMessage(h), first = await h.ask();
    assert.ok(first.asked);
    h.engine({ id: 'call-' + first.id, result: { content: [] } }); await tick();
    await h.answer(0); await next();
    assert.deepEqual([(await h.ask()).action, offered(h)], ['accept', 1]);
  });
  test(`${host}: a removal in the middle of a call is heard at the call's next step`, async t => {
    const home = homeOf(t); save(home, EDIT);
    const h = chat(t, home, host);
    assert.deepEqual([(await h.ask()).action, (await h.ask(TEXTEDIT, 'same')).action, offered(h)], ['accept', 'accept', 0]);
    removePreapproved(EDIT, { home });
    const after = await h.ask(TEXTEDIT, 'same');
    assert.deepEqual([after.asked, after.action], [true, undefined]);
  });
  test(`${host}: a no in one chat leaves the yes of another alone`, async t => {
    const home = homeOf(t), first = chat(t, home, host), second = chat(t, home, host, { n: 1 });
    await first.allow(); await second.allow();
    await first.refuse({ ...TEXTEDIT, risk: 'high' });
    assert.equal((await second.ask()).action, 'accept');
  });
  test(`${host}: a yes to one of two apps with one name isn't a yes to the other`, async t => {
    const h = chat(t, homeOf(t), host);
    await h.allow(ONE);
    assert.equal((await h.ask(ONE)).action, 'accept'); assert.ok((await h.ask(TWO)).asked);
  });
  test(`${host}: a no to one of them leaves the other's yes alone`, async t => {
    const h = chat(t, homeOf(t), host);
    await h.allow(ONE); await h.refuse(TWO);
    assert.equal((await h.ask(ONE)).action, 'accept');
  });
}

test('T3: after a no the same thread asks in its next process, and another thread keeps its yes', async t => {
  const home = homeOf(t), first = chat(t, home, 'T3'), second = chat(t, home, 'T3', { n: 1 });
  await first.allow(); await second.allow(); await first.refuse({ ...TEXTEDIT, risk: 'high' });
  assert.ok((await chat(t, home, 'T3').ask()).asked);
  assert.equal((await chat(t, home, 'T3', { n: 1 }).ask()).action, 'accept');
});
test('terminal: a new process knows the Always list and no session yes', async t => {
  const home = homeOf(t), first = chat(t, home); save(home, 'one.twin'); await first.allow();
  const next = chat(t, home);
  assert.equal((await next.ask(ONE)).action, 'accept'); assert.ok((await next.ask()).asked);
});
test('only the next message ends a no, and then the older saved yes counts again', async t => {
  const home = homeOf(t); save(home, EDIT, 'low');
  const h = chat(t, home), next = await modMessage(h);
  await h.refuse({ ...TEXTEDIT, risk: 'high' }); await next();
  assert.equal((await h.ask()).action, 'accept');
});

// A tool names the app as Claude wrote it, and macOS says which app that is right now.
const drag = found => consent(() => [['drag', 'Twin'], 'Allow drag?', { appId: Promise.resolve(found.id), grant: found.grant = {} }]);
for (const host of ['T3', 'terminal']) test(`${host}: a drag's yes is for the app macOS found, also when another one of that name runs next`, async t => {
  const found = { id: 'one.twin' }, h = chat(t, homeOf(t), host, { localTools: drag(found) });
  h.tool(10); await until(() => offered(h), 'the question'); await h.answer(0); await h.threads?.settled();
  assert.deepEqual([h.text(10), found.grant.appId], ['sent', 'one.twin'], 'the first time too');
  h.tool(11); await until(() => h.text(11) || offered(h) > 1, 'the same app again');
  assert.deepEqual([h.text(11), offered(h), found.grant.appId], ['sent', 1, 'one.twin'], 'the tool may act on that app only');
  found.id = 'two.twin';
  h.tool(12); await until(() => h.text(12) || offered(h) > 1, 'the other app');
  assert.deepEqual([h.text(12), offered(h)], [undefined, 2]);
});
for (const host of ['T3', 'terminal']) test(`${host}: a no ends the older yes until the next message, the saved one too`, async t => {
  for (const saved of [false, true]) {
    const home = homeOf(t); if (saved) save(home, EDIT, 'low');
    const h = chat(t, home, host); if (!saved) await h.allow();
    await h.refuse({ ...TEXTEDIT, risk: 'high' });
    const before = offered(h), after = await h.ask();
    assert.deepEqual([after.action, offered(h)], ['decline', before], saved ? 'saved' : 'this session');
  }
});

test('away: two apps of one name get a question each', async t => {
  const found = { id: 'one.twin' }, h = chat(t, homeOf(t), 'terminal', { idleSeconds: 600, localTools: consent(() => [['drag', 'Twin'], 'Allow drag?', { appId: found.id, grant: {} }]) });
  h.tool(10); await until(() => h.text(10), 'the away reply'); assert.equal(offered(h), 1);
  h.tool(11); await until(() => h.text(11), 'the same app'); assert.equal(offered(h), 1);
  found.id = 'two.twin'; h.tool(12); await until(() => h.text(12), 'the other app'); assert.equal(offered(h), 2);
});
test('a menu bar item whose app macOS does not find asks once', async t => {
  const h = chat(t, homeOf(t), 'terminal', { localTools: consent(() => [['menu_bar', 'Clock'], 'Allow it?', { appId: undefined, grant: {} }]) });
  h.tool(10); await until(() => offered(h), 'the question'); await h.answer(0); assert.equal(h.text(10), 'sent');
  h.tool(11); await until(() => h.text(11) || offered(h) > 1, 'an answer'); assert.deepEqual([h.text(11), offered(h)], ['sent', 1]);
});
for (const no of [false, true]) test('T3: two yeses after a no, given while the signer is measured, ' + (no ? 'end with a new no' : 'both last'), async t => {
  const home = homeOf(t), signer = Promise.withResolvers(), found = { id: 'one.twin' }, h = chat(t, home, 'T3', { signer: () => signer.promise, localTools: drag(found) }), next = await modMessage(h);
  await h.refuse(ONE); await next();
  const asked = await h.ask(ONE); assert.ok(asked.asked); await h.answer(offered(h) - 1); assert.equal(asked.action, 'accept');
  const before = offered(h); h.tool(10); await until(() => offered(h) > before, 'the drag asks'); await h.answer(offered(h) - 1); assert.equal(h.text(10), 'sent');
  if (no) { await h.ask({ ...ONE, risk: 'high' }); await h.answer(offered(h) - 1, 'decline'); }
  signer.resolve('apple'); await h.threads.settled();
  const later = chat(t, home, 'T3', { localTools: drag(found) });
  assert.equal((await later.ask(ONE)).asked, no); if (no) return;
  later.tool(10); await until(() => later.text(10) || offered(later), 'the drag'); assert.deepEqual([later.text(10), offered(later)], ['sent', 0]);
});
// open_file with a running app: the relay reads the window next, and opens the file again if that isn't the file.
const LEASE = { acquire: () => 'lease', renew() {}, release() {}, close() {} };
test('ChatGPT engine: an approved open_file opens nothing after a no to the app', async t => {
  const reopened = [], h = chat(t, homeOf(t), 'terminal', { openFast: true, inputLease: LEASE, localTools: { tools: [{ name: 'open_file', inputSchema: { type: 'object' } }],
    target: async () => ({ appId: EDIT, app: 'TextEdit' }), reopen: async (...args) => { reopened.push(args); }, call: async (_name, _args, approve) => {
      assert.equal(await approve(['open_file', 'TextEdit'], 'Allow?', { appId: EDIT, grant: {} }), true);
      return { content: [{ type: 'text', text: 'Opened.' }], _meta: { 'sleight/openedApp': EDIT, 'sleight/openedFile': { path: '/tmp/note.txt', real: '/tmp/note.txt', size: 5, lazy: true } } }; } } });
  h.tool(10, 'open_file', { app: 'TextEdit', path: '/tmp/note.txt' }); await until(() => h.cards.length === 1, 'the question about the file'); await h.answer(0);
  const read = () => h.server.find(row => row.method === 'tools/call' && row.params.name === 'js'); await until(read, 'the read');
  h.engine(card('app', TEXTEDIT)); await until(() => h.cards.length === 2, 'the question about the app'); await h.answer(1, 'decline');
  h.engine({ id: read().id, result: { isError: true, content: [{ type: 'text', text: 'The user declined.' }] } });
  await until(() => h.text(10), 'the reply'); assert.deepEqual(reopened, []);
});
for (const end of ['a removal', 'a no', 'nothing']) test(`ChatGPT engine: an allowed tool that is still getting ready stops after ${end}`, async t => {
  const home = homeOf(t), ready = Promise.withResolvers(); save(home, EDIT); let acted = 0;
  const h = chat(t, home, 'terminal', { localTools: { tools: [{ name: 'fixture', inputSchema: { type: 'object' } }], call: async (_name, _args, approve, _run, _target, _prepared, { current }) => {
    assert.equal(await approve(['drag', 'TextEdit'], 'Allow drag?', { appId: EDIT, grant: {} }), true);
    await ready.promise; current(); acted++; return { content: [{ type: 'text', text: 'Dragged.' }] }; } } });
  h.tool(10, 'fixture', { app: 'TextEdit' }); await tick(); assert.equal(offered(h), 0);
  if (end === 'a removal') removePreapproved(EDIT, { home, known: apps });
  if (end === 'a no') h.relay.access.no(EDIT);
  ready.resolve(); await until(() => h.client.some(row => row.id === 10 && (row.result || row.error)), 'the reply');
  const reply = JSON.stringify(h.client.find(row => row.id === 10));
  if (end === 'nothing') { assert.equal(acted, 1); assert.match(reply, /Dragged/); } else { assert.equal(acted, 0); assert.match(reply, /may not use TextEdit now/); }
});
test('a name that no installed app has ends every yes when it goes off the list, and an ID in another case ends its own', async t => {
  for (const [row, known, other] of [['Gone App', apps, true], ['TextEdit', [], true], ['COM.apple.TEXTEDIT', [], false]]) {
    const home = homeOf(t), h = chat(t, home); await h.allow(); await h.allow(ONE);
    save(home, row); removePreapproved(row, { home, known });
    const twin = await h.ask(ONE); assert.equal(twin.asked, other, row); if (twin.asked) await h.answer(offered(h) - 1, 'cancel');
    assert.ok((await h.ask()).asked, row);
  }
});

// ---- the lists ----------------------------------------------------------------------------------------------------------
test('"Removed" is said only when no other spelling of the app is left', t => {
  const known = [{ id: EDIT, name: 'TextEdit', names: ['TextEdit'] }], remove = (home, app) => {
    const said = [], code = allowCommand(['allow', 'remove', app], { known, out: text => said.push(text), remove: (name, options) => removePreapproved(name, { ...options, home }), rows: () => storedApps({ home }) });
    return { code, said: said.join('') };
  };
  for (const [first, ...left] of [['TextEdit', 'textedit'], ['textedit', 'TextEdit.app'], [EDIT, 'TextEdit'], ['TextEdit', EDIT]]) {
    const home = homeOf(t); for (const row of [first, ...left]) save(home, row);
    const { code, said } = remove(home, first);
    assert.deepEqual([code, /still allowed as another entry/.test(said), said.includes('allow remove ' + left[0])], [1, true, true], `${first}: ${said}`);
    assert.match(remove(home, left[0]).said, /^Removed /); assert.deepEqual(listPreapproved({ home }), []);
  }
});
test("a removal of one app while another's signer is measured leaves that one's yes and its older rows alone", async t => {
  const home = homeOf(t), signer = Promise.withResolvers(), before = chat(t, home, 'T3');
  await before.allow(); await before.allow(TWO);
  const h = chat(t, home, 'T3', { signer: () => signer.promise }), asked = await h.ask({ ...TWO, risk: 'high' });
  await h.answer(0); assert.equal(asked.action, 'accept');
  removePreapproved(EDIT, { home }); signer.resolve('apple'); await h.threads.settled();
  const next = chat(t, home, 'T3');
  assert.equal((await next.ask({ ...TWO, risk: 'high' })).action, 'accept'); assert.ok((await next.ask()).asked, 'the removed one asks');
});
test('a removal of the app whose signer is being measured wins, also with another removal after it', async t => {
  const home = homeOf(t), signer = Promise.withResolvers(), h = chat(t, home, 'T3', { signer: () => signer.promise });
  await h.ask(); await h.answer(0);
  removePreapproved(EDIT, { home }); removePreapproved('one.twin', { home }); signer.resolve('apple'); await h.threads.settled();
  assert.ok((await chat(t, home, 'T3').ask()).asked);
});

// Chat A has a yes for the session only. Chat B saves the app and takes it off again, and A looks at nothing in between.
const elsewhere = (home, row = EDIT) => { save(home, row === 'all' ? EDIT : row); if (row === 'all') removeAllPreapproved({ home }); else removePreapproved(row, { home, known: apps }); };
for (const row of [EDIT, 'textedit', 'COM.apple.TextEdit', 'all']) test(`a removal of ${row} ends a session's yes even if this chat never saw the row`, async t => {
  const home = homeOf(t), h = chat(t, home); await h.allow(); await h.allow(ONE);
  elsewhere(home, row);
  const other = await h.ask(ONE); assert.equal(other.asked, row === 'all', 'the other app');
  if (other.asked) await h.answer(offered(h) - 1, 'cancel'); // one card at a time
  assert.ok((await h.ask()).asked);
  await h.answer(offered(h) - 1); assert.equal((await h.ask()).action, 'accept', 'a yes after the removal counts');
});
test("an app's name taken off the list ends the yes whose signer is still being measured, in this chat and after a restart", async t => {
  const home = homeOf(t), signer = Promise.withResolvers(); save(home, 'TextEdit');
  const h = chat(t, home, 'T3', { signer: () => signer.promise }), asked = await h.ask();
  assert.ok(asked.asked, 'the row is a name and the card has the ID'); await h.answer(0); assert.equal(asked.action, 'accept');
  const said = []; allowCommand(['allow', 'remove', 'TextEdit'], { known: apps, out: text => said.push(text), remove: (name, options) => removePreapproved(name, { ...options, home }), rows: () => storedApps({ home }) });
  assert.match(said.join(''), /^Removed TextEdit/);
  signer.resolve('apple'); await h.threads.settled(); // the chat is idle: nobody asks it anything before the yes is saved
  assert.ok((await chat(t, home, 'T3').ask()).asked, 'after a restart'); assert.ok((await h.ask()).asked, 'and here');
});
test("a removal that can't write a damaged list says so, and still ends the yes in other chats", async t => {
  const home = homeOf(t), h = chat(t, home); await h.allow(); save(home, 'one.twin');
  fs.writeFileSync(preapprovedFile(home), 'damaged', { mode: 0o600 });
  assert.equal((await h.ask()).action, 'accept', 'the damage alone ends no session yes');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.throws(() => removePreapproved(EDIT, { home })); assert.equal(fs.readFileSync(preapprovedFile(home), 'utf8'), 'damaged');
  assert.ok((await h.ask()).asked);
});
test("a T3 thread's row goes word for word, also if another app goes by that name", async t => {
  const home = homeOf(t); await chat(t, home, 'T3').allow(ONE);
  assert.equal(removePreapproved('one.twin', { home, known: [{ id: 'com.example.other', name: 'one.twin' }] }), true); assert.deepEqual(storedApps({ home }), []);
});
test("neither a name that is no row nor the notifications' row ends an app's yes", async t => {
  const home = homeOf(t), h = chat(t, home); await h.allow();
  assert.equal(removePreapproved('TextEdit', { home }), false); assert.equal((await h.ask()).action, 'accept');
  addPreapproved(NOTIFICATIONS, 'high', { home, notifications: true }); assert.equal((await h.ask()).action, 'accept');
  removePreapproved(NOTIFICATIONS, { home }); assert.equal((await h.ask()).action, 'accept'); assert.equal(offered(h), 1);
});
for (const host of ['terminal', 'T3']) test(`${host}: a command that says "nothing changed" leaves the yes alone, also one that is still being saved`, async t => {
  for (const spelling of ['TextEdit.app', 'COM.apple.textedit', 'TextEdit']) {
    const home = homeOf(t), signer = Promise.withResolvers(), h = chat(t, home, host, { signer: () => signer.promise });
    await h.ask(); await h.answer(0);
    const said = []; allowCommand(['allow', 'remove', spelling], { known: apps, out: text => said.push(text), remove: (name, options) => removePreapproved(name, { ...options, home }), rows: () => storedApps({ home }) });
    assert.match(said.join(''), /nothing changed/, spelling);
    signer.resolve('apple'); await h.threads?.settled();
    assert.deepEqual([(await h.ask()).action, offered(h)], ['accept', 1], spelling);
    if (host === 'T3') assert.equal((await chat(t, home, 'T3').ask()).asked, false, 'and after a restart');
  }
});

// ---- Glide --------------------------------------------------------------------------------------------------------------
const glide = { skip: replWorkerSkip, timeout: 30000 };
const OPEN = 'var app = await cua.getApp("TextEdit");', PHONE_YES = { action: 'accept', content: { decision: 'Allow' } }, PHONE_NO = { action: 'accept', content: { decision: "Don't allow" } };
const forms = f => f.notices.filter(row => row.method === 'elicitation/create');
// The Mac's card and the phone's form stay open until the story answers them.
async function glideChat(t, home, { n = 0, t3 = true, forms: elicits = true, prompt, ...options } = {}) {
  const macs = [], env = process.env.CLAUDE_CODE_ENTRYPOINT, asks = process.env.SLEIGHT_APPROVAL_PROMPT, threads = t3 ? thread(home, n) : undefined;
  process.env.CLAUDE_CODE_ENTRYPOINT = t3 ? 't3-code' : 'cli'; if (prompt) process.env.SLEIGHT_APPROVAL_PROMPT = prompt;
  let f;
  try {
    f = await parityRuntime(t, { capabilities: elicits ? { elicitation: {} } : {}, approvalStorage: { load: () => loadPreapproved(fs, { file: preapprovedFile(home) }), live: () => always(home), add: async () => {} },
      ask: (...args) => new Promise(answer => macs.push({ args, answer })),
      runtimeFactory: given => runOwnRuntime({ ...given, threadApprovals: threads }),
      relayOptions: { remoteApprovals: { presence: async () => ({ idleSeconds: 999, locked: false }), catalog: async () => ({ apps, defaults: {} }) } }, ...options });
  } finally { if (env === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT; else process.env.CLAUDE_CODE_ENTRYPOINT = env; if (asks === undefined) delete process.env.SLEIGHT_APPROVAL_PROMPT; else process.env.SLEIGHT_APPROVAL_PROMPT = asks; }
  const phone = async (row, result) => { f.send({ jsonrpc: '2.0', id: row.id, result }); await tick(); };
  return { ...f, macs, threads, phone, start: (code = OPEN) => f.call('js', { code, timeout_ms: 8000 }).then(reply => plain(reply.result)),
    next: () => f.call('turn_ended', { hook_event_name: 'Stop' }, MOD_META), asked: () => macs.length + forms(f).length };
}
const OPENED = /standard window/, DECLINED = /declined/i;
const both = async f => { const before = [f.macs.length, forms(f).length]; const call = f.start(); await until(() => f.macs.length > before[0] && forms(f).length > before[1], 'the card on the Mac and the form on the phone'); return { call, mac: f.macs.at(-1), form: forms(f).at(-1) }; };

for (const [yes, first] of [[true, 'phone'], [true, 'Mac'], [false, 'phone'], [false, 'Mac']])
  test(`Glide in T3: ${first} first with a ${yes ? 'yes' : 'no'}, and the opposite answer from the other side changes nothing`, glide, async t => {
    const home = homeOf(t), f = await glideChat(t, home), { call, mac, form } = await both(f);
    const say = { phone: answer => f.phone(form, answer ? PHONE_YES : PHONE_NO), Mac: async answer => { mac.answer(answer ? 'accept' : 'decline'); await tick(); } };
    await say[first](yes); assert.match(await call, yes ? OPENED : DECLINED);
    await say[first === 'phone' ? 'Mac' : 'phone'](!yes); await f.threads.settled();
    if (first === 'Mac') assert.ok(f.notices.some(row => row.method === 'notifications/cancelled' && row.params.requestId === form.id), "the phone's form is withdrawn");
    assert.match(await f.start(), yes ? OPENED : DECLINED); assert.equal(f.asked(), 2, 'nobody is asked again');
    await f.next();
    if (yes) { assert.match(await f.start(), OPENED); assert.equal(f.asked(), 2); }
    else { const again = await both(f); await f.phone(again.form, PHONE_YES); assert.match(await again.call, OPENED, 'the next message lets Claude ask'); }
    const later = await glideChat(t, home), code = later.start();
    if (yes) { assert.match(await code, OPENED); assert.equal(later.asked(), 0, 'the thread keeps it'); }
    else { assert.match(await code, OPENED); assert.equal(later.asked(), 0, 'the later yes is the one that is kept'); }
  });
test("Glide: a no on the Mac after an away reply ends with the person's next message", glide, async t => {
  const f = await glideChat(t, homeOf(t), { t3: false, forms: false }), call = f.start();
  assert.match(await call, /needs your OK/); assert.equal(f.macs.length, 1);
  f.macs[0].answer('decline'); await tick(); await f.next();
  assert.match(await f.start(), /needs your OK/); assert.equal(f.macs.length, 2, 'a new question');
});
for (const first of ['phone', 'Mac']) test(`Glide, away: "allow TextEdit" from the phone and a no on the Mac, ${first} first`, glide, async t => {
  const f = await glideChat(t, homeOf(t), { t3: false, forms: false });
  const frame = sleight_turbo => f.call('turn_ended', { sleight_turbo }, MOD_META).then(reply => plain(reply.result));
  const { sleightTurbo } = JSON.parse(await frame({ event: 'bootstrap' }));
  const type = (turn, text) => frame({ ...sleightTurbo, event: 'begin', turn, text, origin: 'bridge', turbo: false });
  await type('one', 'write a line in TextEdit'); assert.match(await f.start(), /reply: allow TextEdit/);
  const no = async () => { f.macs[0].answer('decline'); await tick(); };
  if (first === 'Mac') await no();
  await type('two', 'allow TextEdit');
  if (first === 'phone') await no();
  // Either way the phone's answer is the last message, and a no from the card before it isn't kept for later.
  for (let n = 0; n < 2; n++) assert.match(await f.start(), OPENED);
  assert.equal(f.macs.length, 1, 'nobody is asked again');
});
for (const yes of [true, false]) test(`Glide, away: a ${yes ? 'yes' : 'no'} that comes in while the next try looks who is there is not asked for again`, glide, async t => {
  let meanwhile;
  const f = await glideChat(t, homeOf(t), { t3: false, forms: false, relayOptions: { remoteApprovals: { catalog: async () => ({ apps, defaults: {} }),
    presence: async () => { const now = meanwhile; meanwhile = undefined; await now?.(); return { idleSeconds: 999, locked: false }; } } } });
  assert.match(await f.start(), /needs your OK/); assert.equal(f.macs.length, 1);
  meanwhile = async () => { f.macs[0].answer(yes ? 'accept' : 'decline'); await tick(); };
  assert.match(await f.start(), yes ? OPENED : DECLINED); assert.equal(meanwhile, undefined, 'the answer came in then'); assert.equal(f.macs.length, 1);
});
for (const no of [false, true]) test('Glide, away: an Always allow that is still being saved while the next try looks who is there ' + (no ? 'gives way to a no that comes meanwhile' : 'is not asked for again'), glide, async t => {
  const home = homeOf(t), saving = Promise.withResolvers(); let meanwhile;
  const f = await glideChat(t, home, { t3: false, forms: false,
    approvalStorage: { load: () => loadPreapproved(fs, { file: preapprovedFile(home) }), live: () => always(home), add: async (app, risk, options) => { await saving.promise; fs.mkdirSync(dirname(preapprovedFile(home)), { recursive: true, mode: 0o700 }); addPreapproved(app, risk, { home, ...options }); } },
    relayOptions: { remoteApprovals: { catalog: async () => ({ apps, defaults: {} }), presence: async () => { const now = meanwhile; meanwhile = undefined; await now?.(); return { idleSeconds: 999, locked: false }; } } } });
  assert.match(await f.start(), /needs your OK/); assert.equal(f.macs.length, 1);
  meanwhile = async () => { f.macs[0].answer('always'); await tick(); if (no) f.owner.relay.access.no(EDIT); setTimeout(saving.resolve, 50); };
  if (no) { for (let n = 0; n < 2; n++) assert.doesNotMatch(await f.start(), OPENED); assert.equal(f.macs.length, 1); return; }
  assert.match(await f.start(), OPENED); assert.equal(f.macs.length, 1, 'one card'); assert.deepEqual(listPreapproved({ home }).map(row => row.app), [EDIT]);
});
test("Glide with the host's forms only: a closed form is no no, and an Allow lasts for the thread", glide, async t => {
  const home = homeOf(t); await chat(t, home, 'T3').allow(); // the ChatGPT engine's yes in this thread
  const f = await glideChat(t, home, { prompt: 'client' }); let call = f.start(); await until(() => forms(f).length === 1, 'the form');
  await f.phone(forms(f)[0], { action: 'cancel' }); assert.match(await call, /app access was declined/); await f.threads.settled();
  assert.equal((await chat(t, home, 'T3').ask()).action, 'accept', 'the yes from before is still there');
  call = f.start(); await until(() => forms(f).length === 2, 'the next try asks'); await f.phone(forms(f)[1], { action: 'accept', content: {} });
  assert.match(await call, OPENED); await f.threads.settled();
  const later = await glideChat(t, home, { prompt: 'client' }); assert.match(await later.start(), OPENED); assert.equal(later.asked(), 0);
  call = f.start('app = await cua.getApp("TextEdit");'); assert.match(await call, OPENED);
});
for (const [gone, seen] of [['one.twin', true], ['one.twin', false], [EDIT, true]]) test(`Glide: a removal of ${gone} while TextEdit is read ${gone === EDIT ? 'ends the read' : 'leaves it alone'}${seen ? '' : ', also if its row came and went unseen'}`, glide, async t => {
  const home = homeOf(t); let reads = 0; save(home, EDIT); if (gone !== EDIT && seen) save(home, gone);
  const f = await glideChat(t, home, { t3: false, nativeRequest(method) {
    if (method !== 'getAXState' || ++reads !== 2) return;
    if (!seen) save(home, gone);
    removePreapproved(gone, { home, known: apps });
  } });
  assert.match(await f.start(), OPENED); if (!seen) f.owner.relay.access.yes(gone, { risk: 'low' });
  const read = await f.start('await app.getAXState({ disableDiffing: true });'); assert.equal(reads, 2);
  if (gone === EDIT) assert.match(read, /REPL_CELL_ENDED/); else assert.match(read, OPENED);
  if (gone !== EDIT) { assert.match(await f.start('await app.getAXState({ disableDiffing: true });'), OPENED, 'the handle is still good'); assert.equal(f.asked(), 0); }
});
test("Glide: a removal of another app leaves TextEdit's open card alone", glide, async t => {
  const home = homeOf(t); save(home, 'one.twin'); const f = await glideChat(t, home, { t3: false, forms: false });
  assert.match(await f.start(), /needs your OK/); removePreapproved('one.twin', { home }); f.owner.relay.access.refresh();
  f.macs[0].answer('accept'); await tick(); assert.match(await f.start(), OPENED); assert.equal(f.macs.length, 1, 'one card');
});
test('Glide: a removal in the middle of a call sends nothing more to the app, and the next call asks', glide, async t => {
  const home = homeOf(t); save(home, EDIT);
  let clicks = 0;
  const f = await glideChat(t, home, { nativeRequest(method, _params, window) {
    if (method !== 'click') return;
    if (++clicks === 1) removePreapproved(EDIT, { home });
    return { window, delivery: 'sent-unverified' };
  } });
  await f.start(OPEN + ' await app.click(1); await app.click(1);');
  assert.equal(clicks, 1); assert.equal(f.asked(), 0);
  await both(f);
});
test('Glide: a window that is open is neither read nor used after a no, and without a yes it takes no input', glide, async t => {
  const did = [], f = await glideChat(t, homeOf(t), { nativeRequest(method, _params, window) {
    if (['getAXState', 'click'].includes(method)) did.push(method);
    if (method === 'click') return { window, delivery: 'sent-unverified' };
  } }), { access } = f.owner.relay;
  const yes = await both(f); await f.phone(yes.form, PHONE_YES); assert.match(await yes.call, OPENED);
  const sent = async code => { did.length = 0; const said = await f.start(code); return [did.includes('getAXState'), did.includes('click'), DECLINED.test(said)]; };
  const READ = 'await app.getAXState({ disableDiffing: true });', CLICK = 'await app.click(1);';
  assert.equal((await sent(READ))[0], true); assert.equal((await sent(CLICK))[1], true);
  access.drop(EDIT); assert.deepEqual((await sent(CLICK)).slice(1), [false, true], 'the yes is gone');
  access.yes(EDIT, { what: 'glide', programs: ['{"pid":1}'] }); assert.equal((await sent(CLICK))[1], true);
  access.no(EDIT); assert.deepEqual(await sent(READ), [false, false, true]); assert.deepEqual(await sent(CLICK), [false, false, true]);
});
test("a no in Glide's form of the host counts for the app's other questions too", async t => {
  const h = chat(t, homeOf(t), 'terminal', { panel: false }), asked = h.relay.clientAppApproval(EDIT, 'Allow TextEdit?', { identity: 'one' });
  await until(() => h.forms().length, 'the form'); await h.answer(0, 'decline'); assert.equal(await asked, false);
  assert.deepEqual([(await h.ask()).action, h.forms().length], ['decline', 1]);
});
test('Glide: a second no counts also when a yes came between the two', glide, async t => {
  const f = await glideChat(t, homeOf(t)), { access } = f.owner.relay;
  access.no(EDIT); access.yes(EDIT, { what: 'glide', programs: ['{"pid":1}'] });
  const { call, form } = await both(f); await f.phone(form, PHONE_NO); assert.match(await call, DECLINED);
  assert.equal(access.may(EDIT, { what: 'glide' }).no, true);
});
test('Glide: a removal ends a session yes even if this chat never saw the row', glide, async t => {
  const home = homeOf(t), f = await glideChat(t, home, { t3: false }), first = await both(f);
  first.mac.answer('accept'); assert.match(await first.call, OPENED); assert.match(await f.start(), OPENED); assert.equal(f.asked(), 2);
  elsewhere(home); await both(f);
});
test('Glide: a window that is open is not read on after its app went off the list by another spelling', glide, async t => {
  const home = homeOf(t); let reads = 0;
  const f = await glideChat(t, home, { t3: false, nativeRequest(method) { if (method === 'getAXState') reads++; } }), first = await both(f);
  first.mac.answer('accept'); assert.match(await first.call, OPENED);
  save(home, 'TextEdit.app'); await f.start('await app.getAXState({ disableDiffing: true });'); assert.ok(reads > 1, 'the chat has seen the row');
  removePreapproved('TextEdit.app', { home }); // by hand or by a command that knows no app list
  const before = reads; await f.start('await app.getAXState({ disableDiffing: true });'); await f.start('await app.click(1);');
  assert.equal(reads, before); assert.equal(f.calls.some(row => row.method === 'click'), false);
});
test('Glide: a block that comes in during a call stops its next input, in the words of the block list', glide, async t => {
  let blocked, clicks = 0;
  const f = await glideChat(t, homeOf(t), { permissions: { app: ({ bundleId }) => blocked && bundleId === EDIT ? 'You blocked sleight in TextEdit.' : undefined, page() {}, sitesLimited: () => false },
    nativeRequest(method, _params, window) { if (method === 'click') { clicks++; blocked = true; return { window, delivery: 'sent-unverified' }; } } });
  const first = await both(f); await f.phone(first.form, PHONE_YES); assert.match(await first.call, OPENED);
  assert.match(await f.start('await app.click(1); await app.click(1);'), /You blocked sleight in TextEdit/); assert.equal(clicks, 1);
});
test('Glide: a no in one chat leaves the yes of another alone', glide, async t => {
  const home = homeOf(t), one = await glideChat(t, home), two = await glideChat(t, home, { n: 1 });
  const yes = await both(two); await two.phone(yes.form, PHONE_YES); assert.match(await yes.call, OPENED); await two.threads.settled();
  const no = await both(one); await one.phone(no.form, PHONE_NO); assert.match(await no.call, DECLINED); await one.threads.settled();
  assert.match(await two.start(), OPENED); assert.equal(two.asked(), 2);
});
