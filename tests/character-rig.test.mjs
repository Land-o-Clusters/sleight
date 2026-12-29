import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { rigManifest } from '../scripts/character-rig-pins.mjs';
import { BUILTIN_CHARACTER_IDS, STAGE_STATES } from '../plugins/sleight/lib/hand/character.mjs';

const source = readFileSync(new URL('../plugins/sleight/lib/direct-browser/native/character-stage.swift', import.meta.url), 'utf8');
test('native host pins Mabel and selects vector frames at both install sites', () => {
  assert.ok(source.includes('final class CharacterRig'));
  const bytes = readFileSync(new URL('../plugins/sleight/characters/rigs/mabel.json', import.meta.url));
  const registry = JSON.parse(readFileSync(new URL('../plugins/sleight/characters/rigs/pins.json', import.meta.url)));
  assert.deepEqual(registry, rigManifest());
  assert.equal(registry.pins.mabel, createHash('sha256').update(bytes).digest('hex'));
  const rig = JSON.parse(bytes);
  for (const state of Object.keys(STAGE_STATES)) assert.ok(rig.clips[state], state);
  for (const [key, count] of Object.entries({point:4, leap:6, cheer:6, run:8, think:4, sleep:3})) {
    assert.ok(new Set(rig.clips['stage-' + key].frames).size >= count);
  }
  assert.deepEqual(rig.clips['stage-think'].props, ['grips']);
  for (const pose of rig.clips['stage-think'].frames) assert.equal(rig.poses[pose].grips.at(-1), 'muse');
  for (const pose of rig.clips['stage-wince'].frames) assert.notEqual(rig.poses[pose].grips?.at(-1), 'muse');
  assert.ok(source.includes('character.frame.rig?.frames'));
  assert.ok(source.includes('if let rig = character.frame.rig'));
});

test('every character grabs the edge on arrival instead of landing on its feet in mid-air', () => {
  for (const id of BUILTIN_CHARACTER_IDS) {
    const { clips } = JSON.parse(readFileSync(new URL(`../plugins/sleight/characters/rigs/${id}.json`, import.meta.url)));
    const turn = clips['stage-grip-turn'], hang = clips['stage-hang'];
    assert.ok(turn?.frames.length >= 5, id);
    assert.deepEqual(turn.anchor, hang.anchor, id + ' catches the line it hangs from');
    assert.equal(turn.frames.at(-1), hang.frames[0], id + ' ends on the first hanging key');
    assert.ok(!hang.frames.includes(turn.frames[0]), id + ' starts from the ground');
    assert.equal(turn.loop, false, id);
  }
});

test('H8 missed or cancelled requests preserve only safe presentations and release retired rigs',
  { skip: process.platform !== 'darwin', timeout: 800000 }, async t => {
    const { reviewPresentation } = await import('./fixtures/rig-presentation.mjs');
    await reviewPresentation(t);
  });

test('prop transitions play once across two wraps of every declared clip and the raster strip', {
  skip: process.platform !== 'darwin', timeout: 800000,
}, async t => {
  const { measureRig } = await import('../bench/hand/character-rig.mjs');
  const rows = await measureRig({ wraps: true });
  const raster = rows.pop();
  assert.equal(raster.stripWraps, 2);
  assert.deepEqual(rows.map(r => r.id), BUILTIN_CHARACTER_IDS);
  assert.equal(rows.length, 13);
  for (const row of rows) {
    const { clips } = JSON.parse(readFileSync(new URL(`../plugins/sleight/characters/rigs/${row.id}.json`, import.meta.url)));
    const declared = Object.keys(clips).filter(name => clips[name].props?.length);
    assert.ok(declared.length > 0 && declared.every(name => row.checked.includes(name)), row.id);
    assert.ok(row.changed.length > 0, row.id + ' must actually transition');
    assert.ok(row.maxKeys <= 2 * 9 + 3, row.id + ' exceeds two cycles plus three transition keys');
    t.diagnostic(JSON.stringify({ id: row.id, declared: declared.length, checked: row.checked.length,
      transitions: row.changed.length, maxKeys: row.maxKeys, flashes: row.flashes.length }));
  }
  assert.ok(rows.find(r => r.id === 'dennis').changed.includes('stage-hang-think'));
  assert.ok(rows.find(r => r.id === 'bit').changed.includes('stage-wait'));
  assert.deepEqual(rows.flatMap(row => row.flashes.map(name => row.id + '/' + name)), []);
});

