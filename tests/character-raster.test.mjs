import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import * as renderer from '../plugins/sleight/skills/make-character/tool/stage.mjs';
const source = name => readFileSync(new URL('../plugins/sleight/lib/' + name, import.meta.url), 'utf8');

test('medium requests the strip bank and painted fallback never defaults to nearest', () => {
  assert.ok(source('hand/client.mjs').split('const wantsStage =')[1].split(';')[0].includes("'medium'"));
  assert.ok(!source('direct-browser/native/character-stage.swift').includes('magnificationFilter = .nearest'));
});
test('dense crop preserves logical offsets, strip width and total reservation limits', () => {
  const bounds = [{ minX: 100, minY: 88, maxX: 269, maxY: 310 }, { minX: 90, minY: 96, maxX: 260, maxY: 320 }];
  const cell = { w: 384, h: 416 };
  const [x,y,w,h,z] = renderer.rasterCrop(bounds, cell, 2, 4_000_000);
  assert.equal(z, 2);
  assert.deepEqual(renderer.rasterCrop(bounds, cell, 2, 4_000_000, true), [x, y, w/2, h/2, 1]);
  assert.ok(x < 90 && y < 88 && x + w/z > 270 && y + h/z > 321);
  assert.ok(w < 768 && h < 832);
  assert.equal(renderer.rasterCrop(bounds, cell, 2, 90_000), null);
  const lie = renderer.rasterCrop([{minX:25,minY:90,maxX:600,maxY:280}], {w:640,h:416}, 2, 4_000_000);
  assert.equal(lie[4], 1.75, 'two wide frames must also respect the individual cell limit');
  assert.ok(lie[2] <= 1024);
  const wide = renderer.rasterCrop([{minX:1,minY:1,maxX:380,maxY:410}], cell, 8, 2_000_000);
  assert.ok(wide[2] * 8 <= 4096 && wide[2] * wide[3] * 8 <= 2_000_000);
});

test('medium and stage keep distinct in-flight and published banks for the same character', async t => {
  const { mkdtempSync, realpathSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { checkBuiltinCharacter } = await import('../plugins/sleight/lib/hand/character.mjs');
  const { createCharacterStageCache } = await import('../plugins/sleight/lib/hand/character-stage.mjs');
  const { fixtureRender } = await import('./fixtures/character-stage-render.mjs');
  const root = trackTemp(realpathSync(mkdtempSync(join(tmpdir(), 'sleight-medium-'))));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pack = checkBuiltinCharacter('mabel'), modes = [];
  const options = { root, render: args => { modes.push(args.medium); return fixtureRender(args); } };
  const cache = createCharacterStageCache(options);
  const medium = cache.ensure(pack, { medium: true });
  assert.equal(cache.ensure(pack, { medium: true }), medium);
  const [a, b] = await Promise.all([medium, cache.ensure(pack)]);
  assert.notEqual(a.stageKey, b.stageKey);
  const reopened = createCharacterStageCache(options);
  assert.equal((await reopened.ensure(pack, { medium: true })).stageKey, a.stageKey);
  assert.equal((await reopened.ensure(pack)).stageKey, b.stageKey);
  assert.deepEqual(modes, [true, false]);
});

test('packed geometry is cache-only and cannot change the logical anchor or evade the strip cap', async () => {
  const { checkBuiltinCharacter, resolveStageStates } = await import('../plugins/sleight/lib/hand/character.mjs');
  const { encodePNG } = await import('../plugins/sleight/skills/make-character/tool/lib/png.mjs');
  const pack = checkBuiltinCharacter('mabel'), file = 'stage/think.png';
  const state = { file, frames: 1, ms: 100, loop: true, crop: [50, 60, 480, 560, 2] };
  const stage = { cell: { w: 384, h: 416 }, anchor: { x: 192, y: 372 }, states: { 'stage-think': state } };
  const files = new Map([[file, encodePNG({width:480, height:560, data:Buffer.alloc(480*560*4)})]]);
  const read = generated => resolveStageStates({ ...pack.manifest, stage }, files, [], pack.perch, generated).states['stage-think'];
  assert.throws(() => read(false), /dimensions/);
  assert.deepEqual(read(true).anchor, stage.anchor);
  assert.deepEqual(read(true).cell, stage.cell);
  for (const crop of [[200,60,480,560,2], [50,60,480,560,0], [50,60,480,560,2.01], [50,60,480,560]]) {
    state.crop = crop;
    assert.throws(() => read(true), /raster/);
  }
});
