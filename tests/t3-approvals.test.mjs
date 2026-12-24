// 1.6.7: approvals in T3 Code, which runs Claude Code and shows its forms in its own window and phone app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { allowCommand, approvalOptions } from '../plugins/sleight/lib/launch.mjs';
import { physicalApprovalNotice, notOfferedNotice, noPromptNotice, resolveApp } from '../plugins/sleight/lib/remote-approvals.mjs';
import { highStakesChange } from '../plugins/sleight/lib/person-confirm.mjs';
import { settingsCommand, settingsRefusal } from '../plugins/sleight/lib/person-gate.mjs';

const apps = [{ id: 'com.apple.Safari', name: 'Safari' }, { id: 'org.mozilla.firefox', name: 'Firefox' },
  { id: 'com.apple.Terminal', name: 'Terminal' }, { id: 'one.twin', name: 'Twin' }, { id: 'two.twin', name: 'Twin' }];
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };
const FORMS = { elicitation: {} };
function session(t, { capabilities = FORMS, catalog = apps, idleSeconds = 600, ...options } = {}) {
  const streams = Array.from({ length: 4 }, () => new PassThrough());
  const [clientIn, clientOut, serverIn, serverOut] = streams, client = [], server = [];
  clientOut.on('data', d => client.push(...String(d).trim().split('\n').map(JSON.parse)));
  serverIn.on('data', d => server.push(...String(d).trim().split('\n').map(JSON.parse)));
  const relay = createRelay({ clientIn, clientOut, serverIn, serverOut, changeReview: false, stderr: { write() {} },
    remoteApprovals: { presence: async () => ({ idleSeconds, locked: false }), catalog: async () => ({ apps: catalog, defaults: {} }) }, ...options });
  t.after(() => { relay.dispose(); streams.forEach(s => s.destroy()); });
  const call = message => clientIn.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  call({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities, clientInfo: { name: 'claude-code', version: '1' } } });
  return { client, server, call, engine: message => serverOut.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'),
    js: id => call({ id, method: 'tools/call', params: { name: 'js', arguments: { code: 'let app = await cua.getApp("Safari")' } } }) };
}
// As the ChatGPT engine writes it: the name in the text, the bundle ID in the metadata.
const card = (id, riskLevel = 'low') => ({ id, method: 'elicitation/create', params: { message: 'Allow Computer Use to use "Safari"?', mode: 'form',
  requestedSchema: { type: 'object', properties: {} },
  _meta: { connector_id: 'computer-use', tool_params: { app: 'com.apple.Safari' }, persist: ['session', 'always'], riskLevel } } });
// Wired as the launcher does it. sleight's own panel stays open here, since nobody is at the Mac.
const { hostShowsForms, panelAsk, answersForms } = approvalOptions({ CLAUDE_CODE_ENTRYPOINT: 't3-code' }, () => new Promise(() => {}));
const t3 = { hostShowsForms, panelAsk, answersForms };
const form = (h, id) => h.client.find(row => row.id === id && row.method === 'elicitation/create');
const engineAnswer = (h, id) => h.server.find(row => row.id === id && row.result);

test('T3 gets the approval while the call waits, wherever the person is, and one yes lasts for the session', async t => {
  const h = session(t, t3);
  h.js(10); await tick();
  h.engine(card('first')); await tick();
  assert.ok(form(h, 'first'), 'the form reaches T3');
  assert.equal(h.client.some(row => row.id === 10), false, 'the call still waits for the answer');
  assert.equal(engineAnswer(h, 'first'), undefined);
  h.call({ id: 'first', result: { action: 'accept', content: {} } }); await tick();
  assert.equal(engineAnswer(h, 'first').result.action, 'accept');
  h.engine(card('second')); await tick();
  assert.equal(form(h, 'second'), undefined, 'not asked again this session');
  assert.equal(engineAnswer(h, 'second').result.action, 'accept');
});

test("a no in T3 is a no, and T3's cancel grants nothing", async t => {
  for (const action of ['decline', 'cancel']) {
    const h = session(t, t3);
    h.engine(card(action)); await tick();
    h.call({ id: action, result: { action } }); await tick();
    assert.notEqual(engineAnswer(h, action)?.result.action, 'accept');
    h.engine(card('again')); await tick();
    assert.ok(form(h, 'again'), 'the next request asks again');
  }
});