test('H5 detached layer keeps the right pose during restore and both reveals',
  { skip: process.platform !== 'darwin', timeout: 800000 }, async t => {
    const { measureRig } = await import('../bench/hand/character-rig.mjs');
    const { boundaryTimes } = await import('./fixtures/rig-boundary-times.mjs');
    const rows = await measureRig({ boundaries: boundaryTimes });
    assert.equal(rows.length, 78);
    assert.equal(rows.reduce((total, row) => total + row.samples, 0), 1357);
    const flashes = { mabel: 1100, biscuit: 1096, rudy: 1101, dennis: 1191, hal: 1201,
      nana: 1189, shizu: 1104, tsugi: 1123, yori: 1117 };
    const includes = ([first, ...times], frame) => first <= frame && frame < first + times.length;
    for (const [id, frame] of Object.entries(flashes)) assert.ok(includes(boundaryTimes[id + '/stage'][1], frame), id);
    assert.ok(includes(boundaryTimes['mabel/medium'][0], 657));
    for (const id of BUILTIN_CHARACTER_IDS) for (const size of ['medium', 'stage']) {
      const label = id + '/' + size;
      const cases = rows.filter(row => row.label === label);
      assert.deepEqual(cases.map(x => x.state), ['stage-hang-wait', 'stage-hang-look', 'stage-handoff']);
      assert.deepEqual(cases.map(x => x.samples), boundaryTimes[label].map(x => x.length - 1));
      assert.ok(cases.every(x => x.samples > 0));
      t.diagnostic('H5 ' + label + ' ' + JSON.stringify(cases.map(x =>
        [x.samples, x.pendingWrong.length, x.attachedWrong.length, x.idleMatches.length, x.idlePoster])));
    }
    const failures = rows.filter(x => x.pendingWrong.length || x.attachedWrong.length || x.idleMatches.length || x.idlePoster);
    assert.deepEqual(failures, []);
  });

