import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createGlideStopSession } from '../plugins/sleight/lib/mac-driver/stop.mjs';
import { personPrompt } from './fixtures/person-prompt.mjs';

test('a stepped-helper stop blocks every parent input path and cannot resume mid-call', async () => {
  let click, helperResets = 0;
  const session = createGlideStopSession({ control: { async beginGlideStop(window, stop) { click = stop; return () => {}; } },
    resetHelper: () => { helperResets++; return true; } });
  const end = await session.begin({ windowId: '7', pid: 42 }, () => {});
  click();
  assert.throws(session.check, { code: 'USER_STOPPED', delivery: 'not-sent' });
  await assert.rejects(session.begin({ windowId: '7', pid: 42 }, () => {}), { code: 'USER_STOPPED' });
  assert.equal(session.stopState.lift(personPrompt()), false); assert.equal(helperResets, 0);
  await end(); assert.equal(session.stopState.lift(personPrompt()), true); assert.equal(helperResets, 1);
  click(); assert.doesNotThrow(session.check, 'a stale control cannot stop a new prompt');
});

test('a finished action retires its panel immediately even while interrupt cleanup is pending', async () => {
  let dismissals = 0, release, click;
  const session = createGlideStopSession({
    control: { async beginGlideStop(_, stop) { click = stop; return () => { dismissals++; }; } },
    stopHelper: () => new Promise(resolve => { release = resolve; }),
  });
  const end = await session.begin({ windowId: '7', pid: 42 }, () => {});
  session.interrupt();
  await Promise.resolve();
  const ended = end();
  try {
    assert.equal(dismissals, 1);
    click();
    assert.equal(session.stopState.state().mode, 'interrupted', 'retired panel cannot turn Interrupt into Stop');
    assert.equal(session.stopState.lift(personPrompt()), false);
  } finally { release(); await ended; }
  await end();
  assert.equal(dismissals, 1);
});

for (const driver of [true, false]) test('Stop drains in-flight clicks, retires once and keeps native progress, driver=' + driver,
  { timeout: 3000 }, async () => {
    const ack = Promise.withResolvers(), retired = Promise.withResolvers(), cleanup = Promise.withResolvers();
    let click, reader, drains = 0, ends = 0, cancels = 0, unregistered = 0;
    const session = createGlideStopSession({
      control: { async beginGlideStop(_, stop) {
        click = stop;
        return Object.assign(() => { ends++; retired.resolve(); }, {
          drain() { drains++; return ack.promise; },
        });
      } },
      stopHelper: () => cleanup.promise,
    });
    session.setStopHandler(() => session.stop(), entry => { reader = entry; return () => { unregistered++; }; });
    const finish = await session.begin({}, () => { cancels++; }, 41);
    const driverDrain = driver ? finish.drain() : undefined;
    const first = finish(), second = finish();
    try {
      assert.equal(drains, 1, 'send end immediately');
      assert.equal(ends, 0, 'do not invalidate the token before ended');
      click();
      assert.equal(cancels, 1, 'accepted click reached cancellation');
      ack.resolve();
      await retired.promise;
      await driverDrain;
      assert.equal(ends, 1, 'retire before native cleanup completes');
      assert.equal(session.stopState.lift(personPrompt()), false);
      assert.equal(unregistered, 0);
      finish.recordProgress({ charactersPosted: 83, charactersDelivered: 80 });
      assert.deepEqual(reader.read(), { charactersPosted: 83, charactersDelivered: 80 });
    } finally {
      ack.resolve(); cleanup.resolve();
      await Promise.all([first, second, driverDrain]);
    }
    await finish();
    assert.deepEqual([drains, ends, unregistered], [1, 1, 1]);
    finish.recordProgress({ charactersDelivered: 99 });
    assert.equal(reader.read().charactersDelivered, 80);
    assert.equal(session.stopState.lift(personPrompt()), true);
    click(); assert.doesNotThrow(session.check);
  });

test('a new prompt cannot lift Stop while the earlier Interrupt is still releasing held input', async () => {
  const releases = [Promise.withResolvers(), Promise.withResolvers()];
  let requests = 0, resets = 0;
  const session = createGlideStopSession({
    stopHelper: () => releases[requests++].promise,
    resetHelper() { resets++; return true; },
  });
  session.interrupt();
  session.stop();
  releases[1].resolve();
  await tick();
  assert.equal(requests, 2);
  const lifted = session.stopState.lift(personPrompt());
  releases[0].resolve();
  await session.settled();
  assert.equal(lifted, false);
  assert.equal(resets, 0);
  assert.equal(session.stopState.lift(personPrompt()), true);
  assert.equal(resets, 1);
});

