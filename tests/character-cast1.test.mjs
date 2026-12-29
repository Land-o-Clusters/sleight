import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STAGE_STATES } from '../plugins/sleight/lib/hand/character.mjs';

const trail = 'idle move aim click double-click right-click type key scroll-up scroll-down drag-grab drag-carry drag-drop waiting-approval error success thinking handoff working running-left running-right perch perch-peek perch-hop perch-point-left perch-point-right sleep high-five perch-wait startle jumping paused'.split(' ');
const actions = 'tap type write look look-down look-right think wait wince done'.split(' ').map(s => 'stage-hang-' + s);
const identity = [0, 0, 0, 1, 1];

function read(id) {
  const bytes = readFileSync(new URL('../plugins/sleight/characters/rigs/' + id + '.json', import.meta.url));
  assert.ok(bytes.length <= 512 * 1024);
  const rig = JSON.parse(bytes);
  assert.equal(rig.version, 1);
  assert.equal(rig.id, id);
  assert.equal(rig.filter, 'linear');
  return rig;
}

// Compose the entire chain, including reflections and anisotropic scales.
function transform(parent, [px, py], [dx, dy, degrees, sx, sy]) {
  const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
  return (x, y) => parent(px + dx + c * sx * (x - px) - s * sy * (y - py),
    py + dy + s * sx * (x - px) + c * sy * (y - py));
}

