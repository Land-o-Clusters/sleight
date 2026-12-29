// ff2 (study ff1, ideas 1 to 3): the batching rule in Glide's first-call docs, the "nothing changed" line after a click
// or Return, and the repeat line. Lines only: neither adds a check or refuses anything (LAWS D157).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadCompactor, GUARD_MARK, GUARD_END } from '../plugins/sleight/lib/compact-reads.mjs';
import { MAC_GLIDE_DOCS, MAC_REPL_DOCS } from '../plugins/sleight/lib/repl/docs.mjs';
import { glideJsDescription } from '../plugins/sleight/lib/tool-description.mjs';
import { skillRules } from '../plugins/sleight/lib/skill-rules.mjs';
import { readFileSync } from 'node:fs';
import { MAC_FIRST_GUIDE } from '../plugins/sleight/lib/repl/client.mjs';
import { OWN_CONFIRMATION_POLICY } from '../plugins/sleight/lib/runtime-select.mjs';
import { validatePlan } from '../plugins/sleight/lib/repl/plan-runner.mjs';

const page = (field = 'Value: ', title = 'Search', url = 'https://example.test/') =>
  `Window: "${title}", App: Safari.\n0 standard window ${title}\n\t1 web area Description: ${title}, URL: ${url}\n` +
  `\t\t2 text field ${field}\n\t\t3 button Search\n\t\t4 link About`;
const text = value => ({ type: 'text', text: value });
// The lines exactly as the model sees them (literal, so the base fails on each case rather than on an import).
const STILL_RETURN = "sleight: nothing changed in this window after Return. It may not submit here; click the page's Submit or Search button.";
const stillClick = label => `sleight: nothing changed in this window after ${label}. If it should have, look for a new window or click another control rather than this one again.`;
const repeated = labels => `sleight: this call repeats the last call's input (${labels}), which changed nothing.`;
function session(first = page()) {
  const c = createReadCompactor();
  c.process([text(first)], { code: 'await app.getAXState()' });
  const call = (code, tree, options = {}) => {
    const action = c.beginAction(code);
    return c.process([text(GUARD_MARK + tree + GUARD_END), ...(options.extra ?? []).map(text)],
      { action, code, ...options }).map(i => i.text).join('\n');
  };
  return { c, call };
}

