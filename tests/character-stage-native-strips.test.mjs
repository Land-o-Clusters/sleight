import { assertChildStatus } from './fixtures/child-status.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCharacter, resolveCharacterStates, checkBuiltinCharacter, builtinCharactersDirectory } from '../plugins/sleight/lib/hand/character.mjs';
import { characterFrame } from '../plugins/sleight/lib/hand/character-frame.mjs';
import { createCharacterStageCache } from '../plugins/sleight/lib/hand/character-stage.mjs';
import { bank, build, chunk, png, fixture, run, mac } from './fixtures/character-stage-native.mjs';

test('locally rendered anime and toon WebP strips decode every stage state in the native host without a window', { skip: !mac }, async t => {
  const cacheRoot = join(bank(), 'real-stage-cache');
  const cache = createCharacterStageCache({ root: cacheRoot });
  for (const id of ['tsugi', 'dennis']) {
    const ready = await cache.ensure(checkBuiltinCharacter(id)); assert.ok(ready, id);
    const frame = characterFrame(ready, { nonce: 'a'.repeat(64), seq: 0, size: 'stage', resolve: resolveCharacterStates });
    const states = Object.keys(ready.stage.states);
    const records = run([frame, ...states.flatMap(stageState => [{ stageState }, { stageAwait: true }, { stageState }])],
      { SLEIGHT_BUILTIN_CHARACTERS: builtinCharactersDirectory(), SLEIGHT_CURSOR_STAGE_ROOT: cacheRoot });
    assert.equal(records[0].loaded, true, id);
    const draws = records.filter(r => r.effect === 'stage');
    assert.equal(draws.length, 42);
    const think = draws.findLast(r => r.state === 'stage-think');
    assert.equal(think.density, 2, id);
    assert.deepEqual(think.cell, [384, 416], 'logical cell remains independent of packed dimensions');
    assert.equal(think.filter, 'linear');
    assert.ok(records.at(-1).peakBytes <= 24 * 1024 ** 2);
    t.diagnostic(id + ' peak decoded bytes ' + records.at(-1).peakBytes);
    assert.deepEqual(draws.filter((r, i) => i % 2 && r.medium).map(r => r.state), [], id);
    assert.equal(records.at(-1).failed, 0); assert.ok(records.at(-1).decodes >= 21);
    t.diagnostic(`${id}: 21/21 generated WebP stage states decoded`);
  }
  const medium = await cache.ensure(checkBuiltinCharacter('mabel'), { medium: true });
  const frame = characterFrame(medium, { nonce: 'a'.repeat(64), seq: 0, size: 'medium', resolve: resolveCharacterStates });
  assert.equal(frame.stage.table['stage-think'].crop[4], 1);
  const states = Object.keys(medium.stage.states);
  const rows = run([frame, { stageAwait: true }, ...states.flatMap(stageState =>
    [{ stageState }, { stageAwait: true }, { stageState, scales: [0.5] }])],
    { SLEIGHT_BUILTIN_CHARACTERS: builtinCharactersDirectory(), SLEIGHT_CURSOR_STAGE_ROOT: cacheRoot });
  assert.ok(rows.at(-1).peakBytes <= 6 * 1024 ** 2);
  const warm = rows.find(r => r.effect === 'ready');
  assert.ok(warm.residentStrips > 0);
  assert.equal(warm.resident2xStrips, 0, 'medium density-1 strips cannot qualify a 2x bench');
  const settled = rows.filter(r => r.effect === 'stage').filter((_, i) => i % 2);
  assert.equal(settled.length, 21);
  assert.ok(settled.every(r => !r.medium && r.raster.backingPixelsPerArtPixel === 1 && !r.raster.undersampled));
});

function capacityFixture(cw, ch, frames, successors) {
  const f = fixture(), table = f.frame.stage.table, names = ['stage-lie', ...successors];
  for (const name of Object.keys(table)) {
    if (!names.includes(name)) { table[name] = { fallback: table[name].fallback, art: table[name].art }; continue; }
    Object.assign(table[name], { cell: [cw, ch], anchor: [cw / 2, ch / 2], hotspot: [cw / 2, ch / 2], frames,
      ms: Array(frames).fill(100), next: name === 'stage-lie' ? successors : [] });
    fs.writeFileSync(table[name].file, png(cw, ch, frames), { mode: 0o600 });
  }
  return f;
}

