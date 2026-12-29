import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import * as bench from '../bench/hand/glide-ab-server.mjs';
import { makeHandConfig } from '../bench/hand/glide-ab.mjs';
import { run, prepareInstalledStartup } from '../plugins/sleight/lib/launch.mjs';
import { permissionsPath, readPermissions } from '../plugins/sleight/lib/permissions.mjs';
import { installedConfigPath, readInstalledConfigFile } from '../plugins/sleight/lib/direct-browser/installed-config.mjs';
import { cachedHandSetting, handConfigPath } from '../plugins/sleight/lib/hand/settings.mjs';
import { cursorStreamEnabled } from '../plugins/sleight/lib/hand/events.mjs';
import { createPersonInput } from '../plugins/sleight/lib/mac-driver/person-input.mjs';

test('real bench launcher scopes every hand read to its arm, including person input and cursor helpers', {
  skip: process.platform !== 'darwin' && 'cursor stream and hand settings require macOS',
}, async t => {
  const root = registerTemp(t, fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'ring-launch-'))));
  const realUserInfo = os.userInfo, home = join(root, 'home');
  os.userInfo = () => ({ ...realUserInfo(), homedir: home });
  syncBuiltinESMExports();
  const userPath = handConfigPath();
  fs.mkdirSync(join(userPath, '..'), { recursive: true });
  fs.writeFileSync(userPath, JSON.stringify({ version: 1, enabled: true, style: 'glove', personInput: 'pause-and-ask' }), { mode: 0o600 });
  const userPermissions = permissionsPath(), userTurbo = installedConfigPath();
  fs.writeFileSync(userPermissions, JSON.stringify({ version: 1, apps: [], sites: [] }), { mode: 0o600 });
  fs.writeFileSync(userTurbo, JSON.stringify({ version: 1, enabled: false }), { mode: 0o600 });
  const reads = [], originals = {};
  for (const method of ['lstatSync', 'statSync', 'openSync', 'readFileSync', 'writeFileSync', 'renameSync', 'utimesSync']) {
    originals[method] = fs[method];
    fs[method] = (path, ...args) => {
      if (/\/(?:hand|permissions|turbo)\.json$/.test(String(path))) reads.push(String(path));
      return originals[method](path, ...args);
    };
  }
  syncBuiltinESMExports();
  const priorRuntime = process.env.SLEIGHT_RUNTIME, priorTurbo = process.env.SLEIGHT_TURBO;
  process.env.SLEIGHT_RUNTIME = 'own';
  t.after(() => {
    Object.assign(fs, originals); os.userInfo = realUserInfo; syncBuiltinESMExports();
    if (priorRuntime === undefined) delete process.env.SLEIGHT_RUNTIME; else process.env.SLEIGHT_RUNTIME = priorRuntime;
    if (priorTurbo === undefined) delete process.env.SLEIGHT_TURBO; else process.env.SLEIGHT_TURBO = priorTurbo;
  });
  // Prove the observer catches the default read, using only an injected home.
  assert.equal(cachedHandSetting({}).personInput, undefined);
  assert.equal(cachedHandSetting({}).style, 'glove');
  assert.equal(readPermissions().state, 'ok'); assert.equal(readInstalledConfigFile().enabled, false);
  assert.ok([userPath, userPermissions, userTurbo].every(path => reads.includes(path))); reads.length = 0;
  for (const cursorArm of ['ring', 'off']) {
    const path = makeHandConfig(root, { task: 'textedit-drag', cursorArm });
    const config = JSON.parse(fs.readFileSync(path, 'utf8'));
    // Old arm settings remain readable but cannot restore the removed ask behavior.
    const hand = JSON.parse(fs.readFileSync(config.hand, 'utf8'));
    fs.writeFileSync(config.hand, JSON.stringify({ ...hand, personInput: 'pause-and-ask' }));
    const lifecycle = Object.assign(new EventEmitter(), { stdin: new PassThrough(), exit() {} });
    const input = new PassThrough(), output = new PassThrough();
    const handle = await bench.launchHandBench(path, { lifecycle, prepare: () => assert.fail('no cursor host may launch'),
      launch: async options => {
      assert.equal(process.env.SLEIGHT_HAND, cursorArm === 'ring' ? '1' : '0');
      assert.equal(permissionsPath(), join(config.hand, '..', 'permissions.json'));
      assert.equal(installedConfigPath(), join(config.hand, '..', 'turbo.json'));
      assert.equal(options.runRetentionOptions.root, join(path, '..', 'runs'));
      const prepared = await prepareInstalledStartup(() => assert.fail('turbo stays off; no worker may fork'), undefined,
        { env: process.env, ensure: () => assert.fail('no turbo setup may run') });
      assert.equal(prepared.directBrowser, undefined);
      const owner = await run({ ...options, directBrowser: null, sweepClipboard: async () => {
        assert.equal(cachedHandSetting().personInput, undefined);
        assert.equal(cursorStreamEnabled(), cursorArm === 'ring');
      }, logging: () => ({}), approvalStorage: { load: () => ({}), live: () => ({ list: () => [], allows: () => false }) },
      ownRuntimeOptions: { ...options.ownRuntimeOptions, input, output, directBrowser: undefined, signals: new EventEmitter(),
        // Exercise the real launcher and driver client. The injected transport cannot launch a host.
        driverOptions: { platform: 'darwin', prepare: async () => ({ status: 'unavailable', code: 'FIXTURE_NO_HOST' }) },
        policy: () => ({ allow: true }), grantAudit() {},
        lease: { release() {}, close() {} },
        relayOptions: { ...options.ownRuntimeOptions.relayOptions, idleTurnEndMs: 0 } } });
      try {
        await new Promise(setImmediate);
        assert.equal(cachedHandSetting().style, 'ring');
        let asked = false;
        const person = createPersonInput({ driver: { request: async () => ({ personTookOver: false, targetActive: false }) },
          control: { showPersonInput: async (_window, options) => { asked = true; return () => {}; } } });
        try { await person.touch({ pid: 123, processStart: 'fixture', windowId: 42 }); }
        finally { person.close(); }
        assert.equal(asked, false);
      } catch (error) { await owner.close(); throw error; }
      return owner;
    } });
    t.after(() => handle.close(0));
    // stdin and process signals can emit outside the launcher's async context.
    assert.equal(cachedHandSetting().enabled, cursorArm === 'ring');
    assert.equal(cachedHandSetting().personInput, undefined);
    assert.equal(cursorStreamEnabled(), cursorArm === 'ring');
    await handle.close(0); input.destroy(); output.destroy(); lifecycle.stdin.destroy();
    assert.equal(handConfigPath(), userPath);
    assert.ok(reads.includes(config.hand));
    assert.equal([userPath, userPermissions, userTurbo].some(path => reads.includes(path)), false);
  }
});