function checkDrawing(shapes, map, [width, height], label) {
  const [x, y] = map(0, 0), [xx, xy] = map(1, 0), [yx, yy] = map(0, 1);
  const rx = Math.hypot(xx - x, yx - x), ry = Math.hypot(xy - y, yy - y);
  for (const [fill, stroke, pen, path] of shapes) {
    for (const paint of [fill, stroke]) assert.match(paint, /^(?:-|#[\da-f]{6}(?:[\da-f]{2})?)$/i);
    assert.ok(pen >= 0 && pen <= 32 && (stroke === '-') === (pen === 0));
    // Every curve is inside its control hull. Expand by the transformed round stroke.
    const check = ([a, b], u = 0, v = 0) => {
      const w = u + rx * pen / 2, h = v + ry * pen / 2;
      assert.ok(a - w >= 1.99999 && b - h >= 1.99999 && a + w <= width - 1.99999 && b + h <= height - 1.99999,
        label + ' outside margin at ' + [a, b, w, h]);
    };
    const tokens = path.split(' ');
    for (let i = 0; i < tokens.length;) {
      const op = tokens[i++], n = { M: 2, L: 2, Q: 4, C: 6, E: 4, Z: 0 }[op];
      assert.ok(Number.isInteger(n));
      const values = tokens.slice(i, i + n).map(Number);
      i += n;
      assert.ok(values.length === n && values.every(a => Math.abs(a) <= 2048));
      if (op === 'E') {
        const [cx, cy, a, b] = values;
        assert.ok(a > 0 && b > 0);
        check(map(cx, cy), Math.hypot(a * (xx - x), b * (yx - x)), Math.hypot(a * (xy - y), b * (yy - y)));
      } else {
        for (let j = 0; j < n; j += 2) check(map(values[j], values[j + 1]));
      }
    }
  }
}

for (const id of ['biscuit', 'rudy', 'mo']) {
  test(id + ' loads all stage, trail and perch cues with timed key poses', () => {
    const { clips, poses } = read(id);
    assert.deepEqual(Object.keys(clips).sort(), [...Object.keys(STAGE_STATES), ...trail, ...actions, 'stage-grip-turn'].sort());
    for (const [name, { frames, ms, loop, cell = [192, 208], anchor }] of Object.entries(clips)) {
      assert.deepEqual(cell, /^stage-(lie.*|sleep)$/.test(name) && id === 'biscuit' ? [320, 208] : [192, 208]);
      assert.ok(anchor.length === 2 && anchor.every((a, i) => a > 0 && a < cell[i]));
      assert.equal(typeof loop, 'boolean');
      assert.ok(frames.length > 0 && frames.length <= 8 && frames.every(f => Object.hasOwn(poses, f)), name);
      assert.equal(ms.length, frames.length);
      assert.ok(ms.every(m => Number.isInteger(m) && m >= 40 && m <= 2000) && ms.reduce((a, b) => a + b) <= 8000);
      const count = /^(stage-run|running-.*)$/.test(name) ? 8
        : /leap|jumping|perch-hop|cheer/.test(name) ? 6 : /click|point|think|handoff/.test(name) ? 4 : 3;
      assert.ok(new Set(frames.map(f => JSON.stringify(poses[f]))).size >= count, name);
    }
  });

  test(id + ' validates every layer and keeps all transformed ink inside its cell', () => {
    const { parts, poses, drawings, clips } = read(id);
    assert.ok(parts.length <= 96 && Object.keys(poses).length <= 512 && Object.values(drawings).flat().length <= 4096);
    const ids = new Set();
    for (const part of parts) {
      assert.ok(!ids.has(part.id) && (!part.parent || ids.has(part.parent)));
      ids.add(part.id);
    }
    for (const [name, { frames, cell }] of Object.entries(clips)) for (const f of frames) {
      const pose = poses[f], maps = new Map();
      assert.ok(Object.keys(pose).every(k => ids.has(k)));
      for (const part of parts) {
        const t = pose[part.id] ?? identity;
        assert.ok([5, 6].includes(t.length) && t.slice(0, 5).every(Number.isFinite));
        assert.ok(t.slice(3, 5).every(s => s && Math.abs(s) <= 8));
        const map = transform(maps.get(part.parent) ?? ((x, y) => [x, y]), part.pivot, t);
        maps.set(part.id, map);
        const key = t[5] ?? part.drawing;
        if (key !== '-') checkDrawing(drawings[key], map, cell ?? [192, 208], [name, f, part.id].join('/'));
      }
    }
  });

  test(id + ' hangs through reactions, fades all props and keeps moving', () => {
    const { clips, poses, parts, drawings } = read(id);
    const line = clips['stage-hang'].anchor;
    assert.ok(line[1] <= 19, 'grip stays near the top edge');
    const props = parts.filter(p => ['fetch', 'parcel', 'paper', 'card', 'tool'].includes(p.id));
    for (const [name, clip] of Object.entries(clips)) {
      const keys = clip.frames.map(f => poses[f]);
      if (!name.endsWith('sleep')) assert.ok(Math.max(...clip.ms) <= 1000, name);
      const used = props.filter(p => keys.some(k => (k[p.id]?.[5] ?? p.drawing) !== '-')).map(p => p.id);
      assert.deepEqual([...(clip.props ?? [])].sort(), used.sort(), name);
      if (name.includes('wait')) assert.equal(keys[0].card[5], 'question', name);
      if (!name.startsWith('stage-hang')) continue;
      assert.deepEqual(clip.anchor, line);
      const grips = id === 'rudy' ? ['leftGrip', 'rightGrip'] : ['frontNear', 'frontFar'];
      assert.ok(grips.some(g => keys.every(k => k[g][1] === line[1] && k[g][0] === keys[0][g][0])), name);
      if (id === 'mo') assert.ok(keys.every(k => Math.abs(k.head[2] - 180) < 35), name);
      if (id === 'biscuit') for (const k of keys) {
        for (const g of grips) assert.match(drawings[k[g + 'Bend'][5]][0][3], / C .* Q .* L .* Q .* C /, name);
        checkElbow(k, 25);
      }
    }
    // The two contours meet at the wrist. Their cubic endpoints give the
    // shoulder and elbow centres. A collinear tube also passes the syntax check.
    function checkElbow(k, minBend) {
      const c = drawings[k.frontNearBend[5]][0][3].split(' ').map(Number).filter(Number.isFinite);
      const sx = (c[0] + c.at(-2)) / 2, sy = (c[1] + c.at(-1)) / 2;
      const ex = (c[6] + c.at(-8)) / 2, ey = (c[7] + c.at(-7)) / 2;
      const [x, y] = k.frontNear;
      assert.ok(Math.hypot(c[0] - c.at(-2), c[1] - c.at(-1)) >= 23, 'shoulder width');
      assert.ok(Math.abs((x - sx) * (ey - sy) - (y - sy) * (ex - sx)) /
        Math.hypot(x - sx, y - sy) >= minBend, 'elbow offset from shoulder to paw');
    }
    if (id === 'biscuit') {
      const reach = clips['stage-lie-reach'].frames.map(f => poses[f]);
      assert.deepEqual(reach[0].frontNear, reach[1].frontNear);
      assert.ok(reach[1].body[0] > reach[0].body[0], 'transfer weight before lifting the paw');
      for (const k of reach) checkElbow(k, 18);
      for (const n of ['stage-point', 'stage-handoff']) checkElbow(poses[clips[n].frames[2]], 12);
    }
    const looks = ['peek', 'look', 'look-down', 'look-right'].map(s => poses[clips['stage-hang-' + s].frames[0]]);
    assert.equal(new Set(looks.map(p => JSON.stringify(p.head))).size, 4);
    for (const name of ['stage-hang', 'stage-hang-wait', 'stage-hang-think', 'stage-stand']) {
      const frames = clips[name].frames;
      assert.ok(frames.length >= 6 && new Set(frames.map(f => poses[f].head[0])).size >= 4, name);
    }
  });

  test(id + ' retains signature movement and planted contacts', () => {
    const { clips, poses } = read(id);
    const keys = name => clips[name].frames.map(f => poses[f]);
    if (id !== 'rudy') {
      // Each limb is drawn all the way to its own mitten, even on the far side.
      const { drawings } = read(id);
      for (const [name, pose] of Object.entries(poses)) {
        for (const limb of ['frontNear', 'frontFar', 'hindNear', 'hindFar']) {
          const path = drawings[pose[limb + 'Bend'][5]][0][3].split(' ');
          const [x, y] = pose[limb];
          // Both curved contours end on opposite sides of the wrist.
          const edge = path.indexOf('L');
          assert.ok(edge > 2, name);
          assert.ok(Math.abs((Number(path[edge - 2]) + Number(path[edge + 1])) / 2 - x) < 0.01, name + '/' + limb);
          assert.ok(Math.abs((Number(path[edge - 1]) + Number(path[edge + 2])) / 2 - y) < 0.01, name + '/' + limb);
        }
      }
      const run = keys('stage-run');
      for (let i = 0; i < run.length; i += 2) {
        const planted = ['frontNear', 'frontFar', 'hindNear', 'hindFar'].filter(k => run[i][k][1] === 176);
        assert.equal(planted.length, id === 'biscuit' && i % 4 === 2 ? 0 : 2);
        for (const k of planted) assert.deepEqual(run[i][k], run[i + 1][k]);
      }
    }
    if (id === 'rudy') {
      assert.equal(clips.error.ms.reduce((a, b) => a + b), 800);
      assert.ok(keys('stage-wince').some(p => p.root[2] === 180));
      assert.ok(new Set(keys('stage-run').map(p => p.relief[2])).size >= 4);
      assert.ok(keys('stage-carry').every(pose => !pose.parcel));
    } else if (id === 'biscuit') {
      assert.equal(read(id).parts.find(p => p.id === 'parcel').parent, 'head');
      assert.ok(keys('stage-carry').every(p => p.parcel?.[5] === 'parcel' && p.tongue?.[5] === '-'));
      assert.ok(keys('stage-cheer').every(p => p.fetch?.[5] === 'ball'));
      assert.ok(new Set(keys('stage-run').map(p => p.earNear[2])).size >= 4);
      const [, hit, push] = keys('click');
      assert.deepEqual(hit.frontNear.slice(0, 2), push.frontNear.slice(0, 2));
    } else {
      for (const pose of keys('stage-hang')) {
        for (const limb of ['frontNear', 'frontFar', 'hindNear', 'hindFar']) assert.equal(pose[limb][1], clips['stage-hang'].anchor[1]);
        assert.ok(Math.abs(pose.head[2] - 180) < 20);
      }
      assert.ok(clips['stage-climb'].ms.every(m => m >= 200));
      assert.ok(keys('stage-climb').every(p => Math.abs(p.head[2]) < 20));
    }
  });
}

for (const id of ['biscuit', 'rudy', 'mo']) {
  test(id + ' renders each distinct key in the native no-window host',
    { skip: process.platform !== 'darwin', timeout: 800000 }, async () => {
      const { clips } = read(id);
      const { measureRig } = await import('../bench/hand/character-rig.mjs');
      const fixture = new URL('../plugins/sleight/characters/rigs/' + id + '.json', import.meta.url);
      const [result] = await measureRig({ fixture });
      assert.deepEqual(result.clipped, []);
      // Only props such as a tossed ball may leave the body.
      const withProps = new Set(Object.values(clips).filter(c => c.props?.length).flatMap(c => c.frames));
      assert.deepEqual(result.islands.filter(pose => !withProps.has(pose)), []);
      assert.deepEqual(result.states, Object.keys(clips).sort());
      for (const [state, { frames }] of Object.entries(clips)) {
        assert.equal(result.distinct[state], new Set(frames).size, state);
      }
    });
}

test('mo turns through visible intermediate drawings on entry, the waiting hop and release',
  { skip: process.platform !== 'darwin', timeout: 800000 }, async () => {
    const { turnSamples } = await import('./fixtures/cast1-turn.mjs');
    const rig = read('mo'), turn = 'stage-grip-turn';
    const enter = [0, 1, 2, 3, 4, 5], release = [...enter].reverse();
    const hop = [...release.slice(1), ...enter.slice(1, -1)];
    for (const [size, { frames, pixels, reduced }] of Object.entries(turnSamples())) {
      assert.equal(frames.length, 96);
      assert.equal(pixels.length, frames.length);
      assert.ok(pixels.every(p => p > 0), size + ' invisible frame');
      assert.ok(reduced.every(draw => draw.cells.every(c => c[1] !== turn)));
      for (const [start, columns] of [[5.85, enter], [21.55, hop], [24.5, release]]) {
        const run = frames.filter(f => f.time >= start && f.time < start + 0.6 && f.state === turn);
        const keys = run.filter((f, i) => !i || f.column !== run[i - 1].column);
        assert.deepEqual(keys.map(f => f.column), columns, size + ' ' + start);
        assert.ok(keys.every((f, i) => !i || f.digest !== keys[i - 1].digest));
        const poses = keys.map(f => rig.poses[rig.clips[turn].frames[f.column]]);
        for (let i = 1; i < poses.length; ++i) {
          assert.ok(Math.abs(poses[i].head[2] - poses[i - 1].head[2]) < 55, 'no inversion in one step');
        }
      }
    }
    const poses = rig.clips[turn].frames.map(name => rig.poses[name]);
    const offset = p => p.head[0] - p.body[0];
    assert.ok(poses[0].head[1] < poses[0].body[1] && poses.at(-1).head[1] > poses.at(-1).body[1]);
    assert.ok(offset(poses[2]) > Math.max(offset(poses[0]), offset(poses.at(-1))), 'head arcs around the ribs');
  });
