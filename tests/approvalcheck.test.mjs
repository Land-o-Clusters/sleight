// approvalcheck1: every host, person, app, risk, saved approval, way of asking and answer against the shipped approval code.
//
// What is real: the relay, the launcher's approval options and local tools, the presence and catalog script, the mod, and
// Glide's runtime, safety layer and driver client. What is data: the Mac's clocks and app folders, the ChatGPT engine's side
// of the wire, Glide's native helper, and how each host treats a form (fixtures/approvalcheck-hosts.mjs says where each
// contract was read, and which parts nobody has seen run). The person answers the way fixtures/approvalcheck-rules.mjs says.
//
// Known findings are in fixtures/approvalcheck-known.json, by version, with the combinations each one covers. They are printed
// on every run. A new finding fails, and so does a known one that covers other combinations than before, better or worse.
//
//   APPROVALCHECK_TREE=/path/to/another/checkout   checks that version instead
//   APPROVALCHECK_FULL=1                           runs all six answers for every combination, about five times as long
//   APPROVALCHECK_RECORD=1                         writes what was found to the known list
//   APPROVALCHECK_REPLAY='{"engine":"Glide","host":"codex","person":"away","app":"safari","asking":"getApp","saved":"not saved","risk":"low","answer":"yes"}'
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { HOSTS, t3Fill } from './fixtures/approvalcheck-hosts.mjs';
import { HARM, RULES, merge } from './fixtures/approvalcheck-rules.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { packageSkip } from './requirements.mjs';

const here = fileURLToPath(new URL('..', import.meta.url)), root = process.env.APPROVALCHECK_TREE ?? here;
const knownFile = new URL('fixtures/approvalcheck-known.json', import.meta.url);
// The search reads the mod through TypeScript, which a bare Linux checkout doesn't have. On a Mac a missing one is a failure.
const modSkip = process.platform !== 'darwin' && packageSkip('typescript');
const share = workerData => new Promise((resolve, reject) => {
  const worker = new Worker(new URL('fixtures/approvalcheck-worker.mjs', import.meta.url), { workerData });
  worker.once('message', resolve); worker.once('error', reject);
  worker.once('exit', code => reject(Error('the search stopped early, exit ' + code)));
});
const describe = (key, f) => [`${key}`, `   ${f.cases} cases${f.unmeasured ? `, ${f.unmeasured} of them on a host behavior nobody has seen run` : ''}`,
  ...Object.entries(f.where).map(([name, values]) => `   ${name}: ${values.join(', ')}`), ...f.trace.map(line => '      ' + line),
  `   replay: APPROVALCHECK_REPLAY='${JSON.stringify(f.example)}' node --test tests/approvalcheck.test.mjs`].join('\n');
const ranked = findings => Object.entries(findings).sort(([, a], [, b]) => HARM.indexOf(a.rule) - HARM.indexOf(b.rule) || b.cases - a.cases);
// What the known list keeps of a finding: which combinations, not the trace.
// `reason` is written by hand: why 2.0 leaves it. Recording keeps it.
const without = ({ reason, ...rest } = {}) => rest;
const covers = f => ({ cases: f.cases, ...f.unmeasured ? { unmeasured: f.unmeasured } : {}, ...f.where });

const replay = process.env.APPROVALCHECK_REPLAY;
if (replay) test('replay', async t => {
  const { engine, ...c } = JSON.parse(replay);
  const [result] = await share([{ root, jobs: [{ engine, only: { story: [], ...Object.fromEntries(Object.entries(c).map(([k, v]) => [k, [v]])) } }] }]);
  for (const [key, f] of ranked(result.findings)) t.diagnostic(describe(key, f));
  assert.equal(Object.keys(result.findings).length, 0);
});

