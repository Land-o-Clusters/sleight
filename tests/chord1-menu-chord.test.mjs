import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

// Safari's page gets Command+A first and its menu 24 to 50 ms after the first event. With the active interval over by
// then, nothing was selected and the next text was appended (measured live on 2026-12-25).
test('a Command chord keeps the app active until its menu has had the key', {
  skip: process.platform !== 'darwin', timeout: 600000,
}, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-menu-chord-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'main.swift'), binary = join(root, 'chord'), composed = await macDriverSource();
  await writeFile(source, composed.slice(0, composed.lastIndexOf('\ndriverMain()')) + '\n' +
    await readFile(new URL('./fixtures/chord1-menu-chord.swift', import.meta.url), 'utf8'));
  const compile = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'), source, '-o', binary], {
    killSignal: 'SIGKILL', encoding: 'utf8', timeout: 480000, maxBuffer: 65536,
  });
  assert.equal(compile.status, 0, compile.stderr);
  const run = control => {
    const child = spawnSync(binary, [], { input: JSON.stringify(control) + '\n', killSignal: 'SIGKILL', encoding: 'utf8', timeout: 15000 });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  const chord = ['activate', 'flagsChanged', 'keyDown', 'keyUp', 'flagsChanged', 'deactivate'];
  for (const key of ['super+a', 'super+z', 'shift+super+z', 'super+f']) await t.test(`${key} runs when the page answers after 56 ms`, () => {
    const r = run({ chord: key, menuMs: 56 });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.ran, true);
    assert.equal(r.posts.filter(post => post === 'keyDown').length, 1);
    assert.equal(r.posts.at(-1), 'deactivate'); assert.ok(r.ms <= 120, String(r.ms));
  });
  for (const key of ['super+t', 'super+f', 'super+a', 'ctrl+a']) await t.test(`${key} waits for activation before the first modifier`, () => {
    const fast = run({ chord: key, readyMs: 0 });
    assert.ok(fast.firstMs <= 2, JSON.stringify(fast));
    const r = run({ chord: key, readyMs: 180 });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.deepEqual(r.posts, chord);
    assert.ok(r.firstMs >= 180 && r.firstMs <= 183, JSON.stringify(r));
    assert.ok(r.attempts >= 2); assert.ok(r.longest <= 0.005);
  });
  await t.test('a key using an already held Command waits after activation', () => {
    const r = run({ chord: 't', held: 'meta', readyMs: 180 });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.posts, ['flagsChanged', 'activate', 'keyDown', 'keyUp', 'deactivate']);
    assert.ok(r.firstMs >= 180 && r.firstMs <= 183, JSON.stringify(r));
  });
  for (const unavailable of [false, true]) await t.test(`a ${unavailable ? 'failed' : 'negative'} activation read still sends once at the bound`, () => {
    const r = run({ chord: 'super+f', readyMs: 500, unavailable });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.deepEqual(r.posts, chord);
    assert.ok(r.firstMs >= 219 && r.firstMs <= 222, JSON.stringify(r));
  });
  await t.test('Stop while awaiting activation releases without posting keys', () => {
    const r = run({ chord: 'super+f', readyMs: 90, stopMs: 40 });
    assert.equal(r.code, 'USER_STOPPED'); assert.deepEqual(r.posts, ['activate', 'deactivate']);
    assert.ok(r.ms >= 40 && r.ms <= 50, JSON.stringify(r));
  });
  const release = ['activate', 'deactivate'];
  for (const [name, control] of [
    ['typing in the target', { typeMs: 40, typeIn: 42 }],
    ['scrolling over the target', { touches: 1 }],
    ['scrolling twice', { touches: 2 }],
    ['scrolling as the app answers', { touches: 1, onRead: true, readyMs: 20 }],
  ]) await t.test(`${name} releases activation and runs the shortcut once after quiet`, () => {
    const r = run({ chord: 'super+a', readyMs: 90, ...control });
    const count = control.touches ?? 1, at = control.onRead ? 20 : 40;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.posts, [...Array(count).fill(release).flat(), ...chord], JSON.stringify(r));
    assert.equal(r.ran, true); assert.equal(r.intervals, count + 1);
    assert.ok(r.released >= at && r.released <= at + 10, JSON.stringify(r));
    assert.ok(r.firstMs >= count * (at + 500) + (control.readyMs ?? 90), JSON.stringify(r));
  });
  for (const [interrupt, code] of [['stop', 'USER_STOPPED'], ['deadline', 'DEADLINE_EXCEEDED']]) {
    await t.test(`${interrupt} during the second quiet wait ends the shortcut without a key`, () => {
      const r = run({ chord: 'super+a', readyMs: 90, touches: 2, interrupt });
      assert.equal(r.code, code, JSON.stringify(r)); assert.deepEqual(r.posts, [...release, ...release]);
      assert.equal(r.intervals, 2); assert.equal(r.ran, false);
    });
  }
  await t.test('bringing the target to the front while paused needs no second activation', () => {
    const r = run({ chord: 'super+a', readyMs: 90, touches: 1, interrupt: 'front' });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.intervals, 2, JSON.stringify(r));
    assert.deepEqual(r.posts, [...release, ...chord.slice(1, -1)]);
  });
  await t.test('Select All waits longer for a slow page, and types no second key', () => {
    const r = run({ chord: 'super+a', menuMs: 300 });
    assert.equal(r.ran, true); assert.deepEqual(r.posts, chord); assert.ok(r.ms >= 300 && r.ms <= 320, String(r.ms));
  });
  await t.test('an app that never shows a selection costs at most 400 ms', () => {
    const r = run({ chord: 'super+a', neverShows: true });
    assert.equal(r.ok, true); assert.ok(r.ms <= 420, String(r.ms)); assert.deepEqual(r.posts, chord);
  });
  for (const control of [{ text: '' }, { unreadable: true }]) await t.test(`no longer wait for ${JSON.stringify(control)}`, () => {
    const r = run({ chord: 'super+a', ...control });
    assert.equal(r.ok, true); assert.ok(r.ms <= 120, String(r.ms));
  });
  await t.test('Stop during the wait ends it and deactivates the app', () => {
    const r = run({ chord: 'super+a', menuMs: 300, stopMs: 50 });
    assert.equal(r.code, 'USER_STOPPED'); assert.equal(r.posts.at(-1), 'deactivate'); assert.ok(r.ms <= 70, String(r.ms));
  });
  await t.test('the app in front needs no interval and no wait', () => {
    const r = run({ chord: 'super+a', front: true });
    assert.equal(r.ok, true); assert.equal(r.ms, 0); assert.equal(r.reads, 0); assert.ok(!r.posts.includes('activate'));
  });
  for (const key of ['ctrl+a', 's']) await t.test(`${key} keeps its timing`, () => {
    const r = run({ chord: key });
    assert.equal(r.ok, true); assert.ok(r.ms <= 2, String(r.ms)); assert.equal(r.reads, 0);
  });
  // The person's key falls between two looks at the hardware counter, so the next guard sees only that some key went down.
  await t.test('a key typed in another app during the wait leaves the app active', () => {
    const r = run({ chord: 'super+a', menuMs: 60, typeMs: 30 });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.ran, true, JSON.stringify(r)); assert.deepEqual(r.posts, chord);
    assert.ok(r.ms <= 120, String(r.ms));
  });
  await t.test('a key typed in the app itself lets go at once and waits for quiet', () => {
    const r = run({ chord: 'super+a', menuMs: 60, typeMs: 30, typeIn: 42 });
    assert.equal(r.ran, false); assert.deepEqual(r.posts, chord); assert.ok(r.ms >= 500, String(r.ms));
  });
  await t.test('Escape during the wait stops', () => {
    const r = run({ chord: 'super+a', menuMs: 60, typeMs: 30, escape: true });
    assert.equal(r.ok, false); assert.equal(r.code, 'USER_STOPPED'); assert.equal(r.ran, false); assert.equal(r.posts.at(-1), 'deactivate');
  });
  await t.test('Command+C is still refused with nothing sent', () => {
    const r = run({ chord: 'super+c' });
    assert.equal(r.ok, false); assert.deepEqual(r.posts, []);
  });
});
