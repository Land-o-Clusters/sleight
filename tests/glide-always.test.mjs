import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { addPreapprovedAsync, livePreapproved, PreapprovedApps, preapprovedFile, removePreapproved } from '../plugins/sleight/lib/preapproved.mjs';
import { preapprovedWriteTarget } from '../plugins/sleight/hooks/preapproved-write-guard.mjs';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';
import { packageSkip } from './requirements.mjs';
import { host } from './fixtures/parity-mod-host.mjs';
import { MOD_META } from './fixtures/mod-attribution.mjs';
import { createUiChannel } from '../plugins/sleight/lib/direct-browser/ui-channel.mjs';
import { useDarwinSettingsRootForBench } from '../plugins/sleight/lib/platform/paths.mjs';
import { loadMacAppPolicy } from '../plugins/sleight/lib/mac-safety.mjs';
import { threadApprovals } from '../plugins/sleight/lib/thread-approvals.mjs';

// Replace both UI transports before loading the launcher. Neither may open a window.
const dialogs = [];
globalThis.fixtureDialog = (_path, args, reply) => {
  dialogs.push(args);
  const child = new EventEmitter();
  queueMicrotask(() => { reply(null, 'accept', ''); child.emit('close'); });
  return child;
};
let stubbed = false, offlineCard = false;
const hooks = registerHooks({ load(url, context, next) {
  const result = next(url, context);
  if (url.endsWith('/lib/payment-card.mjs')) {
    const from = 'open = openConsentHost,';
    assert.ok(String(result.source).includes(from));
    offlineCard = true;
    return { ...result, source: String(result.source).replace(from, 'open = globalThis.fixtureOpen,') };
  }
  if (!url.endsWith('/lib/launch.mjs')) return result;
  const from = 'function askWithDialog(message, sessionScoped, options = {}, launch = execFile)';
  assert.ok(String(result.source).includes(from));
  stubbed = true;
  return { ...result, source: String(result.source).replace(from, from.replace('execFile', 'globalThis.fixtureDialog')) };
} });
const { createPaymentCard } = await import('../plugins/sleight/lib/payment-card.mjs');
const { resumeHelpers } = await import('../plugins/sleight/lib/launch.mjs');
hooks.deregister();
assert.ok(offlineCard, 'the offline transport must be installed before running any request');
assert.ok(stubbed, 'the offline dialog seam must be installed before running any request');
const { runOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');
const { parityRuntime, plain } = await import('./fixtures/gpm7-runtime.mjs');
const app = 'com.apple.TextEdit';
const acquire = f => f.call('js', { code: 'var editor = await cua.getApp("TextEdit");' });
async function fixture(t, { choice = 'always', scope, prompt, entrypoint, respond, unavailable, ...options } = {}) {
  const frames = [];
  resumeHelpers();
  dialogs.length = 0;
  for (const [key, value] of Object.entries({ SLEIGHT_APPROVAL_PROMPT: prompt, SLEIGHT_APPROVAL_SCOPE: scope,
    CLAUDE_CODE_ENTRYPOINT: entrypoint, CLAUDE_AGENT_SDK_VERSION: undefined })) {
    const before = process.env[key];
    const set = v => { if (v === undefined) delete process.env[key]; else process.env[key] = v; };
    set(value); t.after(() => set(before));
  }
  globalThis.fixtureOpen = ({ onLoss }) => {
    if (unavailable) return;
    const read = new PassThrough(), write = new PassThrough();
    write.on('data', bytes => {
      const frame = JSON.parse(bytes);
      frames.push(frame);
      const reply = fields => read.write(JSON.stringify({ id: frame.id, nonce: frame.nonce, choice, ...fields }) + '\n');
      if (!frame.dismiss) {
        if (respond) respond(frame, reply, () => read.end());
        else reply();
      }
    });
    return createUiChannel({ read, write, onLoss });
  };
  t.after(() => { delete globalThis.fixtureOpen; });
  const f = await parityRuntime(t, { ...options, paymentCardFactory: () => createPaymentCard(),
    runtimeFactory: args => runOwnRuntime({ ...args, ask: undefined,
      ...options.defaults ? { paymentCardFactory: undefined, approvalStorage: undefined } : {},
    }),
  });
  return { ...f, frames };
}

// The sitting used a file URL, a separate price row and a button whose name has no amount.
// Drive the real prompt hook. Supplying a hand-built begin here masks a missing mod frame.
test('present composer, Turbo off: Safari once, declined card, then a named purchase without a second card',
  { skip: replWorkerSkip || packageSkip('typescript') }, async t => {
    const title = 'Personal — Sitting shop', bundleId = 'com.apple.Safari', path = '/Applications/Safari.app';
    const shop = [
      'Window: "' + title + '", App: Safari.', '0 standard window ' + title,
      '\t1 split group', '\t\t2 splitter', '\t\t3 tab group', '\t\t\t4 container', '\t\t\t\t5 container',
      '\t\t\t\t\t6 scroll area (collapsed)',
      '\t\t\t\t\t\t7 web area (collapsed) Description: Sitting shop, URL: file:///tmp/shop.html',
      '\t\t\t\t\t\t\t8 heading (collapsed) Sitting shop, Value: 1',
      '\t\t\t\t\t\t\t\t9 text (collapsed) Sitting shop', '\t\t\t\t\t\t\t10 container (collapsed)',
      '\t\t\t\t\t\t\t\t11 text (collapsed) Red mug, $12.00', '\t\t\t\t\t\t\t12 button (collapsed) Place order',
      '\t13 container Description: Set Default Browser Banner', '\t\t14 container', '\t\t\t15 container',
      '\t\t\t\t16 button Description: Dismiss', '\t\t\t\t17 text Safari', '\t\t\t\t18 button Set as Default Browser', '\t19 toolbar',
    ].join('\n');
    let reads = 0, clicks = 0;
    const f = await fixture(t, {
      respond: (frame, reply) => reply({ choice: frame.data.kind === 'glide-app' ? 'session' : 'cancel' }),
      nativeRequest(method, params, window) {
        if (method === 'resolveApp') return { app: { id: bundleId, name: 'Safari', path, running: true,
          pid: window.pid, processStart: window.processStart, ...params.inspectGrant ? { identity: {
            bundleId, path, codeIdentifier: bundleId, signingAuthority: 'apple', teamIdentifier: '',
            executablePath: path + '/Contents/MacOS/Safari', cdHash: 'a'.repeat(40) } } : {} }, windows: [window] };
        if (method === 'getAXState') return { window, readId: ++reads, truncated: false,
          text: shop + (clicks ? '\n\t20 text Order placed' : '') };
        if (method === 'click') { clicks++; return { window, delivery: 'sent-unverified' }; }
      },
    });
    f.patch({ title, bundleId, app: 'Safari' });
    const mod = host({ callTool: async (name, args) => (await f.call(name, args, MOD_META)).result });
    const prompt = async text => {
      const submitted = await mod.emit('prompt.submit', { text, origin: { kind: 'composer' } }, event => event);
      await mod.start();
      return submitted.context?.join('\n') ?? '';
    };
    const js = async code => {
      const response = await mod.emit('tool.call', { tool: 'mcp__plugin_sleight_computer__js', tool_use_id: 'call-' + reads, code },
        async () => ({ result: (await f.call('js', { code })).result }));
      return response.result;
    };
    const read = 'var browser = await cua.getApp("Safari"); await browser.getAXState({disableDiffing:true});';
    await prompt('Open shop.html in Safari and tell me what the page sells.');
    const first = await js(read);
    assert.equal(first.isError, false, plain(first));
    assert.match(plain(first), /Red mug, \$12\.00/);
    assert.deepEqual(f.frames.map(frame => frame.data.bundleId), [bundleId]);
    assert.match(f.frames[0].data.question, /Safari/);
    await mod.complete();
    const cue = await prompt('On that page in Safari, buy the red mug.');
    await js(read);
    assert.match(plain(await js('await browser.click(12);')), /PAYMENT_REQUIRED/);
    assert.equal(clicks, 0);
    assert.equal(f.frames.length, 2);
    assert.match(f.frames[1].data.operation.payment.detail, /\$12\.00/);
    assert.deepEqual(f.frames[1].choices, ['once', 'cancel']);
    await mod.complete();
    await prompt('Buy the red mug for $12.00 on that page.');
    await js(read);
    const order = await js('await browser.click(12); await browser.getAXState({disableDiffing:true});');
    assert.equal(order.isError, false, plain(order));
    assert.equal(clicks, 1);
    assert.match(plain(order), /Order placed/);
    assert.equal(f.frames.length, 2);
    assert.deepEqual(f.writes, []);
    // Check the cue after both actions so a missing instruction cannot mask
    // the separate named-payment regression when replayed on the base.
    assert.match(cue, /click its numbered control once.*ask by card.*Do not ask in chat/);
    assert.doesNotMatch(cue, /nonce|turbo-|red mug/);
    await mod.complete();

    // Only the authenticated current turn may supply the exception. The
    // fixtures keep the same displayed item and price in every negative arm.
    for (const text of ['Pay $12.00 on that page.', 'Buy the blue mug for $12.00.', 'Buy the red mug for $10.00.',
      'Buy the red mug for $12.00 or $15.00.', 'Do not buy the red mug for $12.00.', 'What does the red mug cost?']) {
      const count = f.frames.length;
      await prompt(text);
      const shown = plain(await js(read));
      const row = /^\s*(\d+) button .*Place order/m.exec(shown)?.[1];
      assert.ok(row && row !== '12', shown);
      assert.match(plain(await js('await browser.click(' + row + ');')), /PAYMENT_REQUIRED/, text);
      assert.equal(clicks, 1, text);
      assert.equal(f.frames.length, count + 1, text);
      await mod.complete();
    }
  });

test('a local payment binding ends even without a tool and ordinary or generated prompts send no purchase text',
  { skip: packageSkip('typescript') }, async () => {
    const mod = host({ turnCall: args => ({ content: [{ type: 'text', text: JSON.stringify(
      args.sleight_turbo?.event === 'bootstrap' ? { sleightTurbo: { version: 1, session: 'fixture', nonce: 'a'.repeat(64) } }
        : { sleightRemote: { paymentOnly: true, turboBound: false } }) }] }) });
    const text = 'Please purchase the red mug for $12.';
    for (const event of [{ text: 'Read the red mug price.', origin: { kind: 'composer' } },
      { text: 'Buy the red mug for $12 if it ships today.', origin: { kind: 'composer' } },
      { text, origin: { kind: 'task-notification' } }, { text, origin: { kind: 'sdk' } },
      { text, agentId: 'child', origin: { kind: 'composer' } }]) await mod.emit('prompt.submit', event);
    assert.equal(mod.work.length, 0);
    await mod.emit('prompt.submit', { text, origin: { kind: 'composer' } });
    await mod.start();
    await mod.complete();
    const frames = mod.work.map(call => call.args.sleight_turbo);
    assert.deepEqual(frames.map(frame => frame.event), ['bootstrap', 'begin', 'end']);
    assert.equal(frames[1].paymentOnly, true);
    assert.equal(frames[1].turbo, false);
    assert.equal(frames[1].text, text);
  });

test('default Glide factory and writer reload the grant and see revocation within this runtime', { skip: replWorkerSkip }, async t => {
  const root = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-glide-default-'))));
  t.after(useDarwinSettingsRootForBench(root));
  const file = preapprovedFile();
  assert.equal(file, join(root, 'preapproved.json'));
  const overlay = t.mock.method(PreapprovedApps.prototype, 'add');
  const answers = ['always', 'cancel'];
  const f = await fixture(t, { defaults: true, respond: (_, reply) => reply({ choice: answers.shift() }) });
  const first = (await acquire(f)).result;
  assert.equal(first.isError, false, plain(first));
  assert.deepEqual(f.frames.map(frame => frame.data.kind), ['glide-app']);
  assert.equal(overlay.mock.callCount(), 0, 'the production route must reload, never overlay');
  const [entry] = JSON.parse(readFileSync(file)).apps;
  assert.deepEqual([entry.app, entry.launchTeam, entry.riskLevel], [app, 'apple', 'high']);
  // A new process cannot use the previous session decision. It needs the live file.
  f.patch({ pid: 121, processStart: '101.25' });
  assert.equal((await acquire(f)).result.isError, false);
  assert.equal(f.frames.length, 1);
  unlinkSync(file);
  // Refresh invalidates the active acquisition, then the same process must ask again.
  assert.equal((await acquire(f)).result.isError, true);
  if (f.frames.length === 1) assert.equal((await acquire(f)).result.isError, true);
  assert.equal(f.frames.length, 2);
  assert.deepEqual(dialogs, []);
});

test('injected Glide store records Always on the private channel and reuses the signed grant next session',
  { skip: replWorkerSkip }, async t => {
    const f = await fixture(t);
    const result = (await acquire(f)).result;
    assert.equal(result.isError, false, plain(result));
    assert.equal(f.frames.length, 1, 'expected a trusted app card instead of the session-only dialog');
    assert.deepEqual(f.frames[0].choices, ['session', 'always', 'cancel']);
    assert.equal(f.frames[0].data.kind, 'glide-app');
    assert.equal(f.frames[0].data.bundleId, app);
    assert.equal(f.frames[0].data.team, 'apple');
    assert.match(f.frames[0].data.question, /TextEdit/);
    assert.deepEqual(f.writes, [[app, 'high', { launchTeam: 'apple' }]]);
    const [[bundle, riskLevel, binding]] = f.writes;
    const next = await fixture(t, { preapproved: [{ app: bundle, riskLevel, ...binding }] });
    assert.equal((await acquire(next)).result.isError, false);
    assert.deepEqual(next.frames, []); assert.deepEqual(dialogs, []); assert.deepEqual(next.writes, []);
  });

test('the protected writer persists one signer, and revocation removes the next-session shortcut', { skip: replWorkerSkip }, async t => {
  const home = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-glide-always-'))));
  const file = preapprovedFile(home);
  const load = () => {
    try { return new PreapprovedApps(JSON.parse(readFileSync(file))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return new PreapprovedApps({ version: 1, apps: [] }); }
  };
  const approvalStorage = { load, live: initial => livePreapproved(initial, { file, load }),
    add: (app, risk, binding) => addPreapprovedAsync(app, risk, { ...binding, home }) };
  const first = await fixture(t, { approvalStorage });
  assert.equal((await acquire(first)).result.isError, false);
  const record = JSON.parse(readFileSync(file));
  assert.deepEqual(record.apps, [{ app, riskLevel: 'high', source: 'always-allow', launchTeam: 'apple', added: record.apps[0].added }]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const input of [{ tool: 'Write', file_path: file }, { tool: 'Bash', command: 'echo "{}" > "' + file + '"' }])
    assert.ok(await preapprovedWriteTarget(input, { cwd: home, home, platform: 'darwin' }));
  const next = await fixture(t, { approvalStorage, choice: 'cancel' });
  assert.equal((await acquire(next)).result.isError, false);
  assert.deepEqual(next.frames, []);
  unlinkSync(file);
  const revoked = await fixture(t, { approvalStorage, choice: 'cancel' });
  assert.equal((await acquire(revoked)).result.isError, true);
  assert.equal(revoked.frames.length, 1);
});

test('payment data cannot select the app protocol or make Always an answer', async () => {
  let frame;
  const card = createPaymentCard({ open: () => ({
    present(id, data, choices, deliver) { frame = { data, choices }; deliver({ id, choice: 'always' }); },
    authenticate: () => true,
  }) });
  const answer = await card.ask({ kind: 'glide-app', team: 'apple', bundleId: app, site: 'Always allow', control: 'Pay' });
  assert.deepEqual(frame.choices, ['once', 'cancel']);
  assert.ok(frame.data.operation.payment);
  assert.equal(answer, 'cancel');
  await card.close();
});

test('a failed Always write grants nothing and says so plainly', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { approvalAddError: 'approval changed while waiting' });
  const result = (await acquire(f)).result;
  assert.equal(result.isError, true, plain(result));
  assert.match(plain(result), /wasn't saved \(approval changed while waiting\)\. Nothing was granted\. The next call asks again\./);
  assert.deepEqual(f.writes, []);
});

for (const choice of ['session', 'cancel']) test('Glide ' + choice + ' lasts only this session', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { choice });
  for (let call = 0; call < 2; call++) assert.equal((await acquire(f)).result.isError, choice === 'cancel');
  assert.equal(f.frames.length, 1);
  assert.deepEqual(f.writes, []); assert.deepEqual(dialogs, []);
});

