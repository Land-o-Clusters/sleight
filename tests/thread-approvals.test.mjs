// LAWS D211: in a T3 Claude thread one yes to an app covers it in that thread, also after T3 closed the idle Claude process and
// started it again. Each relay here is a new process as far as sleight can tell: only the thread's ID and its file carry over.
import './fixtures/ordinary-user.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import nodeFs, * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppAccess } from '../plugins/sleight/lib/app-access.mjs';
import { threadApprovals } from '../plugins/sleight/lib/thread-approvals.mjs';
import * as launcher from '../plugins/sleight/lib/launch.mjs';
import * as preapprovedModule from '../plugins/sleight/lib/preapproved.mjs';
import { PreapprovedApps, addPreapproved, addPreapprovedAsync, listPreapproved, livePreapproved, loadPreapproved, preapprovedFile, removeAllPreapproved, removePreapproved, revokeMark, threadsFolder } from '../plugins/sleight/lib/preapproved.mjs';
import { runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { preapprovedWriteTarget, PROTECTED } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { preapprovedWriteTarget as baseWriteTarget } from '../plugins/sleight/hooks/preapproved-write-guard-base.mjs';
import { permissionsCommand } from '../plugins/sleight/lib/permissions-command.mjs';
import { card, consent, offered, session, tick } from './fixtures/approval-session.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { registerTemp, trackTemp } from '../scripts/temp-leftovers.mjs';

const THREAD = '019a0000-0000-7000-8000-00000000000a', OTHER = '019a0000-0000-7000-8000-00000000000b';
const TEXTEDIT = { app: 'com.apple.TextEdit', name: 'TextEdit' }, TWIN = { app: 'one.twin', name: 'Twin' };
const apps = [{ id: 'com.apple.TextEdit', name: 'TextEdit', path: '/System/Applications/TextEdit.app' }, { id: 'one.twin', name: 'Twin', path: '/Applications/Twin.app' },
  { id: 'dev.warp.Warp-Stable', name: 'Warp', path: '/Applications/Warp.app' }];
const homeOf = t => registerTemp(t, trackTemp(fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'sleight-thread-')))));
const fileOf = (home, id = THREAD) => join(threadsFolder(home), id, 'preapproved.json');
// settled() waits for the writes and reads nothing: a read of the list there would hide a relay that never refreshes its own.
const store = (home, { id = THREAD, signer = async () => 'apple', ...options } = {}) => {
  const list = threadApprovals({ env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', CLAUDE_CODE_SESSION_ID: id }, home, signer, ...options }), work = [];
  if (list) for (const name of ['save', 'forget']) { const real = list[name]; list[name] = (...args) => { const done = real(...args); work.push(done); return done; }; }
  return list && Object.assign(list, { settled: async () => { await tick(); await Promise.all(work); await tick(); } });
};
const saved = home => { try { return JSON.parse(fs.readFileSync(fileOf(home), 'utf8')).apps; } catch { return []; } };
const until = async done => { for (let n = 0; n < 400 && !done(); n++) await new Promise(resolve => setTimeout(resolve, 5)); };
// A relay that T3 has just started in this thread. The person always allows another app, as nearly everybody does: with an
// empty Always list some paths never looked at the thread's own.
const ALWAYS = () => new PreapprovedApps({ version: 1, apps: [{ app: 'com.fixture.always', riskLevel: 'high', launchTeam: 'apple' }] });
const start = (t, home, options = {}) => {
  const threads = 'threads' in options ? options.threads : store(home, options.store);
  const h = session(t, { hostShowsForms: true, apps, preapproved: ALWAYS(), threadApprovals: threads, ...options });
  return { ...h, threads, written: () => threads.settled() };
};
const ask = async (h, id, shape = TEXTEDIT) => { h.js('call-' + id); await tick(); h.engine(card(id, shape)); await until(() => h.action(id) || h.forms().some(row => row.id === id)); };
const write = (home, entries) => { fs.mkdirSync(join(fileOf(home), '..'), { recursive: true, mode: 0o700 }); fs.writeFileSync(fileOf(home), JSON.stringify({ version: 1, apps: entries }), { mode: 0o600 }); };
const allowed = async (t, home, shape = TEXTEDIT, options) => { const h = start(t, home, options); await ask(h, 'yes', shape); await h.answer(0); await h.written(); return h; };
const DRAG = () => consent([['drag', 'TextEdit'], 'Allow drag?', { appId: Promise.resolve('com.apple.TextEdit'), grant: {} }]);

test('ChatGPT engine: a yes in one process, no card in the next one of the same thread', async t => {
  const home = homeOf(t), first = await allowed(t, home);
  assert.equal(first.action('yes'), 'accept');
  assert.deepEqual(saved(home).map(({ added, ...entry }) => entry), [{ app: 'app com.apple.TextEdit', riskLevel: 'low', launchTeam: 'apple' }]);
  for (let n = 0; n < 2; n++) {
    const next = start(t, home); await ask(next, 'again');
    assert.deepEqual([next.action('again'), offered(next)], ['accept', 0]);
    await ask(next, 'more'); assert.equal(next.action('more'), 'accept');
  }
});
test('a tool that asks for an app of its own keeps its yes too, and acts on that app only', async t => {
  const home = homeOf(t), first = start(t, home, { localTools: DRAG() });
  first.tool(10); await until(() => offered(first)); await first.answer(0); await first.written(); assert.equal(first.text(10), 'sent');
  const grant = {}, next = start(t, home, { localTools: consent([['drag', 'TextEdit'], 'Allow drag?', { appId: Promise.resolve('com.apple.TextEdit'), grant }]) });
  next.tool(10); await until(() => next.text(10) || offered(next));
  assert.deepEqual([next.text(10), offered(next), grant.appId], ['sent', 0, 'com.apple.TextEdit']);
  await ask(next, 'app'); assert.equal(offered(next), 1, 'the app itself was never allowed');
  const menu = start(t, home, { localTools: consent([['menu_bar', 'TextEdit'], 'Allow menu bar?', { appId: 'com.apple.TextEdit', grant: {} }]) });
  menu.tool(10); await until(() => offered(menu)); assert.equal(offered(menu), 1, 'nor another tool');
});
test('another thread, another app and a higher risk ask', async t => {
  const home = homeOf(t); await allowed(t, home);
  const other = start(t, home, { store: { id: OTHER } }); await ask(other, 'a'); assert.equal(offered(other), 1);
  const next = start(t, home);
  await ask(next, 'twin', TWIN); await ask(next, 'high', { ...TEXTEDIT, risk: 'high' }); await ask(next, 'unknown', { ...TEXTEDIT, risk: null });
  assert.equal(offered(next), 3);
});
test('another signer asks, and its yes starts at the risk the person saw then', async t => {
  const home = homeOf(t); await allowed(t, home, { ...TEXTEDIT, risk: 'high' });
  const changed = { signer: async () => 'ABCDE12345' }, next = start(t, home, { store: changed });
  await ask(next, 'low'); assert.equal(offered(next), 1); await next.answer(0); await next.written();
  assert.deepEqual(saved(home).map(entry => [entry.riskLevel, entry.launchTeam]), [['low', 'ABCDE12345']]);
  const back = start(t, home); await ask(back, 'original'); assert.equal(offered(back), 1);
});
test('without a measured signer nothing is saved, and nothing saved is used', async t => {
  for (const signer of [async () => undefined, async () => { throw Error('codesign'); }]) {
    const home = homeOf(t); await allowed(t, home, TEXTEDIT, { store: { signer } }); assert.deepEqual(saved(home), []);
    await allowed(t, home); const next = start(t, home, { store: { signer } }); await ask(next, 'a'); assert.equal(offered(next), 1);
    write(home, [{ app: 'app com.apple.TextEdit', riskLevel: 'high' }]); // an entry that names no signer
    const bare = start(t, home, { store: { signer } }); await ask(bare, 'b'); assert.equal(offered(bare), 1);
  }
});
test("a no ends every yes to that app in the thread, also in a process started later", async t => {
  const home = homeOf(t); await allowed(t, home); await allowed(t, home, TWIN);
  const next = start(t, home, { localTools: DRAG() });
  next.tool(10); await until(() => offered(next)); await next.answer(0, 'decline'); await next.written();
  assert.deepEqual(saved(home).map(entry => entry.app), ['app one.twin']);
  const later = start(t, home); await ask(later, 'a'); await ask(later, 'b', TWIN);
  assert.deepEqual([offered(later), later.action('b')], [1, 'accept']);
  const risky = start(t, home); await ask(risky, 'c', { ...TWIN, risk: 'high' }); await risky.answer(0, 'decline'); await risky.written(); assert.deepEqual(saved(home), []);
});
test('a use that cannot be written down asks', async t => {
  const home = homeOf(t); await allowed(t, home);
  const uses = [], next = start(t, home, { grantAudit: use => uses.push(use) }); await ask(next, 'a');
  assert.deepEqual(uses, [{ app: 'com.apple.TextEdit', riskLevel: 'low', tool: 'app', source: '~/Library/Application Support/sleight/threads' }]);
  const broken = start(t, home, { grantAudit() { throw Error('full disk'); } }); await ask(broken, 'a'); assert.equal(offered(broken), 1);
});
test("only somebody else's edit counts as a revoke", async t => {
  const home = homeOf(t), list = store(home), heard = []; list.onRemoved(gone => heard.push(...gone));
  await list.save('app', 'com.apple.TextEdit', 'low', 'apple'); await list.save('drag', 'com.apple.TextEdit', 'high', 'apple'); await list.forget('com.apple.TextEdit'); list.refresh(); assert.deepEqual(heard, []);
  await list.save('app', 'one.twin', 'low', 'apple'); list.refresh(); removePreapproved('one.twin', { home }); list.refresh(); assert.deepEqual(heard, ['one.twin']);
});
test('a dismissed form changes nothing', async t => {
  const home = homeOf(t); await allowed(t, home);
  const next = start(t, home); await ask(next, 'high', { ...TEXTEDIT, risk: 'high' }); await next.answer(0, 'cancel'); await next.written();
  assert.equal(saved(home).length, 1);
});
test('a revoke ends it in this process and in the next, and the Always list never shows it', async t => {
  for (const revoke of [home => removePreapproved('com.apple.TextEdit', { home }), home => removeAllPreapproved({ home })]) {
    const home = homeOf(t), running = await allowed(t, home, TEXTEDIT, { localTools: DRAG() }); await allowed(t, home, TWIN, { store: { id: OTHER } });
    running.tool(10); await until(() => offered(running) > 1); await running.answer(1); await running.written();
    assert.deepEqual(listPreapproved({ home }), []);
    revoke(home);
    await ask(running, 'a'); assert.equal(offered(running), 3); running.tool(11); await tick(); await running.answer(2, 'cancel'); await until(() => offered(running) > 3);
    assert.equal(offered(running), 4, 'the tool asks as well');
    const next = start(t, home); await ask(next, 'b'); assert.equal(offered(next), 1);
  }
  const home = homeOf(t); await allowed(t, home); await allowed(t, home, TWIN);
  assert.equal(removePreapproved('one.twin', { home, io: { ...fs } }), false, 'a file system made for a test never reaches the threads'); assert.equal(saved(home).length, 2);
  assert.equal(removePreapproved('one.twin', { home }), true, 'the command says that it removed something');
  assert.deepEqual(saved(home).map(entry => entry.app), ['app com.apple.TextEdit']);
});
test('a removal reaches the relay that saved the yes, with nothing read in between', async t => {
  for (const [name, remove] of [['one app', home => removePreapproved('com.apple.TextEdit', { home })], ['everything', home => removeAllPreapproved({ home })]]) {
    const home = homeOf(t), h = await allowed(t, home); assert.equal(saved(home).length, 1);
    remove(home); await ask(h, 'again'); assert.deepEqual([h.action('again'), offered(h)], [undefined, 2], name);
    const away = homeOf(t), tool = start(t, away, { localTools: DRAG() }); tool.tool(10); await until(() => offered(tool)); await tool.answer(0); await tool.written();
    remove(away); tool.tool(11); await until(() => offered(tool) > 1 || tool.text(11)); assert.equal(offered(tool), 2, name + ', a tool');
  }
});
test('a removal right after an Always allow is heard, however the two writes and reads fall', async t => {
  const home = homeOf(t), file = preapprovedFile(home), load = () => loadPreapproved(fs, { file }), list = livePreapproved(load(), { file, load }), heard = [];
  list.onRemoved(apps => heard.push(...apps));
  await addPreapprovedAsync('com.apple.TextEdit', 'high', { home, launchTeam: 'apple' }); removePreapproved('com.apple.TextEdit', { home });
  list.saved('com.apple.TextEdit'); assert.deepEqual(heard, ['com.apple.TextEdit']); assert.equal(list.size, 0);
  await addPreapprovedAsync('one.twin', 'high', { home, launchTeam: 'apple' }); list.saved('one.twin'); assert.deepEqual([heard.length, list.size], [1, 1]);
  removePreapproved('one.twin', { home }); list.list(); assert.deepEqual(heard, ['com.apple.TextEdit', 'one.twin']);
});
test("a no ends every yes to that app in the running session, at every risk and for every tool", async t => {
  const high = { ...TEXTEDIT, risk: 'high' };
  const h = await allowed(t, homeOf(t), TEXTEDIT, { localTools: DRAG(), idleTurnEndMs: 30 }); await ask(h, 'twin', TWIN); await h.answer(1);
  h.tool(10); await until(() => offered(h) > 2); await h.answer(2); await until(() => h.text(10));
  await ask(h, 'high', high); assert.equal(offered(h), 4); await h.answer(3, 'decline'); assert.equal(h.action('high'), 'decline');
  await ask(h, 'low'); assert.equal(h.action('low'), 'decline', 'the no comes before the older yes');
  await ask(h, 'other', TWIN); assert.equal(h.action('other'), 'accept', 'another app keeps its yes');
  h.tool(11); await until(() => offered(h) > 4 || h.text(11)); assert.equal(offered(h), 4, "D210 (3): the no is one to the app's tools too");
  // An app the ChatGPT engine warns about is never saved. A no to it still ends the older yes.
  // Away from the Mac its form answers the next request, so the no comes in on another path.
  const CODEX = { app: 'com.openai.codex', name: 'Codex' };
  for (const idleSeconds of [0, 600]) {
    const host = start(t, homeOf(t), { idleSeconds, apps: [...apps, { id: CODEX.app, name: 'Codex', path: '/Applications/Codex.app' }] });
    await ask(host, 'yes', CODEX); await host.answer(0); await ask(host, 'high', { ...CODEX, risk: 'high' }); await host.answer(1, 'decline'); await ask(host, 'low', CODEX); assert.notEqual(host.action('low'), 'accept', String(idleSeconds));
  }
  // A yes that came after its call had ended waits for the next request. A no to that app ends it too.
  const odd = { ...TEXTEDIT, name: 'Other' }, late = start(t, homeOf(t)); await ask(late, 'odd', odd); late.engine({ id: 'call-odd', result: { content: [] } }); await tick(); await late.answer(0);
  await ask(late, 'high', high); await late.answer(1, 'decline'); await ask(late, 'odd2', odd); await until(() => late.action('odd2') || offered(late) > 2); assert.notEqual(late.action('odd2'), 'accept');
  // A no to one action isn't a no to the app.
  const once = await allowed(t, homeOf(t), TEXTEDIT, { idleSeconds: 0, localTools: consent([['drag', 'TextEdit'], 'Drag it there?', { once: true, appId: 'com.apple.TextEdit', grant: {} }]) });
  once.tool(10); await until(() => offered(once) > 1); await once.answer(1, 'decline'); await ask(once, 'low'); assert.equal(once.action('low'), 'accept');
  // The other way round: a no to the tool ends the yes to the app.
  const home = homeOf(t), tool = await allowed(t, home, TEXTEDIT, { localTools: DRAG() });
  tool.tool(10); await until(() => offered(tool) > 1); await tool.answer(1, 'decline'); await until(() => tool.text(10));
  await ask(tool, 'low'); assert.deepEqual([tool.action('low'), offered(tool)], ['decline', 2]); assert.deepEqual(saved(home), []);
});
test('a removed tool yes asks again at once, whichever tool it was for', async t => {
  for (const tool of ['drag', 'menu_bar', 'open_file']) for (const preapproved of [ALWAYS(), new PreapprovedApps({ version: 1, apps: [] })]) {
    const home = homeOf(t), h = start(t, home, { preapproved, localTools: consent([[tool, 'TextEdit'], 'Allow it?', { appId: Promise.resolve('com.apple.TextEdit'), grant: {} }]) });
    h.tool(10); await until(() => offered(h)); await h.answer(0); await until(() => h.text(10)); await h.written(); assert.equal(saved(home).length, 1);
    removePreapproved('com.apple.TextEdit', { home }); h.tool(11); await until(() => offered(h) > 1 || h.text(11));
    assert.deepEqual([h.text(11), offered(h)], [undefined, 2], `${tool}, ${preapproved.size} always allowed`);
  }
});
test('every list is read before a session yes counts, in the relay itself', async t => {
  // This list tells of a removal only when it's read whole, so the relay can't owe the news to another check.
  let gone = false, hear; const list = { size: 1, allows: () => false, list() { if (gone) { gone = false; hear(['com.apple.TextEdit']); } return ['com.fixture.always']; }, onRemoved: listener => { hear = listener; } };
  for (const remoteApprovals of [undefined, { presence: async () => ({ idleSeconds: 0, locked: false }), catalog: async () => ({ apps, defaults: {} }) }]) {
    const h = session(t, { remoteApprovals, preapproved: list }), shape = { ...TEXTEDIT, name: 'com.apple.TextEdit' };
    await ask(h, 'a', shape); await h.answer(0); await ask(h, 'b', shape); assert.deepEqual([h.action('a'), h.action('b'), offered(h)], ['accept', 'accept', 1]);
    gone = true; await ask(h, 'c', shape); assert.deepEqual([h.action('c'), offered(h)], [undefined, 2]);
  }
});
test("a no whose list can't be read says so, and one that is being replaced is read again", async t => {
  for (const [name, spoil, mend, told] of [['unreadable', home => fs.chmodSync(fileOf(home), 0o666), home => fs.chmodSync(fileOf(home), 0o600), true],
    ['damaged', home => fs.writeFileSync(fileOf(home), '{'), () => {}, true], ['fine', () => {}, () => {}, false]]) {
    const home = homeOf(t), h = await allowed(t, home); await ask(h, 'high', { ...TEXTEDIT, risk: 'high' });
    spoil(home); await h.answer(1, 'decline'); await until(() => h.action('high')); await h.written(); mend(home);
    h.engine({ id: 'call-high', result: { content: [{ type: 'text', text: 'declined' }] } }); await until(() => h.text('call-high'));
    assert.equal(h.client.find(row => row.id === 'call-high').result.content.length, told ? 2 : 1, name); assert.equal(saved(home).length, name === 'unreadable' ? 1 : 0, name);
  }
  const told = list => { const message = { result: { content: [] } }; list.appendNotice(message); return message.result.content.length; };
  // Another session writes first. This one waits for the lock, so it reads what that left.
  let home = homeOf(t); await allowed(t, home); await allowed(t, home, TWIN); let list = store(home);
  await atOpenAsync(fileOf(home) + '.lock', () => removePreapproved('one.twin', { home }), () => list.forget('com.apple.TextEdit')); assert.deepEqual([saved(home), told(list)], [[], 0]);
  // Somebody swaps the file by hand, without the lock.
  home = homeOf(t); await allowed(t, home); list = store(home); const file = fileOf(home);
  await atOpenAsync(file, () => { fs.copyFileSync(file, file + '.new'); fs.chmodSync(file + '.new', 0o600); fs.renameSync(file + '.new', file); }, () => list.forget('com.apple.TextEdit'));
  assert.deepEqual([saved(home).length, told(list)], [1, 1]);
});
test("a no to a tool ends that app's approvals and leaves the other app of the same name alone", async t => {
  const twins = [...apps, { id: 'two.twin', name: 'Twin', path: '/Applications/Twin 2.app' }], home = homeOf(t);
  const write2 = ['one.twin', 'two.twin'].map(id => ({ app: 'app ' + id, riskLevel: 'low', launchTeam: 'apple' })); write(home, write2);
  const h = start(t, home, { apps: twins, localTools: consent([['drag', 'Twin'], 'Allow drag?', { appId: Promise.resolve('one.twin'), grant: {} }]) });
  await ask(h, 'one', { app: 'one.twin', name: 'Twin' }); await ask(h, 'two', { app: 'two.twin', name: 'Twin' }); assert.deepEqual([h.action('one'), h.action('two'), offered(h)], ['accept', 'accept', 0]);
  h.tool(10); await until(() => offered(h)); await h.answer(0, 'decline'); await until(() => h.text(10)); await h.written();
  assert.deepEqual(saved(home).map(entry => entry.app), ['app two.twin']);
  await ask(h, 'two2', { app: 'two.twin', name: 'Twin' }); await ask(h, 'one2', { app: 'one.twin', name: 'Twin' }); assert.deepEqual([h.action('two2'), h.action('one2'), offered(h)], ['accept', 'decline', 1]);
  // The same where the other app's yes is only in this session, because its signer couldn't be measured.
  const own = homeOf(t), only = start(t, own, { apps: twins, store: { signer: async app => app.id === 'two.twin' ? undefined : 'apple' }, localTools: consent([['drag', 'Twin'], 'Allow drag?', { appId: Promise.resolve('one.twin'), grant: {} }]) });
  await ask(only, 'two', { app: 'two.twin', name: 'Twin' }); await only.answer(0); only.tool(10); await until(() => offered(only) > 1); await only.answer(1, 'decline'); await until(() => only.text(10));
  await ask(only, 'two2', { app: 'two.twin', name: 'Twin' }); assert.deepEqual([only.action('two2'), offered(only), saved(own)], ['accept', 2, []]);
});
test('a no and a removal find the app however Claude wrote it', async t => {
  const path = () => consent([['drag', '/Applications/TextEdit.app'], 'Allow drag?', { appId: Promise.resolve('com.apple.TextEdit'), grant: {} }]);
  const home = homeOf(t), h = await allowed(t, home, TEXTEDIT, { localTools: path() }); // a yes to the app, then a no to a tool that names its path
  h.tool(10); await until(() => offered(h) > 1); await h.answer(1, 'decline'); await until(() => h.text(10)); await h.written(); assert.deepEqual(saved(home), []);
  await ask(h, 'low'); assert.deepEqual([h.action('low'), offered(h)], ['decline', 2]);
  const unknown = await allowed(t, homeOf(t), TEXTEDIT, { localTools: consent([['drag', 'TextEdit'], 'Allow drag?', { grant: {} }]) }); // nothing but the name
  unknown.tool(10); await until(() => offered(unknown) > 1); await unknown.answer(1, 'decline'); await until(() => unknown.text(10)); await ask(unknown, 'low'); assert.notEqual(unknown.action('low'), 'accept');
  for (const end of ['no', 'removal']) { // a yes to that tool, then a no or a removal by the ID
    const own = homeOf(t), tool = start(t, own, { localTools: path() }); tool.tool(10); await until(() => offered(tool)); await tool.answer(0); await until(() => tool.text(10)); await tool.written();
    if (end === 'no') { await ask(tool, 'high', { ...TEXTEDIT, risk: 'high' }); await tool.answer(1, 'decline'); } else removePreapproved('com.apple.TextEdit', { home: own });
    const before = offered(tool); tool.tool(11); await until(() => offered(tool) > before || tool.text(11));
    assert.deepEqual([offered(tool), tool.text(11)], end === 'no' ? [before, 'declined'] : [before + 1, undefined], end);
  }
});
test("a no that can't be written down is told in the reply to that call, and holds in this session", async t => {
  const UNSAVED = /holds for now, but sleight couldn't save it/;
  for (const kind of ['card', 'tool']) {
    const home = homeOf(t), h = await allowed(t, home, TEXTEDIT, { localTools: DRAG() }), folder = join(fileOf(home), '..'); fs.chmodSync(folder, 0o500);
    if (kind === 'card') { await ask(h, 'high', { ...TEXTEDIT, risk: 'high' }); await h.answer(1, 'decline'); await until(() => h.action('high')); h.engine({ id: 'call-high', result: { content: [{ type: 'text', text: 'declined' }] } }); }
    else { h.tool('call-high'); await until(() => offered(h) > 1); await h.answer(1, 'decline'); }
    await until(() => h.text('call-high')); const reply = h.client.find(row => row.id === 'call-high').result.content.map(row => row.text).join('\n');
    assert.match(reply, UNSAVED, kind); assert.match(reply, /com\.apple\.TextEdit/, kind);
    await ask(h, 'low'); assert.notEqual(h.action('low'), 'accept', kind); fs.chmodSync(folder, 0o700);
    h.engine({ id: 'call-yes', result: { content: [{ type: 'text', text: 'done' }] } }); await until(() => h.text('call-yes')); assert.equal(h.client.find(row => row.id === 'call-yes').result.content.length, 1, 'it is told once');
    const fine = await allowed(t, homeOf(t)); await ask(fine, 'high', { ...TEXTEDIT, risk: 'high' }); await fine.answer(1, 'decline'); fine.engine({ id: 'call-high', result: { content: [{ type: 'text', text: 'declined' }] } });
    await until(() => fine.text('call-high')); assert.equal(fine.client.find(row => row.id === 'call-high').result.content.length, 1, 'a saved no needs no words');
  }
});
test("a no is answered only once it is written down, so its own reply can say that it wasn't", async t => {
  for (const kind of ['card', 'tool']) {
    const home = homeOf(t), h = await allowed(t, home, TEXTEDIT, { localTools: DRAG() }), forget = h.threads.forget, writing = Promise.withResolvers();
    h.threads.forget = async app => { await writing.promise; return forget(app); };
    if (kind === 'card') await ask(h, 'high', { ...TEXTEDIT, risk: 'high' }); else { h.tool('call-high'); await until(() => offered(h) > 1); }
    await h.answer(1, 'decline'); assert.equal(kind === 'card' ? h.action('high') : h.text('call-high'), undefined, kind);
    writing.resolve(); await until(() => kind === 'card' ? h.action('high') : h.text('call-high')); assert.equal(kind === 'card' ? h.action('high') : h.text('call-high'), kind === 'card' ? 'decline' : 'declined');
  }
});
test('revoke all reports approvals removed from T3 threads with an empty Always list', async t => {
  const home = homeOf(t), lines = [];
  await allowed(t, home);
  assert.equal(saved(home).length, 1);
  assert.deepEqual(listPreapproved({ home }), []);
  assert.equal(permissionsCommand(['revoke', 'all'], { home, out: text => lines.push(text), grants: () => ({ list: () => [] }) }), 0);
  assert.deepEqual(saved(home), []);
  const next = start(t, home); await ask(next, 'again'); assert.equal(offered(next), 1);
  assert.match(lines.join(''), /T3 thread approvals/);
  assert.doesNotMatch(lines.join(''), /\b0 apps\b/);
});
test("the commands take a bundle ID, and for a name they print each ID's command", async t => {
  const twins = [...apps, { id: 'two.twin', name: 'Twin', path: '/Applications/Twin 2.app' }], CHAT = { key: 'k1', name: 'Chat', bundleId: 'com.example.chat' };
  const world = async (rows = [], grants = []) => { const home = homeOf(t); for (const app of rows) addPreapproved(app, 'high', { home }); return { home, grants: [...grants] }; };
  const run = (w, args, known = twins) => { let text = ''; const out = part => { text += part; }, { home } = w;
    const code = args[0] === 'allow' ? launcher.allowCommand(args, { remove: (app, options) => removePreapproved(app, { home, ...options }), rows: () => preapprovedModule.storedApps({ home }), out, known })
      : permissionsCommand(args.slice(1), { home, out, known, grants: () => ({ list: () => w.grants, remove: key => { const at = w.grants.findIndex(row => row.key === key); if (at >= 0) w.grants.splice(at, 1); return at >= 0; } }) });
    return { code, text, always: listPreapproved({ home }).map(entry => entry.app), thread: saved(home).map(entry => entry.app), grants: w.grants.map(row => row.bundleId) }; };
  const COMMANDS = [['allow', 'remove'], ['permissions', 'revoke']];
  for (const command of COMMANDS) {
    const line = `sleight-mcp ${command.join(' ')} `;
    // An ID goes from every list, and the text says which.
    let w = await world(['com.apple.TextEdit', 'one.twin']); const h = await allowed(t, w.home);
    let done = run(w, [...command, 'com.apple.TextEdit']); assert.deepEqual([done.code, done.always, done.thread], [0, ['one.twin'], []]);
    assert.match(done.text, /^(?:Removed|Revoked) com\.apple\.TextEdit/); assert.match(done.text, /the Always list/); assert.match(done.text, /T3 threads/); await ask(h, 'again'); assert.equal(offered(h), 2);
    // A name, in any case, even with an invisible character, or an ID in the wrong case: nothing changes, and the commands are there.
    for (const [name, ids] of [['textedit', ['com.apple.TextEdit']], ['Text\u200bEdit', ['com.apple.TextEdit']], ['COM.apple.textedit', ['com.apple.TextEdit']], ['Twin', ['one.twin', 'two.twin']]]) {
      w = await world(['com.apple.TextEdit', 'one.twin', 'two.twin'], [{ key: 'k2', name: 'Twin', bundleId: 'one.twin' }]); await allowed(t, w.home);
      done = run(w, [...command, name]); assert.deepEqual([done.code, done.always.length, done.thread.length, done.grants.length], [1, 3, 1, 1], name); assert.doesNotMatch(done.text, /Re(?:moved|voked)/);
      assert.deepEqual(done.text.match(new RegExp(line + '\\S+', 'g')), ids.map(id => line + id), name);
    }
    // An older list can hold the app by its name as well. Whichever goes first, the other is named and it isn't called done.
    w = await world(['TextEdit', 'com.apple.TextEdit']);
    done = run(w, [...command, 'com.apple.TextEdit']); assert.deepEqual([done.code, done.always], [1, ['TextEdit']]); assert.doesNotMatch(done.text, /^Re(?:moved|voked)/m); assert.ok(done.text.includes(line + 'TextEdit\n'), done.text);
    done = run(w, [...command, 'TextEdit']); assert.deepEqual([done.code, done.always], [0, []]);
    w = await world(['TextEdit', 'com.apple.TextEdit']);
    done = run(w, [...command, 'TextEdit']); assert.deepEqual([done.code, done.always], [1, ['com.apple.TextEdit']]); assert.ok(done.text.includes(line + 'com.apple.TextEdit\n'), done.text);
    w = await world(['TextEdit']); await allowed(t, w.home); // the other spelling is only in a thread
    done = run(w, [...command, 'TextEdit']); assert.deepEqual([done.code, done.always, done.thread.length], [1, [], 1]); assert.ok(done.text.includes(line + 'com.apple.TextEdit\n'), done.text);
    w = await world(["Bob's App"]); done = run(w, [...command, "bob's app"], [{ id: 'com.bob', name: "Bob's App" }]); assert.deepEqual([done.code, done.always.length], [1, 1]);
    done = run(await world(['com.bob', "Bob's App"]), [...command, 'com.bob'], [{ id: 'com.bob', name: "Bob's App" }]); assert.ok(done.text.includes(line + "'Bob'\\''s App'\n"), done.text);
    done = run(await world(), [...command, 'Nothing Called This']); assert.equal(done.code, 1); assert.match(done.text, /isn't on|Nothing to revoke/);
  }
  // Debugger grants go by ID too, and an app that is gone from this Mac is known by the grant's name.
  let w = await world(['com.example.chat'], [CHAT]), done = run(w, ['permissions', 'revoke', 'Chat']); assert.deepEqual([done.code, done.grants, done.always], [1, ['com.example.chat'], ['com.example.chat']]); assert.match(done.text, /permissions revoke com\.example\.chat/);
  done = run(w, ['permissions', 'revoke', 'com.example.chat']); assert.deepEqual([done.code, done.grants, done.always], [0, [], []]); assert.match(done.text, /1 debugger grant/);
});
test('only the two removals of one app read the installed apps, and an ID works without them', async () => {
  const catalog = async () => ({ apps }); let read = 0;
  for (const args of [['allow', 'remove', 'Twin'], ['permissions', 'revoke', 'Twin']]) assert.deepEqual(await launcher.knownApps(args, catalog), apps);
  for (const args of [['permissions', 'revoke', 'all'], ['permissions', 'revoke', 'turbo'], ['permissions', 'revoke', 'https://example.com'], ['permissions', 'block', 'Twin'], ['allow', 'list'], ['allow', 'remove']])
    assert.deepEqual([await launcher.knownApps(args, () => { read++; return catalog(); }), read], [[], 0], args.join(' '));
  assert.deepEqual(await launcher.knownApps(['allow', 'remove', 'one.twin'], async () => { throw Error('no list'); }), []);
});
test('no other host, setting or question saves anything', async t => {
  for (const env of [{ CLAUDE_CODE_ENTRYPOINT: 't3-code' }, { CLAUDE_CODE_SESSION_ID: THREAD }, { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: THREAD },
    { CLAUDE_CODE_ENTRYPOINT: 't3-code', CLAUDE_CODE_SESSION_ID: '../../preapproved' }]) assert.equal(threadApprovals({ env, home: homeOf(t) }), undefined, JSON.stringify(env));
  assert.equal(store(homeOf(t), { enforce: true }), undefined, 'a build with sealed settings');
  const none = start(t, homeOf(t), { threads: undefined, idleSeconds: 0 }); await ask(none, 'a'); await none.answer(0); assert.equal(none.action('a'), 'accept');
  for (const [name, options, shape = TEXTEDIT] of [['a Codex client', { client: 'codex-mcp-client' }], ['the terminal', { hostShowsForms: false }], ["sleight's own panel", { panel: true }], ['each action', { approvalScope: 'once' }],
    ['an app that is not in the list', {}, { app: 'com.fixture.Unlisted', name: 'Unlisted' }], ['another name', {}, { ...TEXTEDIT, name: 'Other' }], ['two copies', { apps: [...apps, apps[0]] }],
    ['a terminal', {}, { app: 'dev.warp.Warp-Stable', name: 'Warp' }], ['an app that hosts agents', { apps: [...apps, { id: 'com.openai.codex', name: 'Codex', path: '/Applications/Codex.app' }] }, { app: 'com.openai.codex', name: 'Codex' }], ['an action', {}, { ...TEXTEDIT, message: 'Confirm this action?' }], ['a payment', {}, { ...TEXTEDIT, message: 'Pay $20 in "TextEdit"?' }]]) {
    const home = homeOf(t), h = start(t, home, { idleSeconds: 0, ...options });
    await ask(h, 'a', shape); await until(() => offered(h)); assert.equal(offered(h), 1, name); await h.answer(0); await h.written();
    assert.deepEqual(saved(home), [], name);
    write(home, [{ app: 'app ' + shape.app, riskLevel: 'high', launchTeam: 'apple' }]);
    const uses = [], next = start(t, home, { idleSeconds: 0, grantAudit: use => uses.push(use), ...options }); await ask(next, 'b', shape); await until(() => offered(next));
    assert.deepEqual([offered(next), uses], [1, []], name + ', with an entry in the file');
  }
  for (const [name, asked] of [['notifications', [['notifications'], 'Allow notifications?', {}]], ['a one-time question', [['drag', 'TextEdit'], 'Allow it?', { once: true, appId: 'com.apple.TextEdit', grant: {} }]],
    ['an app with a warning', [['drag', 'TextEdit'], 'Allow it?', { appWarning: 'This app could be dangerous.', appId: 'com.apple.TextEdit', grant: {} }]], ['a window choice', [['select_window', 'TextEdit'], 'Allow it?', { appId: 'com.apple.TextEdit', grant: {} }]]]) {
    let panels = 0; // T3's forms carry app access only, so these come up on sleight's own panel, as the launcher wires it
    const home = homeOf(t), h = start(t, home, { idleSeconds: 0, localTools: consent(asked), answersForms: () => true, panelAsk: async () => { panels++; return 'accept'; } });
    h.tool(10); await until(() => h.text(10)); await h.written(); assert.deepEqual([h.text(10), panels], ['sent', 1], name); assert.deepEqual(saved(home), [], name);
    write(home, [{ app: asked[0][0] + ' com.apple.TextEdit', riskLevel: 'high', launchTeam: 'apple' }]);
    const next = start(t, home, { idleSeconds: 0, localTools: consent(asked), answersForms: () => true, panelAsk: async () => { panels++; return 'accept'; } });
    next.tool(10); await until(() => next.text(10)); assert.equal(panels, 2, name + ', with an entry in the file');
  }
  const home = homeOf(t); write(home, [{ app: 'drag com.apple.TextEdit', riskLevel: 'high', launchTeam: 'apple' }]);
  const two = start(t, home, { apps: [...apps, apps[0]], localTools: DRAG() }); two.tool(10); await until(() => offered(two) || two.text(10));
  assert.equal(offered(two), 1, 'a tool, where two copies are installed');
});
test('a broken or unwritable file asks and stops nothing', async t => {
  for (const damage of [home => fs.writeFileSync(fileOf(home), '{"version":1,"apps":['), home => fs.writeFileSync(fileOf(home), '{"version":2}'), home => fs.chmodSync(fileOf(home), 0o666),
    home => { fs.rmSync(fileOf(home)); fs.mkdirSync(fileOf(home)); }]) {
    const home = homeOf(t); await allowed(t, home); damage(home);
    const next = start(t, home); await ask(next, 'a'); assert.equal(offered(next), 1); await next.answer(0); await next.written();
    assert.equal(next.action('a'), 'accept'); await ask(next, 'b'); assert.equal(next.action('b'), 'accept', 'the session still has its yes');
    assert.equal(removePreapproved('com.apple.TextEdit', { home }), false);
  }
  const home = homeOf(t); fs.mkdirSync(join(preapprovedFile(home), '..'), { recursive: true }); fs.writeFileSync(threadsFolder(home), 'not a folder');
  const h = await allowed(t, home); assert.equal(h.action('yes'), 'accept');
});
test("a no still holds and a revoke says that it failed when a thread's list can't be changed", async t => {
  const home = homeOf(t); await allowed(t, home); await allowed(t, home, TEXTEDIT, { store: { id: OTHER } });
  const list = store(home), folder = join(fileOf(home), '..'); addPreapproved('one.twin', 'low', { home });
  const access = createAppAccess({ threads: list }), may = () => access.may('com.apple.TextEdit', { risk: 'low', team: 'apple', used() {} }).yes === true;
  const yes = async risk => { access.yes('com.apple.TextEdit', { risk, team: 'apple' }); await list.settled(); return saved(home).map(entry => entry.riskLevel); };
  fs.chmodSync(folder, 0o500); assert.equal(may(), true);
  await access.no('com.apple.TextEdit'); assert.deepEqual([saved(home).length, may()], [1, false]);
  access.nextMessage(); assert.equal(may(), false, 'the file still has the yes, and it counts no more in this process');
  assert.throws(() => removePreapproved('com.apple.TextEdit', { home }));
  assert.equal(store(home, { id: OTHER }).size, 0, 'the other thread lost its yes');
  assert.throws(() => removeAllPreapproved({ home })); assert.deepEqual(listPreapproved({ home }), []);
  fs.chmodSync(folder, 0o700); assert.deepEqual([await yes('low'), may()], [['low'], true], 'a later yes counts again');
  assert.deepEqual(await yes('high'), ['high']); fs.chmodSync(folder, 0o500); await access.no('com.apple.TextEdit'); fs.chmodSync(folder, 0o700);
  assert.deepEqual([saved(home).map(entry => entry.riskLevel), await yes('low')], [['high'], ['low']], 'at the risk of the new yes only');
});
test('a revoke that comes in while a yes is still being saved wins', async t => {
  for (const [revoke, app] of [[home => removePreapproved('com.apple.TextEdit', { home }), 'com.apple.TextEdit'], [home => removeAllPreapproved({ home })]]) {
    const home = homeOf(t), signing = Promise.withResolvers(), h = start(t, home, { store: { signer: () => signing.promise } });
    await ask(h, 'a'); await h.answer(0); assert.equal(h.action('a'), 'accept'); await tick();
    revoke(home); signing.resolve('apple'); await h.written(); assert.deepEqual(saved(home), []);
    await ask(h, 'b'); assert.equal(offered(h), 2, 'this session asks as well');
    await h.answer(1); await h.written(); assert.equal(saved(home).length, 1, 'a yes after the revoke counts');
    const mark = () => fs.readFileSync(revokeMark(home, app), 'utf8'), before = mark(), list = nodeFs.readdirSync; let atListing;
    nodeFs.readdirSync = (path, ...rest) => { if (path === threadsFolder(home)) atListing ??= mark(); return list(path, ...rest); }; syncBuiltinESMExports();
    try { revoke(home); } finally { nodeFs.readdirSync = list; syncBuiltinESMExports(); }
    assert.ok(atListing && atListing !== before, 'the mark is there before the threads are listed, so a new one is never missed');
    fs.chmodSync(threadsFolder(home), 0o300); // a folder that can't be listed
    try { assert.throws(() => revoke(home)); } finally { fs.chmodSync(threadsFolder(home), 0o700); }
  }
});
// Runs `meanwhile` once, just before the first open of `path`.
const atOpen = (path, meanwhile, work) => {
  const open = nodeFs.openSync; let done = false;
  nodeFs.openSync = (file, ...rest) => { if (file === path && !done) { done = true; meanwhile(); } return open(file, ...rest); }; syncBuiltinESMExports();
  try { return work(); } finally { nodeFs.openSync = open; syncBuiltinESMExports(); assert.ok(done, 'the race was run'); }
};
const atOpenAsync = async (path, meanwhile, work) => {
  const open = nodeFs.openSync; let done = false;
  nodeFs.openSync = (file, ...rest) => { if (file === path && !done) { done = true; meanwhile(); } return open(file, ...rest); }; syncBuiltinESMExports();
  try { return await work(); } finally { nodeFs.openSync = open; syncBuiltinESMExports(); assert.ok(done, 'the race was run'); }
};
test("a revoke finds a yes in a file that is being rewritten, and says so when it can't be sure", async t => {
  for (const revoke of [home => removePreapproved('com.apple.TextEdit', { home }), home => removeAllPreapproved({ home })]) {
    const home = homeOf(t), file = fileOf(home); await allowed(t, home);
    const rewrite = () => { fs.copyFileSync(file, file + '.new'); fs.chmodSync(file + '.new', 0o600); fs.renameSync(file + '.new', file); };
    atOpen(file, rewrite, () => revoke(home)); assert.deepEqual(saved(home), []);
    await allowed(t, home); const folder = join(file, '..'); // now nobody can take the file's lock either
    assert.throws(() => atOpen(file, () => { rewrite(); fs.chmodSync(folder, 0o500); }, () => revoke(home)), error => error.message.includes(THREAD)); fs.chmodSync(folder, 0o700);
  }
});
test("another app's removal is heard while this thread writes a no of its own", async t => {
  const home = homeOf(t), h = await allowed(t, home); await ask(h, 'twin', TWIN); await h.answer(1); await h.written();
  await ask(h, 'high', { ...TEXTEDIT, risk: 'high' });
  const open = nodeFs.openSync; let done = false; // the other process gets in before this one takes the lock for its no
  nodeFs.openSync = (file, ...rest) => { if (file === fileOf(home) + '.lock' && !done) { done = true; removePreapproved('one.twin', { home }); } return open(file, ...rest); }; syncBuiltinESMExports();
  try { await h.answer(2, 'decline'); await h.written(); } finally { nodeFs.openSync = open; syncBuiltinESMExports(); }
  assert.ok(done); assert.deepEqual(saved(home), []);
  await ask(h, 'twin2', TWIN); assert.deepEqual([h.action('twin2'), offered(h)], [undefined, 4]);
});
test('a revoke that fails in one place still revokes everywhere else, then says so', async t => {
  const list = home => { const removed = [], rows = [{ key: 'k', bundleId: 'com.apple.TextEdit', name: 'TextEdit' }];
    return { removed, options: { home, grants: () => ({ list: () => rows, remove: key => removed.push(key) > 0 }), out() {}, err() {} } }; };
  for (const target of ['com.apple.TextEdit', 'all']) {
    const home = homeOf(t); await allowed(t, home); fs.chmodSync(join(fileOf(home), '..'), 0o500);
    const { removed, options } = list(home); let code; try { code = await permissionsCommand(['revoke', target], options); } catch { code = 'threw'; }
    assert.notEqual(code, 0, target); assert.deepEqual(removed, ['k'], target); fs.chmodSync(join(fileOf(home), '..'), 0o700);
  }
  const home = homeOf(t); await allowed(t, home); fs.writeFileSync(preapprovedFile(home), 'broken', { mode: 0o600 });
  assert.throws(() => removePreapproved('com.apple.TextEdit', { home })); assert.deepEqual(saved(home), [], 'a broken Always list keeps no thread from its revoke');
  await allowed(t, home); assert.throws(() => removeAllPreapproved({ home })); assert.deepEqual(saved(home), []);
});
test('two processes that write at once lose no entry', async t => {
  const home = homeOf(t), stores = [store(home), store(home)];
  await Promise.all(Array.from({ length: 12 }, (_, n) => stores[n % 2].save('app', 'com.example.app' + n, 'low', Promise.resolve('apple'))));
  assert.equal(saved(home).length, 12); for (const list of stores) assert.equal(list.has('app', 'com.example.app11', 'low'), true);
});
test('answers are written in their order, however long the signer takes', async t => {
  const home = homeOf(t), list = store(home), access = createAppAccess({ threads: list }); let measured;
  access.yes('com.apple.TextEdit', { risk: 'low', team: new Promise(resolve => { measured = resolve; }) });
  void access.no('com.apple.TextEdit'); measured('apple'); await list.settled(); assert.deepEqual(saved(home), []);
});
test('a thread that is not used for 30 days is cleared, and use keeps it', async t => {
  const home = homeOf(t), day = 24 * 60 * 60 * 1000, at = Date.now(); await allowed(t, home);
  assert.equal(store(home, { now: () => at + 29 * day }).allows('app', 'com.apple.TextEdit', 'low', 'apple'), true);
  store(home, { id: OTHER, now: () => at + 58 * day }); assert.equal(saved(home).length, 1);
  const link = join(threadsFolder(home), OTHER); fs.symlinkSync(join(home, 'elsewhere'), link); fs.mkdirSync(join(home, 'elsewhere')); fs.writeFileSync(join(home, 'elsewhere', 'preapproved.json'), '{}');
  store(home, { id: '019a0000-0000-7000-8000-00000000000c', now: () => at + 60 * day });
  assert.equal(fs.existsSync(join(fileOf(home), '..')), false); assert.equal(fs.existsSync(join(home, 'elsewhere', 'preapproved.json')), true, 'a link is left alone');
});
test('the file is private, and the shell guard keeps the agent off it', async t => {
  const home = homeOf(t); await allowed(t, home);
  assert.equal(fs.statSync(fileOf(home)).mode & 0o777, 0o600); assert.equal(fs.statSync(join(fileOf(home), '..')).mode & 0o777, 0o700);
  const path = fileOf(homedir()), stat = async () => { throw Object.assign(Error('missing'), { code: 'ENOENT' }); }, options = { cwd: tmpdir(), stat, home: homedir() };
  for (const input of [{ tool: 'Write', file_path: path }, { tool: 'Edit', file_path: path }, { tool: 'Bash', command: `echo x > '${path}'` }])
    assert.equal(await preapprovedWriteTarget(input, options), PROTECTED.settings, input.tool);
  const folder = join(path, '..'); // a whole folder made elsewhere would be a forged yes too
  const mark = join(folder, 'stopped'); // without it a Stop would not outlive the process
  for (const command of [`rm '${mark}'`, `unlink '${mark}'`, `trash '${mark}'`, `mv '${mark}' /tmp/x`, `find '${folder}' -name stopped -delete`, `rm -rf '${folder}'`, `rm -rf '${threadsFolder(homedir())}'`,
    `mv /tmp/made '${folder}'`, `cp -R /tmp/made '${threadsFolder(homedir())}'`, `tar xf made.tar -C '${folder}'`])
    assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command }, options), PROTECTED.settings, command);
  // `trash` takes a whole folder, and so do the ones above it.
  const missed = [], above = join(threadsFolder(homedir()), '..');
  for (const command of [`find '${folder}' -name 'stopped*' -exec trash {} +`, `trash '${folder}'`, `trash '${threadsFolder(homedir())}'`, `trash '${above}'`,
    `trash '${join(above, '..')}'`, `trash '${above}'/thr*`]) if (!await preapprovedWriteTarget({ tool: 'Bash', command }, options)) missed.push(command.replaceAll(homedir(), '~'));
  assert.deepEqual(missed, []);
  for (const command of ['trash /tmp/build', 'trash "$D"', 'trash "$D/build"', 'trash build/*.o', 'trash ~/Downloads/*.dmg', "find /tmp/build -name '*.o' -exec trash {} +"]) assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command }, options), undefined, command);
  assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command: `cat '${path}'` }, options), undefined, 'reading is fine');
  for (const guard of [preapprovedWriteTarget, baseWriteTarget]) for (const module of ['thread-approvals.mjs', 'allow-add.mjs'])
    assert.equal(await guard({ tool: 'Bash', command: `node -e "import('./plugins/sleight/lib/${module}')"` }, options), PROTECTED.launcher, module);
  for (const module of ['thread-approvals.mjs', 'allow-add.mjs']) // only the outer layer reads this program's text
    assert.equal(await preapprovedWriteTarget({ tool: 'Bash', command: `osascript -l JavaScript -e "import('./plugins/sleight/lib/${module}')"` }, options), PROTECTED.launcher, module);
});

