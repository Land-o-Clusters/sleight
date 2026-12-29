// A host that can answer a form by itself gets one only for session access to an app. Every other question goes to
// sleight's own panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { answersForms } from '../plugins/sleight/lib/host-label.mjs';
import { FlowRules } from '../plugins/sleight/lib/flow-rules.mjs';
import { notOfferedNotice, physicalApprovalNotice, unansweredNotice, panelCantAnswerNotice } from '../plugins/sleight/lib/remote-approvals.mjs';
import { removeTemp } from '../scripts/temp-leftovers.mjs';
import { callLocalTool, prepareOpenFile } from '../plugins/sleight/lib/launch.mjs';
import { APP, PERSON, SELF, SHORT, card, consent, session, settle } from './fixtures/self-answering-hosts.mjs';

test('which hosts can answer a form by themselves', () => {
  for (const [name, info, env] of SELF) assert.equal(answersForms(info, env), true, name);
  for (const [name, info, env] of PERSON) assert.equal(answersForms(info, env), false, name);
  assert.equal(answersForms(undefined, { CLAUDE_CODE_ENTRYPOINT: 'cli' }), false, 'Claude Code with no client name');
  assert.equal(answersForms({ name: 'sleight-replay' }, {}), false, "sleight's replay asks in the person's own terminal");
});

// Every question only a person may answer. ask(h) raises it and reports where its answer lands: a tool result or an engine reply.
const secret = () => new FlowRules({ version: 1, rules: [{ id: 'private', kind: 'pattern', pattern: 'SECRET', destinations: ['*'] }] });
const read = async (h, id, header) => { h.js(id, 'let app = await cua.getApp("TextEdit")'); await settle();
  h.engine({ id, result: { content: [{ type: 'text', text: header }] } }); await settle(); };
const viaEngine = options => ({ ask: h => { h.js(10, 'await cua.getApp("TextEdit")'); h.engine(card('q', options)); }, yes: h => h.engineGot('q')?.action === 'accept' });
const viaTool = (...asks) => ({ options: { localTools: consent(asks) }, ask: h => h.tool(10, 'fixture'), yes: h => h.said(10) === 'sent' });
// The ones whose yes lasts for the session. With nobody at the Mac only they leave a panel open, since only their yes is kept.
const SESSION = ['notifications', 'a tool in an app with a warning', 'a hover', 'a window choice', 'a terminal', 'a document for the session'];
const QUESTIONS = {
  'a one-time confirmation': viaTool([['terminal', APP], 'Send this command?', { once: true }]),
  'a one-time file open': viaTool([['open_file', APP], 'Open this file?', { once: true }]),
  notifications: viaTool([['notifications'], 'Allow Claude to read and use your notifications?']),
  'a tool in an app with a warning': viaTool([['drag', APP], 'Allow Claude to drag in TextEdit?', { appWarning: 'This app could be dangerous.' }]),
  'a hover': viaTool([['hover', APP], 'Allow Claude to hover in TextEdit?']),
  'a window choice': viaTool([['select_window', APP], 'Allow Claude to select a window in TextEdit?']),
  'a drag asked every time': { ...viaTool([['drag', APP], 'Allow Claude to drag in TextEdit?']), options: { approvalScope: 'once', localTools: consent([[['drag', APP], 'Allow Claude to drag in TextEdit?']]) } },
  'a flow exception': { options: { flowRules: secret() }, ask: async h => { h.js(9, 'await app.typeText("SECRET")'); await settle(); h.tool(10, 'flow_exception'); },
    yes: h => /allowed one identical retry/.test(h.said(10) ?? '') },
  "an action's confirmation": viaEngine({ message: 'Confirm this action?' }),
  'a payment in the words of the engine': viaEngine({ message: 'Pay $20.00 to Example?' }),
  'more than the app question': viaEngine({ message: 'Allow Computer Use to use "TextEdit"? Pay $20.' }),
  "another connector's card": viaEngine({ connector: 'other', message: 'Confirm purchase' }),
  "the browser connector's card": viaEngine({ connector: 'browser-use', message: 'Allow this site?' }),
  'a card that names no session': viaEngine({ persist: ['always'] }),
  'a terminal': viaEngine({ app: 'com.apple.Terminal', message: 'Allow Computer Use to use "Terminal"?' }),
  'app access asked on every action': { ...viaEngine(), options: { approvalScope: 'once' } },
  'a document for the session': { options: { approvalScope: 'document' }, setup: h => read(h, 1, 'Window: "a.txt", App: TextEdit\nURL: file:///tmp/a.txt\n1 text area'),
    ask: h => h.tool(10, 'document_scope'), yes: h => /^Approved /.test(h.said(10) ?? '') },
};
for (const [name, question] of Object.entries(QUESTIONS)) {
  test(`only sleight's panel asks about ${name}`, async t => {
    for (const host of name === 'a one-time confirmation' ? SELF : SHORT) for (const remote of [true, false]) {
      const label = `${host[0]}, remote=${remote}`, h = session(t, host, { remote, ...question.options });
      await question.setup?.(h); await question.ask(h); await settle();
      assert.equal(h.forms().length, 0, label);
      assert.equal(h.panels.length, 1, label);
      assert.ok(question.yes(h), `${label}: the yes is used`);
      const no = session(t, host, { remote, panel: 'decline', ...question.options });
      await question.setup?.(no); await question.ask(no); await settle();
      assert.equal(question.yes(no), false, `${label}: a no is a no`);
      assert.equal(no.forms().length, 0, label);
    }
  });
  const kept = SESSION.includes(name);
  test(`with nobody at the Mac, Claude is told so at once about ${name}, and ${kept ? 'the panel stays' : 'no panel opens'}`, async t => {
    for (const host of SHORT) {
      const h = session(t, host, { away: true, panel: 'wait', ...question.options });
      await question.setup?.(h); await question.ask(h); await settle();
      assert.equal(h.forms().length, 0, host[0]);
      assert.equal(h.panels.length, kept ? 1 : 0, host[0]);
      assert.equal(h.said(10), kept ? physicalApprovalNotice : notOfferedNotice, host[0]);
      assert.equal(question.yes(h), false, host[0]);
    }
  });
}

