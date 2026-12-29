import { assertChildStatus } from './fixtures/child-status.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadCharacter, resolveCharacterStates, STAGE_STATES } from '../plugins/sleight/lib/hand/character.mjs';
import { characterFrame } from '../plugins/sleight/lib/hand/character-frame.mjs';
import { bank, build, png, fixture, run, mac, placementSequence, assertPlacementDecodes } from './fixtures/character-stage-native.mjs';

for (const blockTop of [false, true]) test(`placement requests only the chosen seat over 60 actions, blocked top=${blockTop}`, { skip: !mac }, t => {
  const { used, last } = assertPlacementDecodes(placementSequence(blockTop), blockTop);
  t.diagnostic(JSON.stringify({ actions: 60, ticks: 240, blockTop, used, decodesPerAction: last.decodes / 60, ...last }));
});

test('decoder-backed seated anchor uses corner-hang beside the person target', { skip: !mac }, () => {
  const f = fixture({ baseCell: [192, 208] });
  for (const entry of Object.values(f.frame.stage.table)) if (entry.file) entry.anchor = [192, 300];
  const frame = { ...f.frame, size: 'stage', perch: { anchor: [96, 150], table: Object.fromEntries(
    ['perch', 'perch-peek', 'perch-hop', 'perch-point-left', 'perch-point-right', 'sleep', 'high-five', 'perch-wait', 'startle', 'jumping', 'running-right', 'running-left', 'error', 'handoff', 'paused']
      .map(k => [k, f.frame.table.idle])) } };
  const target = [200, 500, 1000, 350];
  const lines = [frame, { dumpLoadArt: true }, { dumpWorld: { windows: [{ id: 7, pid: 42, frame: target }],
    displays: [{ frame: [0, 0, 1800, 1200], visible: [0, 30, 1800, 1140] }],
    person: target, pointer: [1750, 1150], inputAge: 20, pointerAway: 10, cards: [] } },
    { hand: 'aim', nonce: frame.nonce, seq: 2, kind: 'click', pid: 42, windowId: 7, at: [700, 750] },
    { dumpAwaitArt: true }, { dumpClock: 1 }];
  const r = spawnSync(build(), ['--stage-dump'], { input: lines.map(x => JSON.stringify(x)).join('\n') + '\n',
    encoding: 'utf8', timeout: 30000, env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1',
      SLEIGHT_CURSOR_CHARACTERS_ROOT: bank(), CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }, killSignal: 'SIGKILL' });
  assertChildStatus(r, 0, r.stderr);
  const rows = r.stdout.trim().split('\n').map(JSON.parse), draws = rows.filter(r => r.effect === 'stage');
  assert.equal(draws.at(-1).fallback, false);
  assert.equal(draws.at(-1).artSource, 'stage-point');
  assert.ok(draws.every(r => r.seat.kind === 'corner-hang' && r.box[0] >= target[0] + target[2]));
  assert.equal(rows.find(r => r.effect === 'stage-ready').decodes, 1);
});

test('CR2A real cache completion preserves cold and delayed authored one-shots', { skip: !mac }, t => {
  for (const fault of ['', 'slow']) {
    const f = fixture(), manifest = JSON.parse(fs.readFileSync(join(f.folder, 'character.json')));
    manifest.stage.states['stage-wince'].loop = false;
    manifest.stage.states['stage-wince'].ms = [100, 100, 100, 100, 80, 80];
    fs.writeFileSync(join(f.folder, 'character.json'), JSON.stringify(manifest));
    const frame = { ...characterFrame(loadCharacter(f.folder), { nonce: 'a'.repeat(64), seq: 1, resolve: resolveCharacterStates }), size: 'stage', stageAttention: false };
    const input = [frame, { dumpWorld: { windows: [{ id: 7, pid: 42, frame: [200, 500, 900, 350] }],
      displays: [{ frame: [0, 0, 1800, 1200], visible: [0, 30, 1800, 1140] }], person: [1450, 700, 300, 300],
      pointer: [1750, 1150], inputAge: 20, pointerAway: 10, cards: [] } }, { dumpLoadArt: true },
      { hand: 'status', nonce: frame.nonce, seq: 2, state: 'error', pid: 42, windowId: 7, at: [650, 700] },
      { dumpAwaitArt: true }, { dumpClock: 0.2 }, { dumpClock: 0.4 }, { dumpClock: 0.759 }, { dumpClock: 0.76 }];
    const result = spawnSync(build(), ['--stage-dump'], { encoding: 'utf8', timeout: 90000, killSignal: 'SIGKILL',
      input: input.map(row => JSON.stringify(row)).join('\n') + '\n',
      env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1', SLEIGHT_CURSOR_CHARACTERS_ROOT: bank(),
        CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, SLEIGHT_CURSOR_STAGE_DECODE_FAULT: fault } });
    assertChildStatus(result, 0, result.stderr);
    const rows = result.stdout.trim().split('\n').map(JSON.parse);
    assert.equal(rows.at(-1).artPending, 0, 'EOF drains art queued after the final dumpAwaitArt');
    const draws = rows.filter(r => r.effect === 'stage');
    const wince = draws.filter(r => r.artSource === 'stage-wince');
    assert.equal(wince.length, 1, fault); assert.equal(wince[0].time, 0.2);
    assert.ok(wince[0].cells.some(c => c[4] === 5)); assert.ok(Math.abs(wince[0].duration - 0.56) < 1e-9);
    assert.notEqual(draws.at(-1).artSource, 'stage-wince'); assert.equal(draws.at(-1).time, 0.76);
    t.diagnostic(`decodeFault=${fault || 'none'} authoredMs=560 readyAt=200 lastHoldEndsAt=760 windows=0`);
  }
});