for (const [label, cw, ch, frames, successors, expected] of [
  ['two 16 MiB strips', 512, 1024, 8, ['stage-sit'], 1],
  ['honest 3x pack with three successors', 576, 624, 6, ['stage-sit', 'stage-point', 'stage-hang'], 2],
]) test(`prefetch never thrashes with ${label} over 21 selections`, { skip: !mac }, t => {
  const f = capacityFixture(cw, ch, frames, successors);
  const rows = run([f.frame, ...Array.from({ length: 21 }, () => [{ stageState: 'stage-lie' }, { stageAwait: true }]).flat()]);
  const last = rows.at(-1); assert.equal(last.decodes, expected); assert.equal(last.attempts, expected); assert.equal(last.evictions, 0);
  assert.equal(last.skipped, successors.length - expected + 1);
  assert.ok(rows.every(r => r.cacheBytes <= 24 * 1024 ** 2));
  assert.ok(rows.filter(r => r.effect === 'stage').slice(1).every(r => !r.medium));
  t.diagnostic(JSON.stringify({ fixture: label, selections: 21, ...last }));
  // A skipped successor becomes the foreground request, evicting only when the state changes.
  const switched = run([f.frame, { stageState: 'stage-lie' }, { stageAwait: true },
    { stageState: successors.at(-1) }, { stageAwait: true }, { stageState: successors.at(-1) }]);
  assert.equal(switched.findLast(r => r.effect === 'stage').medium, false); assert.ok(switched.at(-1).evictions >= 1);
});

test('ST3R dump selections distinguish rapid requests from real foreground alternation', { skip: !mac }, t => {
  const cases = [
    { label: 'rapid two-strip alternation', f: capacityFixture(512, 1024, 8, ['stage-sit']), count: 200, awaitEach: false,
      states: ['stage-lie', 'stage-sit'], expected: 1, evictions: 0 },
    { label: 'awaited two-strip alternation', f: capacityFixture(512, 1024, 8, ['stage-sit']), count: 20, awaitEach: true,
      states: ['stage-lie', 'stage-sit'], expected: 20, evictions: 19 },
    { label: 'awaited three-strip cycle', f: capacityFixture(576, 624, 6, ['stage-sit', 'stage-point']), count: 21, awaitEach: true,
      states: ['stage-lie', 'stage-sit', 'stage-point'], expected: 21, evictions: 19 },
  ];
  for (const c of cases) {
    const rows = run([c.f.frame, ...Array.from({ length: c.count }, (_, i) => [
      { stageState: c.states[i % c.states.length] }, ...c.awaitEach ? [{ stageAwait: true }] : [],
    ]).flat(), { stageAwait: true }]);
    const last = rows.at(-1);
    assert.equal(last.decodes, c.expected); assert.equal(last.evictions, c.evictions);
    assert.ok(last.peakBytes <= 24 * 1024 ** 2);
    t.diagnostic(JSON.stringify({ fixture: c.label, selections: c.count, decodesPerSelection: last.decodes / c.count, ...last }));
  }
});

for (const fault of ['timeout-once', 'child-once']) test(`transient ${fault} backs off then retries without reloading`, { skip: !mac }, t => {
  const f = fixture();
  const rows = run([f.frame, { stageState: 'stage-lie' }, { stageAwait: true },
    ...Array.from({ length: 20 }, () => [{ stageState: 'stage-lie' }, { stageAwait: true }]).flat(),
    { stageRetryAdvance: 1.01 }, { stageState: 'stage-lie' }, { stageAwait: true }, { stageState: 'stage-lie' }],
  { SLEIGHT_CURSOR_STAGE_DECODE_FAULT: fault });
  const waiting = rows.filter(r => r.effect === 'ready');
  assert.ok(waiting.slice(0, 21).every(r => r.attempts === 1 && r.failed === 0 && r.retrying === 1));
  assert.equal(rows.at(-1).attempts, 2); assert.equal(rows.at(-1).decodes, 1);
  assert.equal(rows.findLast(r => r.effect === 'stage').medium, false); assert.equal(rows.at(-1).retrying, 0);
  t.diagnostic(JSON.stringify({ fault, selections: 23, beforeRetry: waiting[20], afterRetry: rows.at(-1) }));
});

for (const kind of ['trailing', 'animated', 'duplicate-header', 'corrupt', 'symlink', 'symlink-directory']) test(`native stage decode refuses ${kind} strip and remembers the failure`, { skip: !mac }, () => {
  const f = fixture(), path = f.frame.stage.table['stage-lie'].file, original = fs.readFileSync(path);
  if (kind === 'trailing') fs.writeFileSync(path, Buffer.concat([original, Buffer.from('extra')]));
  if (kind === 'animated') fs.writeFileSync(path, Buffer.concat([original.subarray(0, 33), chunk('acTL', Buffer.alloc(8)), original.subarray(33)]));
  if (kind === 'duplicate-header') fs.writeFileSync(path, Buffer.concat([original.subarray(0, 33), original.subarray(8, 33), original.subarray(33)]));
  if (kind === 'corrupt') {
    const ihdr = original.subarray(8, 33);
    fs.writeFileSync(path, Buffer.concat([original.subarray(0, 8), ihdr, chunk('IDAT', Buffer.from('corrupt zlib')), chunk('IEND', Buffer.alloc(0))]));
  }
  if (kind === 'symlink') { fs.unlinkSync(path); fs.symlinkSync(join(f.folder, 'stage/sit.png'), path); }
  if (kind === 'symlink-directory') {
    fs.renameSync(join(f.folder, 'stage'), join(f.folder, 'elsewhere'));
    fs.symlinkSync(join(f.folder, 'elsewhere'), join(f.folder, 'stage'));
  }
  const rows = run([f.frame, ...Array.from({ length: 5 }, () => [{ stageState: 'stage-lie' }, { stageAwait: true }]).flat()]);
  assert.equal(rows[0].loaded, true); assert.equal(rows.at(-1).failed, 1);
  assert.equal(rows.at(-1).attempts, 1); assert.equal(rows.at(-1).decodes, 0);
  assert.ok(rows.filter(r => r.effect === 'stage').every(r => r.medium));
});