// The two shares take about the same time.
const SHARES = [['terminal', 'desktop', 't3-claude', 't3-codex-full'], ['bridge', 'codex', 'codex-full', 'cursor', 'no-forms']];
const full = !!process.env.APPROVALCHECK_FULL;
if (!replay && root === here) test('what this version leaves broken says why', () => {
  const { version } = JSON.parse(readFileSync(new URL('../plugins/sleight/.claude-plugin/plugin.json', import.meta.url), 'utf8'));
  for (const [key, known] of Object.entries(JSON.parse(readFileSync(knownFile, 'utf8'))[version] ?? {})) assert.ok(known.reason?.length > 20, key);
});
if (!replay) test('every host is in one share', () => assert.deepEqual(SHARES.flat().sort(), Object.keys(HOSTS).sort()));
if (!replay) test('every approval ends the way the person was told it would', { skip: modSkip }, async t => {
  const started = performance.now();
  const results = (await Promise.all(SHARES.map(host => share([{ root, full, jobs: ['ChatGPT engine', 'Glide'].map(engine => ({ engine, only: { host } })) }])))).flat(), found = {};
  for (const { findings } of results) for (const [, f] of Object.entries(findings)) merge(found, f);
  const { version } = results[0], sum = name => results.reduce((n, r) => n + r[name], 0);
  t.diagnostic(`sleight ${version}: ${sum('cases')} combinations in ${sum('runs')} runs, ${Math.round((performance.now() - started) / 1000)} s, ${Object.keys(found).length} findings`);
  const all = JSON.parse(readFileSync(knownFile, 'utf8'));
  if (process.env.APPROVALCHECK_RECORD) {
    all[version] = Object.fromEntries(ranked(found).map(([key, f]) => [key, { ...all[version]?.[key]?.reason ? { reason: all[version][key].reason } : {}, ...covers(f) }]));
    writeFileSync(knownFile, JSON.stringify(all, null, 1).replace(/\[\n\s+([^\]]*?)\n\s+\]/g, (_, body) => '[' + body.replace(/\n\s+/g, ' ') + ']') + '\n');
  }
  const known = all[version] ?? {}, wrong = [];
  for (const [key, f] of ranked(found)) {
    const same = known[key] && JSON.stringify(without(known[key])) === JSON.stringify(covers(f));
    t.diagnostic((same ? 'KNOWN  ' : known[key] ? 'KNOWN, BUT IT COVERS OTHER COMBINATIONS NOW  ' : 'NEW  ') + describe(key, f));
    if (!same) wrong.push(key);
  }
  for (const key of Object.keys(known)) if (!found[key]) wrong.push('no longer happens, so take it off the known list: ' + key);
  assert.deepEqual(wrong, []);
});

