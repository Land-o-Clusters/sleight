import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STAGE_STATES } from '../plugins/sleight/lib/hand/character.mjs';

const cues = ('idle move aim click double-click right-click type key scroll-up scroll-down drag-grab drag-carry drag-drop ' +
  'waiting-approval error success thinking handoff working running-left running-right perch perch-peek perch-hop ' +
  'perch-point-left perch-point-right sleep high-five perch-wait startle jumping paused').split(' ');

function load(id) {
  const bytes = readFileSync(new URL(`../plugins/sleight/characters/rigs/${id}.json`, import.meta.url));
  assert.ok(bytes.length <= 512 * 1024);
  const rig = JSON.parse(bytes);
  assert.equal(rig.id, id);
  assert.equal(rig.version, 1);
  assert.equal(rig.filter, id === 'bit' ? 'nearest' : 'linear');
  assert.ok(rig.parts.length <= 96 && Object.keys(rig.poses).length <= 512);
  assert.ok(Object.values(rig.drawings).flat().length <= 4096);
  return rig;
}

// A Bezier lies inside the convex hull of its control points. Test that entire hull,
// including round stroke extent, through every parent transform at every exposure.
function inspect(rig, pose, cell, label) {
  const transforms = new Map();
  let ink = 0;
  for (const {id, drawing, pivot: [px, py], parent} of rig.parts) {
    const [dx, dy, angle, sx, sy, art = drawing] = pose[id] ?? [0, 0, 0, 1, 1];
    assert.ok(Math.abs(sx) > 0 && Math.abs(sy) > 0 && Math.max(Math.abs(sx), Math.abs(sy)) <= 8);
    const sin = Math.sin(angle * Math.PI / 180), cos = Math.cos(angle * Math.PI / 180);
    const outer = parent ? transforms.get(parent) : (x, y) => [x, y];
    assert.ok(outer && !transforms.has(id));
    function place(x, y) {
      const u = (x - px) * sx, v = (y - py) * sy;
      return outer(px + dx + u * cos - v * sin, py + dy + u * sin + v * cos);
    }
    transforms.set(id, place);
    if (art === '-') continue;
    assert.ok(rig.drawings[art], art);
    for (const [fill, stroke, width, path] of rig.drawings[art]) {
      for (const paint of [fill, stroke]) assert.match(paint, /^(?:-|#[A-Fa-f0-9]{6}(?:[A-Fa-f0-9]{2})?)$/);
      assert.ok(width >= 0 && width <= 32 && (stroke === '-') === (width === 0));
      const parts = path.split(' ');
      for (let i = 0; i < parts.length;) {
        const op = parts[i++], n = {M:1, L:1, Q:2, C:3, E:1, Z:0}[op];
        assert.ok(Number.isInteger(n), op);
        for (let j = 0; j < n; j++) {
          const x = Number(parts[i++]), y = Number(parts[i++]);
          const rx = op === 'E' ? Number(parts[i++]) : 0, ry = op === 'E' ? Number(parts[i++]) : 0;
          assert.ok(Math.max(Math.abs(x), Math.abs(y), rx, ry) <= 2048);
          for (const a of [-1, 1]) for (const b of [-1, 1]) {
            const xy = place(x + a * (rx + width / 2), y + b * (ry + width / 2));
            if (rig.id === 'bit') assert.ok(!width && xy.every(v => v % 6 === 0), label + ' pixel grid');
            assert.ok(xy.every((v, k) => v >= 2 && v <= cell[k] - 2), label + ' ' + art + ' ' + xy);
          }
          ink++;
        }
      }
    }
  }
  assert.ok(ink && Object.keys(pose).every(key => transforms.has(key)), label);
}

for (const id of ['kit', 'tab', 'bit']) {
  test(`${id} loads all stage and trail actions with distinct performance keys`, () => {
    const {clips, poses} = load(id);
    for (const name of [...Object.keys(STAGE_STATES), ...cues]) {
      const clip = clips[name];
      assert.ok(clip, name);
      assert.equal(typeof clip.loop, 'boolean');
      assert.equal(clip.frames.length, clip.ms.length);
      assert.ok(clip.frames.length <= 8 && clip.ms.every(t => Number.isInteger(t) && t >= 40 && t <= 2000));
      assert.ok(clip.ms.reduce((a,b) => a+b) <= 8000);
      assert.ok(clip.frames.every(f => poses[f]));
    }
    for (const [action, budget] of Object.entries({click:4, aim:4, 'stage-point':4, 'stage-leap':6,
      'perch-hop':6, 'stage-run':8, 'stage-cheer':6, 'stage-paused':3, 'stage-lie-reach':4})) {
      assert.ok(new Set(clips[action].frames.map(f => JSON.stringify(poses[f]))).size >= budget, action);
    }
  });
  test(`${id} keeps all keys within the correct cell and two-unit margin`, () => {
    const rig = load(id), seen = new Set();
    for (const [name, clip] of Object.entries(rig.clips)) {
      const wide = /^stage-(lie.*|sleep)$/.test(name);
      const cell = clip.cell ?? [192, 208];
      assert.deepEqual(cell, wide ? [320, 208] : [192, 208]);
      for (const key of clip.frames) {
        inspect(rig, rig.poses[key], cell, name + '/' + key);
        seen.add(key);
      }
    }
    assert.equal(seen.size, Object.keys(rig.poses).length);
  });
}

// Compare the limb's own exit point with the matching hand or shoe.
// Kit uses a curved centerline, Tab uses folded panels, Bit uses a grid walk.
function tip(id, shapes) {
  if (id === 'kit') {
    // Tapered contours open and close at the mitt, stroked paths end at the joint.
    const outline = shapes.findLast(([fill, stroke]) => fill !== '-' && stroke !== '-');
    const path = (outline ?? shapes[0])[3].split(' ');
    return (path.at(-1) === 'Z' ? path.slice(1, 3) : path.slice(-2)).map(Number);
  }
  if (id === 'bit') return shapes[1][3].split(' M ').at(-1).replace(/^M /, '').split(' ').slice(0, 2).map(Number);
  const panel = shapes[2][3].split(' ').map(Number);
  return [(panel[7] + panel[10]) / 2, (panel[8] + panel[11]) / 2];
}

for (const id of ['kit', 'tab', 'bit']) {
  test(`${id} keeps wrists and ankles joined and holds tap and hang contacts`, () => {
    const { clips, drawings, poses } = load(id);
    for (const [key, pose] of Object.entries(poses)) {
      for (const [limb, end] of [['farSleeve', 'farHand'], ['nearSleeve', 'nearHand'],
        ['farLeg', 'leftShoe'], ['nearLeg', 'rightShoe']]) {
        const [x, y, angle, sx, sy, drawing] = pose[limb];
        assert.deepEqual([angle, sx, sy], [0, 1, 1]);
        const [dx, dy] = tip(id, drawings[drawing]);
        assert.deepEqual([x + dx, y + dy], pose[end].slice(0, 2), key + ' ' + limb);
      }
    }
    for (const [name, indices] of [['click', [1]], ['right-click', [1]], ['double-click', [1, 5]],
      ['stage-lie-reach', [2]]]) {
      const frames = clips[name].frames.map(key => poses[key]);
      for (const index of indices) {
        assert.deepEqual(frames[index].nearHand, frames[index + 1].nearHand);
        assert.notDeepEqual(frames[index].body, frames[index + 1].body);
      }
    }
    for (const name of ['stage-hang', 'stage-hang-peek']) {
      const frames = clips[name].frames.map(key => poses[key]);
      for (const frame of frames) {
        assert.deepEqual(frame.farHand, frames[0].farHand);
        assert.deepEqual(frame.nearHand, frames[0].nearHand);
      }
    }
  });
}
