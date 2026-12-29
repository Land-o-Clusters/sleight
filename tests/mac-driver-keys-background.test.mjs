import { cachedSwiftc } from '../bench/swift-cache.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { macDriverSource } from '../plugins/sleight/lib/mac-driver/build.mjs';

// Only OS providers are replaced. The request decoder, keyboard planner,
// registrar, action wrapper, cleanup and pid transport selection are real.
test('background keyboard binds numberless windows and preserves foreground focus', { skip: process.platform !== 'darwin', timeout: 1800000 }, async t => {
  const root = trackTemp(await mkdtemp(join(tmpdir(), 'sleight-gpm5-background-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = macDriverSource();
  const at = source.lastIndexOf('\ndriverMain()');
  const file = join(root, 'main.swift'), binary = join(root, 'driver');
  await writeFile(file, source.slice(0, at) + '\n' + await readFile(new URL('./fixtures/gpm5-background.swift', import.meta.url), 'utf8'));
  const built = cachedSwiftc('/usr/bin/xcrun', ['swiftc', '-D', 'SLEIGHT_DRIVER_FIXTURES', '-module-cache-path', join(root, 'modules'), file, '-o', binary], { encoding: 'utf8', timeout: 240000, killSignal: 'SIGKILL' });
  assert.equal(built.status, 0, built.stderr);
  const run = (control, mutation = 'none') => {
    const input = JSON.stringify(control);
    const child = spawnSync(binary, [mutation], { input: input + '\n', encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  await t.test('installed target watch ignores another app activity and focus while preserving target interruption', () => {
    for (const mode of ['person', 'front', 'window']) {
      const r = run({ mode, targetScoped: true });
      assert.equal(r.ok, true, JSON.stringify({ mode, r }));
    }
    const r = run({ mode: 'person', targetScoped: true, targetTouch: true });
    assert.equal(r.ok, false); assert.equal(r.error.code, 'PERSON_TOOK_OVER');
  });
  await t.test('installed target watch delegates held modifiers to the core pause guard', () => {
    // This transport fixture injects its beforeInput callback. GPAUSE1 tests
    // pair it with the real core watch, held-state sampling and driver client.
    const r = run({ mode: 'modifier', after: 0, targetScoped: true });
    assert.equal(r.ok, true); assert.ok(r.events.length > 0);
  });
  for (const [name, code] of [['normal', null], ['button', null], ['toolbar', null], ['list', null], ['bound-window', null], ['window-focus', null], ['numbered', null], ['root', 'KEY_FOCUS_UNAVAILABLE'], ['no-root', 'KEY_FOCUS_UNAVAILABLE'], ['malformed', 'KEY_FOCUS_UNAVAILABLE'], ['large', null], ['sheet', null], ['nested-sheet', null], ['secure', 'SECURE_FIELD'], ['foreign', 'KEY_FOCUS_UNAVAILABLE'],
    ['window', 'KEY_FOCUS_UNAVAILABLE'], ['cycle', 'AX_UNAVAILABLE']]) await t.test('real target reader, fake AX ' + name, () => {
    const r = run({ adapter: true, case: name });
    assert.equal(r.ok, code === null, JSON.stringify(r));
    if (code) assert.equal(r.code, code); else assert.equal(r.modals, ['sheet', 'nested-sheet'].includes(name) ? 1 : 0);
    assert.equal(r.valueReads, ['normal', 'window-focus', 'numbered', 'large', 'sheet', 'nested-sheet'].includes(name) ? 1 : 0);
    assert.equal(r.childReads, 0);
    // Five name reads per attempt, plus a mask read only after root proof.
    assert.ok(r.copies <= 20 + 5 * r.attempts + r.valueReads, JSON.stringify(r));
    assert.ok(r.attempts >= 1 && r.attempts <= 2, JSON.stringify(r));
    assert.ok(r.nonIdentityCopies <= 17 * r.attempts, JSON.stringify(r));
    t.diagnostic(JSON.stringify({ target: name, copies: r.copies, phaseMs: r.phaseMs, sampleMs: r.sampleMs }));
  });
  for (const control of [{ chord: 's' }, { text: 'café 日本 🙂' }, { text: 'a'.repeat(80) }, { windowFocus: true, text: 'p07' }]) await t.test('pid text/key ' + JSON.stringify(control).slice(0, 40), () => {
    const r = run(control);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.activations, 0); assert.equal(r.restores, 0);
    assert.ok(r.events.length > 0); assert.ok(r.events.every(e => e.pid === 42));
    assert.equal(r.result.fakeActiveMs, 0); assert.equal(r.result.focusChanged, false);
    if (control.text) assert.equal(r.events.filter(e => e.type === 'keyDown').map(e => e.unicode ?? '').join(''), control.text);
  });
  await t.test('typeText works with 2000 direct children and reports guard phase cost', () => {
    const r = run({ large: true, text: 's'.repeat(80) });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.result.charactersDelivered, 80);
    assert.equal(r.largeChildrenReads, 0); assert.equal(r.activations, 0);
    const phase = Object.fromEntries(Object.entries(r.guardPhases).map(([name, times]) => [name,
      { count: times.length, meanMs: times.reduce((a, b) => a + b, 0) / times.length, maxMs: Math.max(...times) }]));
    t.diagnostic('per-post fixture phases ' + JSON.stringify(phase));
    assert.equal(r.readTargetSamples.length, 2);
    t.diagnostic('full-read target samples ms=' + JSON.stringify(r.readTargetSamples));
  });
  await t.test('a truncated tree retains its separately sampled keyboard target', () => {
    const r = run({ truncatedRead: true, text: 'sss' });
    assert.equal(r.truncatedRead, true);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.result.charactersDelivered, 3);
    assert.equal(r.readTargetSamples.length, 2);
    assert.equal(r.activations, 0);
  });
  // strip2 F6: a held modifier pauses the chord, which is sent once the person lets go.
  for (const after of [0, 1]) await t.test(`modifier after ${after} posts pauses and then sends the chord`, () => {
    const r = run({ mode: 'modifier', after, chord: 'shift+s' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(r.events.some(e => e.type === 'keyDown'));
  });
  for (const [mode, code] of [['identity', 'IDENTITY_CHANGED']]) {
    for (const after of [0, 1]) await t.test(`${mode} after ${after} posts`, () => {
      const r = run({ mode, after, chord: 'shift+s' });
      assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.error.code, code);
      assert.equal(r.activations, 0); assert.equal(r.restores, 0);
      assert.equal(r.events.filter(e => e.type === 'keyDown').length, 0);
      assert.equal(r.error.delivery, mode === 'identity' && after > 0 ? 'unknown' : after === 0 ? 'not-sent' : 'sent-unverified');
    });
  }
  await t.test('failed chord release preserves unknown delivery and retires the helper', () => {
    const r = run({ mode: 'new-sheet', after: 2, cleanupFails: true });
    assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.error.code, 'ACTION_UNCONFIRMED');
    assert.equal(r.error.cleanupComplete, false); assert.equal(r.error.unhealthy, true); assert.equal(r.error.delivery, 'unknown');
    assert.equal(r.events.filter(e => e.type === 'keyDown').length, 1);
  });
  for (const chord of ['cmd+c', 'cmd+x', 'cmd+v', 'cmd+shift+v', 'ctrl+v', 'cmd+q']) await t.test('CB1 ' + chord, () => {
    const r = run({ chord }); assert.equal(r.ok, false); assert.equal(r.error.code, 'ACTION_UNSUPPORTED');
    assert.equal(r.events.length, 0); assert.equal(r.activations, 0);
  });
});
