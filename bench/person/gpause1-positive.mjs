// Owner-present control. Only this script's scratch window receives driver input.
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { prepareMacDriver } from '../../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../../plugins/sleight/lib/mac-driver/client.mjs';
const args = process.argv.slice(2), selftest = args.includes('--selftest'), dry = args.includes('--dry-run');
if (!selftest && !dry && !args.includes('--owner-present')) throw Error('OWNER_PRESENT_REQUIRED');
const families = ['key', 'click', 'scroll', 'tablet', 'gesture'];
if (dry) { console.log(JSON.stringify({ ownerPresent: true, target: 'owned scratch window only', families, seconds: 60,
  screenshots: 0, cleanup: 'stdin stop for the owned fixture; driver close releases input' })); process.exit(0); }
const root = await mkdtemp(join(tmpdir(), 'sleight-gpause1-positive-'));
let fixture, driver, fixtureExit, fixtureForce;
const cancellation = new AbortController();
const stop = () => cancellation.abort(Error('USER_STOPPED'));
process.once('SIGINT', stop); process.once('SIGTERM', stop);
const compile = (file, argv) => new Promise((resolve, reject) => {
  const child = spawn(file, argv, { stdio: 'inherit' });
  const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
  child.once('error', error => { clearTimeout(timer); reject(error); });
  child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(Error(`child exit ${code}`)); });
});
try {
  const app = join(root, 'GPAUSE1 Fixture.app'), contents = join(app, 'Contents');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await writeFile(join(contents, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>org.sleight.GPAUSE1fixture</string><key>CFBundleExecutable</key><string>fixture</string><key>CFBundleName</key><string>GPAUSE1 Fixture</string></dict></plist>');
  const binary = join(contents, 'MacOS/fixture');
  await compile('/usr/bin/xcrun', ['swiftc', '-module-cache-path', join(root, 'modules'),
    join(dirname(fileURLToPath(import.meta.url)), 'gpause1-positive.swift'), '-o', binary]);
  if (selftest) await compile(binary, ['--selftest']);
  else {
    fixture = spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] });
    fixtureExit = new Promise(resolve => fixture.once('exit', resolve));
    fixture.stdin.on('error', () => cancellation.abort(Error('FIXTURE_EXITED')));
    const physical = [], pauses = [];
    let ready;
    const readyResult = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('FIXTURE_READY_TIMEOUT')), 5000);
      ready = row => { if (row.ready === fixture.pid) { clearTimeout(timer); resolve(); } };
      fixture.once('error', error => { clearTimeout(timer); reject(error); });
    });
    createInterface({ input: fixture.stdout }).on('line', line => {
      const row = JSON.parse(line); ready(row); if (families.includes(row.family) && physical.length < 4096) physical.push(row);
    });
    await readyResult;
    driver = createMacDriverClient({ prepare: async () => {
      const host = await prepareMacDriver();
      return { ...host, spawn(options) { const child = host.spawn(options); fixture.stdin.write(String(child.pid) + '\n'); return child; } };
    } });
    const health = await driver.request('health', {});
    if (health.accessibility !== true) throw Error('EXISTING_ACCESSIBILITY_GRANT_REQUIRED');
    const state = await driver.request('listWindows', {});
    const windows = state.windows.filter(window => window.pid === fixture.pid);
    if (windows.length !== 1) throw Error('FIXTURE_WINDOW_IDENTITY_UNPROVED');
    const window = windows[0], binding = { windowId: window.windowId, processStart: window.processStart };
    console.error('Use only the GPAUSE1 scratch window. During each named interval, give one physical event from that family, then release it. No personal document is involved.');
    const began = Date.now();
    while (Date.now() - began < 60000) {
      cancellation.signal.throwIfAborted();
      if (fixture.exitCode !== null) throw Error('FIXTURE_EXITED');
      const family = families[Math.min(4, Math.floor((Date.now() - began) / 12000))];
      console.error('Person control: ' + family);
      const read = await driver.request('getAXState', binding);
      const row = Number(/^\s*(\d+) button Pulse(?:,|$)/m.exec(read.text)?.[1]);
      if (!Number.isSafeInteger(row)) throw Error('FIXTURE_BUTTON_UNPROVED');
      const person = await driver.request('personState', binding);
      if (person.inputSource !== 'session tap') throw Error('SESSION_TAP_REQUIRED_FOR_FIVE_FAMILY_CONTROL');
      const start = Date.now();
      const result = await driver.request('click', { ...binding, readId: read.readId, personToken: person.token, args: [row], read: 'none' }, { beforeInput: async () => cancellation.signal.throwIfAborted(), checkActive: () => cancellation.signal.throwIfAborted() });
      if (result.personPaused || result.waitedForPersonMs > 0) pauses.push({ start, end: Date.now(), waitedMs: result.waitedForPersonMs ?? 0, paused: result.personPaused === true });
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const controls = Object.fromEntries(families.map(family => [family, physical.some(event => event.family === family &&
      pauses.some(pause => event.at >= pause.start - 500 && event.at <= pause.end))]));
    console.log(JSON.stringify({ ownerPresent: true, controls, pauses, screenshots: 0, physicalEvents: physical.length }));
    if (Object.values(controls).some(value => !value)) process.exitCode = 1;
  }
} finally {
  await driver?.close();
  if (fixture && fixture.exitCode === null) {
    fixtureForce = setTimeout(() => fixture.kill('SIGKILL'), 2000);
    fixture.stdin.end('stop\n'); await fixtureExit; clearTimeout(fixtureForce);
  }
  await rm(root, { recursive: true, force: true });
  process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
}