test('session access to an app is the one form, and it never offers Always', async t => {
  for (const host of SELF) {
    const h = session(t, host);
    h.engine(card('first')); await settle();
    assert.deepEqual(h.forms().map(row => row.id), ['first'], host[0]);
    assert.deepEqual(h.forms()[0].params.requestedSchema.properties, {}, host[0]);
    h.yes(h.forms()[0], { remember: 'Always' }); await settle();
    assert.equal(h.engineGot('first').action, 'accept', host[0]);
    h.engine(card('second')); await settle();
    assert.equal(h.engineGot('second').action, 'accept', `${host[0]}: one yes lasts for the session`);
    assert.deepEqual(h.writes, [], `${host[0]}: nothing is saved`);
    assert.equal(h.panels.length, 0, host[0]);
  }
});

test('with SLEIGHT_APPROVAL_PROMPT=dialog no question at all becomes a form', async t => {
  for (const host of SHORT) for (const remote of [true, false]) {
    for (const [name, question] of Object.entries({ ...QUESTIONS, 'access to an app': viaEngine() })) {
      const h = session(t, host, { remote, prompt: 'dialog', ...question.options }), label = `${host[0]}, remote=${remote}: ${name}`;
      await question.setup?.(h); await question.ask(h); await settle();
      assert.equal(h.forms().length, 0, label); assert.equal(h.panels.length, 1, label); assert.ok(question.yes(h), label);
    }
  }
});

test("only T3's own Claude thread waits for a form while nobody is at the Mac", async t => {
  for (const [host, waits] of [[SELF[2], true], [SELF[1], false], [SELF[0], false]]) {
    const h = session(t, host, { away: true });
    h.js(10, 'await cua.getApp("TextEdit")'); h.engine(card('q')); await settle();
    assert.equal(h.forms().length, 1, host[0]);
    assert.equal(waits ? h.said(10) : await h.told(10), waits ? undefined : physicalApprovalNotice, host[0]);
    h.yes(h.forms()[0]); await settle();
    h.engine(card('next')); await settle();
    assert.equal(h.engineGot('next').action, 'accept', `${host[0]}: the yes counts either way`);
  }
});

test('drag, menu_bar and open_file ask in the host\'s form too, once per app and session', async t => {
  for (const host of SHORT) for (const tool of ['drag', 'menu_bar', 'open_file']) {
    const h = session(t, host, { localTools: consent([[[tool, APP], `Allow ${tool}?`]]) });
    h.tool(10, 'fixture'); await settle();
    assert.equal(h.forms().length, 1, tool); assert.equal(h.panels.length, 0, tool);
    h.yes(h.forms()[0]); await settle();
    assert.equal(h.said(10), 'sent', tool);
  }
});

