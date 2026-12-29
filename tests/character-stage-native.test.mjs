import { rigManifest } from '../scripts/character-rig-pins.mjs';
import { cursorCommand } from '../plugins/sleight/lib/hand/cursor-command.mjs';
import { assertChildStatus } from './fixtures/child-status.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { loadCharacter, resolveCharacterStates, checkBuiltinCharacter, builtinCharactersDirectory, prepareCharacterImport, installCharacter, BUILTIN_CHARACTER_IDS, STAGE_STATES } from '../plugins/sleight/lib/hand/character.mjs';
import { characterFrame } from '../plugins/sleight/lib/hand/character-frame.mjs';
import { createCharacterStageCache } from '../plugins/sleight/lib/hand/character-stage.mjs';
import { fixtureRender } from './fixtures/character-stage-render.mjs';
import { bank, build, chunk, fixture, run, mac, source } from './fixtures/character-stage-native.mjs';

test('native cache lazily decodes 18 strips with LRU eviction below 24 MiB over 100 states', { skip: !mac }, t => {
  const f = fixture(), sequence = Array.from({ length: 100 }, (_, i) => f.states[i % 18]);
  const rows = run([f.frame, ...sequence.flatMap(stageState => [{ stageState }, { stageAwait: true }, { stageState }])]);
  assert.equal(rows[0].loaded, true); assert.equal(rows[0].cacheBytes, 0);
  const draws = rows.filter(r => r.effect === 'stage'); assert.equal(draws.length, 200);
  assert.ok(draws.filter(r => !r.medium).length >= 100);
  assert.ok(rows.every(r => r.cacheBytes <= 24 * 1024 * 1024));
  assert.ok(rows.at(-1).evictions > 0); assert.ok(rows.at(-1).peakBytes > 20 * 1024 * 1024);
  assert.deepEqual(draws.find(r => !r.medium).cell, [384, 416]);
  t.diagnostic(JSON.stringify({ sequenceStates: 100, ...rows.at(-1), maxSelectMs: Math.max(...draws.map(r => r.selectMs)) }));
});

test('missing and slow strips immediately play medium fallback without waiting for decode', { skip: !mac }, () => {
  const f = fixture(); fs.unlinkSync(join(f.folder, 'stage/lie.png'));
  const rows = run([f.frame, { stageState: 'stage-lie' }, { stageAwait: true }, { stageState: 'stage-lie', scales: [0.5, 1, 0.75] },
    { stageState: 'stage-point' }, { stageState: 'stage-point' }, { stageAwait: true }, { stageState: 'stage-point' }], { SLEIGHT_CURSOR_STAGE_DECODE_FAULT: 'slow' });
  const draws = rows.filter(r => r.effect === 'stage');
  assert.equal(draws[0].medium, true); assert.equal(draws[0].source, 'perch'); assert.equal(draws[1].medium, true);
  assert.equal(draws[2].medium, true); assert.equal(draws[3].medium, true); assert.equal(draws[4].medium, false);
  assert.deepEqual(draws[1].raster, { source: 'perch', backingPixelsPerArtPixel: 2, undersampled: true,
    fallback: true, pending: false, filter: 'linear', skipped: 0, failed: 1 });
  assert.equal(draws[4].raster.fallback, false);
  assert.ok(draws.every(r => r.selectMs < 40));
});