for (const [name, options, notice] of [
  ['another host keeps ending the call at once', {}, physicalApprovalNotice],
  ["T3 with sleight's own panel keeps the card on the Mac", { ...t3, ask: () => new Promise(() => {}) }, physicalApprovalNotice],
  ['a host without forms and without a panel says that nothing is open', { ...t3, capabilities: {} }, noPromptNotice],
]) test('away: ' + name, async t => {
  const h = session(t, options);
  h.js(10); await tick();
  h.engine(card('card')); await tick();
  assert.equal(h.client.find(row => row.id === 10)?.result.content[0].text, notice);
  assert.notEqual(engineAnswer(h, 'card')?.result.action, 'accept');
});

const consent = args => ({ tools: [{ name: 'fixture', inputSchema: { type: 'object' } }],
  call: async (_name, _args, approve) => ({ content: [{ type: 'text', text: await approve(...args) ? 'sent' : 'declined' }] }) });
test('in T3, away, only session access to an app waits for the form', async t => {
  for (const [name, args, waits] of [
    ['open a file in an app, this session', [['open_file', 'com.apple.Safari'], 'Allow Claude to open files in Safari?', {}], true],
    ['the same, asked every time', [['open_file', 'com.apple.Safari'], 'Open this file?', { once: true }], false],
    ['the same, with a warning', [['open_file', 'com.apple.Safari'], 'Allow it?', { appWarning: 'This app could be dangerous.' }], false],
    ['a one-time confirmation', [['fixture'], 'Confirm this action?', { once: true }], false],
  ]) {
    const h = session(t, { ...t3, localTools: consent(args) });
    h.call({ id: 10, method: 'tools/call', params: { name: 'fixture', arguments: {} } }); await tick();
    const asked = h.client.find(row => row.method === 'elicitation/create');
    assert.equal(!!asked, waits, `${name}: only access to an app is a form`);
    if (!waits) assert.match(h.client.find(row => row.id === 10)?.result.content[0].text ?? '', /needs the user at the Mac/, name);
    else assert.equal(h.client.some(row => row.id === 10), false, name);
    if (asked) h.call({ id: asked.id, result: { action: 'accept', content: {} } });
    await tick();
    const reply = h.client.filter(row => row.id === 10);
    assert.equal(reply.length, 1, name);
    assert.equal(reply[0].result.content[0].text === 'sent', waits, name);
  }
});

test("in T3, away, every card but the plain question about an app keeps the away rule", async t => {
  const asks = message => c => { c.params.message = message; };
  for (const [name, change] of [['payment', asks('payment: confirm?')], ['action', asks('action: confirm?')], ['consent', asks('consent: confirm?')],
    ['more than the question', asks('Allow Computer Use to use "Safari"? Pay $20.')], ['two lines', asks('Allow Computer Use to use "Safari"?\nPay $20.')],
    ['always only', c => { c.params._meta.persist = ['always']; }],
    ['a terminal by ID', c => { c.params._meta.tool_params.app = 'com.apple.Terminal'; }],
    ['connector', c => { c.params._meta.connector_id = 'other'; }],
    ['terminal', c => { c.params._meta.tool_params.app = 'com.apple.Terminal'; c.params.message = 'Allow Computer Use to use "Terminal"? This app could be dangerous.'; }]]) {
    const h = session(t, t3), c = card('other');
    change(c); h.js(10); await tick(); h.engine(c); await tick();
    assert.equal(h.client.find(row => row.id === 10)?.result.content[0].text, notOfferedNotice, name);
    assert.equal(engineAnswer(h, 'other')?.result.action, 'decline', name);
  }
});

test('in T3 a yes counts even for an app the list does not know', async t => {
  const h = session(t, { ...t3, catalog: [] });
  h.js(10); await tick(); h.engine(card('unlisted')); await tick();
  h.call({ id: 'unlisted', result: { action: 'accept', content: {} } }); await tick();
  assert.equal(engineAnswer(h, 'unlisted').result.action, 'accept');
});

test('no notice claims a card where none was opened', () => {
  assert.match(physicalApprovalNotice, /card or form stays open/);
  assert.match(noPromptNotice, /nothing is waiting/);
  assert.doesNotMatch(noPromptNotice, /stays open|remains open/);
});

test('only T3 Code is taken for a host that shows forms', () => {
  const shows = env => approvalOptions(env, async () => 'cancel').hostShowsForms;
  assert.equal(shows({ CLAUDE_CODE_ENTRYPOINT: 't3-code' }), true);
  for (const entrypoint of [undefined, 'cli', 'sdk-ts', 'sdk-py', 'sdk-cli', 'claude-vscode', 'T3-Code', 't3-code-x'])
    assert.equal(shows({ CLAUDE_CODE_ENTRYPOINT: entrypoint }), false, String(entrypoint));
  assert.ok(approvalOptions({ CLAUDE_CODE_ENTRYPOINT: 't3-code', SLEIGHT_APPROVAL_PROMPT: 'dialog' }, async () => 'cancel').ask);
});