for (const first of [0, 1]) test('Interrupt upgraded to Stop waits through a rejected release, first=' + first, async () => {
  const releases = [Promise.withResolvers(), Promise.withResolvers()];
  let reader, requests = 0, ends = 0, unregisters = 0, completed = 0;
  const session = createGlideStopSession({
    control: { async beginGlideStop() { return () => { ends++; }; } },
    stopHelper: () => releases[requests++].promise,
  });
  session.setStopHandler(() => session.stop(), entry => { reader = entry; return () => { unregisters++; }; });
  const finish = await session.begin({}, () => {}, 41);
  session.interrupt();
  const early = session.settled(), ending = finish();
  await tick();
  assert.equal(ends, 1);
  session.stop({ by: 'peer-runtime' });
  const concurrent = finish();
  assert.equal(concurrent, ending);
  const results = Promise.allSettled([early, ending, concurrent, session.settled()].map(
    promise => promise.finally(() => { completed++; })));
  await tick();
  assert.equal(requests, 2);
  releases[first].reject(Object.assign(Error(), { stopRelease: 'unconfirmed', stopHelperRetired: true }));
  await tick();
  const pending = { completed, unregisters, lifted: session.stopState.lift(personPrompt()) };
  finish.recordProgress({ charactersPosted: 83, charactersDelivered: 80 });
  releases[1 - first].resolve();
  const outcomes = await results;
  assert.deepEqual(pending, { completed: 0, unregisters: 0, lifted: false });
  assert.deepEqual(reader.read(), { charactersPosted: 83, charactersDelivered: 80 });
  for (const { status, reason } of outcomes) {
    assert.equal(status, 'rejected');
    assert.deepEqual({ ...reason }, { code: 'USER_STOPPED', interrupted: false, next: 'stop-tell-user', unhealthy: true,
      delivery: 'unknown', retry: 'read-first', stopRelease: 'unconfirmed', stopHelperRetired: true });
  }
  await finish();
  assert.deepEqual([requests, ends, unregisters], [2, 1, 1]);
});

for (const laterFailure of [false, true]) test('Stop retains a prior unconfirmed Interrupt release, later failure=' + laterFailure, async () => {
  let requests = 0;
  const session = createGlideStopSession({
    control: { async beginGlideStop() { return () => {}; } },
    async stopHelper() {
      if (++requests === 1) throw Object.assign(Error(), { stopRelease: 'unconfirmed', stopHelperRetired: true });
      if (laterFailure) throw Object.assign(Error(), { stopRelease: 'posted' });
    },
  });
  const finish = await session.begin({}, () => {});
  session.interrupt();
  await assert.rejects(session.settled(), { interrupted: true, stopRelease: 'unconfirmed' });
  session.stop();
  const expected = { code: 'USER_STOPPED', interrupted: false, stopRelease: 'unconfirmed', stopHelperRetired: true };
  await assert.rejects(session.settled(), expected);
  await assert.rejects(finish(), expected);
  await finish();
  assert.equal(requests, 2);
});

test('a synchronous Stop during drain can reenter finish without retiring twice', async () => {
  let reentered, ends = 0, unregisters = 0;
  const session = createGlideStopSession({ control: {
    async beginGlideStop(_, stop) { return Object.assign(() => { ends++; }, { drain: stop }); },
  } });
  session.setStopHandler(() => session.stop(), () => () => { unregisters++; });
  const finish = await session.begin({}, () => { reentered = finish(); });
  const first = finish();
  assert.equal(reentered, first);
  await first;
  assert.deepEqual([ends, unregisters], [1, 1]);
});

test('a failed panel drain still retires once and blocks input during cleanup', async () => {
  let ends = 0;
  const cleanup = Promise.withResolvers();
  const session = createGlideStopSession({
    control: { async beginGlideStop() {
      return Object.assign(() => { ends++; }, { drain() { throw Error('host lost'); } });
    } },
    stopHelper: () => cleanup.promise,
  });
  const finish = await session.begin({}, () => {});
  const first = finish(), second = finish();
  assert.equal(ends, 1);
  assert.throws(session.check, { code: 'USER_STOPPED' });
  assert.equal(session.stopState.lift(personPrompt()), false);
  cleanup.resolve();
  await assert.rejects(first, /host lost/);
  await assert.rejects(second, /host lost/);
  await finish();
  assert.equal(ends, 1);
});

test('failed control preparation releases its reservation and sends no input', async () => {
  let inputs = 0;
  const session = createGlideStopSession({ control: { async beginGlideStop() { throw Error('unavailable'); } } });
  await assert.rejects(session.begin({}, () => { inputs++; }), /unavailable/);
  assert.equal(session.stopState.lift(personPrompt()), true); assert.equal(inputs, 0);
});

test('Stop between actions releases retained input before a later prompt can reset', async () => {
  let release, stops = 0;
  const session = createGlideStopSession({ stopHelper: () => {
    stops++; return new Promise(resolve => { release = resolve; });
  } });
  session.stop(); await Promise.resolve();
  assert.equal(stops, 1);
  assert.equal(session.stopState.lift(personPrompt()), false);
  assert.equal(session.turnEnded, undefined, 'turn end has no Stop-clear API');
  assert.throws(session.check, { code: 'USER_STOPPED' });
  release(); await session.settled();
  assert.throws(session.check, { code: 'USER_STOPPED' }, 'release alone leaves Stop latched');
  assert.equal(session.stopState.lift(personPrompt()), true);
  assert.doesNotThrow(session.check);
});


test('a stepped helper waits for retained native modifiers to release before ending Stop', async () => {
  let click, release;
  const session = createGlideStopSession({ control: { async beginGlideStop(window, stop) { click = stop; return () => {}; } },
    stopHelper: () => new Promise(resolve => { release = resolve; }) });
  const end = await session.begin({}, () => {});
  click();
  const ended = end();
  await Promise.resolve();
  assert.equal(session.stopState.lift(personPrompt()), false);
  release(); await ended;
  assert.equal(session.stopState.lift(personPrompt()), true);
});