for (const fault of ['wrong-receipt', 'die', 'hang', 'closehang', 'nosandbox']) {
  test('strip worker refuses ' + fault + ' without publishing pixels', { skip: !mac }, () => {
    const f = fixture();
    const rows = run([f.frame, { stageState: 'stage-lie' }, { stageAwait: true }, { stageState: 'stage-lie' }],
      { SLEIGHT_CURSOR_WORKER_FAULT: fault });
    const ready = rows.find(r => r.effect === 'ready');
    assert.equal(ready.decodes, 0); assert.equal(ready.pending, 0); assert.equal(ready.cacheBytes, 0);
    assert.equal(ready.failed + ready.retrying, 1);
    assert.ok(rows.filter(r => r.effect === 'stage').every(r => r.medium));
  });
}
test('native wire refuses stage traversal and oversized strips before decoding', { skip: !mac }, () => {
  for (const mutate of [frame => { frame.stage.table['stage-lie'].file += '/../lie.png'; }, frame => { frame.stage.table['stage-lie'].cell = [1024, 416]; }]) {
    const f = fixture(); mutate(f.frame);
    const r = spawnSync(build(), ['--stage-cache-dump'], { input: JSON.stringify(f.frame) + '\n', encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
    assertChildStatus(r, 65);
  }
});

test('successor prefetch decodes the next strip before its first draw', { skip: !mac }, () => {
  const f = fixture(); f.frame.stage.table['stage-lie'].next = ['stage-point'];
  const rows = run([f.frame, { stageState: 'stage-lie' }, { stageAwait: true }, { stageState: 'stage-point' }]);
  const draws = rows.filter(r => r.effect === 'stage');
  assert.equal(draws[0].medium, true); assert.equal(draws[1].medium, false);
  assert.equal(rows.at(-1).decodes, 2);
});

test('replacement cancels an old strip decode before the next character loads', { skip: !mac }, () => {
  const f = fixture(), replacement = { ...f.frame, seq: 1 }; delete replacement.stage;
  const rows = run([f.frame, { stageState: 'stage-lie' }, replacement, { stageState: 'stage-lie' }], { SLEIGHT_CURSOR_STAGE_DECODE_FAULT: 'slow' });
  const characters = rows.filter(r => r.effect === 'character');
  assert.equal(characters.length, 2); assert.equal(characters[1].loaded, true); assert.ok(characters[1].loadMs < 600);
  assert.equal(rows.at(-1).cacheBytes, 0);
});

test('a second rig needs only a manifest entry and rejects stale pins, signed colours and broken manifests', { skip: !mac }, () => {
  const builtinRoot = join(bank(), 'art'), folder = join(builtinRoot, 'rigs'), id = 'tsugi';
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const file of [id, 'manifest.json']) fs.cpSync(join(builtinCharactersDirectory(), file), join(builtinRoot, file), { recursive: true });
  const art = JSON.parse(fs.readFileSync(join(builtinCharactersDirectory(), 'rigs', 'mabel.json')));
  art.id = id;
  const save = () => fs.writeFileSync(join(folder, id + '.json'), JSON.stringify(art));
  const pin = () => fs.writeFileSync(join(folder, 'pins.json'), JSON.stringify(rigManifest(builtinRoot)));
  save(); pin();
  const check = warning => {
    const pack = checkBuiltinCharacter(id, { builtinRoot });
    if (warning === 'rig manifest') assert.equal(pack.rigWarning, warning);
    else assert.match(pack.rigPin, /^[a-f0-9]{64}$/);
    const frame = characterFrame(pack, { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates });
    const [result, draw] = run([frame, { stageState: 'stage-hang' }], { SLEIGHT_BUILTIN_CHARACTERS: builtinRoot });
    assert.equal(result.loaded, true);
    assert.deepEqual(result.warnings.filter(w => w.startsWith('rig ')), warning ? [warning] : []);
    assert.equal(draw.medium, !!warning);
    const status = spawnSync(build(), ['--check-character'], { input: JSON.stringify(frame) + '\n', encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', SLEIGHT_BUILTIN_CHARACTERS: builtinRoot }, timeout: 30000, killSignal: 'SIGKILL' });
    assertChildStatus(status, 0, status.stderr);
    const checked = JSON.parse(status.stdout);
    assert.equal(checked.loaded, true);
    assert.deepEqual(checked.warnings.filter(w => w.startsWith('rig ')), warning ? [warning] : []);
  };
  check();
  art.drawings.tail[0][0] = '#+12345'; save(); check('rig pin');
  pin(); check('rig parse');
  fs.writeFileSync(join(folder, 'pins.json'), '{}'); check('rig manifest');
});

test('both rig readers reject the same malformed manifest bytes and distinguish missing registration from raster', { skip: !mac }, () => {
  const builtinRoot = join(bank(), 'registry'), folder = join(builtinRoot, 'rigs');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const file of ['mabel', 'tsugi', 'manifest.json', 'rigs/mabel.json'])
    fs.cpSync(join(builtinCharactersDirectory(), file), join(builtinRoot, file), { recursive: true });
  const valid = JSON.stringify(rigManifest(builtinRoot));
  const inspect = (bytes, id = 'mabel') => {
    fs.writeFileSync(join(folder, 'pins.json'), bytes);
    const pack = checkBuiltinCharacter(id, { builtinRoot });
    const frame = characterFrame(pack, { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates });
    const [loaded, pose] = run([frame, { stageState: 'stage-hang' }], { SLEIGHT_BUILTIN_CHARACTERS: builtinRoot });
    assert.equal(loaded.loaded, true);
    return [pack.rigWarning, loaded.warnings.find(w => w.startsWith('rig ')), !!pack.rigPin, pose.medium];
  };
  assert.deepEqual(inspect(valid), [undefined, undefined, true, false]);
  const absent = '{"version":1,"pins":{}}';
  assert.deepEqual(inspect(absent, 'tsugi'), [undefined, undefined, false, true]);
  const cases = [valid.replace('{', '{"version":1,'), valid.replace('{', '{"version2":true,'),
    valid.replace('{', '{"versi\\u006fn":1,'), valid.replace('"pins":{', '"pins":{"mabel":"' + 'a'.repeat(64) + '",'),
    valid.replace('mabel', 'm\\u0061bel')];
  const bad = ['rig manifest', 'rig manifest', false, true];
  assert.deepEqual([...cases.map(bytes => inspect(bytes)), inspect(absent)], [
    bad, bad, bad, bad, [undefined, undefined, true, false], ['rig unregistered', 'rig unregistered', false, true],
  ]);
});

test('cursor status names the native rig rejection even when the sheet loaded', { skip: !mac }, async () => {
  const path = join(bank(), 'hand.json');
  fs.writeFileSync(path, JSON.stringify({ version: 1, enabled: true, style: 'sprite', character: 'mabel' }), { mode: 0o600 });
  let output = '';
  assert.equal(await cursorCommand(['status'], { path, platform: 'darwin', env: {}, built: () => true,
    hostCheck: async frame => ({ id: frame.id, loaded: true, reason: null, warnings: ['rig pin'] }),
    out: s => { output += s; } }), 0, output);
  assert.match(output, /raster fallback \(rig pin\)/);
});

test('pinned rigs are ready while raster built-ins and both Codex versions retain medium fallback', { skip: !mac }, t => {
  const keys = Object.keys(STAGE_STATES).map(key => key.slice(6));
  for (const id of BUILTIN_CHARACTER_IDS) {
    const pack = checkBuiltinCharacter(id), frame = characterFrame(pack, { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates });
    const rows = run([frame, ...keys.map(s => ({ stageState: `stage-${s}` }))], { SLEIGHT_BUILTIN_CHARACTERS: builtinCharactersDirectory() });
    assert.equal(rows[0].loaded, true, id); assert.equal(rows.at(-1).cacheBytes, 0);
    const draws = rows.filter(r => r.effect === 'stage');
    assert.equal(frame.stage, undefined, id);
    assert.equal(draws.length, keys.length);
    if (pack.rigPin) {
      assert.deepEqual(draws.map(r => r.source), Object.keys(STAGE_STATES));
      assert.ok(draws.every(r => !r.medium && r.attempts === 0 && Object.keys(r.raster).length === 0));
    } else assert.ok(draws.every(r => r.medium && r.filter === (id === 'bit' ? 'nearest' : 'linear')), id);
  }
  for (const version of [1, 2]) {
    const source = join(bank(), `pet-source-${version}`); fs.mkdirSync(source, { mode: 0o700 });
    const rows = version === 1 ? 9 : 11, w = 1536, h = rows * 208, raw = Buffer.alloc((w * 4 + 1) * h);
    const counts = [6, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8];
    for (let row = 0; row < rows; row++) for (let col = 0; col < counts[row]; col++) for (let x = 0; x < 60; x++) {
      raw.set([180, 90, 10, 255], row * 208 * (w * 4 + 1) + 1 + (col * 192 + x) * 4);
    }
    const header = Buffer.alloc(13); header.writeUInt32BE(w); header.writeUInt32BE(h, 4); header[8] = 8; header[9] = 6;
    const image = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    fs.writeFileSync(join(source, 'pet.json'), JSON.stringify({ id: `pet-${version}`, displayName: 'Synthetic pet', spriteVersionNumber: version, spritesheetPath: 'spritesheet.png' }), { mode: 0o600 });
    fs.writeFileSync(join(source, 'spritesheet.png'), image, { mode: 0o600 });
    const target = installCharacter(prepareCharacterImport(source), { root: bank() }), pack = loadCharacter(target);
    assert.deepEqual(fs.readFileSync(join(target, 'sheet.png')), image);
    const frame = characterFrame(pack, { nonce: 'a'.repeat(64), seq: 0, resolve: resolveCharacterStates });
    const result = run([frame, ...keys.map(s => ({ stageState: `stage-${s}` }))]);
    assert.equal(result[0].loaded, true, `pet v${version}`); assert.equal(result.at(-1).cacheBytes, 0);
    const selections = result.filter(r => r.effect === 'stage');
    assert.equal(selections.length, keys.length);
    assert.ok(selections.every(r => r.medium && r.filter === 'nearest'), 'Codex v' + version);
  }
  t.diagnostic('unchangedPacks=15 mediumFallbackSelections=300 stageDecodes=0');
});

test('native built-in stage paths accept only the private cache and verify each strip hash before decode', { skip: !mac }, async () => {
  const cacheRoot = join(bank(), 'stage-cache'), pack = checkBuiltinCharacter('tsugi');
  const ready = await createCharacterStageCache({ root: cacheRoot, render: fixtureRender }).ensure(pack);
  assert.ok(ready);
  const frame = characterFrame(ready, { nonce: 'a'.repeat(64), seq: 0, size: 'small', resolve: resolveCharacterStates });
  const env = { SLEIGHT_BUILTIN_CHARACTERS: builtinCharactersDirectory(), SLEIGHT_CURSOR_STAGE_ROOT: cacheRoot };
  const sequence = [frame, { stageState: 'stage-lie' }, { stageAwait: true }, { stageState: 'stage-lie' }];
  const good = run(sequence, env);
  assert.equal(good[0].loaded, true); assert.equal(good.findLast(r => r.effect === 'stage').medium, false);
  // This perched pack fits in full. Tampering must exclude exactly one strip.
  const count = Object.keys(STAGE_STATES).length;
  assert.equal(good.at(-1).decodes, count); assert.equal(good.at(-1).failed, 0);
  // Fileless fallbacks carry no pin. The remaining eleven strips exceed the medium cap.
  const partial = structuredClone(frame);
  partial.size = 'medium';
  for (const [name, { fallback, art }] of Object.entries(partial.stage.table).slice(0, 10)) {
    partial.stage.table[name] = { fallback, art };
  }
  const loaded = run([partial, { stageAwait: true }], env).at(-1);
  assert.ok(loaded.decodes > 0 && loaded.peakBytes <= 6 * 1024 ** 2);
  const strip = frame.stage.table['stage-lie'].file;
  fs.appendFileSync(strip, 'tampered');
  const bad = run(sequence, env);
  assert.equal(bad[0].loaded, true); assert.equal(bad.at(-1).decodes, count - 1); assert.equal(bad.at(-1).failed, 1);
  assert.ok(bad.filter(r => r.effect === 'stage').every(r => r.medium));
  const escaped = structuredClone(frame); escaped.stage.table['stage-lie'].file = join(bank(), 'elsewhere.png');
  const r = spawnSync(build(), ['--stage-cache-dump'], { input: JSON.stringify(escaped) + '\n', encoding: 'utf8', timeout: 10000,
    env: { PATH: '/usr/bin:/bin', SLEIGHT_CURSOR_TEST: '1', ...env }, killSignal: 'SIGKILL' });
  assertChildStatus(r, 65);
});