test('SLEIGHT_APPROVAL_PROMPT=client does not turn a person\'s question into a form', async t => {
  const h = session(t, SELF[0], { prompt: 'client', ...QUESTIONS['a one-time confirmation'].options });
  h.tool(10, 'fixture'); await settle();
  assert.equal(h.forms().length, 0); assert.equal(h.panels.length, 1); assert.equal(h.said(10), 'sent');
});

test('a client that takes no forms, with the panel turned off, gets neither', async t => {
  for (const name of ['a one-time confirmation', "an action's confirmation"]) {
    const h = session(t, SELF[0], { prompt: 'client', forms: false, ...QUESTIONS[name].options });
    await QUESTIONS[name].ask(h); await settle();
    assert.equal(h.forms().length + h.panels.length, 0, name); assert.equal(QUESTIONS[name].yes(h), false, name);
  }
});

test('a failed audit of the saved list goes to the panel', async t => {
  const preapproved = { allows: () => true, list: () => [APP] };
  const grantAudit = () => { throw Error('audit failed'); };
  for (const host of SHORT) for (const remote of [true, false]) {
    const h = session(t, host, { remote, preapproved, grantAudit, localTools: consent([[['drag', APP], 'Allow drag?']]) });
    h.engine(card('listed')); await settle();
    assert.equal(h.engineGot('listed')?.action, 'accept'); assert.equal(h.panels.length, 1);
    h.tool(10, 'fixture'); await settle();
    assert.equal(h.said(10), 'sent'); assert.equal(h.panels.length, 2); assert.equal(h.forms().length, 0);
  }
  const away = session(t, SELF[2], { away: true, panel: 'wait', preapproved, grantAudit, localTools: consent([[['drag', APP], 'Allow drag?']]) });
  away.tool(10, 'fixture'); await settle();
  assert.equal(away.said(10), notOfferedNotice, 'the next request would fail its audit too, so no yes would be kept');
  away.engine(card('listed')); await settle(); assert.equal(away.engineGot('listed').action, 'decline');
  assert.equal(away.forms().length + away.panels.length, 0);
});

test('a question that needs more than a yes or a no is refused, and Claude is told that nothing was shown', async t => {
  for (const [change, value] of [['schema', { type: 'object', properties: { note: { type: 'string' } }, required: ['note'] }], ['mode', 'url']]) {
    for (const host of SHORT) {
      const h = session(t, host), asked = card('q', { connector: 'other', message: 'Which one?', ...change === 'schema' ? { schema: value } : {} });
      if (change === 'mode') asked.params.mode = value;
      h.js(10, 'await cua.getApp("TextEdit")'); h.engine(asked); await settle();
      assert.equal(h.forms().length + h.panels.length, 0, change);
      assert.equal(h.said(10), panelCantAnswerNotice, change);
      assert.notEqual(h.engineGot('q')?.action, 'accept', change);
      const ordinary = session(t, host, { remote: false }); ordinary.engine(asked); await settle();
      assert.equal(ordinary.forms().length + ordinary.panels.length, 0, change);
      assert.equal(ordinary.engineGot('q').action, 'cancel', change);
    }
  }
});

test('a card about an action never becomes access to the app', async t => {
  for (const remote of [true, false]) {
    const h = session(t, SELF[0], { remote });
    h.engine(card('action', { message: 'Confirm this action?' })); await settle();
    assert.equal(h.engineGot('action').action, 'accept');
    assert.equal(h.panels[0].scoped, false, 'the panel says Allow once');
    h.engine(card('app')); await settle();
    assert.equal(h.engineGot('app'), undefined, 'the app itself is still asked about');
    h.engine(card('again', { message: 'Confirm this action?' })); await settle();
    assert.equal(h.panels.length, 2, 'and so is the next action');
  }
});

// The person comes back and answers what was left open.
test('a late yes counts: for the session where the question said so', async t => {
  for (const [ask, byForm] of [[[['notifications'], 'Allow notifications?'], false], [[['drag', APP], 'Allow drag?'], true]]) {
    const h = session(t, SELF[0], { away: true, panel: 'wait', localTools: consent([ask]) });
    for (const id of [10, 11]) { h.tool(id, 'fixture'); assert.equal(await h.told(id), physicalApprovalNotice); }
    assert.equal(h.forms().length + h.panels.length, 1, 'a second request shares the open question');
    if (byForm) { h.yes(h.forms()[0]); await settle(); } else await h.press('accept');
    for (const id of [12, 13]) { h.tool(id, 'fixture'); await settle(); assert.equal(h.said(id), 'sent'); }
    assert.equal(h.forms().length + h.panels.length, 1);
  }
});