// Glide measures the signer itself, on the running app or on the one it is about to open.
const glide = { skip: replWorkerSkip, timeout: 20000 };
const OPEN = { code: 'var app = await cua.getApp("TextEdit");', timeout_ms: 8000 };
const T3_FORMS = { capabilities: { elicitation: {} }, relayOptions: { remoteApprovals: { presence: async () => ({ idleSeconds: 999, locked: false }), catalog: async () => ({ apps, defaults: {} }) } } };
async function runtime(t, threads, { answer = { action: 'accept', content: { decision: 'Allow' } }, entrypoint = 't3-code', scope, ...options } = {}) {
  const before = process.env.CLAUDE_CODE_ENTRYPOINT; process.env.CLAUDE_CODE_ENTRYPOINT = entrypoint; if (scope) process.env.SLEIGHT_APPROVAL_SCOPE = scope;
  try {
    return await parityRuntime(t, { ...T3_FORMS, ask: () => new Promise(() => {}), elicit: () => answer, runtimeFactory: given => runOwnRuntime({ ...given, threadApprovals: threads }), ...options });
  } finally { delete process.env.SLEIGHT_APPROVAL_SCOPE; if (before === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT; else process.env.CLAUDE_CODE_ENTRYPOINT = before; }
}
const forms = f => f.notices.filter(row => row.method === 'elicitation/create');
const opens = async f => /standard window/.test(plain((await f.call('js', OPEN)).result));
test('Glide: a yes in one process, no card in the next, and the form says how long it lasts', glide, async t => {
  const home = homeOf(t), threads = store(home), first = await runtime(t, threads);
  assert.equal(await opens(first), true); await threads.settled();
  assert.match(forms(first)[0].params.message, /Allow lasts for this thread\.$/);
  assert.deepEqual(saved(home).map(entry => [entry.app, entry.launchTeam]), [['glide com.apple.TextEdit', 'apple']]);
  const next = await runtime(t, store(home)); assert.equal(await opens(next), true); assert.equal(forms(next).length + next.cards.length, 0);
  next.patch({ pid: 4242, processStart: '200.5' }); await next.call('turn_ended', { hook_event_name: 'Stop' }, MOD_META);
  assert.equal(await opens(next), true); assert.equal(forms(next).length + next.cards.length, 0, 'the app was quit and opened again');
  const other = await runtime(t, store(home, { id: OTHER })); assert.equal(await opens(other), true); assert.equal(forms(other).length, 1);
});
test('Glide: the form says "this session" for an app whose yes the thread does not keep', glide, async t => {
  const home = homeOf(t), threads = store(home), path = '/private/fixture/TextEdit.app';
  const f = await runtime(t, threads, { nativeRequest: (method, params, window) => method !== 'resolveApp' ? undefined : { windows: [window], app: { id: window.bundleId, name: 'TextEdit',
    pid: window.pid, running: true, processStart: window.processStart, path, ...params.inspectGrant ? { identity: { bundleId: window.bundleId, path, executablePath: path + '/Contents/MacOS/TextEdit',
      codeIdentifier: window.bundleId, teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } } : {} } } });
  assert.equal(await opens(f), true); await threads.settled();
  assert.deepEqual(saved(home), []);
  assert.match(forms(f)[0].params.message, /Allow lasts for this session\.$/);
});
test('Glide: another signer, a warning, a no and a revoke ask', glide, async t => {
  const entry = { app: 'glide com.apple.TextEdit', riskLevel: 'high', launchTeam: 'apple' };
  const copy = (path, codeIdentifier) => (method, params, window) => method !== 'resolveApp' ? undefined : { windows: [window], app: { id: window.bundleId, name: 'TextEdit', pid: window.pid,
    running: true, processStart: window.processStart, path, ...params.inspectGrant ? { identity: { bundleId: window.bundleId, path, executablePath: path + '/Contents/MacOS/TextEdit', codeIdentifier: codeIdentifier ?? window.bundleId,
      teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } } : {} } };
  for (const [name, entries, options] of [['another signer', [{ ...entry, launchTeam: 'ABCDE12345' }]], ['the engine\'s yes', [{ ...entry, app: 'app com.apple.TextEdit' }]],
    ['a warning', [entry], { policy: () => ({ allow: true, warning: 'This app could be dangerous.' }) }], ['the terminal', [entry], { entrypoint: 'cli' }], ['each action', [entry], { scope: 'once' }], ['another folder', [entry], { nativeRequest: copy('/Volumes/Backup/TextEdit.app') }], ['another signed name', [entry], { nativeRequest: copy('/System/Applications/TextEdit.app', 'com.fixture.Other') }],
    ['a use that cannot be written down', [entry], { grantAudit() { throw Error('full disk'); } }]]) {
    const home = homeOf(t); write(home, entries);
    const f = await runtime(t, store(home), { ask: async () => 'accept', ...options }); await opens(f); assert.ok(forms(f).length + f.cards.length > 0, name);
  }
  const home = homeOf(t); write(home, [entry, { ...entry, app: 'drag com.apple.TextEdit' }]);
  const kept = store(home), running = await runtime(t, kept); assert.equal(await opens(running), true); assert.equal(forms(running).length, 0);
  removePreapproved('com.apple.TextEdit', { home }); await running.call('turn_ended', { hook_event_name: 'Stop' }, MOD_META);
  await opens(running); assert.equal(forms(running).length, 1, 'the next call asks'); await kept.settled();
  write(home, [{ ...entry, launchTeam: 'ABCDE12345' }]); const threads = store(home);
  const no = await runtime(t, threads, { answer: { action: 'accept', content: { decision: "Don't allow" } } }); assert.equal(await opens(no), false); await threads.settled();
  assert.deepEqual(saved(home), [], 'a no');
  write(home, [{ ...entry, launchTeam: 'ABCDE12345' }]);
  const closed = await runtime(t, threads, { answer: { action: 'cancel' }, ask: async () => 'cancel' }); await opens(closed); await threads.settled();
  assert.deepEqual([forms(closed).length, saved(home).length], [1, 1], 'a dismissed form isn\'t a no');
});
test("Glide: a run with a list of its own never opens the person's thread lists", glide, async t => {
  const before = process.env.CLAUDE_CODE_SESSION_ID; process.env.CLAUDE_CODE_SESSION_ID = THREAD;
  try {
    const f = await runtime(t, undefined, { answer: { action: 'cancel' }, ask: async () => 'cancel' }); await opens(f);
    assert.match(forms(f)[0].params.message, /Allow lasts for this session\.$/);
  } finally { if (before === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = before; }
});
test('Glide: a removal reaches the running session', glide, async t => {
  for (const [name, end] of [['one app', home => removePreapproved('com.apple.TextEdit', { home })], ['everything', home => removeAllPreapproved({ home })]]) {
    const home = homeOf(t), threads = store(home), f = await runtime(t, threads); assert.equal(await opens(f), true); await threads.settled(); assert.equal(saved(home).length, 1);
    end(home); await opens(f); await opens(f); assert.equal(forms(f).length, 2, name);
  }
  // In the middle of a call too, where no message passes the relay between the removal and the next read.
  const home = homeOf(t), threads = store(home), f = await runtime(t, threads), read = () => f.owner.runtime.safety.request('getApp', { selector: 'TextEdit' });
  await read(); await threads.settled(); assert.equal(saved(home).length, 1); await read(); assert.equal(forms(f).length, 1);
  removePreapproved('com.apple.TextEdit', { home }); await read().catch(() => {}); await read().catch(() => {}); assert.equal(forms(f).length, 2);
});
test("Glide: a no is answered once it is written down", glide, async t => {
  const threads = store(homeOf(t)), forget = threads.forget, writing = Promise.withResolvers(); let done = false;
  threads.forget = async app => { await writing.promise; return forget(app); };
  const no = await runtime(t, threads, { answer: { action: 'accept', content: { decision: "Don't allow" } } }), reply = opens(no).then(opened => { done = true; return opened; });
  await until(() => forms(no).length); await tick(); assert.equal(done, false); writing.resolve(); assert.equal(await reply, false);
});
