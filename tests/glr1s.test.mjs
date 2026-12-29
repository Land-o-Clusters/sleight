import { assertCurrent } from './fixtures/legacy-read.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { macDriverReplaySource, recordSemanticValueWrite } from './helpers/ggate-replay-source.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { createMacReadState } from '../plugins/sleight/lib/mac-driver/diff.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { evaluateAppPolicy } from '../plugins/sleight/lib/app-policy.mjs';
import { recordedFixture } from './fixtures/mac-driver-recorded-tree.mjs';
import { parityRuntime, plain } from './fixtures/gpm7-runtime.mjs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { replWorkerSkip } from './fixtures/repl-requirement.mjs';

const binding = { windowId: '7', processStart: '1.2' };
const facts = { bundleId: 'test.recorded', executableName: 'Safari', windowTitle: 'Fixture',
  processAncestry: [{ kind: 'non-app' }], secureInput: false };
test('GLR1S element-addressed semantic routes tolerate absent focus', () => {
  for (const operation of ['setValue', 'typeText', 'pressKey', 'paste', 'selectText', 'modifiers', 'unknown']) {
    assert.equal(evaluateAppPolicy({ ...facts, operation }).allow, true);
    assert.equal(evaluateAppPolicy({ ...facts, operation, focusedSecureField: true }).code, 'SECURE_FIELD');
    for (const focusedSecureField of [null, 1, 'false']) assert.equal(evaluateAppPolicy({ ...facts, operation, focusedSecureField }).allow, false);
  }
  assert.equal(evaluateAppPolicy({ ...facts, operation: 'setValue', bundleId: 'com.apple.Terminal' }).allow, false);
});

