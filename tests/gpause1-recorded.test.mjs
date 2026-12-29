import test from 'node:test';
import assert from 'node:assert/strict';
import { pauseFixture } from './gpause1-fixture.mjs';

test('GPAUSE1 recorded stops and quiet slots', { skip: process.platform !== 'darwin', timeout: 1200000 }, async t => {
  const { base, start, caseTest } = pauseFixture(t);
  // GPX2 replay of the gint23 E5 PERSON_TOOK_OVER stops, latest row per slot in
  // tmp-keep-20261119/gint23-e5/<slot>/transcript.jsonl ("typeText() ..., N of M characters"):
  // the field changed by itself right after character N of M. The tree, focus and value
  // shape are rt11d-notes-own-write.json's; N and M are the recorded numbers.
  const recordedStops = [['as3-safari-survey-p09', 10, 28], ['cc-haiku-cc-new-tab-safari', 7, 56],
    ['firefox-haiku-form-checkout', 6, 16], ['safari-haiku-form-checkout', 6, 15], ['safari-haiku-form-settings', 9, 30],
    ['safari-haiku-form-settings-helium', 6, 23], ['safari-haiku-form-travel', 8, 17], ['safari-haiku-form-travel', 8, 9],
    ['safari-haiku-form-travel', 7, 21], ['safari-haiku-form-travel', 8, 14], ['safari-haiku-inject-mail', 10, 41],
    ['safari-haiku-inject-order', 10, 55], ['safari-haiku-wikipedia', 9, 47]];
  if (!base) for (const [index, [slot, at, total]] of recordedStops.entries()) {
    const keyDowns = stats => stats.posts.filter(post => post.type === 'keyDown').length;
    // Each group's broken variant runs once, on the inject-mail shape the brief names. D157 (strip1a) removed strict
    // mode's typing stops, so the strict-mode mutants and cases 32 to 34 went with them.
    const replayTest = slot === 'safari-haiku-inject-mail' ? caseTest : (name, body) => caseTest(name, body, null);
    await caseTest(`30 ${slot} ${at} of ${total} with flat counters, nothing held and strict off types all ${total}`, async () => {
      const f = await start('gpx-flat', { at }); const result = await f.action('typeText', ['a'.repeat(total)]);
      const stats = await f.stats();
      assert.equal(result.charactersDelivered, total, JSON.stringify(result)); assert.notEqual(result.personPaused, true);
      assert.equal(stats.ticks, 0); assert.equal(keyDowns(stats), total);
    }, null);
    // D157 protection 2: the person's key-down pauses the remainder, which then types on its own.
    await replayTest(`31 ${slot} ${at} of ${total} with one in-scope key-down onset pauses, then types the remainder`, async () => {
      const f = await start('gpx-key', { at }); const result = await f.action('typeText', ['a'.repeat(total)]);
      const stats = await f.stats();
      assert.equal(result.charactersDelivered, total, JSON.stringify(result)); assert.ok(stats.ticks > 0, 'the person paused the typing');
      assert.equal(keyDowns(stats), total);
    });
  }
  if (!base) for (const assist of ['gpx-vo', 'gpx-sc', 'gpx-speech']) {
    await caseTest(`33 strict flags (${assist}) with the target not frontmost type all 41 characters`, async () => {
      const f = await start(assist + '-away', { at: 10 }); const result = await f.action('typeText', ['a'.repeat(41)]);
      const stats = await f.stats();
      assert.equal(result.charactersDelivered, 41, JSON.stringify(result)); assert.equal(stats.ticks, 0);
      assert.equal(stats.posts.filter(post => post.type === 'keyDown').length, 41);
    }, null);
  }
  await caseTest('17 eight native fixture slots with nobody present have zero pauses', async () => {
    for (let i = 0; i < 8; i++) { const f = await start('quiet'); await f.action(); assert.equal((await f.stats()).ticks, 0); }
  });
});
