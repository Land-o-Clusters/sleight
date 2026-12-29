import test from 'node:test';
import assert from 'node:assert/strict';
import { pauseFixture } from './gpause1-fixture.mjs';
import { createMacSafety } from '../plugins/sleight/lib/mac-safety.mjs';
import { prepareMacInputRegistrar } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';
import { PassThrough } from 'node:stream';
import { createAppHealthHelper } from '../plugins/sleight/lib/read-failure.mjs';

test('GPAUSE1 real driver, inert OS adapters and native selftest', { skip: process.platform !== 'darwin', timeout: 1200000 }, async t => {
  const { base, start, caseTest, pausesThenPosts } = pauseFixture(t);
  if (!base) await t.test('paired person phase on the nine timed int9pair action counts', async t => {
    // msg.result.timing.actions[].personMs from int9pair-20261218T041357Z/r1,
    // G trace files only. All 53 use the same non-hover binding. Alternate
    // the order on one warm helper. No synthetic sleep or action is timed.
    const traces = [
      ['as3-firefox-smoke-red', [18.816041, 26.864000, 22.364417, 38.891750]],
      ['as3-firefox-survey-p10', [18.835625, 33.420209, 21.334292, 38.863750, 40.086875, 19.077041, 19.009542, 22.267750, 21.433625, 20.946750, 22.024541, 22.380584, 34.780041, 46.091542, 51.609083]],
      ['as3-safari-smoke-red', [22.080375, 97.997500, 28.032667, 59.061334]],
      ['cc-haiku-cc-new-tab-safari', [31.643459, 207.940792, 13.554708, 32.729708]],
      ['firefox-haiku-handoff', [16.433417, 21.203250, 22.989500, 41.279666, 39.549917, 20.746292, 20.784292, 19.407958, 45.096166, 43.559500]],
      ['firefox-haiku-mdn', [18.120083, 32.716084, 59.533208, 41.603875, 49.348583, 29.141708]],
      ['native-haiku-finder-rename', [21.026459, 20.755834, 17.358334]],
      ['native-haiku-textedit-edit', [35.580125, 25.418542, 39.577792]],
      ['safari-haiku-shipping-link', [21.996625, 148.693791, 30.752917, 51.933000]],
    ];
    const { client } = await start('replay-policy-cost', { inline: true });
    const poll = () => client.request('personState', { windowId: '7', processStart: '1.2' });
    const mark = () => client.markPersonStart();
    let previous = 0;
    const measure = async fn => {
      const began = performance.now();
      const result = await fn();
      const ms = performance.now() - began;
      if (fn === poll) assert.ok(result.token);
      else {
        assert.ok(result.id > previous && result.generation === client.helperGeneration);
        previous = result.id;
      }
      return ms;
    };
    await measure(poll); await measure(mark);
    let count = 0, recorded = 0, polls = 0, marks = 0;
    for (const [task, samples] of traces) {
      let before = 0, after = 0;
      for (const ms of samples) {
        recorded += ms;
        if (count++ % 2) { after += await measure(mark); before += await measure(poll); }
        else { before += await measure(poll); after += await measure(mark); }
      }
      polls += before; marks += after;
      t.diagnostic(`spd5 replay ${task} n=${samples.length} pollMs=${before} markMs=${after}`);
    }
    assert.equal(count, 53);
    assert.equal(recorded.toFixed(3), '1966.745');
    t.diagnostic(`spd5 replay total n=${count} recordedMs=${recorded} pollMs=${polls} markMs=${marks}`);
  });
  for (const mode of ['policy-delayed', 'policy-covered', 'policy-drag', 'policy-key', 'tap-policy-drag', 'tap-policy-key', 'policy-other']) {
    await t.test('held onset across delayed policy without personState: ' + mode, async () => {
      const f = await start(mode, { inline: true });
      const { window } = f.read;
      const calls = [];
      const driver = { ...f.client, ping: async () => ({ build: 'b'.repeat(64) }),
        async request(method, params, options) {
          if (method === 'inputGateState') return { enabled: true };
          if (method === 'resolveApp') return { app: { id: window.bundleId, pid: 42, processStart: '1.2' }, windows: [window] };
          if (method === 'verifyWindowIdentity') return { window };
          if (method === 'getAXState') return f.read;
          calls.push(method);
          assert.equal(params.personToken, undefined);
          return f.client.request(method, params, options);
        } };
      assert.equal(driver.supports('click'), true);
      const safety = createMacSafety({ driver, inputRegistrar: await prepareMacInputRegistrar(driver, 'b'.repeat(64)),
        lease: { acquire: () => 'lease', renew() {}, release() {}, close() {} },
        approve: async () => true, policy: () => ({ allow: true }), targetParents: () => [1],
        ancestry: () => [{ pid: 500, path: '/fixture/host' }], permissions: { app() {}, page() {}, sitesLimited: () => false } });
      safety.setPolicy({ observe() {}, checkPause() {}, reset() {}, async beforeAction(action) {
        calls.push('policy');
        if (mode === 'policy-delayed') f.signalKey();
        await f.touch(); // Down in the starting app, then held still elsewhere for a second.
        return { args: action.args };
      } });
      try {
        await safety.request('getApp', { selector: window.app });
        await safety.request('click', { windowId: '7', processStart: '1.2', readId: f.read.readId, args: [f.row] });
        assert.deepEqual(calls, ['policy', 'click']);
        const stats = await f.stats();
        assert.equal(stats.posts.length, 2);
        if (mode === 'policy-other') assert.equal(stats.ticks, 0);
        else assert.ok(stats.releasedAt > 0 && stats.posts[0].at >= stats.releasedAt + 0.5, JSON.stringify(stats));
      } finally { await safety.close(); }
    });
  }
  for (const mode of ['held-command', 'scroll', 'no-grant', 'other', 'stop']) {
    await t.test('no parent poll: ' + mode, async () => {
      const f = await start(mode, { inline: true });
      await f.touch();
      const action = mode === 'held-command' ? f.action('pressKey', ['w']) : f.action();
      if (mode === 'stop') {
        await assert.rejects(action, { code: 'USER_STOPPED' });
        assert.equal((await f.stats()).posts.length, 0);
        return;
      }
      await pausesThenPosts(f, action, { paused: mode !== 'other' });
      const stats = await f.stats();
      assert.equal(stats.posts.length, 2);
      if (mode === 'other') assert.equal(stats.ticks, 0);
      else assert.ok(stats.ticks >= 25, JSON.stringify(stats));
    });
  }
  // D157 protection 2 (strip1a): a touch in the driven app, keyboard included, pauses the input until quiet, then the
  // input continues on its own. The post-pause tree read, its changed-facts stop and the replanned point were deleted.
  // The "d25" and "pre-d25" variants restore the old rule (an unposted key takes the input over), so each continuing
  // keyboard case still detects that rule.
  await caseTest('1 held Cmd pauses plain w until release, then w sends on its own', async () => {
    const f = await start('held-command'); await f.touch();
    await pausesThenPosts(f, f.action('pressKey', ['w']));
  }, 'd25');
  await caseTest('2 scroll pauses the row click, which then sends once', async () => {
    const f = await start('scroll'); await f.touch(22); await f.action();
    const stats = await f.stats(); assert.equal(stats.posts.length, 2); assert.ok(stats.ticks >= 25, JSON.stringify(stats));
  }, null);
  await caseTest('2 a row the pause scrolled away still gets its one click', async () => {
    const f = await start('out-of-view'); await f.touch(); const result = await f.action();
    assert.equal(result.isError, undefined); assert.match(result.delivery, /^sent-/);
    assert.equal((await f.stats()).posts.length, 2);
  }, null);
  await caseTest('3 a changed field selection pauses the key, which then sends', async () => {
    const f = await start('selection'); await f.touch();
    await pausesThenPosts(f, f.action('pressKey', ['w']));
  }, null);
  await caseTest('4 a mid-text person edit pauses the remainder, which then types once', async () => {
    const f = await start('mid-type');
    const result = await f.action('typeText', ['ab']);
    assert.equal(result.charactersDelivered, 2);
    const stats = await f.stats(); assert.equal(stats.posts.filter(p => p.type === 'keyDown').length, 2);
    assert.equal(stats.posts.filter(p => p.type === 'keyUp').length, 2);
  });
  await caseTest('4 unchanged own prefix resumes only the remainder', async () => {
    const f = await start('resume-type'); const result = await f.action('typeText', ['ab']);
    assert.equal(result.charactersDelivered, 2); assert.equal((await f.stats()).posts.filter(p => p.type === 'keyDown').length, 2);
  });
  // The wait now runs to the request's deadline instead of a 20 s status.
  // D157 protection 2: a person still busy when the wait ends gets the plain pause the next call continues from
  // (clean1a 919609e02, DriverPerson waitForQuiet and the DriverProtocol pause catch).
  await caseTest('5 continuous scroll returns still paused at 20 seconds', async () => {
    const f = await start('continuous'); await f.touch(); const result = await f.action();
    assert.equal(result.isError, false); assert.match(result.note, /^Still paused/);
    const stats = await f.stats(); assert.equal(stats.posts.length, 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(f.frames.some(frame => frame.state === 'waiting' && frame.detail === 'person' && frame.pid === 42 && frame.windowId === 7));
    assert.ok(f.yielding.some(window => window?.pid === 42));
  });
  await caseTest('6 measured own-post signature never pauses', async () => {
    const f = await start('own'); await f.touch(); await f.action();
    const stats = await f.stats();
    assert.equal(stats.ticks, 0); assert.equal(f.admissions, 0);
    assert.equal(stats.counters['0'], 6); assert.equal(stats.counters['2'], 3);
    for (let type = 32; type < 64; type++) assert.equal(stats.counters[type], 6);
  });
  await caseTest('7 Stop during pause returns USER_STOPPED within one tick', async () => {
    const f = await start('stop'); await f.touch(); await assert.rejects(f.action(), { code: 'USER_STOPPED' });
    const stats = await f.stats(); assert.equal(stats.posts.length, 0); assert.equal(stats.ticks, 2);
  });
  await caseTest('8 click and scroll in another app do not pause', async () => {
    const f = await start('other'); await f.touch(); await f.action(); assert.equal((await f.stats()).ticks, 0);
  });
  // Protection 2 covers the person's touch in the driven app only.
  await t.test('a key in another app neither pauses nor stops the click', async () => {
    const f = await start('other-key'); await f.touch();
    const result = await f.action(); assert.match(result.delivery, /^sent-/);
    const stats = await f.stats(); assert.equal(stats.posts.length, 2); assert.equal(stats.ticks, 0);
  });
  if (!base) for (const [mode, cause] of [['proof-timeout', 1], ['proof-overrun', 2]]) {
    await t.test(`${mode} stops before dispatch with a private cause and no witnessed input`, { timeout: 30000 }, async () => {
      const f = await start(mode);
      const proof = new Promise(resolve => f.client.onPrivateDiagnostic(record => {
        if (record.event === 'person-proof' && record.refused) resolve(record);
      }));
      await f.touch();
      await assert.rejects(f.action(), error => {
        assert.equal(error.code, 'PERSON_TOOK_OVER');
        // Losing proof without an event blocks dispatch but cannot identify a person.
        assert.equal(error.personTookOver, false);
        assert.equal(error.retry, 'read-first');
        assert.match(error.message, /Input source unknown/);
        assert.equal(error.delivery, 'not-sent');
        for (const key of ['cause', 'queueMs', 'pumpMs', 'callerWakeMs', 'totalMs', 'generationChanged', 'eventDelta', 'hidDelta'])
          assert.equal(Object.hasOwn(error, key), false);
        return true;
      });
      assert.deepEqual((await f.stats()).posts, []);
      const record = await proof;
      assert.equal(record.cause, cause);
      assert.equal(record.delivery, 1);
      assert.equal(record.upBaseline, 1);
      assert.equal(record.generationChanged, 1);
      assert.equal(record.eventDelta, 0);
      assert.equal(Math.round(record.totalMs), cause === 1 ? 0 : 60);
    });
  }
  await caseTest('9 pointer motion over target for 30 seconds does not pause', async () => {
    const f = await start('motion'); await f.touch(); await f.action(); assert.equal((await f.stats()).ticks, 0);
  });
  await caseTest('10 unowned key pauses input regardless of source state', async () => {
    const f = await start('family'); await f.touch(10);
    await pausesThenPosts(f, f.action());
  }, 'd25');
  for (const [name, type] of [['click', 1], ['scroll', 22], ['tablet', 23], ['gesture', 32]]) {
    await caseTest(`10 unowned ${name} pauses regardless of source state`, async () => {
      const f = await start('family'); await f.touch(type); await f.action(); assert.ok((await f.stats()).ticks >= 25);
    });
  }
  await caseTest('11 reused nonce does not suppress a person event', async () => {
    const f = await start('reused'); await f.touch();
    await pausesThenPosts(f, f.action());
  }, 'reuse');
  // D113 P2 restores GPX2's advisory tap loss between the token and the request.
  await caseTest('12 lost witness is advisory: no pause and no unknown input source', async () => {
    const f = await start('lost'); await f.touch(); const result = await f.action();
    // No pause, so no re-admission through the parent checkpoint.
    assert.equal(result.delivery, 'sent-unverified'); assert.equal((await f.stats()).ticks, 0); assert.equal(f.admissions, 0);
    assert.notEqual(result.inputSource, 'input source unknown');
  }, ['loss', 'parent-tap-loss']);
  if (!base) await t.test('12 an HID key still pauses input when the witness is lost', async () => {
    const f = await start('lost-key'); await f.touch();
    await pausesThenPosts(f, f.action());
  });
  // A tap-only key recorded before the witness was lost is no longer evidence of a touch in the driven app.
  if (!base) await caseTest('12 a tap-only key recorded before witness loss neither pauses nor stops the click', async () => {
    const f = await start('lost-tap-key');
    const before = (await f.stats()).counters;
    await f.touch();
    await pausesThenPosts(f, f.action(), { paused: false });
    assert.equal((await f.stats()).ticks, 0);
    assert.deepEqual((await f.stats()).counters, before);
  }, null);
  await caseTest('13 no grant held button pauses', async () => {
    const f = await start('no-grant'); await f.touch(); await f.action(); assert.ok((await f.stats()).ticks >= 25);
  });
  // GPX2 replaces the no-grant effect proof: the short click shows in onset counter 1.
  await caseTest('29 a short checkbox click in counter 1 pauses the click, which then sends', async () => {
    const f = await start('missed-checkbox'); await f.touch();
    await pausesThenPosts(f, f.action());
  }, null);
  await caseTest('19 a scroll between character pairs (counter 22) pauses at the next boundary', async () => {
    const f = await start('mid-scroll'); const result = await f.action('typeText', ['ab']);
    const stats = await f.stats();
    assert.equal(result.charactersDelivered, 2);
    const downs = stats.posts.filter(post => post.type === 'keyDown');
    assert.deepEqual(downs.map(post => post.unicode), ['a', 'b']);
    assert.ok(downs[1].at - downs[0].at >= 0.5, JSON.stringify(stats));
  });
  await caseTest('14 click finishes its up and never replays the down', async () => {
    const f = await start('mid-click');
    const action = f.action();
    if (base) await action;
    else await assert.rejects(action, { code: 'PERSON_TOOK_OVER', delivery: 'sent-unverified', retry: 'read-first' });
    const stats = await f.stats();
    assert.deepEqual(stats.posts.map(p => p.type), [1, 2]);
    if (base) assert.ok(stats.ticks >= 25);
  }, null);
  await caseTest('14 a key during a chord pauses it, and its modifiers end released', async () => {
    const f = await start('mid-chord');
    const result = await f.action('pressKey', ['super+w']); assert.match(result.delivery, /^sent-/);
    const stats = await f.stats();
    assert.ok(stats.posts.some(post => post.type === 'keyDown'), JSON.stringify(stats.posts));
    assert.equal(stats.posts.at(-1).flags, 0);
  }, null);
  await caseTest('14 unowned keyboard input pauses the text, which then finishes', async () => {
    const f = await start('mid-character');
    const result = await f.action('typeText', ['ab']); assert.equal(result.charactersDelivered, 2);
    const stats = await f.stats();
    assert.deepEqual(stats.posts.filter(post => post.type === 'keyDown').map(post => post.unicode).at(-1), 'b');
  }, null);
  // D113 P6 keeps the refusal in the post-to-release registration interval and
  // the balancing up at the last dispatched point.
  await t.test('15 drag refuses after the first move and releases in place once', async () => {
    const f = await start('mid-drag');
    await assert.rejects(f.action('drag', [f.row, f.done]), { code: 'PERSON_TOOK_OVER', retry: 'read-first' });
    const stats = await f.stats(); assert.deepEqual(stats.posts.map(p => p.type), [5, 1, 6, 2]);
    const moves = stats.posts.filter(p => p.type === 6); assert.equal(moves.length, 1);
  });
  for (const [mode, code] of [['secure', 'SECURE_INPUT_ACTIVE'], ['lock', 'SCREEN_LOCKED']]) {
    await t.test(`16 a keyboard pause still ends on the ${mode} check without posting`, async () => {
      const f = await start(mode); await f.touch();
      await assert.rejects(f.action('pressKey', ['w']), { code });
      // A locked session refuses the fixture's own stats request too.
      if (mode !== 'lock') assert.deepEqual((await f.stats()).posts, []);
    });
    // D113 P5 preserves the environmental refusal after a pointer-only pause. strip2 F1: secure input now refuses at
    // the input ticket's own probe (the safety variant disables it), not at the desktop check, so only the lock keeps
    // the override-desktop-refusal variant.
    const next = mode === 'secure' ? 'stop-tell-user' : 'ask-user';
    await caseTest(`16 ${mode} change during a pointer pause retains its refusal`, async () => {
      const f = await start(mode); await f.touch(22);
      await assert.rejects(f.action('pressKey', ['w']), { code, next });
      if (mode !== 'lock') assert.equal((await f.stats()).posts.length, 0);
    }, mode === 'lock' ? ['safety', 'override-desktop-refusal'] : 'safety');
  }
  // strip2 F4 (D157): a clipboard change by the person during a pause is theirs, so input continues after the pause.
  // Protection 7 covers sleight reading or writing the clipboard, which the in-action report still catches.
  await t.test('16 a keyboard pause continues after a clipboard change', async () => {
    const f = await start('clipboard'); await f.touch();
    await pausesThenPosts(f, f.action('pressKey', ['w']));
  });
  await t.test('16 a pointer pause continues after a clipboard change', async () => {
    const f = await start('clipboard'); await f.touch(22);
    await pausesThenPosts(f, f.action('pressKey', ['w']));
  });
  for (const [name, code] of [['approval', 'APP_DECLINED'], ['lease', 'APP_LEASE_LOST'], ['payment', 'PAYMENT_DECLINED']]) {
    await t.test(`16 a keyboard pause continues without a ${name} checkpoint`, async () => {
      const f = await start(name); await f.touch();
      await pausesThenPosts(f, f.action());
      assert.equal(f.admissions, 0);
    });
    // strip1a deleted the post-pause tree read that fed the parent checkpoint, so a revocation during the pause is not
    // consulted again; the action's own admission before the pause stands (flagged in clean1b-REPORT).
    await t.test(`16 a pointer pause continues without consulting a ${name} revocation`, async () => {
      const f = await start(name); await f.touch(22);
      const result = await f.action('click', [f.row], async () => {
        throw Object.assign(Error('fixture authority revoked'), { code });
      });
      assert.match(result.delivery, /^sent-/);
      assert.equal(f.admissions, 0); assert.equal((await f.stats()).posts.length, 2);
    });
  }
  if (!base) await t.test('target quiet adapter calls the real native inventory and person methods', async () => {
    const f = await start('quiet');
    const child = { stdin: new PassThrough(), stdout: new PassThrough(), once() {}, unref() {}, ref() {}, kill() {} };
    child.stdin.on('data', bytes => { const request = JSON.parse(bytes); child.stdout.write(JSON.stringify({ id: request.id,
      status: 'ok', windowNumber: 7, pid: 42, processStart: 1.2 }) + '\n'); });
    const health = createAppHealthHelper({ spawnHelper: () => child, personDriver: f.client });
    const result = await health.windowIdentity({ appId: 'test.recorded' });
    assert.ok(result.targetQuietSeconds >= 0.5);
    child.once = (name, fn) => { if (name === 'close') queueMicrotask(fn); };
    await health.close();
  });
  if (!base) await caseTest('18 key at the final unit latch pauses the first down, which then sends', async () => {
    const f = await start('admit-race');
    await pausesThenPosts(f, f.action());
  }, 'd25');
  if (!base) for (const [method, args] of [['click', null], ['pressKey', ['super+w']], ['typeText', ['ab']]]) {
    await t.test(`20 key onset at the final boundary pauses ${method}, which then sends`, async () => {
      const f = await start('stale-unit');
      await pausesThenPosts(f, f.action(method, args ?? [f.row]));
    });
  }
  if (!base) await caseTest('22 a pointer pause sends after quiet without a second parent admission', async () => {
    const f = await start('slow-parent'); await f.touch(22); const result = await f.action('pressKey', ['w']);
    const stats = await f.stats();
    assert.equal(result.delivery, 'sent-unverified'); assert.ok(stats.ticks >= 25, JSON.stringify(stats));
    assert.equal(stats.posts.filter(post => post.type === 'keyDown').length, 1); assert.equal(f.admissions, 0);
  }, null);
  if (!base) await t.test('22 a keyboard pause continues without the slow parent admission', async () => {
    const f = await start('slow-parent'); await f.touch();
    await pausesThenPosts(f, f.action('pressKey', ['w']));
    assert.equal(f.admissions, 0);
  });
  if (!base) await t.test('21 a key during a continuous scroll returns still paused without posting', async () => {
    const f = await start('tail-read'); await f.touch(); const result = await f.action();
    assert.equal(result.isError, false); assert.match(result.note, /^Still paused/);
    assert.deepEqual((await f.stats()).posts, []);
  });
  if (!base) await caseTest('21 unavailable tail observation preserves the still-paused status', async () => {
    const f = await start('tail-read'); await f.touch(22); const result = await f.action();
    assert.equal(result.isError, false); assert.match(result.note, /^Still paused/);
    assert.equal(result.observation, 'unavailable'); assert.equal(result.observationError, 'AX_UNAVAILABLE');
    assert.equal((await f.stats()).posts.length, 0);
  });
  if (!base) await t.test('23 a key at the final boundary after a frame change pauses, then the click sends', async () => {
    const f = await start('stale-unit-scroll');
    await pausesThenPosts(f, f.action());
  });
  if (!base) for (const [method, args] of [['click', null], ['pressKey', ['super+w']], ['typeText', ['ab']]]) {
    // The pointer down now leaves through the production gate sink, whose dispatch the aged-first-down hook does not
    // reach, so a click sends; keys still refuse the advance.
    if (method === 'click') {
      await caseTest(`24 click sends when the advance lands outside its gate dispatch`, async () => {
        const f = await start('aged-first-down');
        await pausesThenPosts(f, f.action(method, [f.row]), { paused: false });
      }, null);
      continue;
    }
    await caseTest(`24 ${method} refuses an advance after boundary and before first down`, async () => {
      const f = await start('aged-first-down');
      await assert.rejects(f.action(method, args ?? [f.row]), error => {
        assert.equal(error.code, 'PERSON_TOOK_OVER');
        assert.equal(error.delivery, 'not-sent');
        assert.equal(error.retry, 'safe'); // D113 P4
        assert.equal(error.personTookOver, true);
        return true;
      });
      const posts = (await f.stats()).posts;
      assert.deepEqual(posts, []);
    });
  }
  if (!base) for (const [method, args, types] of [
    ['doubleClick', null, [1, 2]], ['typeText', ['ab'], ['keyDown', 'keyUp']],
  ]) await caseTest(`24 ${method} preserves the earlier unit's release when the next down is refused`, async () => {
    const f = await start('aged-second-down');
    if (method === 'doubleClick') {
      // As in case 24's click: the gate sink's dispatch is outside the hook, so both units send.
      const result = await f.action(method, args ?? [f.row]); assert.match(result.delivery, /^sent-/);
      assert.deepEqual((await f.stats()).posts.map(post => post.type).slice(0, 2), types);
      return;
    }
    await assert.rejects(f.action(method, args ?? [f.row]), { code: 'PERSON_TOOK_OVER' });
    assert.deepEqual((await f.stats()).posts.map(post => post.type), types);
  }, method === 'doubleClick' ? null : undefined);
  // Characterize the documented no-grant gap, including the recorded ancestor
  // AXScrollArea's bar. This is a limitation, not an invented own-scroll signal.
  if (!base) for (const mode of ['person-scroll', 'late-person-scroll']) await t.test(`28 strict-mode ${mode} before the text acknowledgment is absorbed once`, async () => {
    const f = await start(mode);
    const result = await f.action('typeText', ['ab']);
    const stats = await f.stats();
    assert.equal(result.charactersDelivered, 2);
    assert.equal(stats.personScrolls, 1);
    assert.equal(stats.ticks, 0);
    assert.deepEqual(stats.posts.map(post => post.type), ['keyDown', 'keyUp', 'keyDown', 'keyUp']);
  });
  if (!base) for (const mode of ['own-scroll', 'late-own-scroll']) await caseTest(`25 strict-mode ${mode} adds zero pauses across character pairs`, async () => {
    const f = await start(mode);
    const result = await f.action('typeText', ['abcd']);
    const stats = await f.stats();
    assert.equal(result.charactersDelivered, 4);
    assert.deepEqual(stats.posts.map(post => post.type), Array(4).fill(['keyDown', 'keyUp']).flat());
    assert.equal(stats.ticks, 0); assert.equal(f.admissions, 0);
  }, null);
  // strip1a deleted the strict-mode divergence stop (D113 P3): a scroll without a hardware source no longer ends typing.
  if (!base) await caseTest('26 strict-mode scroll after the completed own unit lets the remainder type', async () => {
    const f = await start('after-own-scroll');
    const result = await f.action('typeText', ['ab']); assert.equal(result.charactersDelivered, 2);
    assert.equal((await f.stats()).posts.filter(post => post.type === 'keyDown').length, 2);
  }, null);
  if (!base) await caseTest('27 strict-mode typing past an unrelated window-level scroll bar finishes', async () => {
    const f = await start('unrelated-scroll');
    const result = await f.action('typeText', ['ab']); assert.equal(result.charactersDelivered, 2);
    assert.equal((await f.stats()).posts.filter(post => post.type === 'keyDown').length, 2);
  }, null);
});
