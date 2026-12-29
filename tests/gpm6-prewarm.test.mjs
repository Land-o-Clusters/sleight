import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { trackTemp } from '../scripts/temp-leftovers.mjs';
import { prepareGlide } from '../bench/glide-preflight.mjs';
import { prepareMacDriver } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { prepareNativeHelpers } from '../plugins/sleight/lib/direct-browser/host.mjs';
import { deferMacInputRegistrar, startMacInputPreparation, waitForMacInputRegistrar,
  macInputState } from '../plugins/sleight/lib/mac-driver/input-registrar.mjs';

test('input policy reports a still-running prewarm before granting input', async () => {
  let ready;
  const pending = new Promise(resolve => { ready = resolve; });
  const calls = [];
  const driver = { async ping() { calls.push('ping'); await pending; return { build: 'a'.repeat(64) }; },
    async request(method) { calls.push(method); return { enabled: true }; } };
  const registrar = deferMacInputRegistrar(driver, 'a'.repeat(64));
  assert.deepEqual(calls, [], 'construction must be inert');
  startMacInputPreparation(registrar, driver);
  await delay(0);
  try {
    assert.match(macInputState(registrar, driver), /Glide build is still running/);
    assert.deepEqual(calls, ['ping'], 'prewarm must not acquire an app or send input');
  } finally { ready(); await waitForMacInputRegistrar(registrar, driver); }
  assert.equal(macInputState(registrar, driver), 'Input is on. Stop and Escape end the action.');
});

test('input policy reports a resumed build after another session held the build lock', async () => {
  let ready, attempts = 0;
  const pending = new Promise(resolve => { ready = resolve; });
  const driver = { async ping() {
    if (++attempts === 1) throw Object.assign(Error('busy'), { code: 'HOST_BUILD_BUSY' });
    await pending; return { build: 'a'.repeat(64) };
  }, async request() { return { enabled: true }; } };
  const registrar = deferMacInputRegistrar(driver, 'a'.repeat(64));
  await assert.rejects(waitForMacInputRegistrar(registrar, driver), { code: 'DRIVER_PREPARING' });
  startMacInputPreparation(registrar, driver); await delay(0);
  try { assert.match(macInputState(registrar, driver), /Glide build is still running/); }
  finally { ready(); await waitForMacInputRegistrar(registrar, driver); }
});

test('bench prewarm removes fixture compilation from first use and a second session reuses it',
  { skip: process.platform !== 'darwin', timeout: 10000 }, async t => {
    const root = trackTemp(await mkdtemp(join(await realpath(tmpdir()), 'sleight-gpm6-prewarm-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    let compiles = 0;
    const prepare = cacheRoot => options => prepareMacDriver({ ...options, cacheRoot, prebuilt: () => null,
      tools: async () => true, prepare: (options, selected) => prepareNativeHelpers({ ...options,
        compile: async ({ binary }) => { compiles++; await delay(80); await writeFile(binary, 'offline artifact', { mode: 0o700 }); },
      }, selected) });
    // The same compiler and source bytes back both arms. Only preparation's
    // placement changes; no host, app, window or renderer is launched.
    const coldStarted = performance.now();
    const cold = await prepareGlide({ prepare: prepare(join(root, 'cold')) });
    const beforeMs = performance.now() - coldStarted;
    const warmPrepare = prepare(join(root, 'prewarmed'));
    const prewarm = await prepareGlide({ prepare: warmPrepare });
    const firstStarted = performance.now();
    const first = await prepareGlide({ prepare: warmPrepare });
    const afterMs = performance.now() - firstStarted;
    const second = await prepareGlide({ prepare: prepare(join(root, 'prewarmed')) });
    const processCode = `
      import { prepareMacDriver } from ${JSON.stringify(new URL('../plugins/sleight/lib/mac-driver/build.mjs', import.meta.url).href)};
      import { prepareGlide } from ${JSON.stringify(new URL('../bench/glide-preflight.mjs', import.meta.url).href)};
      const result = await prepareGlide({ prepare: options => prepareMacDriver({ ...options,
        cacheRoot: ${JSON.stringify(join(root, 'prewarmed'))}, prebuilt: () => null,
        tools: () => { throw Error('WARM_CACHE_MISS'); } }) });
      console.log(JSON.stringify(result));
    `;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', processCode],
      { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
    assert.equal(child.status, 0, child.stderr);
    const otherSession = JSON.parse(child.stdout);
    assert.equal(otherSession.status, 'ready'); assert.equal(otherSession.compileCount, 0);
    assert.equal(otherSession.build, first.build); assert.equal(otherSession.binarySha256, first.binarySha256);
    assert.equal(cold.compileCount, 2); assert.equal(prewarm.compileCount, 2);
    assert.equal(first.compileCount, 0); assert.equal(second.compileCount, 0);
    assert.equal(compiles, 4); assert.equal(first.build, second.build);
    assert.equal(first.binarySha256, second.binarySha256);
    assert.ok(beforeMs >= 160, 'cold first use includes two fixture compiles');
    assert.ok(afterMs < beforeMs, 'prewarmed first use avoids fixture compilation');
    t.diagnostic(JSON.stringify({ fixtureCompileDelayMs: 80, firstCallBeforeMs: beforeMs,
      firstCallAfterMs: afterMs, prewarmMs: prewarm.elapsedMs, secondSessionMs: second.elapsedMs }));
  });
