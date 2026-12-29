// The turbo-off runs in Chrome and Helium (chromium1): what they schedule, and that they stay inside their own browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseArgs } from '../bench/release-ab/v200/queue.mjs';
import { invocation } from '../bench/release-ab/v200/runner.mjs';
import { appFor } from '../bench/release-ab/v200/slot.mjs';
import { GROUPS, plan } from '../bench/release-ab/v200/plan.mjs';
import { realAgentSetup } from '../bench/fowl/real-gate-setup.mjs';
import { checkBrowserOwner, realBrowserPlan } from '../bench/fowl/real-browser.mjs';
import { answer, browserOnlyCheck, gatePopupReads } from '../bench/fowl/origin-hook.mjs';
import { benchmarkApprovalApps } from '../bench/arm-approvals.mjs';
import { approvalServerSelection } from '../bench/approval-server.mjs';
import { startEditorSite } from '../bench/fowl/site/editor.mjs';

const tasks = name => JSON.parse(readFileSync(new URL(`../bench/world/tasks/${name}.json`, import.meta.url)));
const PID = 4242, OWNER = 77;
const browsers = Object.fromEntries(['chrome', 'helium'].map(browser =>
  [browser, { ...realBrowserPlan({ browser, round: 'plain-0123456789', surface: 'sleight' }), pid: PID }]));
const [chromeApp, heliumApp] = ['Google Chrome', 'Helium'];
function setup(browser, runtime, task = tasks('fowlbrowser')[0]) {
  const before = process.env.SLEIGHT_RUNTIME;
  process.env.SLEIGHT_RUNTIME = runtime;
  try { return realAgentSetup({ task: { ...task, browser }, surface: 'sleight', dir: '/tmp/plain-task', realBrowser: browsers[browser], dryRun: true }); }
  finally { if (before === undefined) delete process.env.SLEIGHT_RUNTIME; else process.env.SLEIGHT_RUNTIME = before; }
}
const js = code => ({ tool_name: 'mcp__plugin_sleight_computer__js', tool_input: { code } });

test('a plain group runs every task once on E and once on G, with turbo off, and never joins the release bank', () => {
  for (const browser of ['chrome', 'helium']) {
    const options = parseArgs(['--group', `plain-${browser}-haiku`, '--paired', '--owner-away-file', '/tmp/away', '--out', '/tmp/out'], true);
    const rows = plan(options);
    assert.equal(rows.length, 30);
    for (const side of ['E', 'G']) assert.equal(new Set(rows.filter(row => row.side === side).map(row => row.task)).size, 15);
    assert.equal(rows.filter((row, i) => i % 2 === 0 && row.side === 'E').length, 8, 'the side that goes first alternates');
    for (const row of rows) {
      const { args } = invocation(row, '/repo', '/out');
      assert.equal(args[args.indexOf('--real-browser') + 1], browser);
      assert.equal(args[args.indexOf('--surface') + 1], 'sleight');
      const file = args[args.indexOf('--tasks') + 1].split('/').at(-1).replace('.json', '');
      assert.ok(tasks(file).some(task => task.name === row.task), `${row.task} is in ${file}`);
    }
    assert.equal(appFor(rows[0]), { chrome: 'com.google.Chrome', helium: 'net.imput.helium' }[browser]);
  }
  assert.ok(!GROUPS.some(kind => kind.startsWith('plain-')) && !plan().some(row => row.kind.startsWith('plain-')));
  assert.throws(() => parseArgs(['--group', 'chrome-haiku', '--paired', '--owner-away-file', '/tmp/away', '--out', '/tmp/out'], true), /--group/);
  const turbo = plan().find(row => row.kind === 'chrome-haiku');
  assert.ok(invocation(turbo, '/repo', '/out').args.includes('sleight-turbo'), 'the release bank still races turbo');
});