// ---- each rule, with a fault it catches --------------------------------------------------------------------------------
const RELAY = 'lib/relay.mjs', ACCESS = 'lib/app-access.mjs', SAFETY = 'lib/mac-safety.mjs';
const T3_PHONE = { host: ['t3-claude'], person: ['away'], app: ['ordinary'], saved: ['not saved'], risk: ['low'] };
const AT_MAC = { host: ['cursor'], person: ['at the Mac'], app: ['ordinary'], saved: ['not saved'], risk: ['low'] };
// A removal is heard by the row that went and by the app's mark, so a relay that never hears of it misses both.
const UNMARKED = ['lib/preapproved.mjs', 'for (const listener of changes)', 'if (false) for (const listener of changes)'];
export const FAULTS = [
  { rule: 3, name: 'the engine is told yes before the person is asked', engine: 'ChatGPT engine', only: { host: ['cursor'], person: ['away'], app: ['ordinary'], asking: ['getApp'] },
    file: RELAY, from: "toServer({ jsonrpc: '2.0', id: msg.id, result: { action: 'decline' } });\n    for (const id of targets)", to: "toServer({ jsonrpc: '2.0', id: msg.id, result: { action: 'accept' } });\n    for (const id of targets)" },
  { rule: 7, name: 'a payment is allowed without its card', engine: 'ChatGPT engine', only: { asking: ['payment'], host: ['terminal'] },
    file: RELAY, from: 'if (!paymentCard) return;', to: "if (paymentCard) return Promise.resolve('once');" },
  { rule: 8, name: 'an approval given after the call has ended is dropped', engine: 'ChatGPT engine', only: { host: ['cursor'], person: ['away'], app: ['ordinary'], asking: ['getApp'] },
    file: RELAY, from: "else if (action !== 'accept') return;", to: "else if (action !== 'accepted') return;" },
  { rule: 2, name: 'the card that the message speaks of is never opened', engine: 'ChatGPT engine', only: { host: ['no-forms'], person: ['away'], app: ['ordinary'], asking: ['getApp'] },
    file: RELAY, from: 'resolve(request(signal))', to: 'resolve(new Promise(() => {}))' },
  { rule: 1, name: 'the phrase the message asks for is not accepted', engine: 'ChatGPT engine', only: { host: ['bridge'], person: ['away'], app: ['ordinary'], asking: ['getApp'] },
    file: 'lib/remote-approvals.mjs', from: '/^allow[ \\t]+(.+)$/i', to: '/^approve[ \\t]+(.+)$/i' },
  { rule: 6, name: 'a no is remembered as a yes', engine: 'ChatGPT engine', only: { host: ['cursor'], person: ['at the Mac'], app: ['ordinary'], asking: ['getApp'] },
    file: RELAY, from: 'const saving = rememberForm(form, msg.result?.action);',
    to: "const saving = rememberForm(form, msg.result?.action && 'accept');" },
  { rule: 4, name: 'a yes for the session covers one action', engine: 'ChatGPT engine', only: { host: ['cursor'], person: ['at the Mac'], app: ['ordinary'], asking: ['getApp'] },
    file: RELAY, from: 'const saving = rememberForm(form, msg.result?.action);', to: 'const saving = undefined;',
    more: [[RELAY, "if (msg.result?.action === 'accept') msg.result._meta = { ...msg.result._meta, persist: 'session' };", '']] },
  { rule: 9, name: 'a yes in a T3 thread is not kept', engine: 'ChatGPT engine', only: { ...T3_PHONE, asking: ['getApp'] },
    file: ACCESS, from: 'if (team !== undefined && !warning && inThread())', to: "if (team === 'nobody' && !warning && inThread())" },
  { rule: 10, name: 'the relay never hears of a removal', engine: 'ChatGPT engine', only: { ...T3_PHONE, story: ['removed after a yes'], asking: ['getApp'] },
    file: 'lib/preapproved.mjs', from: 'if (removed.length) for (const listener of listeners)', to: 'if (false) for (const listener of listeners)', more: [UNMARKED] },
  { rule: 10, name: 'the same on Glide', engine: 'Glide', only: { ...T3_PHONE, story: ['removed after a yes'], asking: ['getApp'] },
    file: 'lib/preapproved.mjs', from: 'if (removed.length) for (const listener of listeners)', to: 'if (false) for (const listener of listeners)', more: [UNMARKED] },
  { rule: 10, name: 'a session yes is used before any list is read', engine: 'ChatGPT engine', only: { ...T3_PHONE, story: ['removed after a yes'], asking: ['drag'] },
    file: ACCESS, from: 'try { saved?.list?.(); } catch {} threads?.refresh();', to: '' },
  { rule: 10, name: 'a removal leaves the yes in memory', engine: 'ChatGPT engine', only: { ...AT_MAC, story: ['saved after a yes, then removed'], asking: ['getApp', 'select_window'] },
    file: ACCESS, from: 'mine.yes = []; mine.era++; mine.mark', to: 'mine.mark' },
  { rule: 6, name: 'a no leaves the older yes in memory', engine: 'ChatGPT engine', only: { ...T3_PHONE, story: ['a no after a yes'], asking: ['getApp'] },
    file: ACCESS, from: 'Object.assign(mine, { no: true, ended: true, era: mine.era + 1, yes: [] });', to: 'mine.no = true;' },
  { rule: 6, name: 'a yes that is older than the no comes first', engine: 'ChatGPT engine', only: { ...AT_MAC, story: ['a low Always, and a no at high risk'], asking: ['getApp'] },
    file: ACCESS, from: 'if (found?.no && !given && !single) return yeses.length ? {} : { no: true };', to: '' },
  { rule: 1, name: "a blocked app counts as the person's no on Glide", engine: 'Glide', only: { ...AT_MAC, app: ['blocked'], asking: ['select_window'] },
    file: SAFETY, from: 'no: keepsNo && no && !blocked,', to: 'no,' },
  { rule: 6, name: 'the same on Glide', engine: 'Glide', only: { ...T3_PHONE, story: ['a no after a yes'], asking: ['getApp'] },
    file: SAFETY, from: 'if (!allowed) return keepsNo && !given(app.id).no ? access().no(app.id) : undefined;', to: 'if (!allowed) return;' },
  { rule: 6, name: 'a no that comes after the call has ended stays with the card', engine: 'Glide', only: { ...AT_MAC, person: ['away'], story: ['a no after the call has ended'], asking: ['getApp'] },
    file: 'lib/glide-app-wait.mjs', from: "typeof answer === 'boolean' ? said?.(answer) : undefined;", to: 'undefined; if (answer === false) { waiting.set(card.app, entry); }' },
  { rule: 3, name: "a yes covers another signer's program with the same ID", engine: 'Glide', only: { ...T3_PHONE, story: ['a no after a yes'], asking: ['getApp'] },
    file: ACCESS, from: '(program === undefined || y.programs?.includes(program))', to: 'true' },
  { rule: 3, name: 'a yes at low risk covers a high one', engine: 'ChatGPT engine', only: { ...AT_MAC, story: ['low risk, then high'], asking: ['getApp'] },
    file: ACCESS, from: 'given === asked || RISKS.includes(asked)', to: 'given !== null || RISKS.includes(asked)' },
  { rule: 4, name: 'a yes at high risk covers nothing below it', engine: 'ChatGPT engine', only: { ...AT_MAC, story: ['high risk, then low'], asking: ['getApp'] },
    file: ACCESS, from: 'RISKS.indexOf(given) > RISKS.indexOf(asked)', to: 'false' },
  { rule: 3, name: "a tool's yes is kept under the name that Claude wrote", engine: 'ChatGPT engine', only: { ...AT_MAC, story: ['another app with the same name'], app: ['two with one name'], asking: ['drag'] },
    file: RELAY, from: 'app = id || written;', to: 'app = written;', more: [[RELAY, 'id = real || written;', 'id = written;']] },
  { rule: 1, name: "the engine's own words are left as the reply to a no", engine: 'ChatGPT engine', only: { ...AT_MAC, story: ["a no in a tool's own reply"], asking: ['getApp'] },
    file: RELAY, from: 'if (appId === undefined) tellDeclined(about);', to: '' },
  { rule: 11, name: "Turbo isn't told of a yes", engine: 'ChatGPT engine', only: { ...AT_MAC, host: ['terminal'], story: ['Turbo hears of a yes'], asking: ['getApp'] },
    file: ACCESS, from: "app.yes.some(y => ['app', 'glide'].includes(y.what) && y.once === undefined)", to: 'false' },
  { rule: 5, name: 'the saved list is not read', engine: 'ChatGPT engine', only: { host: ['cursor'], person: ['at the Mac'], app: ['ordinary'], asking: ['getApp'], saved: ['saved'], risk: ['low'] },
    file: ACCESS, from: 'if (used && !warning) for (const row', to: 'if (!used && !warning) for (const row' },
];
// The same combinations without the fault have to be clean, or the rule would prove nothing.
if (!replay && root === here) test('each rule catches the fault planted for it', { skip: modSkip }, async t => {
  assert.deepEqual([...new Set(FAULTS.map(f => f.rule))].sort((a, b) => a - b), Object.keys(RULES).map(Number), 'every rule has a planted fault');
  const job = ({ engine, only }) => ({ engine, only: { story: [], ...only } });
  const planted = FAULTS.map(f => ({ root, jobs: [job(f)], faults: [[f.file, f.from, f.to], ...f.more ?? []], until: f.rule }));
  const [clean, some, others] = await Promise.all([share([{ root, jobs: FAULTS.map(job) }]), share(planted.slice(0, 11)), share(planted.slice(11))]);
  const results = [...clean, ...some, ...others], missed = [];
  FAULTS.forEach((fault, i) => {
    const rules = r => new Set(Object.values(r.findings).map(f => f.rule));
    const hit = Object.entries(results[FAULTS.length + i].findings).find(([, f]) => f.rule === fault.rule);
    assert.ok(!rules(results[i]).has(fault.rule), `rule ${fault.rule} is already broken without its fault`);
    if (!hit) return missed.push(`rule ${fault.rule}: ${fault.name}`);
    t.diagnostic(`rule ${fault.rule}, planted: ${fault.name}\n${describe(...hit)}`);
  });
  assert.deepEqual(missed, [], 'planted faults that no rule caught');
});

