// A saved app is listed under its bundle ID, and Claude may call it by name. Another app can have that name, so the tool that
// finds the running app by name has to land on the saved one (security review, 2026-12-23).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script, createContext } from 'node:vm';
import { callLocalTool } from '../plugins/sleight/lib/launch.mjs';
import { PreapprovedApps } from '../plugins/sleight/lib/preapproved.mjs';
import { consent, session } from './fixtures/approval-session.mjs';

const source = name => readFileSync(new URL('../plugins/sleight/lib/' + name, import.meta.url), 'utf8');
const APP = 'com.example.saved', NAME = 'Clock';
// The launcher looks the app up in a process of its own, which took over two seconds on a busy cloud Mac.
const until = async done => { for (let n = 0; n < 2400 && !done(); n++) await new Promise(resolve => setTimeout(resolve, 5)); };
const calls = [['menu_bar', { op: 'open', app: NAME }, 'menubar.js'], ['drag', { app: NAME, from: [1, 2], to: [3, 4] }, 'drag.js']];
// The relay, the launcher's own tools, and a script runner that only writes down what it was asked to do.
const run = async (t, [tool, args, script], options = {}) => {
  const ran = [], h = session(t, { panel: true, idleSeconds: 0, preapproved: new PreapprovedApps({ version: 1, apps: [{ app: APP, riskLevel: 'high' }] }),
    localTools: { tools: [{ name: tool, inputSchema: { type: 'object' } }], target: async () => ({ app: NAME, appId: APP, pid: 12, title: 'x' }), resolve: async () => ({ app: NAME, appId: APP }),
      call: (name, given, approve) => callLocalTool(name, given, approve, async (file, request) => { ran.push([file, request]); return { ok: true }; }, undefined, undefined, { internal: true }) }, ...options });
  const request = () => ran.find(([file]) => file === script)?.[1];
  h.tool(10, tool, args);
  await until(() => request() || h.cards.length);
  return { h, request };
};

for (const call of calls) test(`${call[0]}: a saved app opens by name without asking, and only that app may be used`, async t => {
  const saved = await run(t, call);
  assert.equal(saved.h.cards.length, 0); assert.equal(saved.request().expectedAppId, APP); assert.equal(saved.request().app, NAME);
  // A yes from the person is for the app macOS found when they were asked, so the tool may act on no other one of that name.
  const asked = await run(t, call, { preapproved: undefined });
  assert.equal(asked.h.cards.length, 1); await asked.h.answer(0);
  await until(asked.request);
  assert.equal(asked.request().expectedAppId, APP);
});

test('a saved bundle ID that Claude writes itself has to be the app macOS finds, and a saved name stays a name', async t => {
  // com.example_x.saved and draw.io: macOS finds another app under them, so a person decides.
  for (const [app, bound, asks = 0] of [[APP, APP], ['Clock', undefined], ['com.example_x.saved', undefined, 1], ['draw.io', undefined, 1]]) for (const [tool, args, script] of calls) {
    const saved = await run(t, [tool, { ...args, app }, script], { preapproved: new PreapprovedApps({ version: 1, apps: [{ app, riskLevel: 'high' }] }) });
    assert.equal(saved.h.cards.length, asks, `${tool} ${app}`); if (!asks) assert.equal(saved.request().expectedAppId, bound, `${tool} ${app}`);
  }
});

test('where macOS finds no app under it, neither a saved ID nor an older yes lets the tool act', async t => {
  for (const [tool, args, script] of calls) for (const saved of [true, false]) {
    let found = async () => APP;
    const rows = saved ? [{ app: APP, riskLevel: 'high' }] : [{ app: 'com.fixture.other', riskLevel: 'high' }];
    const h = session(t, { panel: true, idleSeconds: 0, preapproved: new PreapprovedApps({ version: 1, apps: rows }), localTools: consent(() => [[tool, APP], 'Allow it?', { appId: found(), grant: {} }]) });
    if (!saved) { h.tool(10); await until(() => h.cards.length); await h.answer(0); await until(() => h.text(10)); assert.equal(h.text(10), 'sent'); h.tool(11); await until(() => h.text(11)); assert.equal(h.cards.length, 1, 'a yes counts while the app is found'); }
    for (const lost of [async () => undefined, async () => '', async () => { throw Error('no such app'); }]) {
      found = lost; const before = h.cards.length; h.tool(20 + before); await until(() => h.cards.length > before || h.text(20 + before));
      assert.equal(h.cards.length, before + 1, `${tool} ${saved} ${script}`); await h.answer(before, 'cancel');
    }
  }
});

// macOS's scripting objects as data. The scripts are the shipped ones.
const macOS = id => {
  const clicked = [], item = { name: () => 'item', menus: () => [], actions: { byName: () => ({ perform() { clicked.push('press'); } }) }, position: () => [0, 0], size: () => [1, 1] };
  const process = { exists: () => true, name: () => NAME, bundleIdentifier: () => id, unixId: () => 12, applicationFile: () => ({ posixPath: () => '/Applications/Clock.app' }),
    menuBars: () => { clicked.push('read'); return [{}, { menuBarItems: () => [item] }]; }, windows: () => [] };
  const app = { localizedName: NAME, bundleIdentifier: id, bundleURL: { path: '/Applications/Clock.app' }, executableURL: { path: '/Applications/Clock.app/x' } };
  const $ = Object.assign(value => value, { NSRunningApplication: { runningApplicationWithProcessIdentifier: () => app },
    NSWorkspace: { sharedWorkspace: { runningApplications: { count: 1, objectAtIndex: () => app } } } });
  const context = createContext({ $, ObjC: { import() {}, unwrap: value => value, bindFunction() {}, castRefToObject: value => value }, Application: () => ({ processes: { byName: () => process } }), delay() {}, Ref: () => ({}) });
  return { context, clicked };
};
test('the menu bar script refuses an app of that name with another bundle ID, before it reads its menu', () => {
  for (const [running, expectedAppId, refused] of [[APP, APP, false], ['com.example.other', APP, true], [undefined, APP, true], ['com.example.other', undefined, false]]) {
    const { context, clicked } = macOS(running);
    new Script(source('menubar.js')).runInContext(context);
    const result = JSON.parse(context.run([JSON.stringify({ caller: 'menu_bar', op: 'close', app: NAME, expectedAppId })]));
    assert.equal(/isn't the saved app/.test(result.error ?? ''), refused, JSON.stringify([running, expectedAppId, result]));
    assert.equal(clicked.length > 0, !refused);
  }
});
test('the drag script refuses it too', () => {
  for (const [running, expectedAppId, refused] of [[APP, APP, false], ['com.example.other', APP, true], ['com.example.other', undefined, false]]) {
    const { context } = macOS(running);
    new Script(source('drag.js')).runInContext(context);
    const find = () => context.findApp(NAME, expectedAppId);
    if (refused) assert.throws(find, /isn't the saved app/); else assert.equal(find().bundleIdentifier, running);
  }
  assert.equal(source('drag.js').split('findApp(app, request.expectedAppId)').length, 3, 'both kinds of drag pass it');
});
