import test from 'node:test';
import assert from 'node:assert/strict';
import { parityRuntime } from './fixtures/gpm7-runtime.mjs';
import { createDeferredV3Bridge, createV3Frontend } from '../plugins/sleight/lib/direct-browser/worker.mjs';
import { glideJsDescription } from '../plugins/sleight/lib/tool-description.mjs';

test('the first example leads and covers multiple handles, app constraints and reuse', async t => {
  const js = glideJsDescription();
  t.diagnostic(js.length + ' characters');
  assert.ok(js.startsWith('getApp: let app = await cua.getApp('));
  for (const name of ['window:', 'windowId', 'file://', 'reuse', 'find(q)', 'pickFromList', 'selectText']) assert.ok(js.includes(name), name);
  const f = await parityRuntime(t);
  const { tools } = (await f.request('tools/list')).result;
  const select = tools.find(tool => tool.name === 'select_window');
  assert.ok(select && !select._meta['anthropic/alwaysLoad']);
  assert.match(select.description, /^Prefer js/);
  assert.ok(tools.findIndex(tool => tool.name === 'js') < tools.indexOf(select));
  t.diagnostic('tool description characters ' + tools.reduce((n, tool) => n + tool.description.length, 0));
});

test('the always-loaded descriptions shrink and still explain recovery', async t => {
  const f = await parityRuntime(t);
  const { tools } = (await f.request('tools/list')).result;
  const initial = tools.filter(tool => tool._meta?.['anthropic/alwaysLoad']);
  const js = initial.find(tool => tool.name === 'js').description;
  const count = initial.reduce((n, tool) => n + tool.description.length, 0);
  t.diagnostic(JSON.stringify(initial.map(tool => [tool.name, tool.description.length])) + ' total ' + count);
  assert.deepEqual(initial.map(tool => tool.name), ['js', 'open_file']);
  assert.ok(count < 1138, 'shorter than the original 869 js + 269 open_file');
  assert.match(js, /cua\.getApp\("Safari"\)/);
  assert.match(js, /disableDiffing:true/);
  assert.match(js, /pickFromList\(.*list.*text\)/i);
  const select = tools.find(tool => tool.name === 'select_window').description;
  assert.doesNotMatch(select, /raises|exact title/);
  assert.match(select, /suffix|ending/);
});

test('standalone select_window does not promise reuse by an old title', async t => {
  const f = await parityRuntime(t);
  const { tools } = (await f.request('tools/list')).result;
  const select = tools.find(tool => tool.name === 'select_window');
  assert.doesNotMatch(select.description, /previous title|old title|on reuse/i);
});

test('engine fallback never resolves an unbound or stale Turbo profile as an app', async t => {
  const bridge = createDeferredV3Bridge(() => assert.fail('unbound worker started'), {
    readConfig: () => ({ profileRoot: '/fixture/profile', executable: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
    acceptPackage: () => ({ current: () => true }),
  });
  const f = await parityRuntime(t, { directHost: bridge, directBrowser: createV3Frontend(bridge),
    relayOptions: { engineBrowserOpen: true } });
  for (const browser of [bridge.browser, ' ' + bridge.browser.toUpperCase() + ' ', 'b' + '0'.repeat(32)]) {
    const { result } = await f.call('browser_open', { browser, url: 'https://example.org' });
    assert.equal(f.calls.filter(c => c.method === 'resolveApp').length, 0);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Turbo is unavailable/);
  }
  assert.equal(f.cards.length, 0);
});

test('Claude deferred catalog follows the bound turn without starting helpers', async t => {
  let starts = 0;
  const bridge = createDeferredV3Bridge(() => { starts++; }, {
    readConfig: () => ({ profileRoot: '/fixture/profile', executable: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
    acceptPackage: () => ({ current: () => true }),
  });
  const f = await parityRuntime(t, { directHost: bridge, directBrowser: createV3Frontend(bridge) });
  const listed = async () => (await f.request('tools/list')).result.tools.filter(tool => tool.name.startsWith('browser_')).length;
  assert.equal(await listed(), 0);
  assert.equal(await bridge.bind({ ...bridge.bootstrapEnvelope(), event: 'begin', turn: 'fixture', text: 'Read.' }), true);
  assert.equal(await listed(), 5);
  await bridge.endTurn();
  assert.equal(await listed(), 0);
  assert.equal(starts, 0);
  assert.equal(f.notices.filter(n => n.method === 'notifications/tools/list_changed').length, 2);
});

test('two release rounds dry-run all 24 pairs without login or launch', async () => {
  const { entryPairs } = await import('../bench/release-ab/v200/entry21.mjs');
  const { runBank } = await import('../bench/release-ab/v200/queue.mjs');
  const slots = entryPairs({ A: '/fixture/A', B: '/fixture/B', out: '/fixture/out', away: '/fixture/away', dryRun: true });
  assert.equal(slots.length, 48);
  assert.equal(new Set(slots.map(s => s.options.out)).size, 48);
  assert.equal(new Set(slots.map(s => s.options.smokeTarget)).size, 12);
  assert.deepEqual([...new Set(slots.filter(s => s.control).map(s => s.options.smokeTarget))].sort(), [
    'cc-haiku/cc-calendar-safari', 'cc-haiku/cc-dropdown-slow-safari',
    'native-haiku/textedit-edit', 'native-haiku/textedit-insert-line', 'native-haiku/textedit-replace-save',
  ]);
  assert.equal(slots.filter(s => s.control).length, 20);
  assert.equal(slots.filter(s => !s.control && s.options.smokeTarget === 'native-haiku/finder-create-folder').length, 4);
  for (const [i, { arm, options }] of slots.entries()) {
    const rows = [];
    const status = await runBank(options, { print: line => { if (line.startsWith('{')) rows.push(JSON.parse(line)); },
      readiness: { exists: () => false, login: () => assert.fail('no CLI') }, execute: () => assert.fail('dry run') });
    assert.equal(status, 1); // No credentials on the planning host.
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind + '/' + rows[0].task, options.smokeTarget);
    assert.equal(rows[0].side, 'G');
    assert.equal(rows[0].root, '/fixture/' + arm);
    assert.equal(options.smokeTarget, slots[i ^ 1].options.smokeTarget);
    assert.notEqual(arm, slots[i ^ 1].arm);
    if (i < 24) {
      assert.equal(options.smokeTarget, slots[i + 24].options.smokeTarget);
      assert.notEqual(arm, slots[i + 24].arm);
      assert.equal(arm, ['A', 'B', 'B', 'A'][i % 4]);
    }
  }
});
