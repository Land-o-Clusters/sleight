// open()'s shallow probes after Return tell the driver to skip the second walk of the page (a probe is cut off by its depth,
// and nothing compares against it before the full read). Safari's probe before Return doesn't: an input follows that one,
// and the driver may need its baseline if the person touches the Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const faults = {
  'every-probe': ["arrivalProbe: verbRead && context.verb === 'open' && priorAction?.openReturn?.verbId === context.verbId,", "arrivalProbe: verbRead && context.verb === 'open',"],
  'no-probe': ["arrivalProbe: verbRead && context.verb === 'open' && priorAction?.openReturn?.verbId === context.verbId,", ''],
};
const fault = faults[process.env.PROBE_FAULT];
if (process.env.PROBE_FAULT) assert.ok(fault, 'known fault');
if (fault) registerHooks({ load(url, context, next) {
  const loaded = next(url, context);
  if (!url.endsWith('/lib/runtime-select.mjs')) return loaded;
  assert.equal(String(loaded.source).split(fault[0]).length, 2, 'fault anchor');
  return { ...loaded, source: String(loaded.source).replace(...fault) };
} });
const { runtimeFixture, target, worker } = await import('./fixtures/operation-runtime.mjs');
const { createOwnRuntime } = await import('../plugins/sleight/lib/runtime-select.mjs');

test('only the probes after Return skip the second walk', worker, async t => {
  let polls = 0;
  const f = await runtimeFixture(t, { result: method => method === 'setValue' ? { delivery: 'sent-unverified' } : {}, create(config) {
    const respond = config.driver.respond.bind(config.driver);
    config.driver.respond = async (method, params, request) => {
      const reply = await respond(method, params, request);
      if (method === 'getAXState' && params.depth !== undefined) {
        reply.truncated = true;
        // The page is still loading on the first look after Return.
        if (reply.text.includes('URL: ' + target) && polls++ === 0) reply.text = reply.text.replace('IsPageLoaded=true', 'IsPageLoaded=false');
      }
      return reply;
    };
    return createOwnRuntime(config);
  } });
  const reply = await f.js(`await app.open("${target}"); await app.getAXState();`);
  assert.equal(reply.isError, false);
  const sent = f.calls.findLastIndex(row => row.method === 'pressKey' && row.params.args[0] === 'Return');
  const reads = f.calls.map((row, i) => [i, row]).filter(([, row]) => row.method === 'getAXState');
  const flags = part => part.map(([, row]) => [row.params.depth !== undefined, row.params.arrivalProbe === true]);
  assert.deepEqual(flags(reads.filter(([i]) => i < sent)).filter(([shallow]) => shallow), [[true, false]], 'the probe before Return keeps its baseline');
  const after = flags(reads.filter(([i]) => i > sent));
  assert.deepEqual(after.filter(([shallow]) => shallow), [[true, true], [true, true]]);
  assert.ok(after.some(([shallow]) => !shallow)); assert.ok(after.every(([shallow, flag]) => shallow === flag));
});