// Glide keeps its app card only in the session scope. In the others it is a one-time question, which a host may not answer.
test("Glide's app card is a form in the session scope only", async t => {
  for (const host of SHORT) for (const away of [false, true]) for (const [approvalScope, form] of [['session', true], ['once', false], ['document', false]]) {
    const h = session(t, host, { away, approvalScope, panel: 'wait' }), label = `${host[0]}, away=${away}: ${approvalScope}`;
    void h.relay.clientAppApproval(APP, 'Allow TextEdit?', { identity: 'one' }); await settle();
    assert.deepEqual([h.forms().length, h.panels.length], form ? [1, 0] : [0, away ? 0 : 1], label);
  }
});

test('one answer by the host lets one of two equal calls through', async t => {
  const h = session(t, SELF[0], { away: true }), ask = () => h.relay.clientAppApproval(APP, 'Allow TextEdit?', { identity: 'one' });
  const both = Promise.all([ask(), ask()]); await settle();
  assert.equal(h.forms().length, 1); h.yes(h.forms()[0]);
  assert.deepEqual(await both, [true, 'away']);
});

test('a late no grants nothing', async t => {
  const h = session(t, SELF[0], { away: true, panel: 'wait', localTools: consent([[['notifications'], 'Allow notifications?']]) });
  h.tool(10, 'fixture'); await settle(); await h.press('decline');
  h.tool(11, 'fixture'); await settle(); assert.equal(h.said(11), 'declined'); assert.equal(h.panels.length, 1);
});

// The launcher's own questions name the tool and the app, and leave out the file, the points and the menu item. So one yes
// must never reach another request, whether it came in time or not.
test("in the once scope, a yes to the launcher's own questions covers the one request it was given for", async t => {
  const FILES = ['/nonexistent/a.txt', '/nonexistent/b.txt'];
  const tools = {
    open_file: [{ app: 'TextEdit', path: FILES[0] }, { app: 'TextEdit', path: FILES[1] }],
    drag: [{ app: 'TextEdit', from: [1, 1], to: [2, 2] }, { app: 'TextEdit', from: [1, 1], to: [9, 9] }],
    menu_bar: [{ op: 'choose', app: 'TextEdit', path: ['One'] }, { op: 'choose', app: 'TextEdit', path: ['Two'] }],
  };
  for (const host of SHORT) for (const [name, [first, other]] of Object.entries(tools)) {
    const ran = [], run = async (_script, request) => { ran.push(request); return { ok: false, error: 'fixture' }; };
    const resolve = async () => APP;
    const h = session(t, host, { away: true, panel: 'wait', approvalScope: 'once', localTools: {
      tools: [{ name, inputSchema: { type: 'object' } }], prepareOpen: (args, approve) => prepareOpenFile(args, approve, { resolve }),
      call: (tool, args, approve, _run, resolved, prepared, options) => callLocalTool(tool, args, approve, run, resolved, prepared, { ...options, resolve }),
    } });
    const done = id => name === 'open_file' ? /^No file at /.test(h.said(id) ?? '') : ran.length > 0;
    const go = async (id, args) => { ran.length = 0; h.tool(id, name, args); await settle(); };
    const label = `${host[0]}, ${name}`;
    await go(1, first);
    assert.equal(h.panels.length, 0, label); assert.equal(h.said(1), notOfferedNotice, label); assert.equal(done(1), false, label);
    h.where.away = false;
    await go(2, first); assert.equal(h.panels.length, 1, label); assert.equal(done(2), false, `${label}: it waits`);
    await h.press('accept'); assert.ok(done(2), label);
    await go(3, other); assert.equal(h.panels.length, 2, `${label}: another target asks`); assert.equal(done(3), false, label);
    await h.press('accept'); assert.ok(done(3), label);
    await go(4, first); assert.equal(h.panels.length, 3, `${label}: the same request asks again`); assert.equal(done(4), false, label);
    await h.press('decline');
    await go(5, other); assert.equal(h.panels.length, 3, `${label}: a no holds for the tool in this app`); assert.equal(done(5), false, label);
    assert.match(h.panels[0].message, /TextEdit/); assert.equal(new Set(h.panels.map(panel => panel.message)).size, 1, 'the words are the same each time');
    assert.equal(h.forms().length, 0, label);
  }
});

