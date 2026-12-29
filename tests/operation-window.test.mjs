import test from 'node:test';
import assert from 'node:assert/strict';
import { createOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { decisions, keyedFixture as runtimeFixture, target, worker } from './fixtures/operation-runtime.mjs';

// Model the native map at dispatch too. A cached page in the parent cannot make
// element 5 exist after Firefox has collapsed back to its window controls.
async function backgroundFirefox(t, options = {}) {
  let held = false, runtime;
  const maps = [];
  const f = await runtimeFixture(t, { firefox: true, decisions: '0', ...options, create(config) {
    const { driver } = config, respond = driver.respond.bind(driver);
    driver.respond = async (method, params, request) => {
      if (method === 'rendererHold') held = params.args[0].hold === 'begin';
      if (['click', 'pressKey', 'typeText'].includes(method)) {
        maps.push(held ? 'page' : 'bare');
        if (!held) throw Object.assign(Error('STALE_ELEMENT'), { code: 'STALE_ELEMENT', delivery: 'not-sent' });
      }
      const result = await respond(method, params, request);
      if (method !== 'getAXState') return result;
      const text = held ? result.text.replace('\nThe focused', '\n\t\t5 button Continue\nThe focused') :
        result.text.split('\n').slice(0, 2).join('\n');
      return { ...result, text: held && options.recoveryTree?.() || (held && options.large?.() ? text.replace('\nThe focused',
        Array.from({ length: 940 }, (_, i) => '\n\t\t' + (6 + i) + ' text Survey question ' + i).join('') +
        '\nThe focused') : text), rendererAttributeChanged: false, renderer: { thin: !held, web: held, complete: true } };
    };
    return runtime = createOwnRuntime(config);
  } });
  return { ...f, maps, runtime, phases: () => f.calls.filter(row => row.method === 'rendererHold').map(row => row.params.args[0].hold) };
}

test('a background Firefox click resolves the element delivered in the preceding cell', worker, async t => {
  const seen = [];
  const f = await backgroundFirefox(t, { policy(action) { seen.push(action.text); } });
  assert.match(JSON.stringify(f.acquired), /5 button Continue/);
  const clicked = await f.js('await app.click(5);');
  assert.deepEqual(f.maps, ['page'], JSON.stringify(clicked));
  assert.deepEqual(f.posts, [['click', 5]]);
  assert.match(seen[0], /web area Description: Shop[\s\S]*5 button Continue/);
  assert.deepEqual(f.phases(), ['begin']);
  await f.runtime.safety.endTurn();
  assert.deepEqual(f.phases(), ['begin', 'end']);
});

test('Firefox open uses the bound renderer through typing, landing and the next click', worker, async t => {
  const f = await backgroundFirefox(t);
  const opened = await f.open('await app.getAXState({disableDiffing:true});');
  assert.deepEqual(f.posts, [['pressKey', 'super+l'], ['typeText', target], ['pressKey', 'Return']], JSON.stringify(opened));
  assert.match(JSON.stringify(opened), /5 button Continue/);
  await f.js('await app.click(5);');
  assert.deepEqual(f.maps, ['page', 'page', 'page', 'page']);
  assert.deepEqual(f.phases(), ['begin']);
  await f.runtime.close();
  assert.deepEqual(f.phases(), ['begin', 'end']);
});

test('a person taking over before the tab command stops a borrowed Firefox open', worker, async t => {
  const f = await backgroundFirefox(t, { policy() {
    throw Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent', personTookOver: true });
  } });
  const result = await f.open();
  assert.match(JSON.stringify(result), /PERSON_TOOK_OVER/);
  assert.deepEqual(f.posts, []);
});

for (const by of ['person-control', 'mod-esc']) test(by + ' ends the bound Firefox hold on Stop', worker, async t => {
  const f = await backgroundFirefox(t);
  assert.equal(f.runtime.safety.stop({ by }), true);
  await f.runtime.stopEngine();
  assert.deepEqual(f.phases(), ['begin', 'end']);
  assert.equal(f.runtime.safety.stop(), false);
  assert.deepEqual(f.posts, []);
});

for (const firefox of [false, true]) for (const mode of ['0', '1']) {
  test('first cell acquires, opens and reads once on ' + (firefox ? 'Firefox' : 'Safari') + ', decisions=' + mode, worker, async t => {
    const f = await runtimeFixture(t, { firefox, combined: true, decisions: mode });
    assert.deepEqual(f.posts, [['pressKey', 'super+l'], firefox ? ['typeText', target] : ['setValue', 2, target], ['pressKey', 'Return']]);
  });
}

test('Safari open sends the URL and accepts a separate read', worker, async t => {
  const f = await runtimeFixture(t);
  assert.deepEqual(decisions(f.acquired).map(row => row.op), ['getApp']);
  const result = await f.open('await app.getAXState();');
  assert.deepEqual(f.posts, [['pressKey', 'super+l'], ['setValue', 2, target], ['pressKey', 'Return']], JSON.stringify(result));
  const explicit = await f.js('await app.getAXState({disableDiffing:true});');
  assert.ok(explicit.content.some(item => item.text?.startsWith('Window: ')));
});
for (const patch of [{ processStart: '100.26' }, { pid: 121 }]) {
  test('process substitution stops before input ' + JSON.stringify(patch), worker, async t => {
    const f = await runtimeFixture(t);
    f.control.replace(patch);
    const result = await f.open();
    assert.match(JSON.stringify(result), /IDENTITY_CHANGED/);
    assert.deepEqual(f.posts, []);
  });
}
test('Safari takeover before input posts nothing', worker, async t => {
  const f = await runtimeFixture(t, { policy() {
    throw Object.assign(Error('PERSON_TOOK_OVER'), { code: 'PERSON_TOOK_OVER', delivery: 'not-sent', personTookOver: true });
  } });
  assert.match(JSON.stringify(await f.open()), /PERSON_TOOK_OVER/);
  assert.deepEqual(f.posts, []);
});