test('GLR1S recorded Safari fields through the real client and semantic registrar',
  { skip: process.platform !== 'darwin', timeout: 600000 }, async t => {
  const bank = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-glr1s-')));
  t.after(() => rm(bank, { recursive: true, force: true }));
  const source = recordSemanticValueWrite(macDriverReplaySource()), build = /^let driverBuild = "([a-f0-9]{64})"/.exec(source)[1];
  const harness = await readFile(new URL('./fixtures/glr1s-value.swift', import.meta.url), 'utf8');
  const swift = join(bank, 'value.swift'), binary = join(bank, 'value');
  await writeFile(swift, source.slice(0, source.lastIndexOf('\ndriverMain()')) + '\n' + harness);
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(bank, 'modules'), swift, '-o', binary],
    { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL', maxBuffer: 65536 });
  assert.equal(compile.status, 0, compile.stderr);
  t.diagnostic(`inertBinaryBytes=${(await stat(binary)).size}`);
  const phoneEvidence = JSON.parse(await readFile(new URL('./fixtures/gref2e-phone.json', import.meta.url), 'utf8'));
  async function phoneWrite(evidence, { label = 'Phone', rewrite, late, old = '', expected, stopAtGuard, personAtValueRead,
    attrs = {}, parentAttrs = {}, immediate, modal = false, missingEnvelope = false, wantedOverride } = {}) {
    const wanted = wantedOverride ?? /\.fill\(63, "([^"]+)"\)/.exec(evidence.code)[1];
    const shown = /Value: ([^,]+)/.exec(evidence.phone)[1];
    const recordedRow = evidence.phone.trim().replace('63 ', '3 ').replace('Phone', label).replace(', Value: ' + shown, '');
    const replay = recordedFixture('Window: "Checkout", App: Firefox.\n0 standard window Checkout\n\t1 web area Checkout\n\t\t2 container\n\t\t\t' + recordedRow);
    const root = replay.trees[7], parent = root.children[0].children[0], phone = parent.children[0];
    const path = missingEnvelope ? '7/0/0/0' : '7/candidate/0/0/0/0';
    Object.assign(phone, { AXValue: old, ...attrs });
    Object.assign(parent, parentAttrs);
    replay.windows[0].bundleId = replay.apps[0].id;
    replay.windows[0].secureInput = false;
    if (!missingEnvelope) replay.axWindows = [root, ...(modal ? [{ AXRole: 'AXDialog', pid: 42 }] : [])];
    const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'setValue', 'fixtureControl', 'fixtureStats'],
      prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
        const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.write(JSON.stringify(replay) + '\n'); return child;
      } }) });
    try {
      const read = await client.request('getAXState', binding);
      const row = Number(new RegExp('^\\s*(\\d+) .*' + label, 'm').exec(read.text)[1]);
      await client.request('fixtureControl', { args: [{ path, rewrite: rewrite ?? shown, stopAtGuard, personAtValueRead, immediate,
        ...late === undefined ? {} : { changeOnValueRead: 3, patch: { AXValue: late } } }] });
      const send = () => client.request('setValue', { ...binding, readId: read.readId, args: [row, wanted], personToken });
      const personToken = (await client.request('personState', binding)).token;
      const beforeWrite = expected === 'SECURE_FIELD' || expected !== undefined && stopAtGuard !== undefined;
      if (expected) {
        await assert.rejects(send(), { code: expected, delivery: beforeWrite ? 'not-sent' : 'unknown' },
          JSON.stringify({ label, rewrite, late, old, stopAtGuard, personAtValueRead, attrs, parentAttrs, immediate, modal, missingEnvelope }));
      } else {
        const reply = await send();
        assert.match(reply.delivery, /^sent-/);
        assert.doesNotMatch(JSON.stringify(reply), /555.0193/);
      }
      assert.equal((await client.request('fixtureStats')).writes, beforeWrite ? 0 : 1);
    } finally { await client.close(); }
  }
  // D157 (strip1a) deleted the value readback, so the Phone formatting proof and its ACTION_UNCONFIRMED controls are
  // gone. The secure-role refusal (protection 5) and the person stops (protection 2) keep a case each.
  await t.test('Phone refuses a secure subrole before writing', async () => {
    await phoneWrite(phoneEvidence[0], { immediate: { AXSubrole: 'AXSecureTextField' }, expected: 'SECURE_FIELD' });
  });
  // Protection 2 under D157: a touch pauses the write, which then continues on its own and posts once.
  await t.test('Phone continues after the person at the write guard and writes once', async () => {
    await phoneWrite(phoneEvidence[0], { stopAtGuard: 2 });
  });
  for (const task of ['form-travel', 'form-settings']) {
    // glr1e-live/safari-haiku-form-travel-G-r1/transcript.jsonl:99 and
    // safari-haiku-form-settings-G-r1/transcript.jsonl:71 supply every baseline
    // role, label, ID, settable flag and ancestry. No AXWindowNumber is added.
    // The control patches below inject hostile replies; they are not recordings.
    const tree = await readFile(new URL(`./fixtures/glr1e2-safari-${task}.txt`, import.meta.url), 'utf8');
    const fixture = recordedFixture(tree);
    // Runtime inventory identity, separate from the recorded AX attributes.
    fixture.windows[0].bundleId = fixture.apps[0].id;
    fixture.windows[0].secureInput = false;
    const fieldLabel = 'Reference code';
    const recordedNumber = Number(/^\s*(\d+) text field .*Reference code/m.exec(tree)[1]);
    const locate = (object, path = '7', parent) => {
      if (object.AXRole === 'AXTextField' && object.AXTitle === fieldLabel) return { object, path, parent };
      for (const [index, child] of (object.children ?? []).entries()) {
        const found = locate(child, path + '/' + index, path); if (found) return found;
      }
    };
    const field = locate(fixture.trees[7]); assert.ok(field, fieldLabel);
    // The engine version of the forms exposes a readable field value.
    // This inert positive control starts empty; the printed Glide row omitted it.
    field.object.AXValue ??= '';
    const withClient = async (fn, baselineRole) => {
      const nativeFixture = structuredClone(fixture);
      if (baselineRole) {
        let node = nativeFixture.trees[7];
        for (const index of field.path.split('/').slice(1)) node = node.children[Number(index)];
        node.AXRole = baselineRole;
      }
      const client = createMacDriverClient({ platform: 'darwin', requiredMethods: ['getAXState', 'setValue', 'fixtureControl', 'fixtureStats'],
        prepare: async () => ({ status: 'ready', build, spawn({ nonce }) {
          const child = spawn(binary, [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce }, stdio: ['pipe', 'pipe', 'pipe'] });
          child.stdin.write(JSON.stringify(nativeFixture) + '\n'); return child;
        } }) });
      try {
        const read = await client.request('getAXState', binding);
        assert.equal(read.truncated, false); assert.doesNotMatch(read.text, /The focused UI element is/);
        const row = read.text.split('\n').find(line => new RegExp('^\\s*' + recordedNumber + ' ').test(line) && line.includes(fieldLabel));
        assert.ok(row, 'the current read shows the controlled field row');
        const number = Number(/^\s*(\d+) /.exec(row)[1]);
        return await fn(client, read, number);
      } finally { await client.close(); }
    };
    const attempt = async (control, expected, patchParams = {}) => withClient(async (client, read, number) => {
      await client.request('fixtureControl', { args: [{ path: field.path, ...control }] });
      const params = { ...binding, readId: read.readId, args: [number, 'lane text 😀'], ...patchParams };
      params.personToken = (await client.request('personState', binding)).token;
      let result;
      if (expected) await assert.rejects(client.request('setValue', params), error => {
        assert.equal(error.code, expected, error.message);
        assert.equal(error.delivery, control.ignoreWrite || control.rewrite || control.afterPatch || control.writeFails ? 'unknown' : 'not-sent');
        if (control.ignoreWrite || control.rewrite) {
          assert.equal(error.valueReadback, control.ignoreWrite ? 'unchanged' : 'different');
          assert.match(error.message, /Read the field before continuing/);
          assert.equal(error.clipboard, 'untouched');
        }
        return true;
      });
      else {
        result = await client.request('setValue', params);
        // D157 (strip1a): setValue sends once and reports sent-unverified, with no readback.
        assert.match(result.delivery, /^sent-/);
        assert.equal(Object.hasOwn(result, 'value'), false);
      }
      const stats = await client.request('fixtureStats');
      assert.equal(stats.writes, !expected || control.ignoreWrite || control.rewrite || control.afterPatch || control.writeFails ? 1 : 0);
      assert.equal(stats.focusReads, 0, 'AXValue never uses the keyboard focus provider');
      if (stats.writes) assert.equal(stats.path, field.path);
      return { stats, result };
    }, control.baselineRole);
    await t.test(task + ' writes the shown field without keyboard focus', () => attempt({}));
    await t.test(task + ' allows a plain text area or search field with the same recorded ancestry', async () => {
      for (const baselineRole of ['AXTextArea', 'AXSearchField']) await attempt({ baselineRole });
    });
    // D157 (strip1a) deleted the readback (ignored, reformatted or failed writes), the live and baseline role rereads,
    // the password-name and masked-value classification that needed a value read, the late guard rereads and the
    // stale-read binding. Each remaining refusal is its own case.
    for (const [name, control, expected, patchParams] of [
      ['an unsettable value', { unsettable: true }, 'VALUE_NOT_SETTABLE'],
      ['a secure web subrole', { immediate: { AXSubrole: 'AXSecureTextField' }, noValueRead: true }, 'SECURE_FIELD'],
      ['a malformed process start', {}, 'INVALID_PARAMS', { processStart: 'recycled' }],
      ['another window', {}, 'WINDOW_NOT_FOUND', { windowId: '8' }],
      ['a missing parent', { parentPath: field.path, missingParent: true }, 'STALE_ELEMENT'],
    ]) await t.test(task + ' refuses ' + name, async () => { await attempt(control, expected, patchParams); });
    // strip2 F5 (D157): a field's identifier is not a secure signal, so a password-named plain field writes.
    await t.test(task + ' writes a plain field with a password identifier', () =>
      attempt({ immediate: { AXIdentifier: 'userPasswordField' } }));
    // Protection 2 under D157: a touch at the write guard pauses, then the write continues on its own.
    await t.test(task + ' continues after the person at the guard and writes once', () => attempt({ stopAtGuard: 2 }));
    await t.test(task + ' sends the current number with or without a printed tree', async () => {
      for (const shown of [true, false]) await withClient(async (client) => {
        const registrar = await prepareMacInputRegistrar(client, build), reads = createMacReadState();
        const safety = createMacSafety({ driver: client, inputRegistrar: registrar,
          lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} }, approve: async () => true,
          targetParents: () => [1], ancestry: () => [{ pid: 500, path: '/fixture/Host' }],
          policy: (id, ancestry, title, { app, operation }) => evaluateAppPolicy({ ...facts, bundleId: id,
            windowTitle: title, operation, secureInput: app.secureInput, focusedSecureField: app.focusedSecureField }),
          permissions: { app() {}, page() {}, sitesLimited: () => false } });
        safety.setPolicy({ observe() {}, beforeAction: async action => ({ args: action.args }), checkPause() {}, reset() {} });
        try {
          let read = await safety.request('getApp', { selector: 'Safari' });
          const snapshot = reads.read(read);
          reads.endCell(shown ? [{ type: 'text', text: read.text }] : [], [snapshot]);
          const row = read.text.split('\n').find(line => line.includes('text field') && line.includes(fieldLabel));
          const number = Number(/^\s*(\d+) /.exec(row)[1]);
          const context = { cell: 'action', observe: row => reads.read(row), fullTree: params => reads.fullTree(params),
            beforeRequest: (method, params) => assertCurrent(reads, method, params, 'action') };
          const send = () => safety.request('setValue', { ...binding, readId: read.readId, args: [number, 'proven'] }, context);
          // Policy admits an absent sample. This value-only adapter has no
          // keyboard sink, so the real driver refuses before posting input.
          if (shown) {
            await assert.rejects(safety.request('typeText', { ...binding, readId: read.readId, args: ['wrong focus'] }, context),
              { code: 'ACTION_UNSUPPORTED', message: 'KEYBOARD_FIXTURE_REQUIRES_FAKE', delivery: 'not-sent' });
          }
          assert.match((await send()).delivery, /^sent-/);
          assert.equal((await client.request('fixtureStats')).writes, 1);
        } finally { await safety.close(); }
      });
    });
  }
});

