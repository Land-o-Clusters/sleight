import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHARACTER_STATES, PERCH_STATES, STAGE_STATES } from '../plugins/sleight/lib/hand/character.mjs';

const ids = ['tsugi', 'shizu', 'yori'];
const hanging = ['look', 'look-down', 'look-right', 'type', 'tap', 'write', 'wait', 'think', 'wince', 'done']
  .map(action => 'stage-hang-' + action);
const required = [...hanging, 'stage-grip-turn', ...Object.keys(STAGE_STATES), ...CHARACTER_STATES.map(s => s.state), ...PERCH_STATES, 'running-left', 'running-right'];
const paint = /^(?:-|#[A-F0-9]{6}(?:[A-F0-9]{2})?)$/i;
const arity = { M: 2, L: 2, Q: 4, C: 6, E: 4, Z: 0 };

// Control hulls contain their Beziers. Include the four corners of the
// stroke envelope before applying the entire joint chain, including mirrors.
function hull([fill, stroke, width, path]) {
  assert.match(fill, paint);
  assert.match(stroke, paint);
  assert.ok(width >= 0 && width <= 32 && (stroke !== '-' || width === 0));
  const tokens = path.split(' '), points = [];
  let previous;
  function add(x, y, rx = 0, ry = 0) {
    for (const a of [-1, 1]) for (const b of [-1, 1])
      points.push([x + a * (rx + width / 2), y + b * (ry + width / 2)]);
  }
  // Subdivide long fringe curves so off-canvas handles do not count as ink.
  function curve(nodes, depth) {
    if (!depth) return nodes.forEach(([x, y]) => add(x, y));
    const left = [], right = [];
    while (nodes.length) {
      left.push(nodes[0]);
      right.unshift(nodes.at(-1));
      nodes = nodes.slice(1).map(([x, y], i) => [(nodes[i][0] + x) / 2, (nodes[i][1] + y) / 2]);
    }
    curve(left, depth - 1);
    curve(right, depth - 1);
  }
  assert.ok(['M', 'E'].includes(tokens[0]));
  for (let i = 0; i < tokens.length;) {
    const op = tokens[i++];
    assert.ok(Object.hasOwn(arity, op), op);
    const args = tokens.slice(i, i + arity[op]);
    i += arity[op];
    assert.equal(args.length, arity[op]);
    assert.ok(args.every(v => v && Math.abs(Number(v)) <= 2048));
    const [x, y, rx, ry] = args.map(Number);
    if (op === 'E') {
      assert.ok(rx > 0 && ry > 0);
      add(x, y, rx, ry);
    } else if (op !== 'Z') {
      const nodes = [];
      for (let j = 0; j < args.length; j += 2) nodes.push([+args[j], +args[j + 1]]);
      if (nodes.length > 1) curve([previous, ...nodes], 2);
      else add(x, y);
      previous = nodes.at(-1);
    }
  }
  return points;
}

function transform(parent, [x, y], [dx, dy, angle, sx, sy]) {
  const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
  return ([u, v]) => parent([x + dx + cos * sx * (u - x) - sin * sy * (v - y),
    y + dy + sin * sx * (u - x) + cos * sy * (v - y)]);
}

for (const id of ids) test(id + ' loads, articulates and stays inside every rig cell', () => {
  const bytes = readFileSync(new URL('../plugins/sleight/characters/rigs/' + id + '.json', import.meta.url));
  assert.ok(bytes.length <= 512 * 1024);
  const rig = JSON.parse(bytes);
  assert.equal(rig.id, id);
  assert.equal(rig.version, 1);
  assert.equal(rig.filter, 'linear');
  assert.deepEqual(Object.keys(rig.clips).sort(), [...required].sort());
  assert.ok(rig.parts.length <= 96 && Object.keys(rig.poses).length <= 512);
  assert.ok(Object.values(rig.drawings).flat().length <= 4096);
  const ink = new Map(Object.entries(rig.drawings).map(([name, shapes]) => [name, shapes.flatMap(hull)]));
  if (id === 'tsugi' || id === 'yori') {
    // Require visible separation even when the sleeve crosses the torso.
    const luma = part => {
      const rgb = rig.drawings[part][0][0].slice(1, 7).match(/../g).map(c => parseInt(c, 16));
      return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    };
    for (const name of ['sleeve', 'forearm', 'raised', 'above']) for (const side of ['L', 'R'])
      assert.ok(Math.abs(luma(name + side) - luma('coat')) >= 55, name + side);
  }
  const parts = new Map();
  for (const part of rig.parts) {
    assert.ok(!parts.has(part.id) && (!part.parent || parts.has(part.parent)));
    assert.ok(part.drawing === '-' || ink.has(part.drawing));
    parts.set(part.id, part);
  }
  const budget = { click: 4, 'stage-point': 4, 'stage-run': 8, 'stage-leap': 6, 'stage-cheer': 6,
    'perch-hop': 6, 'stage-climb': 6, 'stage-paused': 3, 'stage-handoff': 4, 'stage-sleep': 3,
    'stage-stand': 8, 'stage-sit': 8, 'stage-think': 8, 'stage-wait': 8, 'stage-lie': 8, 'stage-lie-peek': 8,
    'stage-hang': 8, 'stage-hang-peek': 8, 'stage-hang-type': 6, 'stage-hang-write': 5 };
  const order = rig.parts.map(p => p.id);
  for (const [state, clip] of Object.entries(rig.clips)) {
    const { frames, ms, loop, cell = [192, 208], anchor = [96, 186] } = clip;
    const wide = /^stage-(lie.*|sleep)$/.test(state);
    assert.deepEqual(cell, wide ? [320, 208] : [192, 208]);
    if (wide) assert.deepEqual(anchor, [160, 141]);
    const grips = state.startsWith('stage-hang') || state === 'stage-climb';
    if (grips) assert.deepEqual(clip.anchor, [96, 14], state);
    if (!state.endsWith('sleep')) assert.ok(ms.every(n => n <= 1000), state);
    if (hanging.includes(state)) assert.ok(new Set(frames).size >= 4, state);
    const props = ['item', 'mark'].filter(part => frames.some(frame => rig.poses[frame][part]?.[5]));
    assert.deepEqual(clip.props ?? [], props, state);
    if (props.length) assert.ok(ms[0] >= 180, state);
    if (state.endsWith('wait')) assert.equal(rig.poses[frames[0]].mark[5], 'question');
    assert.equal(typeof loop, 'boolean');
    assert.ok(frames.length >= 1 && frames.length <= 8 && frames.length === ms.length);
    assert.ok(ms.every(n => Number.isInteger(n) && n >= 40 && n <= 2000) && ms.reduce((a, b) => a + b) <= 8000);
    assert.ok(new Set(frames.map(f => JSON.stringify(rig.poses[f]))).size >= (budget[state] ?? 1), state);
    for (const frame of frames) {
      const pose = rig.poses[frame], world = new Map();
      let left = Infinity, right = -Infinity;
      assert.ok(pose && Object.keys(pose).every(name => parts.has(name)), frame);
      for (const { id: name, parent, drawing, pivot } of rig.parts) {
        const key = pose[name] ?? [0, 0, 0, 1, 1];
        assert.ok([5, 6].includes(key.length) && key.slice(0, 5).every(Number.isFinite));
        assert.ok(key.slice(3, 5).every(n => n && Math.abs(n) <= 8));
        const map = transform(parent ? world.get(parent) : p => p, pivot, key);
        world.set(name, map);
        const art = key[5] ?? drawing;
        if (art === '-') continue;
        assert.ok(ink.has(art), art);
        for (const point of ink.get(art)) {
          const [x, y] = map(point);
          if (!name.startsWith('halo_')) {
            left = Math.min(left, x);
            right = Math.max(right, x);
          }
          if (!(x >= 2 && y >= 2 && x <= cell[0] - 2 && y <= cell[1] - 2))
            assert.fail([state, frame, name, x, y].join(' '));
        }
      }
      // Guard against Yori shrinking back to a 76-unit standing silhouette.
      if (id === 'yori' && state === 'stage-stand') assert.ok(right - left >= 95, frame);
      if (id === 'shizu') assert.equal(pose.coat?.[5] ?? 'coat', 'coat');
      if (/^stage-hang-(tap|type|write|think|wait|wince|done)$/.test(state)) {
        // The working arm leaves the shoulder behind the lapel and jaw.
        assert.equal(pose.sleeveR[5], '-', frame);
        assert.ok(order.indexOf('far_sleeveR') < order.indexOf('coat') &&
          order.indexOf('far_sleeveR') < order.indexOf('face'));
        assert.deepEqual(pose.far_sleeveR.slice(0, 5), pose.sleeveR.slice(0, 5), frame);
        for (const part of ['halo_sleeveR', 'halo_forearmR'])
          assert.equal(pose[part][5], '-', frame);
        const [fill, stroke, width, path] = rig.drawings[pose.far_sleeveR[5]][0];
        assert.notEqual(fill, '-');
        assert.equal(stroke, rig.drawings.coat[0][1], frame);
        assert.ok(width >= 2 && path.endsWith(' Z'), frame);
        const [sx, sy] = world.get('far_sleeveR')(parts.get('far_sleeveR').pivot);
        const [ex, ey] = world.get('forearmR')(parts.get('forearmR').pivot);
        assert.ok(ex >= sx + 18 && ey >= sy + 8, frame);
      }
      if (grips) {
        let planted = 0;
        for (const side of ['L', 'R']) {
          const name = 'hand' + side;
          if (pose[name]?.[5] !== 'grip' + side) continue;
          // Both contours must be below both fills so no cap cuts across the elbow.
          for (const segment of ['sleeve' + side, 'forearm' + side]) {
            const edge = 'edge_' + segment, fill = 'far_' + segment;
            assert.equal(pose[segment][5], '-', frame);
            assert.equal(pose[edge][5], edge, frame);
            assert.equal(pose[fill][5], (segment.startsWith('sleeve') ? 'raised' : 'above') + side, frame);
            for (const part of [edge, fill]) {
              assert.deepEqual(parts.get(part).pivot, parts.get(segment).pivot, frame);
              assert.deepEqual(pose[part].slice(0, 5), pose[segment].slice(0, 5), frame);
            }
            assert.ok(order.indexOf(edge) < order.indexOf('far_sleeve' + side) &&
              order.indexOf(edge) < order.indexOf('far_forearm' + side), frame);
          }
          const hand = world.get(name);
          // The closed palm bears weight at the hand pivot. Its rim sits above the edge.
          const contact = hand(parts.get(name).pivot);
          assert.deepEqual(contact, [anchor[0] + (side === 'L' ? -52 : 52), anchor[1]], frame);
          const palm = ink.get('grip' + side).map(point => hand(point)[1]);
          assert.ok(Math.min(...palm) < anchor[1] && Math.max(...palm) > anchor[1], frame);
          planted++;
        }
        assert.ok(planted >= 1, frame);
      }
      for (const side of ['L', 'R']) {
        const pivot = name => world.get(name + side)(parts.get(name + side).pivot);
        const sign = side === 'L' ? -1 : 1;
        for (const [limb, offset] of [['sleeve', state.includes('run') || state === 'move' ? 5 : 17], ['thigh', 9]]) {
          const [u, v] = world.get('body')([96 + sign * offset, parts.get(limb + side).pivot[1]]);
          const [x, y] = pivot(limb);
          assert.ok(Math.hypot(u - x, v - y) < 0.1, frame + ' ' + limb + side);
        }
        if (['idle', 'aim', 'click', 'double-click', 'type', 'stage-point', 'stage-handoff'].includes(state))
          assert.deepEqual(pivot('shoe'), [96 + sign * 13, 177]);
        for (const [from, to] of [['sleeve', 'forearm'], ['forearm', 'hand'], ['thigh', 'shin'], ['shin', 'shoe']]) {
          const [x, y] = parts.get(from + side).pivot;
          const end = world.get(from + side)([x, y + 20]);
          const start = world.get(to + side)(parts.get(to + side).pivot);
          assert.ok(Math.hypot(end[0] - start[0], end[1] - start[1]) < 0.1, frame + ' ' + from + side);
        }
      }
    }
  }
});

for (const id of ids) test(id + ' renders the complete cue set through the native rig loader',
  { skip: process.platform !== 'darwin', timeout: 800000 }, async () => {
    const { measureRig } = await import('../bench/hand/character-rig.mjs');
    const fixture = new URL('../plugins/sleight/characters/rigs/' + id + '.json', import.meta.url);
    const { clips, poses } = JSON.parse(readFileSync(fixture));
    const proof = (await measureRig({ fixture })).at(-1);
    assert.deepEqual(proof.clipped, []);
    // Question, alarm and celebration marks intentionally float above the head.
    assert.deepEqual(proof.islands.filter(name => !['question', 'alarm', 'spark'].includes(poses[name].mark?.[5])), []);
    assert.deepEqual(proof.states, [...required].sort());
    assert.equal(proof.keys, Object.values(clips).reduce((n, clip) => n + clip.frames.length, 0));
    for (const [state, clip] of Object.entries(clips)) {
      // Double-click repeats a tap. Breathing and carrying pass through neutral twice.
      const expected = new Set(clip.frames.map(frame => JSON.stringify(poses[frame]))).size;
      assert.ok(expected >= 3, state);
      assert.equal(proof.distinct[state], expected, state);
    }
  });