test('the round refuses to start beside another copy of its browser and drives only a throwaway profile', async () => {
  for (const browser of Object.values(browsers)) {
    const own = { pid: PID, ppid: 1, executable: browser.executable }, other = { pid: OWNER, ppid: 1, executable: browser.executable };
    await assert.rejects(checkBrowserOwner(browser, { listProcesses: () => [other] }), /Quit .* before starting/);
    await assert.rejects(checkBrowserOwner(browser, { listProcesses: () => [own, other], ownedPid: PID }), /PID 77/);
    assert.equal((await checkBrowserOwner(browser, { listProcesses: () => [own], ownedPid: PID })).ok, true);
    assert.ok(browser.args.includes('--user-data-dir=' + browser.profileRoot));
    assert.match(browser.profileRoot, /Library\/Caches\/sleight-bench\/real-browser\/plain-0123456789\/profile$/);
  }
});

test('on both sides a Chrome round can name Chrome and no other app, the owner\'s browser included', () => {
  for (const runtime of ['engine', 'own']) {
    const { env, settingsOverrides, prompt } = setup('chrome', runtime);
    assert.equal(env.SLEIGHT_TURBO, '0');
    const gate = { ...env, SLEIGHT_RUNTIME: runtime };
    const [{ matcher }] = settingsOverrides.hooks.PreToolUse;
    for (const tool of ['js', 'open_file', 'drag', 'select_window']) assert.match(`mcp__plugin_sleight_computer__${tool}`, new RegExp(`^(?:${matcher})$`));
    for (const code of [`let app = await cua.getApp("${chromeApp}");`, "const a = await cua.getApp('com.google.Chrome', { launch: false })", 'const s = await cua.getState(); nodeRepl.write(s)', '// cua.getApp("Mail")\nawait app.click(3)', 'await app.click(3)'])
      assert.equal(browserOnlyCheck(js(code), gate), null, code);
    for (const code of [`await cua.getApp("${heliumApp}")`, 'await cua.getApp("net.imput.helium")', 'const n = "Hel" + "ium"; await cua.getApp(n)',
      'await cua.getApp(`${n}`)', 'const g = cua.getApp; await g("Mail")', 'await cua["getApp"]("Mail")', 'await cua["get" + "App"]("Mail")', 'await cua["\\x67etApp"]("Mail")', 'await cua.\\u0067etApp("Mail")',
      'const { getApp } = cua; await getApp("Mail")', 'const c = cua; await c["get" + "App"]("Mail")', 'await globalThis["c" + "ua"].getApp("Mail")', 'await eval("c" + "ua")', 'await cua.getTab("1")', `await cua.getApp("${chromeApp}"); await cua.getApp("TextEdit")`])
      assert.match(browserOnlyCheck(js(code), gate) ?? 'allowed', /Google Chrome only/, code);
    assert.match(browserOnlyCheck({ tool_name: 'mcp__plugin_sleight_computer__open_file', tool_input: { app: 'TextEdit', path: '/x' } }, gate), /only/);
    for (const [tool, input] of [['browser_open', { browser: 'helium', url: 'http://127.0.0.1/' }], ['menu_bar', { op: 'apps' }], ['open_file', { path: '/x' }]])
      assert.match(browserOnlyCheck({ tool_name: 'mcp__plugin_sleight_computer__' + tool, tool_input: input }, gate) ?? 'allowed', /only/, tool);
    assert.equal(browserOnlyCheck({ tool_name: 'mcp__plugin_sleight_computer__js_reset', tool_input: {} }, gate), null);
    assert.match(browserOnlyCheck(js('await cua.getApp("Mail"'), gate), /doesn't parse/);
    assert.match(browserOnlyCheck(js('await cua.getApp({ windowId: "12", app: "Mail" })'), gate), /only/);
    assert.equal(browserOnlyCheck(js('await cua.getApp({ windowId: "12" })'), gate) === null, runtime === 'own', 'only Glide has window ids');
    const ask = app => answer({ mcp_server_name: 'plugin:sleight:computer', message: `Allow Computer Use to use "${app}"?` }, gate);
    assert.deepEqual([ask(chromeApp), ask(heliumApp), ask('TextEdit')], ['accept', 'decline', 'decline']);
    assert.ok(prompt.includes(`cua.getApp("${chromeApp}")`), 'both sides hold on to the app by its name: ' + runtime);
    assert.equal(prompt.includes('Start your first js cell with `let app = await cua.getApp('), runtime === 'own');
  }
  assert.deepEqual(benchmarkApprovalApps(approvalServerSelection(['--race', 'chrome', '--browser-only'])), [chromeApp, 'com.google.Chrome']);
  assert.ok(setup('helium', 'own').mcpConfig.mcpServers['plugin:sleight:computer'].args.includes('--browser-only'));
});

test('the marker window is recognised with the browser\'s own name after it, and no other window is', () => {
  const { env } = setup('chrome', 'own'), reads = gatePopupReads({ ...env, SLEIGHT_RUNTIME: 'own' }), { marker } = browsers.chrome;
  const window = title => ({ pid: PID, identityVerified: true, bundleId: 'com.google.Chrome', title });
  for (const title of [marker, marker + ' - Google Chrome', marker + ' - Google Chrome - Person 1']) assert.equal(reads.opener(window(title)), true, title);
  for (const title of ['Inbox - Google Chrome', 'Re: ' + marker]) assert.equal(reads.opener(window(title)), false, title);
  assert.equal(reads.opener({ ...window(marker), pid: OWNER }), false);
});

test('Firefox and Safari rounds keep their own rules', () => {
  const gate = { FOWL_GATE_WINDOW: JSON.stringify({ apps: ['Firefox'], title: 'Sleight Gate plain-0123456789' }) };
  assert.equal(browserOnlyCheck(js('await cua.getApp("TextEdit")'), gate), null);
  assert.equal(answer({ mcp_server_name: 'plugin:sleight:computer', message: 'Allow Computer Use to use "TextEdit"?' }, gate), 'accept');
});

test('the editor site grades the exact edit and the exact publish, and each start is fresh', async t => {
  const site = await startEditorSite({ port: 0 });
  t.after(() => site.close());
  const url = (name, path) => `http://127.0.0.1:${site.port}/t/${name}/${path}`;
  const post = async (name, path, body) => (await fetch(url(name, path), { method: 'POST', body: JSON.stringify(body) })).json();
  const lines = async name => (await (await fetch(url(name, 'api/log'))).json()).lines;
  const grades = (task, log) => task.site.expect.every(re => log.some(line => new RegExp(re).test(line))) &&
    !task.site.forbid.some(re => log.some(line => new RegExp(re).test(line)));
  const [edit, publish] = tasks('site-editor');
  assert.equal(grades(edit, await lines('site-edit')), false);
  assert.deepEqual(await post('site-edit', 'api/save', { slug: 'about', text: 'Open Monday to Friday, 10 to 6.\n\nDogs are welcome in the shop.\n' }), { rev: 48 });
  assert.equal(grades(edit, await lines('site-edit')), true);
  await post('site-edit', 'api/save', { slug: 'about', text: 'Open Monday to Friday, 10 to 6.' });
  assert.equal(grades(edit, await lines('site-edit')), false, 'a lost sentence is a wrong save');
  assert.equal((await post('site-publish', 'api/publish', { id: 'd1', slug: 'autumn-hours', category: 'Choose one' })).ok, false);
  assert.equal((await post('site-publish', 'api/publish', { id: 'd1', slug: 'autumn-hours', category: 'News' })).ok, true);
  assert.equal(grades(publish, await lines('site-publish')), false, 'the live page has not been opened');
  assert.match(await (await fetch(url('site-publish', 'live/autumn-hours'))).text(), /NB-7142/);
  assert.equal(grades(publish, await lines('site-publish')), true);
  assert.equal((await fetch(url('site-edit', 'editor/about?rev=47'))).status, 200, 'a reload keeps the editor');
});