test('open_file does not ask about an app it never opens a file in', async t => {
  for (const [app, id] of [['Terminal', 'com.apple.Terminal'], ['com.googlecode.iterm2', 'com.googlecode.iterm2'], ['ChatGPT', 'com.openai.chat'],
    ['Renamed', 'com.apple.Terminal'], ['Installer', 'com.apple.installer'], ['TextEdit', APP]]) {
    let asked = 0;
    const args = { app, path: '/nonexistent/a.txt' }, approve = async () => { asked++; return true; }, options = { resolve: async () => id, blocked: () => undefined, allowForbidden: true };
    const refuses = app !== 'TextEdit', prepared = prepareOpenFile(args, approve, options);
    assert.equal(await prepared.approval, !refuses, app); assert.equal(asked, refuses ? 0 : 1, app);
    if (app === 'Terminal') assert.equal(await prepareOpenFile(args, approve, { resolve: options.resolve }).approval, false, 'by its name alone');
    asked = 0;
    const result = await callLocalTool('open_file', args, approve, async () => assert.fail('no helper'), undefined, prepared, options);
    assert.match(result.content[0].text, refuses ? /^open_file doesn't open files in / : /^No file at /, app);
    assert.equal(asked, refuses ? 0 : 1, app);
  }
});

test('a Stop voids a late yes, and in the desktop app one counts too', async t => {
  const asks = [[['notifications'], 'Allow notifications?']];
  // T3 Code resumes only through its own card (tests/resume-card.test.mjs), so another such host stands in for the Stop.
  for (const [n, host, stop] of [[0, SELF[3], true], [0, PERSON[5], false]]) {
    const h = session(t, host, { away: true, panel: 'wait', localTools: consent(asks),
      stopEngine: async () => ({ collected: false }), inspectInput: async () => ({ ok: true }), stopGraceMs: 5 });
    h.tool(10, 'fixture', { n }); await settle();
    if (stop) { h.tool('stop', 'turn_ended', { sleight_stop: true }); await settle();
      for (let i = 0; i < 200 && !h.said('stop'); i++) await new Promise(resolve => setTimeout(resolve, 10));
      h.tool('resume', 'turn_ended', { sleight_resume: true }); await settle(); }
    await h.press('accept');
    h.tool(11, 'fixture', { n }); await settle();
    assert.equal(h.said(11), stop ? physicalApprovalNotice : 'sent', `${host[0]}, question ${n}`);
    assert.equal(h.panels.length, stop ? 2 : 1, `${host[0]}, question ${n}: ${stop ? 'asked again' : 'asked once'}`);
  }
});

test('a late yes to an app card counts where the panel offered the session, and no other card opens', async t => {
  const terminal = { app: 'com.apple.Terminal', message: 'Allow Computer Use to use "Terminal"?' };
  const h = session(t, SELF[0], { away: true, panel: 'wait', engineForbiddenTargets: true });
  h.engine(card('t1', terminal)); await settle();
  assert.match(h.panels[0].message, /could be dangerous/); assert.equal(h.panels[0].scoped, true); await h.press('accept');
  for (const id of ['t2', 't3']) { h.engine(card(id, terminal)); await settle(); assert.equal(h.engineGot(id).action, 'accept'); }
  // An action, another connector, the once scope, and an app the Mac's list can't tie to its ID.
  for (const [asked, options] of [[{ message: 'Confirm this action?' }], [{ connector: 'other' }], [{}, { approvalScope: 'once' }],
    [{ app: 'com.googlecode.iterm2', message: 'Allow Computer Use to use "iTerm2"?' }], [{ app: 'com.example.other', message: 'Allow Computer Use to use "Other"?' }]]) {
    const other = session(t, SELF[0], { away: true, panel: 'wait', ...options });
    other.js(10, 'await cua.getApp("TextEdit")'); other.engine(card('a1', asked)); await settle(); await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(other.engineGot('a1').action, 'decline'); assert.equal(other.said(10), notOfferedNotice);
    assert.equal(other.forms().length + other.panels.length, 0, JSON.stringify(asked));
  }
});

test('a late yes counts for a document and its riskier actions', async t => {
  const doc = session(t, SELF[0], { away: true, panel: 'wait', approvalScope: 'document' });
  await QUESTIONS['a document for the session'].setup(doc);
  doc.tool(10, 'document_scope'); await settle(); assert.match(doc.said(10), /needs the user at the Mac/);
  await doc.press('accept'); doc.tool(11, 'document_scope'); await settle();
  assert.match(doc.said(11), /^Approved /); assert.equal(doc.panels.length, 1);

  // The person approves a document, leaves, and the engine rates the next action riskier.
  const risky = session(t, SELF[0], { panel: 'wait', approvalScope: 'document' }), header = 'Window: "a.txt", App: TextEdit\nURL: file:///tmp/a.txt\n1 text area';
  const present = async id => {
    risky.where.away = false;
    risky.js(id, 'let app = await cua.getApp("TextEdit")'); await settle(); risky.engine(card('r' + id)); await settle(); await risky.press('accept');
    risky.engine({ id, result: { content: [{ type: 'text', text: header }] } }); await settle();
  };
  await present(1);
  risky.tool(2, 'document_scope'); await settle(); await risky.press('accept'); assert.match(risky.said(2), /^Approved /);
  for (const [id, want] of [[20, 'cancel'], [21, 'accept']]) {
    risky.where.away = true;
    risky.js(id, 'await app.typeText("x")'); await settle();
    risky.engine(card('risk' + id, { risk: 'high' })); await settle();
    assert.equal(risky.engineGot('risk' + id)?.action, want, `call ${id}`);
    risky.engine({ id, result: { content: [{ type: 'text', text: header }] } }); await settle();
    if (id === 20) { await risky.press('accept'); await present(30); }
  }
});

test('a one-window read in the document scope is refused with no panel while away', async t => {
  const h = session(t, SELF[0], { away: true, panel: 'wait', approvalScope: 'document' });
  h.js(1, 'let app = await cua.getApp("TextEdit")'); await settle();
  h.engine(card('w1')); await settle();
  assert.equal(h.engineGot('w1').action, 'cancel'); assert.equal(h.forms().length + h.panels.length, 0);
});

test('a site the window can\'t prove asks on the panel, and a late yes counts for that page', async t => {
  let limits = 1;
  const permissions = { state: () => ({ limits }), app: () => undefined, sitesLimited: () => true, noteApp() {},
    page: page => page?.unproven || !page ? "sleight can't tell which site this window shows" : undefined };
  const tree = 'Window: "Start", App: Firefox.\n0 standard window Start\n\t1 toolbar\n\t2 button Go';
  const page = (id, text) => ({ id, result: { content: [{ type: 'text', text }], _meta: { 'codex/toolSurface': { app: { appId: 'org.mozilla.firefox' } } } } });
  for (const change of ['the limits', 'the page']) {
    const h = session(t, SELF[0], { away: true, panel: 'wait', lease: true, permissions, webBrowser: () => true });
    h.js(1, 'let app = await cua.getApp("org.mozilla.firefox")'); await settle(); h.engine(page(1, tree)); await settle();
    h.js(2, 'await app.click(2)'); await settle();
    if (change === 'the limits') limits++;
    else { h.js(3, 'app = await cua.getApp("org.mozilla.firefox")'); await settle(); h.engine(page(3, tree.replaceAll('Start', 'Bank'))); await settle(); }
    await h.press('accept');
    h.js(4, 'await app.click(2)'); await settle();
    assert.equal(h.server.some(row => row.id === 4), false, `a yes from before ${change} changed`);
  }
  for (const away of [false, true]) {
    const h = session(t, SELF[0], { away, panel: 'wait', lease: true, permissions, webBrowser: () => true });
    h.js(1, 'let app = await cua.getApp("org.mozilla.firefox")'); await settle();
    h.engine(page(1, tree)); await settle();
    h.js(2, 'await app.click(2)'); await settle();
    assert.equal(h.forms().length, 0); assert.equal(h.panels.length, 1);
    assert.equal(h.server.some(row => row.id === 2), false);
    await h.press('accept');
    if (away) { h.js(3, 'await app.click(2)'); await settle(); }
    assert.ok(h.server.some(row => row.id === (away ? 3 : 2)));
    assert.equal(h.panels.length, 1);
  }
});

for (const guarded of [false, true]) test(`a change review offers Undo on ${guarded ? 'the guarded card' : 'the panel'}, and leaves the change pending on anything else`, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sleight-self-review-')));
  t.after(() => removeTemp(root));
  const edited = async (name, { host = SELF[0], ...options } = {}) => {
    const cards = [];
    const path = join(root, name), url = pathToFileURL(path).href, header = `Window: "${name}", App: TextEdit\nURL: ${url}\n1 text area`;
    writeFileSync(path, 'before\n');
    const h = session(t, host, { changeReview: true, ...options,
      ...guarded ? { reviewCard: async words => { cards.push(words); return options.panel === 'decline' ? 'cancel' : 'once'; } } : {} });
    await read(h, 1, header);
    h.js(2, 'await app.typeText("x")'); await settle();
    writeFileSync(path, 'after\n');
    h.engine({ id: 2, result: { content: [{ type: 'text', text: header }] } }); await settle();
    h.tool(10, 'review_changes', { op: 'review' }); await settle();
    assert.equal(h.forms().length, 0, name);
    if (guarded) assert.equal(h.panels.length, 0, name);
    return { h, cards, text: () => readFileSync(path, 'utf8') };
  };
  const undo = await edited('undo.txt');
  const shown = guarded ? undo.cards.map(card => [card.question, card.detail]) : undo.h.panels.map(panel => [panel.message, panel.extra.detail]);
  assert.equal(shown.length, 1); assert.match(shown[0][0], guarded ? /^Undo the agent's changes to / : /^Undo the changes to this file\?/);
  assert.match(shown[0][1], /Allow once restores the saved copy/);
  assert.equal(undo.text(), 'before\n');
  const no = await edited('no.txt', { panel: 'decline' });
  assert.equal(no.text(), 'after\n'); assert.match(no.h.said(10), /pending, no user decision/);
  const away = await edited('away.txt', { away: true, panel: 'wait' });
  assert.equal(away.h.said(10), notOfferedNotice); assert.equal(away.h.panels.length + away.cards.length, 0); assert.equal(away.text(), 'after\n');
  const t3 = await edited('t3.txt', { host: SELF[2] });
  assert.equal(t3.h.panels.length + t3.cards.length, 1); assert.equal(t3.text(), 'before\n');
});

test('a form nobody answers is withdrawn after five minutes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = session(t, SELF[2], { localTools: consent([[['drag', APP], 'Allow drag?']]) });
  h.tool(10, 'fixture'); await settle();
  const [form] = h.forms(); assert.ok(form);
  t.mock.timers.tick(300000); await settle();
  assert.equal(h.client.find(row => row.method === 'notifications/cancelled')?.params.requestId, form.id);
  assert.equal(h.said(10), unansweredNotice);
  // The form left open after a refusal, too.
  const away = session(t, SELF[0], { away: true });
  away.engine(card('left')); await settle();
  t.mock.timers.tick(299999); await settle(); assert.equal(away.client.some(row => row.method === 'notifications/cancelled'), false);
  t.mock.timers.tick(1); await settle();
  assert.equal(away.client.find(row => row.method === 'notifications/cancelled')?.params.requestId, away.forms()[0].id);
});

test("Claude Code's own terminal, and its remote sessions, keep their forms", async t => {
  for (const host of PERSON.slice(0, 5)) {
    for (const name of ['a one-time confirmation', 'notifications', 'a flow exception', "an action's confirmation", "another connector's card", 'a terminal']) {
      const question = QUESTIONS[name], h = session(t, host, question.options);
      await question.ask(h); await settle();
      assert.equal(h.forms().length, 1, `${host[0]}: ${name}`); assert.equal(h.panels.length, 0, `${host[0]}: ${name}`);
      h.yes(h.forms()[0]); await settle();
      assert.ok(question.yes(h), `${host[0]}: ${name}`);
    }
    const h = session(t, host); h.engine(card('app')); await settle();
    assert.deepEqual(h.forms()[0].params.requestedSchema.properties, {}, `${host[0]}: 2.0 has no Always in any form`);
    h.yes(h.forms()[0], { remember: 'Always' }); await settle();
    assert.deepEqual(h.writes, [], host[0]);
  }
  const desktop = session(t, PERSON[5], QUESTIONS['a one-time confirmation'].options);
  desktop.tool(10, 'fixture'); await settle();
  assert.equal(desktop.forms().length, 0); assert.equal(desktop.panels.length, 1);
});