test('a saved Always allow for Safari answers its card once the app list knows Safari', async t => {
  const preapproved = { allows: (app, risk) => app === 'com.apple.Safari' && ['low', 'medium', 'high'].includes(risk), list: () => ['com.apple.Safari'] };
  for (const risk of ['low', 'high']) {
    const h = session(t, { ...t3, preapproved });
    h.engine(card('saved', risk)); await tick();
    assert.equal(engineAnswer(h, 'saved')?.result.action, 'accept', risk);
    assert.equal(form(h, 'saved'), undefined);
  }
  const without = session(t, { ...t3, preapproved, catalog: apps.slice(1) });
  without.engine(card('unknown')); await tick();
  assert.ok(form(without, 'unknown'), 'the 1.6.6 behavior: an unlisted Safari asks every time');
});

test('the app list holds Safari, which macOS keeps in its app Cryptex', { skip: process.platform !== 'darwin' }, () => {
  const script = new URL('../plugins/sleight/lib/remote-approvals.js', import.meta.url).pathname;
  const run = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', script, '{"operation":"catalog"}'], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(resolveApp('Safari', JSON.parse(run.stdout).apps)?.id, 'com.apple.Safari');
});

test('allow add saves each named app, all or none, and never one that is asked about every session', async () => {
  const run = async (...names) => {
    const saved = [], lines = [];
    const code = await allowCommand(['allow', 'add', ...names], { add: (...entry) => saved.push(entry), catalog: async () => ({ apps }), out: text => lines.push(text) });
    return { code, saved, text: lines.join('') };
  };
  assert.deepEqual((await run('Safari', 'firefox')).saved, [['com.apple.Safari', 'high'], ['org.mozilla.firefox', 'high']]);
  assert.match((await run('Safari')).text, /Always allowed: Safari \(com\.apple\.Safari\)\. Payments still ask\./);
  assert.deepEqual((await run('com.apple.safari')).saved, [['com.apple.Safari', 'high']]);
  for (const names of [['Safari', 'Missing'], ['Twin'], ['Safari', 'Terminal'], Array(10).fill('Safari')]) {
    const refused = await run(...names);
    assert.equal(refused.code, 2);
    assert.deepEqual(refused.saved, [], names.join());
    assert.match(refused.text, /Nothing changed\./);
  }
});

test('allow add needs a person in a terminal and their confirmation', () => {
  const args = ['allow', 'add', 'Safari'];
  assert.equal(settingsCommand([...args, 'Visual Studio Code', 'Evil\u202eApp\n']), 'allow add "Safari" "Visual Studio Code" "EvilApp"', 'the line above the Touch ID sheet names every app');
  assert.ok(highStakesChange(args), 'Touch ID or the password');
  const tty = { isTTY: true }, person = { stdin: tty, stdout: tty, env: {}, ancestors: () => ({ ok: true }) };
  assert.equal(settingsRefusal(args, person), undefined);
  assert.match(settingsRefusal(args, { ...person, env: { CLAUDE_CODE_ENTRYPOINT: 't3-code' } }), /started under an agent/);
  assert.match(settingsRefusal(args, { ...person, stdin: {} }), /no terminal/);
  assert.match(settingsRefusal(args, { ...person, ancestors: () => ({ ok: false, reason: 'agent' }) }), /started under an agent/);
});

test('a stuck input counter does not make a person at the Mac look away', () => {
  const run = (hid, session, device) => {
    const $ = Object.assign(value => value, { NSFileManager: {}, CGSessionCopyCurrentDictionary: () => ({ kCGSSessionOnConsoleKey: true, kCGSessionLoginDoneKey: true }),
      CGEventSourceSecondsSinceLastEventType: state => state === 1 ? hid : session, IOServiceMatching: key => key,
      IOServiceGetMatchingService: () => 9, IORegistryEntryCreateCFProperty: () => device * 1e9, IOObjectRelease() {} });
    const context = { $, ObjC: { import() {}, unwrap: x => x, deepUnwrap: x => x, castRefToObject: x => x } };
    runInNewContext(readFileSync(new URL('../plugins/sleight/lib/remote-approvals.js', import.meta.url), 'utf8'), context);
    return JSON.parse(context.run(['{"operation":"presence"}'])).idleSeconds;
  };
  assert.equal(run(351435, 7, 6), 7, 'stuck: the older of the two that still count');
  assert.equal(run(300, 298, 299), 300, 'away is still away');
  assert.equal(run(3, 900, 2), 3, 'a working counter decides alone');
});
