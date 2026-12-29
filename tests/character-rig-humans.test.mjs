import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { STAGE_STATES } from '../plugins/sleight/lib/hand/character.mjs';

const trail = ('idle move aim click double-click right-click type key scroll-up scroll-down drag-grab drag-carry drag-drop ' +
  'waiting-approval error success thinking handoff working running-left running-right perch perch-peek perch-hop ' +
  'perch-point-left perch-point-right sleep high-five perch-wait startle jumping paused').split(' ');
const identity = ([x, y]) => [x, y];
const hangActions = ['tap', 'type', 'write', 'look', 'look-right', 'look-down', 'think', 'wait', 'wince', 'done'];

function transform(parent, [px, py], [dx, dy, degrees, sx, sy]) {
  const a = degrees * Math.PI / 180;
  return ([x, y]) => {
    const u = (x - px) * sx, v = (y - py) * sy;
    return parent([px + dx + u * Math.cos(a) - v * Math.sin(a), py + dy + u * Math.sin(a) + v * Math.cos(a)]);
  };
}

// Bezier curves stay inside the convex hull of their control points. Include the
// transformed radius of a round stroke as well, even on nested, tilted parts.
function hull([fill, stroke, width, path]) {
  for (const paint of [fill, stroke]) assert.match(paint, /^(?:-|#[0-9a-f]{6}(?:[0-9a-f]{2})?)$/i);
  assert.ok(width >= 0 && width <= 32 && (stroke !== '-' || !width));
  const tokens = path.split(' '), points = [];
  for (let i = 0; i < tokens.length;) {
    const cmd = tokens[i++], n = { M:2, L:2, Q:4, C:6, Z:0, E:4 }[cmd];
    assert.ok(Number.isInteger(n), path);
    const args = tokens.slice(i, i += n).map(Number);
    assert.ok(args.length === n && args.every(x => Math.abs(x) <= 2048), path);
    if (cmd === 'E') {
      const [x, y, rx, ry] = args;
      assert.ok(rx > 0 && ry > 0);
      for (const u of [-rx, rx]) for (const v of [-ry, ry]) points.push([x+u, y+v]);
    } else for (let j = 0; j < n; j += 2) points.push(args.slice(j, j+2));
  }
  assert.ok(points.length);
  return { points, radius: width / 2 };
}

function checkFrame(rig, hulls, name, [w, h]) {
  const pose = rig.poses[name], world = new Map(), used = new Map();
  assert.ok(pose, name);
  for (const {id, parent, pivot, drawing} of rig.parts) {
    const args = pose[id] ?? [0, 0, 0, 1, 1];
    assert.ok([5, 6].includes(args.length) && args.slice(0, 5).every(Number.isFinite));
    for (const scale of args.slice(3, 5)) assert.ok(scale && Math.abs(scale) <= 8);
    const point = transform(parent ? world.get(parent) : identity, pivot, args);
    world.set(id, point);
    const key = args[5] ?? drawing;
    if (key === '-') continue;
    assert.ok(hulls[key], key);
    used.set(id, rig.drawings[key]);
    const origin = point([0, 0]), x = point([1, 0]), y = point([0, 1]);
    const scale = origin.map((v, i) => Math.hypot(x[i] - v, y[i] - v));
    for (const {points, radius} of hulls[key]) for (const p of points) {
      const xy = point(p);
      for (let i = 0; i < 2; i++) {
        const edge = Math.min(xy[i], (i ? h : w) - xy[i]) - scale[i] * radius;
        if (edge < 1.99999) assert.fail(`${name}/${id} at ${xy} leaves ${edge} units`);
      }
    }
  }
  for (const id of Object.keys(pose)) assert.ok(world.has(id), id);
  // Trace each bent limb's centreline from the body's socket to the glove or ankle.
  for (const [part, tip, x, y] of [['arm', 'hand', 19, -32], ['leg', 'shoe', 11, -4]]) {
    for (const side of ['L', 'R']) {
      const id = part + side, path = used.get(id)[0][3].split(' ');
      const near = world.get(id)(path.slice(1, 3).map(Number)), far = world.get(id)(path.slice(-2).map(Number));
      // The near shoulder rolls towards the viewer when resting on one elbow.
      const socket = world.get('body')(id === 'armL' && pose.body[5] === 'recline'
        ? [-4, -20] : [side === 'R' ? x : -x, y]);
      const end = world.get(tip + side)([0, 0]);
      assert.ok(used.has(tip + side));
      for (const [a, b] of [[near, socket], [far, end]])
        assert.ok(Math.hypot(a[0]-b[0], a[1]-b[1]) < 0.2, name + '/' + id);
    }
  }
  return world;
}

for (const [id, prop] of Object.entries({dennis:'mug', nana:'knitting', hal:'squeegee'})) {
  const fixture = fileURLToPath(new URL('../plugins/sleight/characters/rigs/' + id + '.json', import.meta.url));
  test(id + ' rig loads, covers stage and trail, keeps contacts and clears every cell edge', () => {
    const bytes = readFileSync(fixture);
    assert.ok(bytes.length <= 512 * 1024);
    const rig = JSON.parse(bytes);
    assert.deepEqual([rig.version, rig.id, rig.filter], [1, id, 'linear']);
    assert.ok(Object.values(rig.drawings).flat().length <= 4096);
    assert.ok(rig.parts.length <= 96 && Object.keys(rig.poses).length <= 512);
    const seen = new Set();
    for (const {id, parent, drawing} of rig.parts) {
      assert.ok(!seen.has(id) && (!parent || seen.has(parent)));
      assert.ok(drawing === '-' || rig.drawings[drawing]);
      seen.add(id);
    }
    const hulls = Object.fromEntries(Object.entries(rig.drawings).map(([key, shapes]) => [key, shapes.map(hull)]));
    for (const key of [...Object.keys(STAGE_STATES), ...trail]) assert.ok(rig.clips[key], key);
    const visited = new Set();
    for (const [key, {frames, ms, loop, cell = [192, 208], anchor}] of Object.entries(rig.clips)) {
      assert.ok(frames.length >= 1 && frames.length <= 8 && frames.length === ms.length);
      assert.ok(ms.every(n => Number.isInteger(n) && n >= 40 && n <= 2000) && ms.reduce((a,b) => a+b) <= 8000);
      assert.equal(typeof loop, 'boolean');
      assert.ok(anchor.every((v, i) => v > 0 && v < cell[i]));
      if (!key.startsWith('stage-')) assert.deepEqual(cell, [192, 208]);
      for (const frame of frames) {
        if (!visited.has(frame + cell)) checkFrame(rig, hulls, frame, cell);
        visited.add(frame + cell);
      }
    }
    for (const [key, count] of Object.entries({'stage-point':4, click:4, 'stage-leap':6, 'perch-hop':6,
      'stage-run':8, 'stage-sleep':3, paused:3, 'stage-handoff':4, 'stage-cheer':6})) {
      const keys = rig.clips[key].frames.map(frame => JSON.stringify(rig.poses[frame]));
      assert.ok(new Set(keys).size >= count, key);
    }
    const at = (key, i, part, p = [0, 0]) => checkFrame(rig, hulls, rig.clips[key].frames[i], [192, 208]).get(part)(p);
    for (const side of ['L', 'R']) for (let i = 0; i < 4; i++)
      assert.equal(at('click', i, 'shoe' + side, [0, 7])[1], 186);
    assert.deepEqual(at('click', 1, 'handR'), at('click', 2, 'handR'));
    assert.equal(at('stage-run', 0, 'shoeR', [0, 7])[1], 186);
    assert.equal(at('stage-run', 4, 'shoeL', [0, 7])[1], 186);
    assert.ok(at('perch-point-left', 2, 'handR')[0] < 40);
    assert.ok(at('perch-point-right', 2, 'handR')[0] > 152);
    for (const frame of rig.clips.idle.frames)
      assert.equal(rig.poses[frame].tool?.[5] ?? rig.parts.find(p => p.id === 'tool').drawing, prop);
  });
  test(id + ' keeps the grip through hanging actions and shows a request during waits', () => {
    const rig = JSON.parse(readFileSync(fixture));
    for (const action of hangActions) assert.ok(rig.clips['stage-hang-' + action], action);
    // The host can sustain typing on a low seat past the last peek key.
    for (const state of ['stage-lie-peek', 'stage-hang-type', 'stage-hang-write'])
      assert.equal(rig.clips[state].loop, true, state);
    for (const [key, clip] of Object.entries(rig.clips)) {
      const hanging = key.startsWith('stage-hang') || key === 'stage-climb';
      if (hanging) assert.deepEqual(clip.anchor, [96, 12]);
      if (!key.endsWith('sleep')) assert.ok(Math.max(...clip.ms) <= 1000, key);
      for (const frame of clip.frames) {
        const pose = rig.poses[frame];
        if (hanging) {
          const hands = [pose.handL, pose.handR];
          const planted = hands.filter(([x, y, , , , shape], i) =>
            shape === 'grip' && y === clip.anchor[1] && x === (i ? 146 : 46));
          assert.equal(planted.length >= (key === 'stage-hang' ? 2 : 1), true, frame);
          assert.ok(pose.body[1] - clip.anchor[1] >= 100, frame);
        }
        if (key.includes('wait')) assert.equal(pose.work[5], 'request', key);
        for (const part of rig.parts.filter(p => ['tool', 'work', 'steam', 'needle', 'shine', 'accent'].includes(p.id))) {
          if ((pose[part.id]?.[5] ?? part.drawing) !== '-')
            assert.ok(clip.props?.includes(part.id), key + '/' + part.id);
        }
        if (clip.props?.length) assert.ok(clip.ms[0] >= 180, key);
      }
    }
    const tap = rig.clips['stage-hang-tap'].frames.map(frame => rig.poses[frame].handR);
    assert.deepEqual(tap[1].slice(0, 2), tap[2].slice(0, 2));
    assert.notDeepEqual(tap[0].slice(0, 2), tap[1].slice(0, 2));
    if (id === 'nana') return;
    const reach = rig.clips['stage-lie-reach'].frames.map(frame => rig.poses[frame]);
    assert.ok(reach[1].body[0] > reach[0].body[0]);
    assert.deepEqual(reach[0].handR, reach[1].handR);
    assert.ok(reach[3].handR[0] - reach[1].handR[0] > 20);
    for (const key of ['stage-lie', 'stage-lie-reach', 'stage-lie-peek', 'stage-sleep']) {
      for (const frame of rig.clips[key].frames) {
        const p = rig.poses[frame];
        assert.deepEqual(p.tool.slice(0, 2), p.handL.slice(0, 2));
        assert.notEqual(p.tool[5], '-');
        for (const arm of [p.armL, p.armR]) {
          const [x, y, ex, ey, hx, hy] = rig.drawings[arm[5]][0][3].split(' ').filter(v => v !== 'M' && v !== 'L').map(Number);
          const bend = Math.abs((ex-x)*(hy-y) - (ey-y)*(hx-x)) / Math.hypot(hx-x, hy-y);
          assert.ok(bend > 7, frame + ' elbow ' + bend);
          if (arm === p.armL) {
            const clip = rig.clips[key];
            assert.deepEqual(clip.cell, [320, 208]);
            assert.deepEqual(clip.anchor, [160, 145]);
            assert.deepEqual([ex, ey], [clip.anchor[0], clip.anchor[1] - 8], frame);
            assert.ok(Math.abs(x - ex) < (ey - y) / 2, frame + ' sleeve crosses chest');
            assert.ok(Math.hypot(hx - ex, hy - ey) < Math.hypot(x - ex, y - ey), frame + ' forearm');
            assert.ok(hx < ex && hy < ey, frame + ' wrist must lift at the elbow');
          }
        }
      }
    }
  });
  test(id + ' renders each named pose distinctly through the native rig parser without a window',
    { skip: process.platform !== 'darwin', timeout: 800000 }, async () => {
      const { measureRig } = await import('../bench/hand/character-rig.mjs');
      const [proof] = await measureRig({ fixture });
      const { clips } = JSON.parse(readFileSync(fixture));
      assert.deepEqual(proof.clipped, []);
      assert.deepEqual(proof.states, Object.keys(clips).sort());
      for (const [key, { frames }] of Object.entries(clips))
        assert.equal(proof.distinct[key], new Set(frames).size, key);
    });
}
