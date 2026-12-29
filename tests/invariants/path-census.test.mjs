import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths.mjs';
import { candidateRoot, fromCandidate } from './candidate.mjs';

// GCK-A2, giv1c and giv2: a candidate with the intent verbs must expose and classify all six (giv2 adds findAll).
const VERBS = ['open', 'fill', 'choose', 'find', 'findAll', 'waitFor'];
const verbSource = join(candidateRoot, 'plugins/sleight/lib/repl/intent-verbs.mjs');
const hasVerbs = existsSync(verbSource);
const hasFillBatch = hasVerbs && readFileSync(verbSource, 'utf8').includes('async function fillBatch(');

function checkPaths(kind, names, required = []) {
  const table = paths[kind];
  const unclassified = names.filter(name => !Object.hasOwn(table, name)).sort();
  assert.deepEqual(unclassified, [], `unclassified ${kind} paths (${unclassified.length})`);
  for (const name of names) assert.match(table[name], /^(input|read|state)$/, `${kind}.${name}`);
  for (const name of required) assert.ok(names.includes(name), `${kind} census did not reach ${name}`);
}

test('X2 classifies every callable method on a real Mac handle', async t => {
  const { createCua } = await fromCandidate('plugins/sleight/lib/repl/cua.mjs');
  // Match the acquisition reply in gpm7-runtime.mjs. The real handle factory
  // runs in process so this census also runs on CI's Node 24.
  const cua = createCua({ platform: 'darwin', helpers: {}, write() {},
    async request(method) {
      assert.equal(method, 'getApp');
      return { readId: 1, text: 'Window: "Draft", App: TextEdit.\n0 standard window Draft\n\t1 button Done',
        window: { windowId: '101', pid: 120, processStart: '100.25', bundleId: 'com.apple.TextEdit', identityVerified: true } };
    },
    emitImage() { assert.fail('The census should never capture an image'); },
  });
  const app = await cua.getApp('TextEdit');
  const names = new Set();
  for (let object = app; object && object !== Object.prototype; object = Object.getPrototypeOf(object)) {
    for (const name of Object.getOwnPropertyNames(object)) {
      if (typeof app[name] === 'function') names.add(name);
    }
  }
  t.diagnostic(`${names.size} Mac handle methods`);
  checkPaths('handle', [...names], ['click', 'pickFromList', 'getAXState', 'getAXStateAndScreenshot', 'getScreenshot',
    ...(hasVerbs ? VERBS : []), ...(hasFillBatch ? ['fillBatch'] : [])]);
  if (hasFillBatch) assert.equal(paths.handle.fillBatch, 'input');
  if (hasVerbs) t.diagnostic(`verbs: ${VERBS.filter(name => names.has(name)).map(name => `${name}=${paths.handle[name]}`).join(', ')}`);
});

for (const turbo of [false, true]) {
  test(`X2 classifies every tool returned by the real Mac relay with Turbo ${turbo ? 'on' : 'off'}`, { timeout: 15000 }, async t => {
    const { parityRuntime } = await fromCandidate('tests/fixtures/gpm7-runtime.mjs');
    let directBrowser, directHost;
    if (turbo) {
      const { createDeferredV3Bridge, createV3Frontend } = await fromCandidate('plugins/sleight/lib/direct-browser/worker.mjs');
      const bridge = createDeferredV3Bridge(() => assert.fail('Tool discovery should never start Turbo'), {
        readConfig: () => ({ profileRoot: '/fixture/chrome-profile', executable: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
        acceptPackage: () => ({ current: () => true }),
      });
      t.after(() => bridge.close());
      directBrowser = createV3Frontend(bridge);
      directHost = bridge;
    }
    const f = await parityRuntime(t, { directBrowser, directHost });
    if (turbo) assert.equal(await directHost.bind({ ...directHost.bootstrapEnvelope(), event: 'begin', turn: 'fixture', text: 'Read.' }), true);
    const { result } = await f.request('tools/list');
    const names = result.tools.map(tool => tool.name);
    assert.equal(names.length, new Set(names).size, 'duplicate tool names');
    t.diagnostic(`${names.length} Mac tools: ${names.sort().join(', ')}`);
    checkPaths('tool', names, ['js', 'js_reset', 'turn_ended', 'menu_bar', 'open_file', ...(turbo ? ['browser_act'] : [])]);
  });
}