test('GLR1S the relay retains the existing payment gate for setValue', { skip: replWorkerSkip }, async t => {
  let writes = 0, payments = 0;
  const window = { windowId: '7', pid: 42, processStart: '1.2', bundleId: 'test.recorded', app: 'Safari', title: 'Checkout',
    identityVerified: true, onScreen: true, minimized: false, secureInput: false, bounds: { x: 0, y: 0, width: 100, height: 100 } };
  const checkout = await readFile(new URL('./fixtures/payment-gate/firefox-checkout-sol.txt', import.meta.url), 'utf8');
  const email = /^\t*\d+ (text field \(settable\) Email), Value: /m.exec(checkout)[1];
  let readId = 0;
  const f = await parityRuntime(t, { policy: (id, chain, title, { app, operation }) => evaluateAppPolicy({ ...facts,
    bundleId: id, windowTitle: title, operation, focusedSecureField: app.focusedSecureField, secureInput: app.secureInput }),
    nativeRequest(method) {
      if (method === 'resolveApp') return { app: { id: window.bundleId, name: 'Safari', pid: 42, processStart: '1.2', running: true }, windows: [window] };
      if (method === 'verifyWindowIdentity') return { window };
      if (method === 'getAXState') return { window, readId: ++readId, truncated: false,
        text: 'Window: "Checkout", App: Safari.\n0 standard window Checkout\n\t1 web area Checkout\n\t\t2 text field (settable) Card number\n\t\t3 button Pay $50\n\t\t4 ' + email };
      if (method === 'setValue') { writes += 1; return { window, delivery: 'sent-verified', valueVerified: true }; }
      if (method === 'click') { payments += 1; return { window, delivery: 'sent-verified' }; }
    } });
  const acquire = await f.call('js', { code: 'var app = await cua.getApp("Safari"); await app.getAXState();' });
  assert.equal(acquire.result.isError, false, plain(acquire.result));
  const read = () => f.call('js', { code: 'await app.getAXState({ disableDiffing: true });' });
  assert.equal((await read()).result.isError, false);
  const result = await f.call('js', { code: 'await app.setValue(4, "buyer@example.invalid");' });
  assert.equal(result.result.isError, false, plain(result.result)); assert.equal(writes, 1);
  assert.equal((await read()).result.isError, false);
  const pay = await f.call('js', { code: 'await app.click(3);' });
  assert.equal(pay.result.isError, true, plain(pay.result));
  assert.equal(payments, 0); assert.match(plain(pay.result), /PAYMENT_REQUIRED/);
});