test('actual sandboxed import check decodes all stage strips, including shared files, and catches corrupt pixels', { skip: !mac }, async () => {
  const { withSharedCharacter } = await import('../plugins/sleight/lib/hand/character-sharing.mjs');
  const { checkCharacterInHost } = await import('../plugins/sleight/lib/direct-browser/host.mjs');
  const f = fixture(), pack = loadCharacter(f.folder);
  const manifest = JSON.parse(pack.files.get('character.json'));
  manifest.stage.states['stage-think'] = manifest.stage.states['stage-lie'];
  pack.files.set('character.json', Buffer.from(JSON.stringify(manifest)));
  let calls = 0;
  const options = { hostCheck: async (frame, root) => {
    calls++; return checkCharacterInHost(build(), frame, { root, timeoutMs: 75000 });
  } };
  const checked = await withSharedCharacter(pack.files, options);
  assert.equal(checked.stage.states['stage-think'].own, true); assert.equal(calls, 1);
  // Corrupt a strip late in the sorted state table, after a valid header and container.
  await assert.rejects(withSharedCharacter(pack.files, { hostCheck: (frame, root) => {
    const path = frame.stage.table['stage-wince'].file, original = fs.readFileSync(path);
    fs.writeFileSync(path, Buffer.concat([original.subarray(0, 33), chunk('IDAT', Buffer.from('corrupt zlib')), chunk('IEND', Buffer.alloc(0))]));
    return checkCharacterInHost(build(), frame, { root, timeoutMs: 75000 });
  } }), /decode|child/);
});

test('placement uses the lazy stage cache, matching strip cells and the art seat line', { skip: !mac }, t => {
  const f = fixture({ baseCell: [192, 208] });
  const frame = { ...f.frame, size: 'stage', perch: { anchor: [96, 150], table: Object.fromEntries(
    ['perch', 'perch-peek', 'perch-hop', 'perch-point-left', 'perch-point-right', 'sleep', 'high-five', 'perch-wait', 'startle', 'jumping', 'running-right', 'running-left', 'error', 'handoff', 'paused']
      .map(k => [k, f.frame.table.idle])) } };
  const nonce = frame.nonce;
  const world = { dumpWorld: { windows: [{ id: 7, pid: 42, frame: [200, 500, 1000, 350] }],
    displays: [{ frame: [0, 0, 1800, 1200], visible: [0, 30, 1800, 1140] }],
    person: [1500, 800, 100, 100], pointer: [1750, 1150], inputAge: 20, pointerAway: 10, cards: [] } };
  const lines = [frame, { dumpLoadArt: true }, world,
    { hand: 'aim', nonce, seq: 2, kind: 'click', pid: 42, windowId: 7, at: [700, 750] },
    { dumpAwaitArt: true }, { dumpClock: 1 }];
  const r = spawnSync(build(), ['--stage-dump'], { input: lines.map(x => JSON.stringify(x)).join('\n') + '\n',
    encoding: 'utf8', timeout: 30000, env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1',
      SLEIGHT_CURSOR_CHARACTERS_ROOT: bank(), CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }, killSignal: 'SIGKILL' });
  assertChildStatus(r, 0, r.stderr);
  const rows = r.stdout.trim().split('\n').map(JSON.parse), draws = rows.filter(r => r.effect === 'stage');
  assert.equal(draws[0].fallback, true); assert.ok(draws[0].height <= 184);
  const full = draws.at(-1);
  assert.equal(full.fallback, false); assert.equal(full.rung, 'stage'); assert.equal(full.artSource, 'stage-lie');
  assert.deepEqual(full.artCell, [384, 416]); assert.ok(Math.abs(full.seatLine - 500) < 1e-6);
  assert.ok(Math.abs(full.rects[0][2] - 383 / (384 * 6)) < 1e-9);
  assert.ok(rows.find(r => r.effect === 'stage-ready').cacheBytes <= 24 * 1024 ** 2);
  t.diagnostic(JSON.stringify({ coldHeight: draws[0].height, readyHeight: full.height, seatLine: full.seatLine, artSource: full.artSource }));
});