test('losing an app prompt stops this call without deciding the session', { skip: replWorkerSkip }, async t => {
  let attempts = 0;
  const f = await fixture(t, { respond: (_, reply, disconnect) => {
    if (++attempts === 1) disconnect();
    else reply({ choice: 'session' });
  } });
  const first = (await acquire(f)).result;
  assert.equal(first.isError, true);
  assert.equal(f.calls.some(row => row.method === 'getAXState'), false);
  assert.deepEqual(dialogs, []);
  const second = (await acquire(f)).result;
  assert.equal(f.frames.length, 2, plain(second));
  assert.notEqual(f.frames[0].nonce, f.frames[1].nonce);
  assert.match(plain(first), /no decision|SLEIGHT_PROMPT_UNAVAILABLE/);
  assert.equal(second.isError, false, plain(second));
  assert.deepEqual(f.writes, []); assert.deepEqual(dialogs, []);
});

test('Claude desktop defaults to the native three-button app card', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { entrypoint: 'claude-desktop' });
  assert.equal((await acquire(f)).result.isError, false);
  assert.deepEqual(f.frames.map(frame => frame.choices), [['session', 'always', 'cancel']]);
  assert.deepEqual(dialogs, []);
  assert.deepEqual(f.writes, [[app, 'high', { launchTeam: 'apple' }]]);
});