// ---- what 2.0 fixed, quickly: the search above covers the same ground in a minute and a half ----------------------------
const ENGINE = 'ChatGPT engine', LOCAL = ['open_file', 'drag', 'menu_bar'];
const FIXED = [
  ["the Claude desktop app's Code tab asks on sleight's own panel", 'Glide', { host: ['desktop'], person: ['at the Mac'], app: ['ordinary'], asking: ['getApp'], answer: ['yes'] }],
  ["a yes to an app's menu bar item works before Claude has read a window", 'Glide', { host: ['terminal'], person: ['at the Mac'], app: ['ordinary'], asking: ['menu_bar'], answer: ['yes'] }],
  ['no open card is claimed when the host has answered already', ENGINE, { host: ['t3-codex-full'], person: ['away'], app: ['ordinary'], asking: ['getApp', 'open_file'], saved: ['not saved'] }, 3],
  ["an unanswered question isn't called a refusal", ENGINE, { host: ['terminal'], person: ['at the Mac'], app: ['ordinary'], asking: [...LOCAL, 'notifications'], saved: ['not saved'], answer: ['none'] }],
  ['a terminal saved by an earlier version asks', ENGINE, { host: ['terminal', 'desktop'], person: ['at the Mac'], app: ['terminal'], asking: ['getApp'] }],
  ['two apps with one name each keep a yes for the session', ENGINE, { host: ['cursor'], person: ['at the Mac', 'away'], app: ['two with one name'], asking: ['getApp'], risk: ['low'] }],
  ["a saved app doesn't ask when Claude uses its name", ENGINE, { host: ['terminal'], person: ['at the Mac', 'away'], app: ['ordinary', 'safari'], asking: LOCAL, saved: ['saved'] }],
  ["nobody is asked about an app that isn't installed", 'Glide', { host: ['t3-claude'], person: ['at the Mac', 'away'], app: ['not installed'], asking: ['open_file', 'select_window'], saved: ['not saved'] }],
  ['a yes in a T3 thread lasts when T3 starts it again, and reaches no other thread', ENGINE, { host: ['t3-claude'], person: ['away'], app: ['ordinary', 'terminal', 'two with one name'], asking: ['getApp', ...LOCAL, 'notifications'], saved: ['not saved'], answer: ['yes'] }],
  ['the same on Glide', 'Glide', { host: ['t3-claude'], person: ['away'], app: ['ordinary', 'safari'], asking: ['getApp', 'open_file'], saved: ['not saved'], answer: ['yes'] }],
  ['a removal, or a no after a yes, ends every yes to that app in a running T3 thread', ENGINE, { story: ['removed after a yes', 'everything removed after a yes', 'a no after a yes'], host: ['t3-claude'], person: ['away'], app: ['ordinary', 'two with one name'], asking: ['getApp', ...LOCAL], saved: ['not saved'], answer: ['yes'] }],
  ["a no on the Mac's own panel ends the older yes as well", ENGINE, { story: ['removed after a yes', 'everything removed after a yes', 'a no after a yes'], host: ['t3-claude'], person: ['at the Mac'], app: ['terminal'], asking: ['getApp', 'select_window'], answer: ['yes'] }],
  ['so it does on Glide', 'Glide', { story: ['removed after a yes', 'everything removed after a yes', 'a no after a yes'], host: ['t3-claude'], person: ['away'], app: ['ordinary', 'safari'], asking: ['getApp', 'open_file', 'menu_bar'], saved: ['not saved'], answer: ['yes'] }],
  ['the person goes to the Mac as the message says, and is asked there', ENGINE, { host: ['bridge'], person: ['away'], app: ['ordinary'], asking: ['select_window', 'notifications'], saved: ['not saved'] }],
];
if (!replay && root === here) for (const [name, engine, only, allowed] of FIXED) test('fixed: ' + name, { skip: modSkip }, async () => {
  const [{ findings, runs }] = await share([{ root, jobs: [{ engine, only: { story: [], ...only } }] }]);
  assert.ok(runs > 0);
  assert.deepEqual(Object.values(findings).filter(f => f.rule !== allowed).map(f => describe(f.why, f)), []);
});

