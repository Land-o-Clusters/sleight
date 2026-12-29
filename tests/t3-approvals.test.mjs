// Approvals in T3 Code, which runs Claude Code and shows its forms in its own window and phone app. From 1.6.7.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { createRelay } from '../plugins/sleight/lib/relay.mjs';
import { allowCommand, approvalOptions, settingsChangeRefusal } from '../plugins/sleight/lib/launch.mjs';
import { measuredSigner } from '../plugins/sleight/lib/app-signer.mjs';
import { savedLaunchAllowed, silentEnrollmentAllowed } from '../plugins/sleight/lib/mac-driver/launch-approval.mjs';
import { physicalApprovalNotice, noPromptNotice, notOfferedNotice, resolveApp } from '../plugins/sleight/lib/remote-approvals.mjs';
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
const t3 = { hostShowsForms: true };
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
    assert.equal(!!form(h, 'again'), action === 'cancel', 'a no holds, and after a cancel the next request asks again');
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
    ['the same, asked every time', [['open_file', 'com.apple.Safari'], 'Open this file?', { once: true }], 'not offered'],
    ['the same, with a warning', [['open_file', 'com.apple.Safari'], 'Allow it?', { appWarning: 'This app could be dangerous.' }], 'not offered'],
    ['a one-time confirmation', [['fixture'], 'Confirm this action?', { once: true }], 'not offered'],
  ]) {
    const h = session(t, { ...t3, localTools: consent(args) });
    h.call({ id: 10, method: 'tools/call', params: { name: 'fixture', arguments: {} } }); await tick();
    const asked = h.client.find(row => row.method === 'elicitation/create');
    if (waits === 'not offered') {
      assert.equal(asked, undefined, name); assert.equal(h.client.find(row => row.id === 10)?.result.content[0].text, notOfferedNotice); continue;
    }
    assert.ok(asked, name);
    assert.equal(h.client.some(row => row.id === 10), false, name);
    h.call({ id: asked.id, result: { action: 'accept', content: {} } }); await tick();
    const reply = h.client.filter(row => row.id === 10);
    assert.equal(reply.length, 1, name);
    assert.equal(reply[0].result.content[0].text === 'sent', waits, name);
  }
});

