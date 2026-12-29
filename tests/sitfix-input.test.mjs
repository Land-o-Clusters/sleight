import test from 'node:test';
import assert from 'node:assert/strict';
import { replay } from './helpers/native-gate-replay.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { createMacDriverTools } from '../plugins/sleight/lib/mac-driver/tools.mjs';

test('F5, F6 and F9 use the real keyboard gate with in-memory effects and scoped person samples',
  { skip: process.platform !== 'darwin' }, async t => {
    const rows = replay(t, 'sitfix-input', {}, source => {
      const replace = (anchor, value) => {
        assert.equal(source.split(anchor).length, 2, anchor);
        source = source.replace(anchor, value);
      };
      // Keep the same fixture executable on f9e0d4557. That watch never
      // reads the injected Escape state and workspace uses checkPostLatch.
      if (!source.includes('var escapeHeld:')) replace('struct DriverPersonProviders {',
        'struct DriverPersonProviders {\n    var escapeHeld: () -> Bool = { false }');
      if (!source.includes('func checkWorkspaceLatch('))
        source += '\nextension DriverPersonWatch { func checkWorkspaceLatch() throws { try checkPostLatch() } }\n';
      if (!source.includes('var installEscape:')) replace('struct DriverPersonProviders {',
        'struct DriverPersonProviders {\n    var installEscape: ((@escaping () -> Void) -> Void)? = nil');
      replace('return stop.withGateOpenStopState { stopped, revision in',
        'beforeClaim()\n        return stop.withGateOpenStopState { stopped, revision in');
      replace('watch.proofTrace.beginPublication()', 'watch.proofTrace.beginPublication(); if scenario == "late" { escape = true }');
      // Keep the real reader, native completion and AppKit reservation.
      // Replace stdin/exit and the workspace notification source only.
      replace('let chunk = FileHandle.standardInput.availableData', 'let chunk = fixtureFrame; fixtureFrame = Data()');
      replace('let textInputEpoch = person.textInputEpoch()',
        'if let stop = pauseReadStop { pauseReadStop = nil; stop(); try request.check() }; let textInputEpoch = person.textInputEpoch()');
      replace('queue.sync { core.endLive() }', 'queue.sync { core.endLive() }; return');
      replace('request = try DriverRequest(object, nonce: nonce, previous: previous)',
        'request = try DriverRequest(object, nonce: nonce, previous: previous); request.progressReply = { fixtureReply = $0 }');
      replace('request.finishInputRequest(registry: input ? inputRelease : nil)',
        'if scenario == "lateSuccess" { userStop.cancel(request.id) }; request.finishInputRequest(registry: input ? inputRelease : nil)');
      replace('if stop.escape() { _ = releases?.stop(ifStillStopped: stop) }',
        'if stop.escape() { pauseCallback(); _ = releases?.stop(ifStillStopped: stop) }');
      const activation = source.slice(source.indexOf('private final class DriverActivationHistory'), source.indexOf('final class DriverHIDSweep'));
      replace(activation, activation.replaceAll('NSWorkspace.shared.notificationCenter', 'fixtureCenter')
        .replace('ProcessInfo.processInfo.systemUptime', '10.05')
        .replace('as? NSRunningApplication', 'as? FixtureApp')
        .replace('DriverOwnPosts.shared.causedActivation', 'fixturePosts.causedActivation')
        .replace('DriverAssistive.shared.state().active', 'true'));
      // Plan the real strokes for the injected sink, including each balancing up.
      replace('let edge = DriverKeyboardGateEdge(active: makeEvent == nil)', 'let edge = DriverKeyboardGateEdge(active: true)');
      replace('if let makeEvent = makeEvent { self.makeEvent = makeEvent }', `if let makeEvent = makeEvent {
            self.makeEvent = { spec in
                let stroke = edge.plan(spec), send = try makeEvent(spec)
                return { pid in try send(pid); try edge.release(stroke, keyCode: spec.keyCode) }
            }
        }`);
      for (const [stage, anchor] of [['beforeRegistry', 'try registry.runLegacyDispatch("keyboard", release: releaseInput,'],
        ['beforeGate', 'if let gateDown { try sendGateDown(gateDown) }'],
        ['afterGate', 'if retained.isEmpty { registry.clear("keyboard") }']])
        replace(anchor, `injectTouch(request, "${stage}", index)\n                                ${anchor}`);
      return source;
    });
    const expected = { code: 'done', quiet: false, injected: false, released: true,
      events: [0, 11, 8].flatMap(key => [[10, key], [11, key]]) };
    assert.deepEqual(rows.control, expected);
    await t.test('A1 target keyboard pair during a later pointer scope lookup counts until quiet', () => {
      assert.deepEqual(rows['later-999'], [true, false, false, true]);
      assert.deepEqual(rows['later-321'], [false, false, true, true]);
    });
    await t.test('A2 held Escape without listener at reservation prevents launch', () =>
      assert.deepEqual(rows.launchHeld, { idle: true, reserved: true, invoked: 0, bound: true, code: 'USER_STOPPED' }));
    await t.test('A4 native Stop names independent Escape only', () => {
      assert.equal(rows.escapeReceipt, true);
      assert.equal(rows.finalCheck.physicalEscape, undefined);
    });
    for (const stage of ['pauseRead', 'watchdogText']) await t.test('A5 completed pairs survive ' + stage, () => {
      const row = rows[stage];
      assert.equal(row.code, stage === 'pauseRead' ? 'USER_STOPPED' : 'DEADLINE_EXCEEDED', JSON.stringify(row));
      assert.equal(row.charactersDelivered, 80);
      assert.equal(row.charactersPosted, undefined);
      assert.equal(row.retry, 'read-first');
      assert.notEqual(row.delivery, 'not-sent');
    });
    await t.test('R2 delivered Escape at launch reservation revokes the claim while idle Escape is inert', () => {
      assert.deepEqual(rows.launchStop, { idle: true, reserved: true, invoked: 0, bound: true, code: 'USER_STOPPED' });
      assert.deepEqual(rows.launchControl, { idle: true, reserved: true, invoked: 1, bound: true, code: 'LAUNCH_FAILED' });
      assert.equal(rows.lookupBound, false);
    });
    for (const stage of ['watchdog', 'watchdogBlocked']) await t.test('R3 inherited Command up before publication, ' + stage, () => {
      const row = rows[stage];
      assert.equal(row.code, 'USER_STOPPED', JSON.stringify(row));
      assert.deepEqual(row.events.map(event => event.slice(0, 3)), [[12, 55, 1048576], [12, 55, 0], [11, 55, 0]]);
      assert.equal(row.release, stage === 'watchdog' ? 'posted' : 'unconfirmed');
      assert.equal(row.replies, 1);
      assert.ok(row.ms < 500);
    });
    await t.test('R4 recent own activation cannot hide physical keys during a transient target interval', () => {
      assert.equal(rows.ownFiltered, true);
      assert.deepEqual(rows.transient, [false, false, true]);
      assert.deepEqual(rows.noKeys, [true, false, false]);
    });
    await t.test('R5 native partial pause has numeric progress', () => {
      assert.equal(rows.pause.personPaused, true, JSON.stringify(rows.pause));
      assert.equal(rows.pause.charactersDelivered, 80);
    });
    for (const stage of ['finalCheck', 'lateSuccess']) await t.test('R5 Stop preserves native counts at ' + stage, () => {
      assert.equal(rows[stage].code, 'USER_STOPPED', JSON.stringify(rows[stage]));
      assert.equal(rows[stage].charactersPosted, 83);
      assert.equal(rows[stage].charactersDelivered, 80);
      assert.equal(rows[stage].retry, 'read-first');
    });
    for (const stage of ['pulse', 'barrier']) await t.test('B2 Escape ' + stage, () => {
      assert.deepEqual(rows[stage].events, expected.events.slice(0, 2));
      assert.ok(rows[stage].injected && rows[stage].released && rows['queued-' + stage]);
      assert.equal(rows[stage].code, 'USER_STOPPED');
    });
    for (const inherited of [false, true]) await t.test('B3 Escape at publication, inherited ' + inherited, () => {
      const row = rows['late-' + inherited];
      assert.equal(row.code, 'USER_STOPPED', JSON.stringify(row));
      assert.equal(row.release, 'posted', JSON.stringify(row));
      assert.ok(row.confirmed);
      assert.deepEqual(row.events.at(-1).slice(0, 3), [11, 55, 0]);
      assert.deepEqual(row.fresh.map(event => event.slice(0, 3)), [[10, 0, 0], [11, 0, 0]]);
    });
    for (const scope of ['target', 'unknown', 'activated', 'lookup', 'other']) await t.test('B4 before scope, ' + scope, () =>
      assert.deepEqual(rows[scope], [scope === 'other', false, scope !== 'other']));
    await t.test('F5 a sampled physical Escape stays stopped after key-up even without host cancellation', () =>
      assert.deepEqual(rows.escape, { ...expected, injected: true, code: 'USER_STOPPED', events: expected.events.slice(0, 2) }));
    for (const stage of ['beforeRegistry', 'beforeGate', 'afterGate'])
      await t.test('F6 resumes once after a touch ' + stage, () =>
        assert.deepEqual(rows[stage], { ...expected, quiet: true, injected: true }));
    await t.test('F9 scopes the workspace completion check without dropping target or unknown edges', () => {
      assert.equal(rows['workspace-321'], 'PERSON_TOOK_OVER');
      assert.equal(rows['workspace-0'], 'PERSON_TOOK_OVER');
      assert.equal(rows['workspace-999'], 'ok');
    });
    await t.test('F9 counts target and unknown flags changes, excludes another app', () => {
      assert.equal(rows['flags-321'], true);
      assert.equal(rows['flags-0'], true);
      assert.equal(rows['flags-999'], false);
    });
  });