const skill = name => readFileSync(new URL('../plugins/sleight/skills/drive-mac-apps/' + name, import.meta.url), 'utf8');
for (const [name, guidance] of Object.entries({
  tool: glideJsDescription(), start: MAC_REPL_DOCS, reference: MAC_GLIDE_DOCS,
  skill: skill('SKILL.md'), lean: skill('SKILL.lean.md'), delivered: skillRules(undefined, { SLEIGHT_RUNTIME: 'own' }),
})) test(name + ' groups known steps across loads and preserves dependent reads', t => {
  t.diagnostic(name + ' bytes ' + Buffer.byteLength(guidance));
  assert.doesNotMatch(guidance, /End it after a page load|Submit separately|Submit goes in its own call/i);
  assert.match(guidance, /app\.run\(\[/);
  assert.match(guidance, /(?:known steps|steps? you are sure of).*across (?:page )?loads/i);
  if (name === 'lean') assert.match(guidance, /Re-read after autocomplete, field-adding selection or async validation/);
  else if (name === 'tool') {
    assert.doesNotMatch(guidance, /Read before deciding/);
    assert.match(guidance, /Read for new choices/);
    const args = /app\.run\((.*)\)\./.exec(guidance)[1];
    const plan = validatePlan(...Function('url', 'topic', 'return [' + args + ']')('https://example.test/', '418'));
    assert.deepEqual(plan.steps[0].args, ['https://example.test/']);
    const tab = /New tab: (\{.*\})\./.exec(guidance)[1];
    assert.deepEqual(validatePlan([Function('url', 'return ' + tab)('https://example.test/')]).steps[0].args,
      ['https://example.test/', { newTab: true }]);
    assert.equal(plan.steps[1].verb, 'read');
    assert.deepEqual(plan.steps[1].target.query, { role: 'heading', text: '418' });
  }
  else assert.match(guidance, /Read first if a choice needs new content/);
});

test('idea 1: the first call says to batch sure steps, when to use app.run, and where to end a call', () => {
  assert.match(MAC_REPL_DOCS, /^Batch known steps across page loads\.$/m);
  assert.match(MAC_REPL_DOCS, /^await app\.run\(\[\{click:/m);
  assert.match(MAC_REPL_DOCS, /Submit only as requested and allowed\./);
  const example = /await app\.run\((.*)\)$/m.exec(MAC_REPL_DOCS)[1];
  const plan = validatePlan(...Function('return [' + example + ']')());
  assert.equal(plan.steps[0].verb, 'click');
  assert.deepEqual(plan.steps[0].expect, { text: 'Your cart' });
  assert.deepEqual(plan.stopOn, [{ text: 'Sign in' }]);
  const first = Buffer.byteLength([OWN_CONFIRMATION_POLICY, MAC_REPL_DOCS, MAC_FIRST_GUIDE].join('\n'));
  assert.ok(first < 1800, String(first));
});

test('idea 2: Return that leaves the window as it was gets the fact and the Submit hint', () => {
  const { call } = session();
  const out = call('await app.pressKey("Return")', page());
  assert.ok(out.split('\n').includes(STILL_RETURN), out);
});

test('idea 2: a numbered click that changes nothing names the click; one that changes something does not', () => {
  const { call } = session();
  const out = call('await app.click(4);\nawait app.getAXState();', page());
  assert.ok(out.split('\n').includes(stillClick('click 4')), out);
  const moved = call('await app.click(4)', page('Value: ', 'About', 'https://example.test/about'));
  assert.doesNotMatch(moved, /nothing changed/);
  const typed = session().call('await app.typeText("mugs"); await app.pressKey("Return")', page('Value: mugs'));
  assert.doesNotMatch(typed, /nothing changed/);
});

test('idea 2: no line while loading, after a failure, without a comparison or for other keys', () => {
  assert.doesNotMatch(session().call('await app.pressKey("Return")', page(), { extra: ['sleight: page loading'] }), /nothing changed/);
  assert.doesNotMatch(session().call('await app.pressKey("Return")', page(), { failed: true }), /nothing changed/);
  assert.doesNotMatch(session().call('await app.pressKey("Tab")', page()), /nothing changed/);
  assert.doesNotMatch(session().call('await app.click(4); await app.pressKey("super+s")', page()), /nothing changed/);
  const fresh = createReadCompactor();
  const action = fresh.beginAction('await app.pressKey("Return")');
  const out = fresh.process([text(GUARD_MARK + page() + GUARD_END)], { action, code: 'await app.pressKey("Return")' });
  assert.doesNotMatch(out.map(i => i.text).join('\n'), /nothing changed/);
  const overlap = session(), act = overlap.c.beginAction('await app.click(4)');
  act.overlap = true;
  assert.doesNotMatch(overlap.c.process([text(GUARD_MARK + page() + GUARD_END)], { action: act, code: 'await app.click(4)' })
    .map(i => i.text).join('\n'), /nothing changed/);
});

test('idea 3: the same input again after it changed nothing gets the repeat line, once per repeat', () => {
  const { call } = session();
  const code = 'await app.click(4)';
  assert.doesNotMatch(call(code, page()), /repeats/);
  const second = call(code, page());
  assert.ok(second.split('\n').includes(repeated('click 4')), second);
  assert.ok(call(code, page()).split('\n').includes(repeated('click 4')));
});

test('idea 3: a read between that shows no change keeps the claim; a change, other input or a failure ends it', () => {
  const s = session(), code = 'await app.fill(2, "mugs"); await app.pressKey("Return")';
  s.call(code, page());
  s.c.process([text(page())], { code: 'await app.getAXState()' });
  assert.ok(s.call(code, page()).split('\n').includes(repeated('fill 2, pressKey Return')));
  const changed = session();
  changed.call(code, page());
  changed.c.process([text(page('Value: x'))], { code: 'await app.getAXState()' });
  assert.doesNotMatch(changed.call(code, page('Value: x')), /repeats/);
  const other = session();
  other.call('await app.click(4)', page());
  other.call('await app.click(3)', page());
  assert.doesNotMatch(other.call('await app.click(4)', page()), /repeats/);
  const failed = session();
  failed.call('await app.click(4)', page());
  assert.doesNotMatch(failed.call('await app.click(4)', page(), { failed: true }), /repeats/);
});

test('idea 3: input that changed something is not a repeat, and typed text never prints', () => {
  const s = session();
  s.call('await app.click(3)', page('Value: ', 'Results', 'https://example.test/r'));
  assert.doesNotMatch(s.call('await app.click(3)', page('Value: ', 'Results', 'https://example.test/r')), /repeats/);
  // Typed text tells calls apart (a parenthesis inside it included) but never prints.
  const typed = session(page('Value: hidden')), code = 'await app.typeText("secret (1)"); await app.setValue(2, "hidden")';
  typed.call(code, page('Value: hidden'));
  const again = typed.call(code, page('Value: hidden'));
  assert.ok(again.split('\n').includes(repeated('typeText, setValue 2')), again);
  assert.doesNotMatch(again, /secret/);
  const other = session(page('Value: hidden'));
  other.call('await app.typeText("secret (1)")', page('Value: hidden'));
  assert.doesNotMatch(other.call('await app.typeText("secret (2)")', page('Value: hidden')), /repeats/);
});

// End to end in Glide's default mode: the own runtime behind the relay, an inert driver whose window never changes, so
// the lines below are the result text exactly as the model reads it.
import { PassThrough } from 'node:stream';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { createRelay } = await import('../plugins/sleight/lib/relay.mjs');
const { prepareMacInputRegistrar } = await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
const { darwinEnvironment } = await import('../plugins/sleight/lib/platform/paths.mjs');
const lease = { acquire: () => 'fixture', grant: () => ({ token: 'fixture' }), renew() {}, renewGrant() {}, release() {}, close() {} };
const window = { windowId: '101', processStart: '100.25', pid: 120, bundleId: 'com.apple.Safari', app: 'Safari',
  title: 'Search', identityVerified: true, onScreen: true, minimized: false, bounds: { x: 0, y: 0, width: 800, height: 600 } };
async function glide(t, tree = page()) {
  let readId = 0;
  const sent = [];
  const driver = { async restart() {}, async close() {}, async ping() { return { build: 'a'.repeat(64) }; },
    async request(method, params) {
      if (method === 'inputGateState') return { enabled: true };
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: window.app, pid: window.pid,
        processStart: window.processStart }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'rendererRestore') return { restored: true, token: params.args[0].lease.token };
      if (method === 'personState') return { token: 'fixture', personTookOver: false };
      if (method === 'getAXState') return { window, text: tree, readId: ++readId, truncated: false };
      sent.push(method);
      return { window, delivery: 'sent-unverified', retry: 'read-first' };
    } };
  const runtime = createOwnRuntime({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'a'.repeat(64)), lease,
    approve: () => true, policy: () => ({ allow: true }), targetParents: () => [1], ownHostPid: () => false,
    ancestry: () => [{ pid: 500, path: '/fixture/Host' }], permissions: { app() {}, page() {}, sitesLimited: () => false },
    replOptions: { environment: () => darwinEnvironment() } });
  let id = 0, buffer = '';
  const pending = new Map(), input = new PassThrough(), output = new PassThrough(), bridge = runtime.createTransport(output);
  const relay = createRelay({ clientIn: input, clientOut: bridge.clientOut, serverIn: runtime.serverIn, serverOut: runtime.serverOut,
    nativeMac: true, nativeSession: bridge.nativeSession, documentationTrust: runtime.documentationTrust,
    permissions: { app() {}, page() {}, sitesLimited: () => false }, ownHostPid: () => false,
    changeReview: false, warmRepl: false, warmEngine: false, simFocusNote: false, idleTurnEndMs: 0 });
  t.after(async () => { await relay.close(); bridge.close(); await runtime.close(); input.destroy(); output.destroy(); });
  runtime.safety.setPolicy({ checkPause() {}, beforeAction: ({ args }) => ({ args }) });
  output.setEncoding('utf8').on('data', bytes => {
    buffer += bytes;
    for (let end; (end = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
      pending.get(message.id)?.(message.result); pending.delete(message.id);
    }
  });
  const js = code => new Promise(resolve => {
    pending.set(++id, resolve);
    input.write(JSON.stringify({ id, method: 'tools/call', params: { name: 'js', arguments: { code } } }) + '\n');
  }).then(result => result.content.filter(item => item.type === 'text').map(item => item.text).join('\n'));
  await js('let app = await cua.getApp("Safari");');
  return { js, sent };
}

test('ideas 2 and 3 end to end: unchanged native controls still carry both lines', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const native = page().replace(/1 web area .*/, '1 group').replace('4 link About', '4 button About');
  const { js, sent } = await glide(t, native);
  const first = await js('await app.pressKey("Return");');
  t.diagnostic(first);
  assert.ok(first.split('\n').includes(STILL_RETURN), first);
  const second = await js('await app.pressKey("Return");');
  t.diagnostic(second);
  assert.ok(second.split('\n').includes(repeated('pressKey Return')), second);
  assert.ok(second.split('\n').includes(STILL_RETURN), second);
  const click = await js('await app.click(4);');
  t.diagnostic(click);
  assert.ok(click.split('\n').includes(stillClick('click 4')), click);
  assert.deepEqual(sent, ['pressKey', 'pressKey', 'click']);
});

test('an unchanged page alone warrants neither a read nor another input', { skip: replWorkerSkip, timeout: 30000 }, async t => {
  const { js, sent } = await glide(t);
  for (const code of ['await app.pressKey("Return");', 'await app.pressKey("Return");', 'await app.click(4);']) {
    const reply = await js(code);
    assert.doesNotMatch(reply, /next=read-again|Call app.getAXState/);
    assert.doesNotMatch(reply, /nothing changed|changed nothing|next=use-read|numbers .*current/);
  }
  assert.deepEqual(sent, ['pressKey', 'pressKey', 'click']);
});