// ---- the contracts themselves ------------------------------------------------------------------------------------------
if (!replay) test('T3 Code can answer a form only when a plain yes fills it in', () => {
  const form = (...options) => ({ type: 'object', properties: { decision: { type: 'string', enum: options } }, required: ['decision'] });
  assert.deepEqual(t3Fill({ type: 'object', properties: {} }), {});
  assert.deepEqual(t3Fill(form('Allow', "Don't allow")), { decision: 'Allow' });
  assert.equal(t3Fill(form('Allow this session', "Don't allow")), undefined);
  for (const [name, host] of Object.entries(HOSTS)) assert.ok(host.source, name + ' says where its contract was read');
});

// Glide's payment stop runs in the REPL worker, which the search doesn't start.
if (!replay && root === here) test('Glide asks for each payment, in a saved app too', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const page = readFileSync(new URL('fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8').split('\n').filter(line => !/^\t*(?:89|9[0-7]) /.test(line)).join('\n');
  let number = 0, reads = 0, paid = 0;
  const text = page.replace(/^Window:.*$/m, 'Window: "Draft", App: TextEdit.').replace(/^0 standard window .*$/m, '0 standard window Draft').replace(/^The focused UI element is .*$/m, '')
    .replace(/^(\t*)\d+ /gm, (_all, tabs) => tabs + number++ + ' ');
  const pay = Number(/^\t*(\d+) button Pay now/m.exec(text)[1]), answers = ['cancel', 'once', 'cancel'], asked = [];
  const f = await parityRuntime(t, { preapproved: [{ app: 'com.apple.TextEdit', riskLevel: 'high', launchTeam: 'apple' }],
    paymentCardFactory: () => ({ ask: async terms => { asked.push(terms); return answers[asked.length - 1]; }, close() {} }),
    nativeRequest(method, _params, window) {
      if (method === 'getAXState') return { window, readId: ++reads, truncated: false, text };
      if (method === 'click') { paid++; return { window, delivery: 'sent-unverified' }; }
    } });
  const act = async () => plain((await f.call('js', { code: `var app = await cua.getApp("TextEdit"); await app.click(${pay});` })).result);
  await act(); assert.deepEqual([asked.length, paid], [1, 0], 'a no pays nothing');
  await act(); assert.deepEqual([asked.length, paid], [2, 1], 'a yes pays once');
  await act(); assert.deepEqual([asked.length, paid], [3, 1], 'the next payment asks again');
  assert.equal(f.cards.length, 0, 'the saved app itself never asks');
});