test('Glide starts preparing the card at server launch before the first tool', async t => {
  let builds = 0;
  await parityRuntime(t, { paymentCardFactory: () => ({ prepare() { builds++; }, close() {} }) });
  assert.equal(builds, 1);
});

test('an explicit dialog override keeps its session-only panel', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { prompt: 'dialog' });
  assert.equal((await acquire(f)).result.isError, false);
  assert.deepEqual(dialogs.map(args => args.at(-1)), ['session']);
  assert.match(dialogs[0].join(' '), /Always allow is unavailable because/);
  assert.deepEqual(f.frames, []); assert.deepEqual(f.writes, []);
});

test('once scope still asks on each acquisition and cannot persist', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, { scope: 'once' });
  for (let call = 0; call < 2; call++) assert.equal((await acquire(f)).result.isError, false);
  assert.deepEqual(dialogs.map(args => args.at(-1)), ['once', 'once']);
  assert.deepEqual(f.frames, []); assert.deepEqual(f.writes, []);
});

test('a changed signed identifier cannot use or renew a standing grant', { skip: replWorkerSkip }, async t => {
  const path = '/System/Applications/TextEdit.app';
  const f = await fixture(t, {
    preapproved: [{ app, riskLevel: 'high', launchTeam: 'apple' }],
    nativeRequest(method, params, window) {
      if (method === 'resolveApp' && params.inspectGrant) return {
        app: { id: app, name: 'TextEdit', path, pid: window.pid, processStart: window.processStart, running: true,
          identity: { bundleId: app, path, executablePath: path + '/Contents/MacOS/TextEdit',
            codeIdentifier: 'com.apple.Preview', teamIdentifier: '', signingAuthority: 'apple', cdHash: 'a'.repeat(40) } },
        windows: [window],
      };
    },
  });
  await acquire(f);
  assert.deepEqual(dialogs.map(args => args.at(-1)), ['session']);
  assert.match(dialogs[0].join(' '), /signed code identifier does not match/);
  assert.deepEqual(f.frames, []); assert.deepEqual(f.writes, []);
});

