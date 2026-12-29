import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const hanging = ['hang', 'hang-peek', 'hang-look', 'hang-look-right', 'hang-look-down',
  'hang-tap', 'hang-type', 'hang-write', 'hang-think', 'hang-wait', 'hang-wince', 'hang-done'];

for (const id of ['kit', 'tab', 'bit']) {
  const { clips, poses, drawings } = JSON.parse(readFileSync(
    new URL(`../plugins/sleight/characters/rigs/${id}.json`, import.meta.url), 'utf8'));
  const keys = name => clips[name].frames.map(key => poses[key]);

  test(`${id} hangs from a fixed grip line while acting and tracking three directions`, () => {
    for (const suffix of hanging) {
      const name = 'stage-' + suffix;
      assert.ok(clips[name], name);
      assert.deepEqual(clips[name].cell ?? [192, 208], [192, 208]);
      const [center, line] = clips['stage-hang'].anchor;
      assert.deepEqual(clips[name].anchor, [center, line]);
      const span = { kit: 66, bit: 72, tab: 60 }[id];
      assert.deepEqual([center, line], [96, { kit: 56, bit: 30, tab: 14 }[id]]);
      assert.ok(clips[name].frames.length >= 4);
      for (const pose of keys(name)) {
        assert.deepEqual(pose.farHand, poses.hang_0.farHand, name);
        assert.equal(pose.farHand[5], 'grip', name);
        assert.deepEqual(pose.farHand.slice(0, 5), [center - span, line, 0, 1, 1], name);
        if (suffix === 'hang' || suffix === 'hang-peek' || suffix.startsWith('hang-look')) {
          assert.equal(pose.nearHand[5], 'grip', name);
        }
        if (pose.nearHand[5] === 'grip') {
          assert.deepEqual(pose.nearHand.slice(0, 5), [center + span, line, 0, 1, 1], name);
        }
      }
    }
    const [,,, contour] = drawings.grip[0];
    const top = Math.min(...[...contour.matchAll(/(?:M|L|Q) -?\d+ (-?\d+)/g)].map(m => Number(m[1])));
    assert.equal(top - drawings.grip[0][2]/2, -12);
    const [left, right, down] = ['look', 'look-right', 'look-down'].map(s => keys('stage-hang-' + s)[0]);
    assert.ok(left.leftEye[0] < right.leftEye[0] && down.leftEye[1] > left.leftEye[1]);
    const tap = keys('stage-hang-tap');
    assert.deepEqual(tap[1].nearHand, tap[2].nearHand);
    assert.notDeepEqual(tap[1].body, tap[2].body);
    assert.ok(keys('stage-hang-write').every(p => p.tool?.[5] === 'pencil' && p.prop?.[5] === 'book'));
    assert.ok(keys('stage-hang-type').every(p => p.prop?.[5] === 'keys'));
  });

  test(`${id} signals a request from the first key until release at either seat`, () => {
    for (const name of ['waiting-approval', 'perch-wait', 'stage-wait', 'stage-hang-wait']) {
      for (const p of keys(name)) assert.equal(p.request?.[5], 'question', name);
    }
    assert.ok(drawings.question.length >= 2);
    assert.ok(keys('stage-handoff').every(p => !p.request));
  });

  test(`${id} declares exactly the visible props for fades and keeps resting keys moving`, () => {
    for (const [name, clip] of Object.entries(clips)) {
      const visible = ['prop', 'tool', 'prize', 'patch', 'request'].filter(
        part => keys(name).some(p => p[part] && p[part][5] !== '-'));
      assert.deepEqual([...(clip.props ?? [])].sort(), visible.sort(), name);
      for (const part of visible) {
        const exposure = keys(name).reduce((sum,p,i) => sum + (p[part] ? clip.ms[i] : 0), 0);
        assert.ok(exposure > 360, name + ' ' + part);
      }
      if (!name.endsWith('sleep')) assert.ok(Math.max(...clip.ms) <= 1000, name);
    }
    if (id === 'tab') {
      for (const name of ['stage-stand', 'stage-lie', 'stage-sit', 'stage-wait']) {
        assert.ok(keys(name).length >= 6 && Math.max(...clips[name].ms) <= 650, name);
      }
    }
  });

  if (id !== 'tab') test(`${id} transfers weight onto the planted paw before the bent reach`, () => {
    const [rest, lean, strike, settle] = keys('stage-lie-reach');
    assert.ok(lean.body[0] >= rest.body[0] + 12);
    assert.deepEqual(lean.nearHand, rest.nearHand);
    assert.deepEqual(strike.farHand, rest.farHand);
    assert.deepEqual(strike.nearHand, settle.nearHand);
    for (const pose of [strike, settle]) {
      const [x,y,,,,art] = pose.nearSleeve;
      const [dx,dy] = [pose.nearHand[0] - x, pose.nearHand[1] - y];
      // The outer contour on Kit and grid center on Bit bend away from the chord.
      const points = [...drawings[art][id === 'kit' ? 0 : 1][3].matchAll(/(?:M|L|Q) (-?\d+) (-?\d+)/g)];
      assert.ok(points.some(([,u,v]) => Math.abs(u*dy - v*dx) / Math.hypot(dx,dy) >= 17));
    }
  });

  if (id === 'tab') continue;

  test(`${id} keeps a planted hand while climbing and moves under a steady request`, () => {
    const [center, line] = clips['stage-hang'].anchor;
    assert.deepEqual(clips['stage-climb'].anchor, [center, line]);
    for (const p of keys('stage-climb')) {
      assert.ok([p.farHand, p.nearHand].some(h => h[1] === line && h[5] === 'grip'));
    }
    for (const name of ['stage-wait', 'perch-wait', 'waiting-approval', 'stage-hang-wait']) {
      const cycle = keys(name);
      assert.ok(Math.max(...clips[name].ms) <= 300);
      assert.ok(new Set(cycle.map(p => p.body[0])).size >= 3);
      assert.ok(new Set(cycle.map(p => id === 'kit' ? p.earL[2] : p.wheel[5])).size >= 3);
      for (const p of cycle) assert.deepEqual(p.request, cycle[0].request);
    }
  });

  test(`${id} keeps sleeve construction through climbing, hanging, waiting and reaching`, () => {
    const actions = [...hanging.map(n => 'stage-' + n), 'stage-climb', 'stage-wait', 'stage-lie-reach'];
    if (id === 'bit') actions.push('type', 'working', 'key', 'stage-sit-notes');
    for (const name of actions) {
      for (const p of keys(name)) for (const limb of [p.nearSleeve, p.farSleeve]) {
        const art = drawings[limb[5]];
        if (id === 'kit') {
          assert.notEqual(art[0][0], '-', name);
          assert.match(art[0][3], /Q .* Q .* Q .* Z$/, name);
        } else {
          // One lit grid cell per step with a one-cell dark border.
          for (const [index, span] of [18, 6].entries()) {
            for (const box of art[index][3].split(' M ')) {
              const [x,y,,u,,,,v] = box.replace(/^M /, '').split(' ').map(Number);
              assert.deepEqual([u-x, v-y], [span, span], name);
            }
          }
        }
      }
    }
    if (id === 'kit') {
      for (const p of [...keys('stage-hang'), ...keys('stage-lie-reach').slice(2, 4)]) {
        // Compare the shoulder and forearm cross sections of the closed outline.
        const path = drawings[p.nearSleeve[5]][0][3];
        const ends = [...path.matchAll(/Q -?\d+ -?\d+ (-?\d+) (-?\d+)/g)];
        const width = (a, b) => Math.hypot(ends[a][1] - ends[b][1], ends[a][2] - ends[b][2]);
        assert.ok(width(2, 3) > width(0, 5) + 4, path);
      }
      const [rest, lean, contact] = keys('stage-lie-reach');
      assert.ok(lean.nearSleeve[0] - rest.nearSleeve[0] >= 16);
      assert.ok(contact.nearHand[0] - contact.nearSleeve[0] < 70);
    } else {
      for (const p of keys('stage-hang-type')) {
        assert.ok(p.nearHand[1] >= p.body[1] + 30);
        assert.ok(p.prop[1] >= p.body[1] + 42);
      }
    }
  });
}