test('F7 refuses Ghostty before any lookup by name, ID or path, unless explicitly opted in', async () => {
  for (const selector of ['Ghostty', 'COM.MITCHELLH.GHOSTTY', '/Applications/Ghostty.app', 'Ghostty Notes']) {
    for (const enabled of [false, true]) {
      const calls = [];
      const safety = createMacSafety({ allowForbidden: () => enabled, lease: { close() {} },
        permissions: { app() {}, page() {}, sitesLimited: () => false },
        driver: { request(method) { calls.push(method); throw Object.assign(Error(), { code: 'WINDOW_NOT_FOUND' }); } } });
      const refused = !enabled && selector !== 'Ghostty Notes';
      try {
        await assert.rejects(safety.request('getApp', { selector }), { code: refused ? 'FORBIDDEN_TARGET' : 'WINDOW_NOT_FOUND' });
        assert.deepEqual(calls, refused ? [] : ['resolveApp']);
      } finally { safety.close(); }
    }
  }
});

test('F7 the local window selector refuses a known terminal before resolution', async () => {
  let lookups = 0;
  const tools = createMacDriverTools({ driver: { ping() { assert.fail('unexpected ping'); }, request() { assert.fail('unexpected dispatch'); } },
    resolve: async () => { lookups++; return 'com.mitchellh.ghostty'; } });
  for (const app of ['Ghostty', 'COM.MITCHELLH.GHOSTTY', 'iTerm', 'Warp', 'WezTerm', 'kitty', 'Alacritty', 'Hyper', 'Tabby']) {
    const reply = await tools.call('select_window', { app, title: 'Draft' }, () => assert.fail('unexpected approval'));
    assert.equal(reply.isError, true);
    assert.match(reply.content[0].text, /Glide blocks terminals by default/);
  }
  assert.equal(lookups, 0);
});
