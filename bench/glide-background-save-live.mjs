// No import-time host actions. All native children and the fixture are owned here.
import { mkdtemp, writeFile, readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { acquireLiveLock } from './live-lock.mjs';

// This entry exposes AX reads only. Input retains the installed registrar.
export function saveProbeDriverSource(source = macDriverSource()) {
  const end = source.lastIndexOf('\ndriverMain()');
  if (end < 0) throw Error('ENTRY_ANCHOR_CHANGED');
  const entry = `
guard CommandLine.arguments.count == 1,
      let nonce = ProcessInfo.processInfo.environment["SLEIGHT_DRIVER_NONCE"], nonce.count == 64,
      nonce.allSatisfy({ "0123456789abcdef".contains($0) }) else { _exit(64) }
let runtime = DriverRuntime(core: DriverCore(), nonce: nonce)
runtime.register(method: "ping") { _, _ in ["protocol": driverProtocol, "apiVersion": driverAPIVersion, "build": driverBuild, "methods": runtime.methods] }
runtime.register(method: "listWindows") { _, core in core.inventory.state() }
runtime.register(method: "getAXState") { request, core in try core.readTree(request.params, request: request) }
runtime.registerSettleAndPerson()
runtime.registerRuntimeInputs()
DispatchQueue.global().async { runtime.serve() }
RunLoop.main.run()
`;
  return source.slice(0, end) + entry;
}

export async function createSaveProbeBackend(options) {
  let bank, witness, driver, unlock, ownerWatch, cancelled = false, outputOwned = false, fixtureOpened = false, serial = 0;
  const children = new Set(), pending = new Map();
  const check = async () => {
    if (cancelled) throw Error('CANCELLED');
    const marker = await lstat(options['owner-away-file']);
    if (!marker.isFile() || marker.isSymbolicLink()) throw Error('OWNER_AWAY_REQUIRED');
  };
  const interrupt = () => { cancelled = true; void driver?.stopHeld?.().catch(() => {}); };
  function own(command, args, extra = {}) {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], ...extra });
    child.done = new Promise((resolve, reject) => {
      child.once('error', reject); child.once('close', code => { children.delete(child); resolve(code); });
    });
    children.add(child); return child;
  }
  async function compile(file, binary) {
    const child = own('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-parse-as-library', '-module-cache-path', join(bank, 'modules'), file, '-o', binary]);
    let error = ''; child.stderr.on('data', bytes => { if (error.length < 16000) error += bytes; }); child.stdout.resume(); child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGKILL'), 240000);
    try { if (await child.done !== 0) throw Error('BUILD_FAILED: ' + error); } finally { clearTimeout(timer); }
  }
  async function finish(child) {
    if (!children.has(child)) return;
    child.stdin.end(); const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    try { await child.done; } finally { clearTimeout(timer); }
  }
  function call(op, values = {}) {
    return new Promise((resolve, reject) => {
      const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(Error('WITNESS_TIMEOUT')); }, 10000);
      pending.set(id, row => { clearTimeout(timer); row.error ? reject(Error(row.error)) : resolve(row); });
      witness.stdin.write(JSON.stringify({ id, op, ...values }) + '\n');
    });
  }
  let binding, identity;
  async function read() { return driver.request('getAXState', binding); }
  async function act(method, readId, args) {
    await check();
    const person = await driver.request('personState', binding);
    if (person.personTookOver !== false || typeof person.token !== 'string') throw Error('PERSON_TOOK_OVER');
    return driver.request(method, { ...binding, readId, args, personToken: person.token, read: 'none' });
  }
  return {
    check,
    async start() {
      await check();
      if (process.platform !== 'darwin') throw Error('MACOS_REQUIRED');
      // Create the output exclusively before launching anything.
      await writeFile(options.out, '', { flag: 'wx', mode: 0o600 }); outputOwned = true;
      unlock = await acquireLiveLock();
      bank = await mkdtemp(join(tmpdir(), 'sleight-gks2-save-'));
      ownerWatch = setInterval(() => { void check().catch(interrupt); }, 20);
      process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
      const source = macDriverSource();
      await writeFile(join(bank, 'main.swift'), saveProbeDriverSource(source));
      // Top-level driver entry needs ordinary executable compilation.
      const child = own('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(bank, 'modules'), join(bank, 'main.swift'), '-o', join(bank, 'driver')]);
      let error = ''; child.stderr.on('data', b => { if (error.length < 16000) error += b; }); child.stdout.resume(); child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), 240000);
      try { if (await child.done !== 0) throw Error('BUILD_FAILED: ' + error); } finally { clearTimeout(timer); }
      await compile(new URL('./glide-background-save-witness.swift', import.meta.url).pathname, join(bank, 'witness'));
      identity = { runtimeFlavor: 'tree-only-probe', installedSourceBuild: macDriverBuildInfo(source).build,
        stagedSourceSha256: createHash('sha256').update(await readFile(join(bank, 'main.swift'))).digest('hex'),
        driverBinarySha256: createHash('sha256').update(await readFile(join(bank, 'driver'))).digest('hex'),
        witnessBinarySha256: createHash('sha256').update(await readFile(join(bank, 'witness'))).digest('hex') };
      await check();
      witness = own(join(bank, 'witness'), [bank]); witness.stderr.resume();
      createInterface({ input: witness.stdout }).on('line', line => { const row = JSON.parse(line); pending.get(row.id)?.(row); pending.delete(row.id); });
      await call('preflight');
      const path = join(bank, 'gks2-fixture.txt'); await writeFile(path, 'before\n', { flag: 'wx', mode: 0o600 });
      fixtureOpened = true;
      const opened = await call('open');
      driver = createMacDriverClient({ requiredMethods: ['ping', 'listWindows', 'getAXState', 'personState', 'modifiers', 'pressKey'], prepare: async () => ({ status: 'ready', build: macDriverBuildInfo(source).build,
        spawn: ({ nonce }) => own(join(bank, 'driver'), [], { env: { ...process.env, SLEIGHT_DRIVER_NONCE: nonce } }) }) });
      await driver.ping();
      const state = await driver.request('listWindows', {});
      const windows = state.windows.filter(row => row.pid === opened.pid && row.layer === 0 && row.onScreen === true);
      if (windows.length !== 1) throw Error('FIXTURE_WINDOW_UNCONFIRMED');
      binding = { windowId: windows[0].windowId, processStart: windows[0].processStart };
    },
    async trial(n) {
      const text = `gks2 trial ${n}\n`;
      await check(); await call('edit', { text });
      // Release a neutral Shift on the owned document after AX editing, the
      // known TextEdit save-lock workaround. These posts use Glide too.
      for (const state of ['down', 'up']) { const before = await read(); await act('modifiers', before.readId, [{ keys: ['shift'], state }]); }
      const before = await read(); await call('watch');
      const started = performance.now(); let result, stop;
      try { result = await act('pressKey', before.readId, ['cmd+s']); }
      catch (error) { stop = error.code ?? error.message; }
      let saved = false, saveMs;
      while (!stop && performance.now() - started <= 2000) {
        await check();
        if (await readFile(join(bank, 'gks2-fixture.txt'), 'utf8') === text) { saved = true; saveMs = performance.now() - started; break; }
        await sleep(20);
      }
      // Always collect at least two 20 ms witness samples for a fast save.
      await sleep(45);
      const observed = await call('sample');
      return { saved, saveMs: saveMs ?? performance.now() - started, witness: observed,
        delivery: result?.delivery, focusChanged: result?.focusChanged ?? false, menuFallbackCount: result?.menuFallbackCount, stop };
    },
    async close() {
      clearInterval(ownerWatch); process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
      let clean = true;
      try { await driver?.close(); } catch { clean = false; }
      try { if (fixtureOpened) clean = (await call('close')).confirmed === true && clean; } catch { clean = false; }
      for (const child of [...children]) try { await finish(child); } catch { clean = false; }
      if (clean) await unlock?.();
      return clean;
    },
    async publish(report) { if (!outputOwned) return; report.fixtureBank = bank; report.identity = identity; await writeFile(options.out, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 }); },
  };
}