test('CR2A a failed real strip decode completes the fallback response', { skip: !mac }, () => {
  const f = fixture({ perched: true }), frame = { ...f.frame, size: 'stage', stageAttention: false };
  fs.unlinkSync(join(f.folder, 'stage/wince.png'));
  const input = [frame, { dumpWorld: { windows: [{ id: 7, pid: 42, frame: [200, 500, 900, 350] }],
    displays: [{ frame: [0, 0, 1800, 1200], visible: [0, 30, 1800, 1140] }], person: [1450, 700, 300, 300],
    pointer: [1750, 1150], inputAge: 20, pointerAway: 10, cards: [] } }, { dumpLoadArt: true },
    { hand: 'status', nonce: frame.nonce, seq: 1, state: 'error', pid: 42, windowId: 7, at: [650, 700] },
    { dumpAwaitArt: true }, { dumpClock: 0.2 }, { dumpClock: 0.4 }, { dumpClock: 6 }];
  const result = spawnSync(build(), ['--stage-dump'], { encoding: 'utf8', timeout: 90000, killSignal: 'SIGKILL',
    input: input.map(row => JSON.stringify(row)).join('\n') + '\n',
    env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1', SLEIGHT_CURSOR_CHARACTERS_ROOT: bank(), CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } });
  assertChildStatus(result, 0, result.stderr);
  const rows = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(rows.at(-1).artPending, 0, 'fallback art is drained before EOF');
  const draws = rows.filter(r => r.effect === 'stage');
  assert.ok(draws.some(r => r.artSource === 'error'));
  assert.notEqual(draws.at(-1).artSource, 'error');
});

function warmFixture() {
  const f = fixture(), manifest = JSON.parse(fs.readFileSync(join(f.folder, 'character.json')));
  manifest.stage.cell = { w: 192, h: 208 }; manifest.stage.anchor = { x: 96, y: 196 };
  const strip = png(192, 208, 6);
  for (const name of Object.keys(STAGE_STATES)) {
    const file = `stage/${name.slice(6)}.png`;
    fs.writeFileSync(join(f.folder, file), strip, { mode: 0o600 });
    manifest.stage.states[name] = { file, frames: 6, ms: 100, loop: true, next: [] };
  }
  fs.writeFileSync(join(f.folder, 'character.json'), JSON.stringify(manifest), { mode: 0o600 });
  return { ...f, frame: { ...characterFrame(loadCharacter(f.folder), { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates }), size: 'stage' } };
}
test('CH-9 character load warms all 21 strips when they fit the unchanged cache', { skip: !mac }, t => {
  const f = warmFixture();
  const rows = run([f.frame, { stageAwait: true }, ...Object.keys(STAGE_STATES).map(stageState => ({ stageState }))]);
  assert.equal(rows.at(-1).decodes, 21); assert.equal(rows.at(-1).residentStrips, 21);
  assert.ok(rows.filter(r => r.effect === 'stage').every(r => !r.medium));
  assert.ok(rows.every(r => r.cacheBytes <= 24 * 1024 ** 2));
  t.diagnostic(JSON.stringify(rows.at(-1)));
});
test('CH-9 warm loading preserves missing-strip fallback and never exceeds 24 MiB', { skip: !mac }, () => {
  const f = warmFixture(); fs.unlinkSync(join(f.folder, 'stage/lie.png'));
  const rows = run([f.frame, { stageAwait: true }, { stageState: 'stage-lie' }, { stageState: 'stage-hang' }]);
  assert.equal(rows.at(-1).decodes, 20); assert.equal(rows.at(-1).failed, 1);
  const draws = rows.filter(r => r.effect === 'stage');
  assert.equal(draws[0].medium, true); assert.equal(draws[1].medium, false);
  assert.ok(rows.every(r => r.cacheBytes <= 24 * 1024 ** 2));
});

const warmPriority = ['stage-think', 'stage-hang', 'stage-cheer', 'stage-wait', 'stage-paused', 'stage-sit'];
function priorityFixture() {
  const f = warmFixture(), manifest = JSON.parse(fs.readFileSync(join(f.folder, 'character.json')));
  manifest.stage.cell = { w: 384, h: 416 }; manifest.stage.anchor = { x: 192, y: 392 };
  for (const entry of Object.values(manifest.stage.states)) fs.writeFileSync(join(f.folder, entry.file), png(384, 416, 6), { mode: 0o600 });
  fs.writeFileSync(join(f.folder, 'character.json'), JSON.stringify(manifest), { mode: 0o600 });
  return { ...f, frame: { ...characterFrame(loadCharacter(f.folder), { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates }), size: 'stage' } };
}
test('an immediate first seat fits even when queued warm strips fill the cache', { skip: !mac }, t => {
  const f = priorityFixture();
  const rows = run([f.frame, { stageState: 'stage-lie' }, { stageAwait: true }, { stageState: 'stage-lie' }],
    { SLEIGHT_CURSOR_STAGE_DECODE_FAULT: 'slow' });
  const [first, last] = rows.filter(row => row.effect === 'stage');
  t.diagnostic(JSON.stringify({ pending: first.pending, skipped: first.skipped, decodes: last.decodes, source: last.source }));
  assert.equal(last.source, 'stage-lie');
  assert.ok(last.peakBytes <= 24 * 1024 ** 2);
});
for (const size of ['medium', 'stage']) test(size + ' warms paused and cheer when both fit the priority budget', { skip: !mac }, () => {
  const f = priorityFixture(), table = f.frame.stage.table;
  for (const name of ['stage-paused', 'stage-cheer']) {
    Object.assign(table[name], { frames: 2, ms: [100, 100] });
    fs.writeFileSync(table[name].file, png(384, 416, 2), { mode: 0o600 });
  }
  const rows = run([{ ...f.frame, size }, { stageAwait: true }, { stageState: 'stage-paused' }, { stageState: 'stage-cheer' }]);
  const ready = rows.find(row => row.effect === 'ready');
  assert.equal(ready.decodes, 7); assert.equal(ready.evictions, 0);
  assert.ok(ready.cacheBytes <= 24 * 1024 ** 2);
  assert.deepEqual(rows.filter(row => row.effect === 'stage').map(row => row.source), ['stage-paused', 'stage-cheer']);
});
test('CHV2-C oversized packs warm six priority strips before their first selection', { skip: !mac }, t => {
  const f = priorityFixture();
  const rows = run([f.frame, { stageAwait: true }, ...warmPriority.map(stageState => ({ stageState }))]);
  const ready = rows.find(row => row.effect === 'ready'), draws = rows.filter(row => row.effect === 'stage');
  assert.equal(ready.decodes, 6); assert.equal(ready.residentStrips, 6); assert.equal(ready.evictions, 0);
  assert.equal(ready.cacheBytes, 384 * 416 * 6 * 4 * 6);
  assert.equal(draws[0].source, 'stage-think');
  assert.ok(draws.every(row => !row.medium && row.source.startsWith('stage-')));
  assert.ok(rows.every(row => row.cacheBytes <= 24 * 1024 ** 2));
  t.diagnostic(JSON.stringify({ ready, firstSource: draws[0].source, fallbackDraws: draws.filter(row => row.medium).length }));
});
test('CHV2-C a missing priority strip falls back while the remaining five stay warmed', { skip: !mac }, () => {
  const f = priorityFixture(); fs.unlinkSync(join(f.folder, 'stage/think.png'));
  const rows = run([f.frame, { stageAwait: true }, { stageState: 'stage-think' }, { stageState: 'stage-wait' }]);
  const ready = rows.find(row => row.effect === 'ready'), draws = rows.filter(row => row.effect === 'stage');
  assert.equal(ready.decodes, 5); assert.equal(ready.failed, 1); assert.equal(ready.evictions, 0);
  assert.equal(draws[0].medium, true); assert.equal(draws[1].medium, false);
  assert.ok(rows.every(row => row.cacheBytes <= 24 * 1024 ** 2));
});
test('CHV2-C shared priority files decode once and leave room for the other priority strips', { skip: !mac }, () => {
  const f = priorityFixture(); f.frame.stage.table['stage-wait'].file = f.frame.stage.table['stage-think'].file;
  const rows = run([f.frame, { stageAwait: true }, ...warmPriority.map(stageState => ({ stageState }))]);
  const ready = rows.find(row => row.effect === 'ready');
  assert.equal(ready.decodes, 6); assert.equal(ready.residentStrips, 6); assert.equal(ready.evictions, 0);
  assert.ok(rows.filter(row => row.effect === 'stage').every(row => !row.medium));
});
test('CHV2-C priority admission skips strips that do not fit and still warms a smaller later strip', { skip: !mac }, () => {
  const f = priorityFixture(), table = f.frame.stage.table;
  for (const name of Object.keys(table)) {
    if (!warmPriority.includes(name)) { table[name] = { fallback: table[name].fallback, art: table[name].art }; continue; }
    Object.assign(table[name], { cell: [512,1024], anchor: [256,512], hotspot: [256,512], frames: 8, ms: Array(8).fill(100) });
    fs.writeFileSync(table[name].file, png(512, 1024, 8), { mode: 0o600 });
  }
  const sit = table['stage-sit'];
  Object.assign(sit, { cell: [192,208], anchor: [96,196], hotspot: [96,104], frames: 6, ms: Array(6).fill(100) });
  fs.writeFileSync(sit.file, png(192, 208, 6), { mode: 0o600 });
  const rows = run([f.frame, { stageAwait: true }, { stageState: 'stage-think' }, { stageState: 'stage-sit' }]);
  const ready = rows.find(row => row.effect === 'ready');
  assert.equal(ready.decodes, 2); assert.equal(ready.residentStrips, 2); assert.equal(ready.evictions, 0);
  assert.equal(ready.cacheBytes, 512 * 1024 * 8 * 4 + 192 * 208 * 6 * 4);
  assert.ok(rows.filter(row => row.effect === 'stage').every(row => !row.medium));
  assert.ok(rows.every(row => row.cacheBytes <= 24 * 1024 ** 2));
});

function startupFrame(size, strips) {
  const { frame } = priorityFixture();
  frame.size = size;
  assert.ok(frame.perch, 'adapter supplied the perch table');
  for (const [name, [width, frames]] of Object.entries(strips)) {
    const entry = frame.stage.table['stage-' + name];
    Object.assign(entry, { cell: [width, 416], frames, ms: Array(frames).fill(100) });
    fs.writeFileSync(entry.file, png(width, 416, frames), { mode: 0o600 });
  }
  return frame;
}

for (const size of ['small', 'medium', 'stage']) test('MABEL-1 startup retains lifecycle strips at ' + size, { skip: !mac }, () => {
  const frame = startupFrame(size, { think: [384, 4], hang: [384, 4], cheer: [384, 3], wait: [384, 4],
    paused: [384, 5], sit: [384, 4], lie: [640, 6], 'lie-reach': [640, 4], 'lie-peek': [640, 2], sleep: [640, 2] });
  const seat = ['lie', 'lie-reach', 'lie-peek', 'sleep'], select = name => ({ stageState: 'stage-' + name });
  const expected = [...seat, 'hang', 'think', 'cheer', 'wait'].map(select);
  const rows = run([frame, ...seat.map(select), { stageAwait: true }, ...expected]);
  const ready = rows.find(row => row.effect === 'ready');
  assert.equal(ready.cacheBytes, 24494080);
  assert.equal(ready.resident2xStrips, 8);
  assert.equal(ready.evictions, 0);
  assert.deepEqual(rows.slice(-9, -1).map(r => r.source), expected.map(r => r.stageState));
  assert.equal(rows.at(-1).attempts, 8);
});

test('MABEL-1 a small tail still fits after a larger warm reservation yields', { skip: !mac }, () => {
  // In 384x416 cells the cap holds 39. Four six-cell warms, ten foreground cells and three tail cells fit.
  const frame = startupFrame('stage', { stand: [384, 3], lie: [640, 6] });
  const rows = run([frame, { stageState: 'stage-lie' }, { stageAwait: true }, { stageState: 'stage-stand' }, { stageState: 'stage-cheer' }]);
  assert.deepEqual(rows.slice(-3, -1).map(r => r.source), ['stage-stand', 'stage-cheer']);
  assert.equal(rows.at(-1).peakBytes, 37 * 384 * 416 * 4);
});