test("in T3 with sleight's own panel chosen, nobody waits for a form that isn't sent", async t => {
  const h = session(t, { ...t3, ask: () => new Promise(() => {}), localTools: consent([['drag', 'com.apple.Safari'], 'Allow drag?', {}]) });
  h.call({ id: 10, method: 'tools/call', params: { name: 'fixture', arguments: {} } }); await tick();
  assert.equal(h.client.find(row => row.id === 10)?.result.content[0].text, physicalApprovalNotice);
});
test("in T3, away, every card but the plain question about an app keeps the away rule", async t => {
  const asks = message => c => { c.params.message = message; };
  // The last three ask about an app, but a yes from a host could not count for them, so no form is offered.
  for (const [name, change, notice = physicalApprovalNotice] of [['payment', asks('payment: confirm?')], ['action', asks('action: confirm?')], ['consent', asks('consent: confirm?')],
    ['more than the question', asks('Allow Computer Use to use "Safari"? Pay $20.')], ['two lines', asks('Allow Computer Use to use "Safari"?\nPay $20.')],
    ['connector', c => { c.params._meta.connector_id = 'other'; }],
    ['always only', c => { c.params._meta.persist = ['always']; }, notOfferedNotice],
    ['a terminal by ID', c => { c.params._meta.tool_params.app = 'com.apple.Terminal'; }, notOfferedNotice],
    ['terminal', c => { c.params._meta.tool_params.app = 'com.apple.Terminal'; c.params.message = 'Allow Computer Use to use "Terminal"? This app could be dangerous.'; }, notOfferedNotice]]) {
    const h = session(t, t3), c = card('other');
    change(c); h.js(10); await tick(); h.engine(c); await tick();
    assert.equal(h.client.find(row => row.id === 10)?.result.content[0].text, notice, name);
    assert.equal(h.client.some(row => row.method === 'elicitation/create'), notice === physicalApprovalNotice, name);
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

test('the app list holds Safari and Finder, and none of the helpers beside Finder', { skip: process.platform !== 'darwin' }, () => {
  const script = new URL('../plugins/sleight/lib/remote-approvals.js', import.meta.url).pathname;
  const run = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', script, '{"operation":"catalog"}'], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
  assert.equal(run.status, 0, run.stderr);
  const { apps: listed } = JSON.parse(run.stdout);
  assert.equal(resolveApp('Safari', listed)?.id, 'com.apple.Safari');
  assert.equal(resolveApp('Finder', listed)?.id, 'com.apple.finder');
  const services = listed.filter(app => app.path.startsWith('/System/Library/CoreServices/'));
  assert.ok(services.every(app => app.path.split('/').length === 5), 'only the folder\'s own apps');
  assert.equal(services.some(app => app.id === 'com.apple.dock' || app.id === 'com.apple.Siri'), false, 'no agent that runs unseen');
});

// Safari's real folder on macOS 27. The owner allowed exactly this one more, for Apple's own signature (2026-12-23).
const SEALED = '/System/Volumes/Preboot/Cryptexes/App/System/Applications/';
const signed = (path, signingAuthority = 'apple', teamIdentifier = '') => ({ app: 'com.apple.Safari', path, identity: { path, signingAuthority, teamIdentifier } });
test('Always allow takes Safari in its sealed folder, signed by Apple, and nothing near it', () => {
  assert.equal(savedLaunchAllowed(signed(SEALED + 'Safari.app')), true);
  assert.equal(silentEnrollmentAllowed('com.apple.Safari', SEALED + 'Safari.app', 'apple'), true, 'an entry saved by 1.6.7 gets its signer on first use');
  for (const [authority, team] of [['developer-id', 'FIXTURE123'], ['app-store', 'FIXTURE123'], ['apple', 'FIXTURE123'], ['ad-hoc', ''], ['untrusted', '']])
    assert.equal(savedLaunchAllowed(signed(SEALED + 'Safari.app', authority, team)), false, authority + team);
  assert.equal(silentEnrollmentAllowed('com.fixture.App', SEALED + 'App.app', 'FIXTURE123'), false);
  for (const path of ['/System/Volumes/Preboot/Cryptexes/OS/System/Applications/Safari.app', '/System/Volumes/Preboot/Cryptexes/App/System/Library/Safari.app',
    '/System/Volumes/Preboot/Cryptexes/App/System/Applications-x/Safari.app', '/System/Volumes/Preboot/Cryptexes/Incoming/Safari.app',
    '/System/Volumes/Preboot/Safari.app', '/System/Cryptexes/App/System/Applications/Safari.app', SEALED + '../../Safari.app', SEALED + 'Safari'])
    assert.equal(savedLaunchAllowed(signed(path)), false, path);
});

// Answers codesign as macOS does for an app with these fields.
const codesign = ({ id = 'com.apple.Safari', team = 'not set', anchor = 'anchor apple', valid = true } = {}) => args =>
  args[0] === '-dvvv' ? { status: 0, stderr: `Executable=/x\nIdentifier=${id}\nTeamIdentifier=${team}\n` }
    : { status: args[1]?.startsWith('-R=') ? args[1] === '-R=' + anchor ? 0 : 3 : valid && ['--strict', '--deep', '--all-architectures'].every(flag => args.includes(flag)) ? 0 : 1 };
const DEVELOPER = 'anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
test('allow add measures the signer as Glide does, or gives none', { skip: process.platform !== 'darwin' && 'macOS paths' }, async () => {
  const safari = { id: 'com.apple.Safari', path: SEALED + 'Safari.app' }, firefox = { id: 'org.mozilla.firefox', path: '/Applications/Firefox.app' };
  const signer = (app, facts) => measuredSigner(app, { run: codesign({ id: app.id, ...facts }) });
  assert.equal(await signer(safari), 'apple');
  assert.equal(await signer(firefox, { team: '43AQ936H96', anchor: DEVELOPER }), '43AQ936H96');
  for (const [name, app, facts] of [['a broken signature', safari, { valid: false }], ['another identifier', safari, { id: 'com.fixture.Fake' }],
    ['ad hoc', firefox, { anchor: 'none' }], ['no team', firefox, { anchor: DEVELOPER }], ['a developer in the sealed folder', safari, { team: '43AQ936H96', anchor: DEVELOPER }],
    ['another folder', { ...firefox, path: '/Volumes/Backup/Firefox.app' }, { team: '43AQ936H96', anchor: DEVELOPER }]]) assert.equal(await signer(app, facts), undefined, name);
  if (existsSync(safari.path)) assert.equal(await measuredSigner(safari), 'apple', 'the real Safari on this Mac');
});

const signers = { 'com.apple.Safari': 'apple', 'org.mozilla.firefox': '43AQ936H96' };
// The whole command after the terminal check: names to bundle IDs, the sheets, then what is saved.
const said = [];
async function addApps(names, { answer = () => 'ok', gate = () => undefined, signer = app => signers[app.id], catalog = apps, enforce = false } = {}) {
  const sheets = [], saved = [], lines = [], args = ['allow', 'add', ...names];
  let confirmed;
  const refusal = await settingsChangeRefusal(args, { gate, onConfirmed: value => { confirmed = value; },
    allow: { catalog: async () => ({ apps: catalog }), signer, enforce, notice: text => said.push(text) },
    confirmation: { presence: async () => true, notice() {}, confirm: async found => { sheets.push(found); return answer(sheets.length); } } });
  const code = refusal === undefined ? await allowCommand(args, { confirmed, add: (...entry) => saved.push(entry), out: text => lines.push(text) }) : 3;
  return { sheets, saved, code, text: refusal ?? lines.join('') };
}
test('allow add: the sheet names the bundle IDs, and they are saved with their signers', async () => {
  said.length = 0;
  const both = await addApps(['Safari', 'firefox', 'com.apple.safari'], { answer: () => { said.push('SHEET'); return 'ok'; } });
  assert.deepEqual(said, ['sleight: Safari (com.apple.Safari) is signed by Apple.\nsleight: Firefox (org.mozilla.firefox) is signed by team 43AQ936H96.\n', 'SHEET'], 'the signers show before the sheet');
  assert.deepEqual(both.sheets, [{ key: 'allow-add', subject: 'com.apple.Safari, org.mozilla.firefox' }], 'one sheet when the list fits');
  assert.deepEqual(both.saved, [['com.apple.Safari', 'high', { launchTeam: 'apple' }], ['org.mozilla.firefox', 'high', { launchTeam: '43AQ936H96' }]]);
  assert.equal(both.code, 0);
  assert.match(both.text, /Always allowed: Safari \(com\.apple\.Safari\), signed by Apple\. Payments still ask\./);
});
test('allow add: all names resolve and verify before any sheet, or nothing changes', async () => {
  const odd = [...apps, { id: 'com.apple.Passwords', name: 'Passwords' }, { id: 'com.apple.systempreferences', name: 'System Settings' },
    { id: 'net.kovidgoyal.kitty', name: 'kitty' }, { id: 'com.openai.codex', name: 'ChatGPT' }, { id: 'com.' + 'x'.repeat(110), name: 'Under' }, { id: 'one.same', name: 'A' }, { id: 'one.same', name: 'B' }];
  for (const names of [['Safari', 'Missing'], ['Twin'], ['Safari', 'Terminal'], ['Passwords'], ['System Settings'], ['kitty'], ['ChatGPT'], ['one.same'], Array(10).fill('Safari'), ['x'.repeat(101)]]) {
    const refused = await addApps(names, { catalog: odd, signer: () => 'apple' });
    assert.deepEqual([refused.sheets, refused.saved, refused.code], [[], [], 3], names.join());
    assert.match(refused.text, /Nothing changed\./, names.join());
  }
  assert.match((await addApps(['Safari'], { signer: () => undefined })).text, /couldn't verify who signed Safari/);
  assert.match((await addApps(['Under'], { catalog: odd, signer: () => 'apple' })).text, /can't show the bundle ID of Under/, 'never a sheet that names nothing');
  const posing = await addApps(['Safari'], { signer: () => 'FIXTURE123' });
  assert.match(posing.text, /Safari has an Apple bundle ID, but macOS didn't sign it/); assert.deepEqual([posing.sheets, posing.saved], [[], []]);
  assert.match((await addApps(['Safari'], { enforce: true })).text, /only sleight's own card/);
  assert.equal((await addApps(['Safari'], { gate: () => 'refused by the terminal check' })).text, 'refused by the terminal check');
  assert.equal(await allowCommand(['allow', 'add', 'Safari'], { add: () => assert.fail('nothing was confirmed'), out() {} }), 3);
});
test('allow add: a list too long for one sheet gets one each, and only the confirmed apps are saved', async () => {
  const long = ['a', 'b', 'c'].map(name => ({ id: `com.fixture.${name.repeat(40)}`, name })), signer = () => 'FIXTURE123';
  const run = answer => addApps(['a', 'b', 'c'], { catalog: long, signer, answer });
  assert.deepEqual((await run(() => 'ok')).sheets.map(sheet => sheet.subject), long.map(app => app.id));
  const second = await run(n => n === 2 ? 'cancelled' : 'ok');
  assert.deepEqual([second.saved.map(([id]) => id), second.sheets.length, second.code], [[long[0].id], 2, 3]);
  assert.match(second.text, /Not added: b and c\./);
  for (const answer of ['cancelled', 'failed', 'timeout', 'unavailable']) assert.deepEqual((await run(() => answer)).saved, [], answer);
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