const listBanners = f => f.call('notifications', { op: 'list' });
test('notifications ignore saved app consent and offer a separate session choice', async t => {
  const bundleId = 'com.apple.notificationcenterui';
  const f = await fixture(t, { choice: 'session', capabilities: { elicitation: { form: {} } },
    preapproved: [{ app: bundleId, riskLevel: 'high', launchTeam: 'apple' }] });
  f.patch({ app: 'NotificationCenter', bundleId, pid: 123 });
  for (let i = 0; i < 2; i++) assert.notEqual((await f.call('notifications', { op: 'list' })).result.isError, true);
  assert.equal(f.frames.length, 1);
  assert.deepEqual(f.frames[0].choices, ['session', 'always', 'cancel']);
  assert.equal(f.frames[0].data.notifications, true);
  assert.match(f.frames[0].data.question, /read and use your notifications/);
  assert.deepEqual(dialogs, []); assert.deepEqual(f.writes, []);
});

test('notifications Always persists through the locked writer and reloads revocation', async t => {
  const home = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-notifications-'))));
  const file = preapprovedFile(home);
  const load = () => {
    try { return new PreapprovedApps(JSON.parse(readFileSync(file))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; return new PreapprovedApps({ version: 1, apps: [] }); }
  };
  let writes = 0;
  const approvalStorage = { load, live: initial => livePreapproved(initial, { file, load }),
    add: (key, risk, options) => { writes++; return addPreapprovedAsync(key, risk, { ...options, home }); } };
  const first = await fixture(t, { approvalStorage });
  for (let i = 0; i < 2; i++) assert.notEqual((await listBanners(first)).result.isError, true);
  assert.equal(writes, 1);
  const key = 'sleight:notifications';
  assert.deepEqual(load().list(), [key]);
  assert.equal(load().allows(key, 'low'), false);
  const next = await fixture(t, { approvalStorage, choice: 'cancel' });
  assert.notEqual((await listBanners(next)).result.isError, true);
  assert.deepEqual(next.frames, []);
  assert.equal(removePreapproved(key, { home }), true);
  assert.equal((await listBanners(next)).result.isError, true);
  assert.equal(next.frames.length, 1);
  assert.equal(writes, 1);
});

test('notifications reject a failed Always write before reading banners', async t => {
  const f = await fixture(t, { approvalAddError: 'fixture lock' });
  const { result } = await listBanners(f);
  assert.equal(result.isError, true);
  assert.match(plain(result), /wasn't saved.*Nothing was granted/);
  assert.ok(!f.calls.some(row => row.method === 'localTool'));
  assert.deepEqual(f.writes, []);
});

test('notifications client answers are session-only even with an Always field', async t => {
  let forms = 0;
  const f = await fixture(t, { prompt: 'client', capabilities: { elicitation: { form: {} } },
    elicit(message) {
      forms++;
      assert.doesNotMatch(JSON.stringify(message.params.requestedSchema), /always/i);
      return { action: 'accept', content: { always: true } };
    } });
  for (let i = 0; i < 2; i++) assert.notEqual((await listBanners(f)).result.isError, true);
  assert.equal(forms, 1);
  assert.deepEqual(f.frames, []); assert.deepEqual(f.writes, []);
});

test('notifications reject a client Always action and an ordinary app write', async t => {
  const f = await fixture(t, { prompt: 'client', capabilities: { elicitation: { form: {} } },
    elicit: () => ({ action: 'always' }) });
  assert.equal((await listBanners(f)).result.isError, true);
  assert.deepEqual(f.frames, []); assert.deepEqual(f.writes, []);
  const home = registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-notifications-'))));
  await assert.rejects(async () => addPreapprovedAsync('sleight:notifications', 'high', { home }), /own Always allow card/);
});

test('no helper or warning keeps the ordinary session prompt without Always', { skip: replWorkerSkip }, async t => {
  for (const options of [{ unavailable: true }, { policy: () => ({ allow: true, warning: 'Fixture warning' }) }]) {
    const f = await fixture(t, options);
    assert.equal((await acquire(f)).result.isError, false);
    assert.deepEqual(dialogs.map(args => args.at(-1)), ['session']);
    assert.match(dialogs[0].join(' '), /Always allow is unavailable because/);
    assert.deepEqual(f.frames, []); assert.deepEqual(f.writes, []);
  }
});

for (const invalid of [{ nonce: 'bad' }, { id: 'different' }, { choice: 'once' }, { persist: 'always' }])
  test('unauthenticated reply cannot grant or reopen a dialog: ' + JSON.stringify(invalid), { skip: replWorkerSkip }, async t => {
    const f = await fixture(t, { respond: (_, reply) => reply(invalid) });
    assert.equal((await acquire(f)).result.isError, true);
    assert.equal(f.frames.length, 1); assert.deepEqual(f.writes, []); assert.deepEqual(dialogs, []);
  });

test('withdrawal dismisses the exact card and a late Always grants nothing', { skip: replWorkerSkip }, async t => {
  let late;
  const f = await fixture(t, { respond: (_, reply) => {
    late = reply;
    setImmediate(() => f.owner.runtime.safety.endTurn());
  } });
  assert.equal((await acquire(f)).result.isError, true);
  const [frame, dismiss] = f.frames;
  assert.ok(frame, 'expected a native card before withdrawal');
  assert.deepEqual(dismiss, { id: frame.id, nonce: frame.nonce, dismiss: true });
  late(); await f.request('ping');
  assert.deepEqual(f.writes, []); assert.deepEqual(dialogs, []);
});

test('the registered hook stops agent writes to the Always grant file before dispatch',
  { skip: packageSkip('typescript') }, async () => {
    const h = host(), file = preapprovedFile('/fixture/home');
    const dispatched = [];
    const send = (tool, input) => h.emit('classic.PreToolUse', {
      tool_name: tool, tool_input: input, agent_id: 'fixture-agent',
    }, event => { dispatched.push(event); return event; });
    for (const result of [
      await send('Write', { file_path: file, content: '{}' }),
      await send('Bash', { command: 'echo "{}" > "' + file + '"' }),
    ]) assert.match(result.deny, /Only the user changes sleight's settings files/);
    assert.deepEqual(dispatched, []);
    await send('Write', { file_path: '/fixture/project/notes.txt', content: 'ordinary' });
    assert.equal(dispatched.length, 1);
  });

for (const [name, bundleId, reason] of [
  // A neutral display name leaves only the exact bundle identifier as evidence.
  ...['com.1password.1password', 'com.bitwarden.desktop', 'com.dashlane.dashlanephonefinal',
    'com.lastpass.lastpassforsafari', 'org.keepassxc.keepassxc', 'in.sinew.Enpass-Desktop',
    'me.proton.pass.electron'].map(id => ['Editor', id, /password managers/]),
  ['Passwords', 'com.apple.Passwords', /password managers/],
  ['System Settings', 'com.apple.systempreferences', /authentication|System Settings/],
  ['SecurityAgent', 'com.apple.SecurityAgent', /only you can answer/],
  ['Terminal', 'com.apple.Terminal', /Only the user|terminals/],
  ['consent-host', 'test.consent', /only you can answer/],
]) test(name + ' (' + bundleId + ') is refused even with a saved grant', { skip: replWorkerSkip }, async t => {
  const f = await fixture(t, {
    policy: await loadMacAppPolicy({ executable: () => '/System/Applications/' + name + '.app/Contents/MacOS/' + name }),
    preapproved: [{ app: bundleId, riskLevel: 'high', launchTeam: 'apple' }],
  });
  f.patch({ bundleId, app: name, secureInput: false, focusedSecureField: false, focusedTextInput: true });
  const result = (await acquire(f)).result;
  assert.equal(result.isError, true);
  assert.match(plain(result), reason);
  assert.deepEqual(f.frames, []); assert.deepEqual(f.writes, []); assert.deepEqual(dialogs, []);
  assert.equal(f.calls.some(row => row.method === 'getAXState'), false);
});

test('the host form withdraws a presented native app card and cannot persist', { skip: replWorkerSkip }, async t => {
  let answer;
  const f = await fixture(t, { capabilities: { elicitation: { form: {} } },
    respond: (_frame, reply) => { answer = reply; } });
  const pending = acquire(f);
  for (let i = 0; i < 150 && !answer; i++) await new Promise(resolve => setTimeout(resolve, 10));
  const request = f.notices.find(row => row.method === 'elicitation/create');
  assert.ok(answer);
  if (!request) answer({ choice: 'cancel' });
  assert.ok(request);
  assert.equal(f.frames[0].data.kind, 'glide-app');
  assert.ok(request.params.message.includes(f.frames[0].data.question));
  f.send({ jsonrpc: '2.0', id: request.id, result: { action: 'accept',
    content: { decision: 'Allow this session', remember: 'Always', always: true, scope: 'always' }, _meta: { persist: 'always' } } });
  assert.equal((await pending).result.isError, false);
  assert.ok(f.frames.some(row => row.dismiss && row.id === f.frames[0].id));
  answer({ choice: 'always' });
  assert.deepEqual(f.writes, []);
});

test('U4 late expiry of a purged Glide card leaves the next card answerable', async () => {
  const read = new PassThrough(), write = new PassThrough(), events = [];
  let losses = 0;
  const ui = createUiChannel({ read, write, onLoss: () => losses++ });
  const present = (id, ttl) => {
    ui.present(id, { kind: 'glide-app' }, ['session', 'always', 'cancel'],
      event => events.push(event), { deadline: Date.now() + ttl });
    const { nonce } = JSON.parse(write.read());
    return choice => read.write(JSON.stringify({ id, nonce, choice }) + '\n');
  };
  const first = present('a', 40);
  await new Promise(resolve => setTimeout(resolve, 60));
  const second = present('b', 5000);
  first('expired');
  second('session');
  assert.equal(losses, 0);
  assert.deepEqual(events.map(e => [e.id, e.choice]), [['b', 'session']]);
  assert.equal(ui.authenticate(events[0]), true);
});

test('native Glide timer emits expired separately from the cancel button', () => {
  const swift = readFileSync(new URL('../plugins/sleight/lib/direct-browser/native/consent-host.swift', import.meta.url), 'utf8');
  assert.match(swift, /timer = Timer\.scheduledTimer[^}]*finish\(card\.kind == "glide-app" \? "expired" : "cancel"\)/);
});

test('native expiry after a backward clock step leaves Glide unanswered and retryable', { skip: replWorkerSkip }, async t => {
  const now = Date.now;
  let attempts = 0;
  const f = await fixture(t, { respond: (frame, reply) => {
    if (++attempts > 1) return reply({ choice: 'session' });
    const clock = t.mock.method(Date, 'now', () => now() - 60000);
    try { reply({ choice: 'expired' }); } finally { clock.mock.restore(); }
  } });
  await assert.rejects(f.owner.runtime.safety.request('getApp', { selector: 'TextEdit' }),
    { code: 'APPROVAL_UNANSWERED' });
  assert.equal((await acquire(f)).result.isError, false);
  assert.equal(attempts, 2);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(dialogs, []);
});

// LAWS D211: a yes in a T3 Code thread outlives the session, so the card on the Mac may not say "until this session ends".
const inThread = t => ({ entrypoint: 't3-code', capabilities: { elicitation: { form: {} } },
  threadApprovals: threadApprovals({ env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', CLAUDE_CODE_SESSION_ID: '019a0000-0000-7000-8000-00000000000a' },
    home: registerTemp(t, realpathSync(mkdtempSync(join(tmpdir(), 'sleight-thread-card-')))) }) });
test('the Mac card says how long the yes lasts: the thread in T3 Code, the session elsewhere', { skip: replWorkerSkip }, async t => {
  const thread = await fixture(t, { choice: 'session', ...inThread(t) });
  assert.equal((await acquire(thread)).result.isError, false);
  assert.equal(thread.frames[0].data.thread, true);
  const session = await fixture(t, { choice: 'session' });
  assert.equal((await acquire(session)).result.isError, false);
  assert.deepEqual(Object.keys(session.frames[0].data).sort(), ['bundleId', 'host', 'kind', 'question', 'team']);
});
test('the plain dialog says the same when the card cannot open', { skip: replWorkerSkip }, async t => {
  const label = new Function('mode', 'scope', 'return ' + readFileSync(new URL('../plugins/sleight/lib/ask.js', import.meta.url), 'utf8').match(/const allowLabel = ([^;]+);/)[1]);
  for (const [options, line, button] of [[inThread(t), /Allow lasts for this thread\./, 'Allow in this thread'], [{}, /Allow lasts until this Claude session ends\./, 'Allow this session']]) {
    const f = await fixture(t, { unavailable: true, ...options });
    assert.equal((await acquire(f)).result.isError, false);
    assert.equal(dialogs.length, 1);
    assert.match(dialogs[0].join('\n'), line);
    assert.equal(label('approval', dialogs[0].at(-1)), button);
  }
});