test('no-window host resolves all stage clips and a jointed paper robot through the same parser',
  { skip: process.platform !== 'darwin', timeout: 800000 }, async t => {
    const { measureRig } = await import('../bench/hand/character-rig.mjs');
    const { rig, tab, strips, stripLayout, renderMs, paint, blocks, cast } = await measureRig({ compare: true });
    assert.deepEqual(paint, { zeroMatchesNone: true, visibleStroke: true });
    t.diagnostic(JSON.stringify({ rig, strips, stripLayout, renderMs, blocks }));
    t.diagnostic(JSON.stringify({ cast }));
    assert.equal(cast.length, BUILTIN_CHARACTER_IDS.length * 3);
    for (const id of BUILTIN_CHARACTER_IDS) {
      const rows = cast.filter(r => r.id === id);
      assert.deepEqual(rows.map(r => r.points), [92, 184, 315], id);
      for (const row of rows) {
        assert.equal(row.mode, 'rig', id);
        assert.ok(row.keys > 1, id);
        assert.equal(row.width, Math.ceil(192 * 2 * row.points / 184), id);
        assert.equal(row.height, Math.ceil(208 * 2 * row.points / 184), id);
      }
    }
    assert.deepEqual(blocks.map(b => b.points), [315, 560]);
    for (const b of blocks) {
      assert.equal(b.samples, 15);
      assert.ok(b.poster && b.cancelled);
      assert.ok(b.submitMaxMs > 0 && b.attachMaxMs > 0 && b.readyMaxMs >= Math.max(b.submitMaxMs, b.attachMaxMs));
    }
    assert.equal(strips[0].rig, false);
    assert.equal(strips[0].layers, rig[0].layers);
    // The packed strip stores the ink union at its own density. Placement still uses the full cell.
    assert.deepEqual(stripLayout.cell, [384, 416]);
    assert.deepEqual(strips[0].cell, stripLayout.cell);
    const [, , width, height, density] = stripLayout.crop;
    assert.ok(density > 1);
    assert.equal(strips[0].width, width * stripLayout.frames);
    assert.equal(strips[0].height, height);
    assert.deepEqual(strips[0].bounds, [width / density, height / density]);
    assert.equal(rig[0].rig, true);
    assert.equal(rig[0].layers, 1);
    assert.equal(rig[0].height, Math.ceil(208 * 630 / 184));
    const { grips, unsupported } = rig.at(-2);
    for (const kind of ['titlebar-perch', 'corner-hang']) {
      const draws = grips.filter(draw => draw.kind === kind);
      assert.deepEqual(draws.map(draw => draw.height), [184, 288, 315, 184, 315]);
      for (const draw of draws) {
        assert.match(draw.source, /^stage-hang/);
        assert.ok(Math.abs(draw.line - 140) <= 1, JSON.stringify(draw));
        for (const [x, y, w, h] of draw.keys) {
          assert.ok(x >= 200 && x + w <= 1400, 'both paws over the supporting span');
          assert.ok(Math.abs(y + h * 18 / 208 - 140) <= 1, JSON.stringify(draw));
        }
      }
      for (const draw of draws.slice(1, 4)) {
        assert.equal(draw.motion, 'scale');
        assert.ok(draw.paths.includes('transform') && draw.keys.length > 2);
      }
      assert.equal(draws.at(-1).keys.length, 1, 'reduced motion still uses the grip');
    }
    assert.deepEqual(unsupported, [], 'no hanging seat when the grip would be above the usable display');
    assert.deepEqual(rig.at(-2).gaze, ['stage-hang-look', 'stage-hang-look-down', 'stage-hang-look-right']);
    assert.deepEqual(rig.at(-2).hangActions, {
      aim: 'stage-hang-look', click: 'stage-hang-tap', key: 'stage-hang-tap', type: 'stage-hang-type', done: 'stage-hang-done',
      setValue: 'stage-hang-write', waiting: 'stage-hang-wait', thinking: 'stage-hang-think', error: 'stage-hang-wince',
    });
    assert.deepEqual(rig.at(-2).fadeMs, [0, 60, 105, 120, 180, 220, 440]);
    const proof = rig.at(-1);
    const anchors = Object.entries(rig.at(-2).gripAnchors);
    assert.equal(anchors.length, 12);
    for (const [name, point] of anchors) assert.deepEqual(point, [96, 18], name);
    for (const { scale, hangKeys, left, right, drop, sway, cardMargin, seatedMargin } of rig.at(-2).contacts) {
      const label = `${scale}×`;
      assert.equal(hangKeys, 79);
      assert.equal(left.length, 79, `the holding paw stays up in every key at ${label}`);
      assert.equal(right.length, 32, `both paws hold while idle or looking at ${label}`);
      for (const paws of [left, right]) {
        assert.ok(paws.every(([above, below]) => above > 8 && below > 5 && below < 12), `paws fold over the line at ${label}: ${paws}`);
        const slip = Math.max(...paws.map(p => p[1])) - Math.min(...paws.map(p => p[1]));
        assert.ok(slip <= 1 + 1 / scale, `planted paws at ${label}: ${slip}`);
      }
      assert.ok(drop > 140, `she hangs full length at ${label}: ${drop}`);
      assert.ok(sway.paws < 1 && sway.chest > 4 && sway.feet > sway.chest * 1.4, `swing grows from the grip at ${label}: ${JSON.stringify(sway)}`);
      assert.ok(cardMargin > 6 * scale && cardMargin < 30 * scale, `card at ${label}: ${cardMargin}`);
      assert.ok(seatedMargin > 2, `seated outline at ${label}: ${seatedMargin}`);
    }
    assert.equal(proof.distinct['stage-hang'], 8);
    assert.equal(proof.distinct['stage-wait'], 8);
    for (const [action, count] of Object.entries({ tap: 4, type: 6, write: 5, look: 8, wait: 8, think: 8, done: 8 })) {
      assert.equal(proof.distinct['stage-hang-' + action], count, action);
    }
    for (const state of Object.keys(STAGE_STATES)) assert.ok(proof.states.includes(state));
    for (const [name, count] of Object.entries({ point: 4, run: 8, leap: 6, cheer: 6, sleep: 3, think: 4 })) {
      assert.ok(proof.distinct['stage-' + name] >= count, name);
    }
    assert.deepEqual(proof.clipped, []);
    // Only the flying pencil and the two speech balloons can leave the silhouette.
    assert.deepEqual(proof.islands.filter(pose => !['air', 'toss'].includes(pose) && !/^(muse|askHang)\d$/.test(pose)), []);
    // She catches a grip through the shared turn instead of popping out of a crouch.
    assert.ok(proof.distinct['stage-grip-turn'] >= 6);
    assert.equal(tab[0].distinct['stage-stand'], 2);
    assert.deepEqual(tab[0].clipped, []);
  });
