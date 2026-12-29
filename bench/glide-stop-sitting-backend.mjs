// Live only. The runner owns every child, window and temporary settings folder.
import { mkdtemp, mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireLiveLock } from './live-lock.mjs';
import { macDriverSource, macDriverBuildInfo } from '../plugins/sleight/lib/mac-driver/build.mjs';
import { createMacDriverClient } from '../plugins/sleight/lib/mac-driver/client.mjs';
import { createHandClient } from '../plugins/sleight/lib/hand/client.mjs';
import { helperSettingsFlags } from '../plugins/sleight/lib/direct-browser/host-cache.mjs';
import { prepareOwnRuntimeHost, runOwnRuntime } from '../plugins/sleight/lib/runtime-select.mjs';
import { PreapprovedApps } from '../plugins/sleight/lib/preapproved.mjs';
import { GLIDE_STOP_SESSION_NOTICE, GLIDE_STOP_PERSON_NOTICE } from '../plugins/sleight/lib/mac-driver/errors.mjs';
import { stopRecoveryNoMod } from '../plugins/sleight/hooks/stop-notice.mjs';
import { validateStopOutput } from './glide-stop-sitting.mjs';
import { readConsentHostSource } from './consent-host-source.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function instrumentStopHost(source) {
  const anchor = 'personActivation(event, in: window, keyboard: false, consent: true) else { return }\n        stop()';
  if (source.split(anchor).length !== 2) throw Error('STOP_WITNESS_ANCHOR_CHANGED');
  // Observe after the real hardware/person guard. No manufactured Stop or input.
  return source.replace(anchor, anchor.replace('        stop()', '        gvs1PersonStop(event.timestamp)\n        stop()')) + `
func gvs1PersonStop(_ timestamp: Double) {
    let at = (Date().timeIntervalSince1970 - (ProcessInfo.processInfo.systemUptime - timestamp)) * 1000
    if let data = try? JSONSerialization.data(withJSONObject: ["event": "gvs1-person-stop", "at": at]) {
        FileHandle.standardError.write(data + Data([10]))
    }
}
`;
}

export function fixtureEvidence(snapshot, stopAt) {
  const missing = () => { throw Error('FIXTURE_EVIDENCE_MISSING'); };
  if (!snapshot || snapshot.overflow !== false || !Number.isInteger(snapshot.inputs) || snapshot.inputs < 1 ||
      ![snapshot.buttons, snapshot.keys, snapshot.modifiers].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isFinite(stopAt) || !Number.isFinite(snapshot.observedAt) || snapshot.observedAt < stopAt + 600 ||
      !Array.isArray(snapshot.records) || snapshot.records.length > 65536) missing();
  let last = -Infinity, inputs = 0, lastInputAt, lateInput = 0;
  for (const record of snapshot.records) {
    if (!Number.isFinite(record.at) || record.at < last || record.at > snapshot.observedAt ||
        typeof record.release !== 'boolean') missing();
    last = record.at;
    if (!record.release) { inputs++; lastInputAt = record.at; if (record.at > stopAt + 500) lateInput++; }
  }
  if (inputs !== snapshot.inputs || lastInputAt !== snapshot.lastInputAt) missing();
  const codes = (values, max) => Array.isArray(values) && new Set(values).size === values.length &&
    values.every(n => Number.isInteger(n) && n >= 0 && n <= max);
  if (!codes(snapshot.usedKeys, 127) || !snapshot.usedKeys.includes(0) || !codes(snapshot.usedButtons, 31) ||
      !Array.isArray(snapshot.system) || snapshot.system.length !== 2) missing();
  let systemKeys = 0, systemButtons = 0;
  for (const source of ['hid', 'combined']) {
    const state = snapshot.system.filter(row => row.source === source);
    if (state.length !== 1) missing();
    for (const [kind, used] of [['keys', snapshot.usedKeys], ['buttons', snapshot.usedButtons]]) {
      const rows = state[0][kind];
      if (!Array.isArray(rows) || rows.length !== used.length || !codes(rows.map(row => row.code), kind === 'keys' ? 127 : 31) ||
          !used.every(code => rows.some(row => row.code === code && typeof row.down === 'boolean'))) missing();
      const down = rows.filter(row => row.down).length;
      if (kind === 'keys') systemKeys += down; else systemButtons += down;
    }
  }
  return { buttons: snapshot.buttons, keys: snapshot.keys, modifiers: snapshot.modifiers,
    systemKeys, systemButtons, system: snapshot.system, lastInputAt,
    elapsedMs: lastInputAt - stopAt, lateInput, observedAt: snapshot.observedAt };
}

export function ownedCaptureImage(captured, expected) {
  const image = captured?.screenshot;
  if (!expected || captured?.window?.pid !== expected.pid ||
      String(captured.window.windowId) !== String(expected.windowId) || captured.window.processStart !== expected.processStart ||
      captured.capture?.status !== 'ok' || !captured.capture.note?.includes(' window picture ') ||
      !image || !['image/png', 'image/jpeg'].includes(image.mimeType) || typeof image.data !== 'string' ||
      !(captured.capture.bytes > 0) || Buffer.from(image.data, 'base64').length !== captured.capture.bytes)
    throw Error('OWNED_WINDOW_CAPTURE_MISSING');
  return image;
}

export async function createStopSittingBackend(options, {
  spawnNative = spawn, lock = acquireLiveLock, wait = sleep, clock = Date.now, temporaryRoot = tmpdir(),
  terminal = process.stdin, print = text => process.stderr.write(text + '\n'),
} = {}) {
  let bank, output, unlocked, fixture, host, runtime, captureDriver, cancelled = false, ready, trial, serial = 0, closed;
  const children = new Set(), compiling = new Set(), history = [], pending = new Map(), fixturePending = new Map();
  const cancellation = new AbortController();
  let input, wire;
  const readers = new Set();
  const interrupt = () => {
    cancelled = true; cancellation.abort(Error('CANCELLED'));
    void runtime?.runtime.safety.interrupt();
    for (const child of compiling) child.kill('SIGINT');
  };
  const check = async () => { if (cancelled) throw Error('CANCELLED'); };
  const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  };
  async function bounded(promise, ms, code, collecting = false) {
    let timer, abort;
    try {
      if (!collecting) cancellation.signal.throwIfAborted();
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(code)), ms);
        if (!collecting) {
          abort = () => reject(cancellation.signal.reason);
          cancellation.signal.addEventListener('abort', abort, { once: true });
        }
      })]);
    } finally { clearTimeout(timer); if (abort) cancellation.signal.removeEventListener('abort', abort); }
  }
  function own(command, args, extra = {}) {
    const child = spawnNative(command, args, { cwd: root, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, HOME: join(bank, 'home'), CFFIXED_USER_HOME: join(bank, 'home'),
        CLAUDE_CONFIG_DIR: join(bank, 'claude'), SLEIGHT_IDLE_TURN_END_MS: '0' }, ...extra });
    child.collected = new Promise(done => child.once('close', (code, signal) => {
      children.delete(child); done({ code, signal });
    }));
    child.on('error', () => {}); child.stdin?.on('error', () => {});
    children.add(child); return child;
  }
  function lines(stream, listener) {
    const reader = createInterface({ input: stream }); readers.add(reader);
    reader.on('line', line => {
      if (line.length > 1048576) return;
      try { listener(JSON.parse(line)); } catch { /* Fixed diagnostic frames only. */ }
    });
    return reader;
  }
  async function command(command, args) {
    await check();
    const child = own(command, args); let stderr = '';
    compiling.add(child);
    child.stdout.resume(); child.stderr.on('data', data => { if (stderr.length < 8192) stderr += data; }); child.stdin.end();
    const timeout = setTimeout(() => child.kill('SIGKILL'), 600000);
    try {
      const status = await child.collected;
      if (status.code !== 0) throw Error('CHILD_FAILED ' + JSON.stringify({ command, ...status, stderr }));
      await check();
    } finally { clearTimeout(timeout); compiling.delete(child); }
  }
  async function finish(child) {
    if (!children.has(child)) return true;
    child.stdin?.end();
    const soft = setTimeout(() => child.kill('SIGTERM'), 1500);
    const hard = setTimeout(() => child.kill('SIGKILL'), 2500);
    try { await bounded(child.collected, 5000, 'CHILD_COLLECTION_UNCONFIRMED', true); return true; }
    finally { clearTimeout(soft); clearTimeout(hard); }
  }
  function request(method, params, timeout = 35000) {
    const id = ++serial, wait = deferred(); pending.set(id, wait);
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return bounded(wait.promise, timeout, 'RUNTIME_TIMEOUT').finally(() => pending.delete(id));
  }
  const call = code => request('tools/call', { name: 'js', arguments: { code, timeout_ms: 30000 } });
  function fixtureRequest(op, extra = {}) {
    const id = ++serial, wait = deferred(); fixturePending.set(id, wait);
    fixture.stdin.write(JSON.stringify({ id, op, ...extra }) + '\n');
    return bounded(wait.promise, 2000, 'FIXTURE_TIMEOUT').finally(() => fixturePending.delete(id));
  }
  const authenticate = () => {
    if (trial?.callback && trial.witness) trial.person.resolve({ person: true, at: trial.witness });
  };
  const backend = {
    trials: history,
    async start() {
      if (!options['--owner-present']) throw Error('OWNER_PRESENT_REQUIRED');
      if (process.platform !== 'darwin') throw Error('MACOS_REQUIRED');
      // Do not create any state until the owner-present flag and private output are valid.
      output = await validateStopOutput(options['--out']);
      await mkdir(output, { mode: 0o700 });
      bank = await mkdtemp(join(temporaryRoot, 'sleight-gvs1-'));
      for (const name of ['home', 'claude']) await mkdir(join(bank, name), { mode: 0o700 });
      unlocked = await lock();
      process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
      print('Attended Stop sitting: 10 trials. Leave the fixture alone. Click the sleight Stop control only when prompted.');
      const driverSource = macDriverSource(), buildInfo = macDriverBuildInfo(driverSource);
      const originalHost = readConsentHostSource();
      const sealed = await readFile(join(root, 'plugins/sleight/lib/mac-driver/native/SealedSettings.swift'), 'utf8');
      const observedHost = instrumentStopHost(originalHost);
      backend.identity = { driver: buildInfo, hostSource: hash(originalHost), observedHostSource: hash(observedHost),
        hostDifference: 'one diagnostic after the unchanged physical-click guard',
        clock: 'host click uptime bridged to epoch ms; fixture delivery and parent reply use epoch ms',
        fixtureSource: hash(await readFile(join(root, 'bench/fixtures/glide-stop-app.swift'))) };
      await writeFile(join(bank, 'engine.swift'), driverSource, { mode: 0o600 });
      await writeFile(join(bank, 'host.swift'), sealed + '\n' + observedHost, { mode: 0o600 });
      for (const [source, binary, flags] of [[join(bank, 'engine.swift'), 'engine', []],
        [join(bank, 'host.swift'), 'stop-host', helperSettingsFlags(true)],
        [join(root, 'bench/fixtures/glide-stop-app.swift'), 'fixture', []]]) {
        await command('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(bank, 'modules'),
          ...flags, source, '-o', join(bank, binary)]);
      }
      const bundle = 'org.sleight.gvs1.fixture', app = join(bank, 'GVS1.app'), mac = join(app, 'Contents/MacOS');
      await mkdir(mac, { recursive: true }); await copyFile(join(bank, 'fixture'), join(mac, 'fixture'));
      await writeFile(join(app, 'Contents/Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${bundle}</string><key>CFBundleName</key><string>GVS1 Stop fixture</string><key>CFBundleExecutable</key><string>fixture</string></dict></plist>`);
      await command('/usr/bin/codesign', ['--force', '--sign', '-', app]);
      const fixtureReady = deferred();
      fixture = own(join(mac, 'fixture'), []); fixture.stderr.resume();
      lines(fixture.stdout, value => {
        if (value.event === 'ready') { ready = value; fixtureReady.resolve(value); }
        if (value.event === 'input' && value.release === false) trial?.began.resolve(true);
        fixturePending.get(value.id)?.resolve(value);
      });
      await bounded(fixtureReady.promise, 5000, 'FIXTURE_NOT_READY');
      if (ready.pid !== fixture.pid || !Number.isSafeInteger(ready.windowId) || ready.windowId < 1) throw Error('FIXTURE_IDENTITY_MISMATCH');
      const driverReceipt = observeAction => ({ status: 'ready', build: buildInfo.build, spawn: ({ nonce, actionEvents, geometryEvents }) => {
        const child = own(join(bank, 'engine'), [], { env: { ...process.env, HOME: join(bank, 'home'),
          CFFIXED_USER_HOME: join(bank, 'home'), SLEIGHT_DRIVER_NONCE: nonce,
          ...actionEvents ? { SLEIGHT_DRIVER_EVENTS: '1' } : {}, ...geometryEvents ? { SLEIGHT_DRIVER_GEOMETRY: '1' } : {} },
        stdio: ['pipe', 'pipe', 'pipe', ...geometryEvents ? ['pipe', 'pipe'] : actionEvents ? ['pipe'] : []] });
        if (observeAction) lines(child.stdout, value => { if (trial && value.error?.code) trial.driverError = value.error; });
        return child;
      } });
      // A separate read-only client can capture the exact fixture window while
      // the action queue is busy and the real Stop panel is on screen.
      captureDriver = createMacDriverClient({ prepare: async () => driverReceipt(false) });
      backend.openRuntime = async () => {
      input = new PassThrough(); wire = new PassThrough();
      const signals = new EventEmitter();
      host = createHandClient({ setting: () => ({ enabled: false }), permissions: null, usage: null,
        watch: () => undefined, built: () => true, env: { ...process.env, HOME: join(bank, 'home') },
        prepare: async () => ({ status: 'ready', spawn: () => {
          const child = own(join(bank, 'stop-host'), ['--hand', '--capture=hidden', '--consent'],
            { stdio: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'] });
          lines(child.stderr, value => {
            if (trial && value.event === 'gvs1-person-stop' && Number.isFinite(value.at) && !trial.witness) {
              trial.witness = value.at; authenticate();
            }
          });
          return child;
        } }) });
      const stopControl = {
        get pid() { return host.pid; }, get enabled() { return false; }, close: () => host.close(),
        beginGlideStop: async (window, stop) => {
          if (window.pid !== fixture.pid || String(window.windowId) !== String(ready.windowId)) throw Error('FOREIGN_STOP_TARGET');
          trial.window = { windowId: String(window.windowId), processStart: window.processStart };
          const end = await host.beginGlideStop(window, () => { trial.callback = true; authenticate(); stop(); });
          if (end.controlUnavailable) { end(); throw Error('STOP_CONTROL_UNAVAILABLE'); }
          return end;
        },
      };
      const list = new PreapprovedApps({ version: 1, apps: [] });
      lines(wire, value => pending.get(value.id)?.resolve(value));
      const prepared = await prepareOwnRuntimeHost({ driverOptions: { prepare: async () => driverReceipt(true) } });
      runtime = await runOwnRuntime({ ...prepared, input, output: wire, signals, leaseDirectory: join(bank, 'leases'),
        policy: (id, _chain, _title, context) => ({ allow: id === bundle && context?.app?.pid === fixture.pid }),
        ancestry: () => [{ pid: process.pid, path: process.execPath }], targetParents: () => [1], ownHostPid: () => false,
        permissions: { app() {}, page() {}, sitesLimited: () => false },
        approvalStorage: { load: () => list, live: () => ({ list: () => [], allows: () => false, launchTeam: () => undefined }),
          add() { throw Error('PERSISTENT_APPROVAL_FORBIDDEN'); } },
        // Only this disposable fixture pid is admitted by policy above.
        ask: async () => 'accept', grantAudit: () => {}, logging: () => ({ trace: undefined }),
        replOptions: { environment: () => ({}) }, relayOptions: { runtimeHandClient: stopControl, idleTurnEndMs: 0,
          onStopReported: report => trial?.collected.resolve(report) } });
      await request('initialize', { clientInfo: { name: 'gvs1-attended-fixture', version: '1' }, capabilities: {} });
      };
      backend.bundle = bundle;
    }, check,
    async resetPrompt() {
      await check();
      // A human explicitly starts every trial with Return, including the first.
      {
        if (!terminal.isTTY) throw Error('ATTENDED_TERMINAL_REQUIRED');
        print(`Trial ${history.length} recorded. Press Return for trial ${history.length + 1}, or Ctrl-C to end.`);
        const reader = createInterface({ input: terminal, terminal: false });
        try { await bounded(new Promise(done => reader.once('line', done)), 300000, 'NEXT_TRIAL_NOT_STARTED'); }
        finally { reader.close(); }
      }
      await check();
      // The real relay deliberately latches non-mod sessions after Stop. A
      // physical Return starts a fresh session; never imitate mod attribution or
      // clear only one layer's latch through the driver's private reset method.
      if (runtime) {
        await runtime.close(); runtime = undefined; host.close(); host = undefined;
        // Runtime.close and host.close collect their own engine and host. The
        // separate capture client remains alive until the end of the sitting.
      }
      input?.destroy(); wire?.destroy();
      const state = await fixtureRequest('reset');
      if (state.buttons !== 0 || state.keys !== 0 || state.modifiers !== 0 || state.inputs !== 0) throw Error('HELD_INPUT_BEFORE_TRIAL');
      trial = { began: deferred(), person: deferred(), collected: deferred(), callback: false };
      await backend.openRuntime();
      const acquired = await call(`var gvs1App = await cua.getApp(${JSON.stringify(backend.bundle)}, {launch:false}); await gvs1App.getAXState();`);
      if (acquired.error || acquired.result?.isError) throw Error('FIXTURE_ACQUISITION_FAILED', { cause: acquired });
    },
    async begin(plan) {
      await check(); trial.driverError = undefined;
      const action = call(`await gvs1App.typeText(${JSON.stringify('s'.repeat(plan.characters))});`);
      const settled = action.then(reply => {
        trial.terminalAt = clock(); trial.finished = true;
        if (reply.result?.isError !== true || trial.driverError?.code !== 'USER_STOPPED')
          throw Error('ACTION_DID_NOT_RETURN_USER_STOPPED', { cause: reply });
        throw Object.assign(Error('USER_STOPPED'), trial.driverError);
      });
      settled.catch(() => {}); // Keep early completion handled while waiting for the person's click.
      trial.result = settled;
      await bounded(Promise.race([trial.began.promise, settled]), 15000, 'NO_INPUT_BEFORE_STOP');
      const captured = await captureDriver.request('getScreenshot', trial.window);
      const image = ownedCaptureImage(captured, { ...trial.window, pid: fixture.pid });
      await writeFile(join(output, `trial-${history.length + 1}.${image.mimeType === 'image/png' ? 'png' : 'jpg'}`),
        Buffer.from(image.data, 'base64'), { mode: 0o600, flag: 'wx' });
      trial.captureEvidence = 'owned-window-only; Stop presence is not checked';
      if (trial.finished) throw Error('ACTION_ENDED_BEFORE_OWNER_CUE');
      print(`Trial ${history.length + 1}/10: typing has started. Click Stop in sleight NOW.`);
      return { result: settled };
    },
    async personStop() {
      // stderr and stdout are independent pipes. A valid stopped reply can arrive
      // before the host's click timestamp; it cannot substitute for that timestamp.
      const unexpectedEnd = trial.result.catch(error => {
        if (error.code === 'USER_STOPPED') return trial.person.promise;
        throw error;
      });
      return bounded(Promise.race([trial.person.promise, unexpectedEnd]), 30000, 'PERSON_STOP_NOT_OBSERVED');
    },
    now: () => trial.terminalAt,
    async held() {
      await check();
      await wait(600); // Observe late non-release input beyond the 500 ms bar.
      const snapshot = await fixtureRequest('snapshot', { stopAt: trial.witness });
      const evidence = fixtureEvidence(snapshot, trial.witness);
      // The action reply can precede engine collection. Wait for that receipt
      // before checking the session latch; a transient closing refusal is not proof.
      const collected = await bounded(trial.collected.promise, 15000, 'STOP_COLLECTION_NOT_REPORTED');
      if (!['exited and collected', 'cut off and collected'].includes(collected.engine) ||
          collected.leases !== 'released and checked') throw Error('STOP_COLLECTION_UNCONFIRMED');
      // This call must be refused by the session latch before the real client sends it.
      const refused = await call('await gvs1App.typeText("x");');
      const text = refused.result?.content?.filter(row => row.type === 'text').map(row => row.text).join('\n') ?? '';
      const afterLatch = await fixtureRequest('snapshot', { stopAt: trial.witness });
      const finalEvidence = fixtureEvidence(afterLatch, trial.witness);
      for (const key of ['buttons', 'keys', 'modifiers', 'systemKeys', 'systemButtons', 'lateInput'])
        finalEvidence[key] = Math.max(evidence[key], finalEvidence[key]);
      const result = { ...finalEvidence, captureEvidence: trial.captureEvidence,
        latched: refused.result?.isError === true &&
          // This bench is a named client without the mod, so it hears the last one.
          [GLIDE_STOP_SESSION_NOTICE, GLIDE_STOP_PERSON_NOTICE, stopRecoveryNoMod].some(notice => text.includes(notice)) &&
          snapshot.inputs === afterLatch.inputs };
      history.push({ index: history.length, code: trial.driverError.code, next: trial.driverError.next,
        replyMs: trial.terminalAt - trial.witness, ...evidence, ...result, systemSamples: [snapshot.system, afterLatch.system] });
      await writeFile(join(output, 'progress.json'), JSON.stringify({ trials: history, identity: backend.identity }, null, 2) + '\n', { mode: 0o600 });
      return result;
    },
    close() {
      return closed ??= (async () => {
        cancelled = true;
        let clean = true;
        try { await runtime?.close(); } catch { clean = false; }
        try { await captureDriver?.close(); } catch { clean = false; }
        try { host?.close(); } catch { clean = false; }
        for (const child of [...children]) try { await finish(child); } catch { clean = false; }
        for (const reader of readers) reader.close();
        input?.destroy(); wire?.destroy();
        process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
        if (children.size) clean = false;
        if (clean) { try { await unlocked?.(); } catch { clean = false; } }
        return clean;
      })();
    },
    async publish(report) {
      // A failure before output creation has no bank to publish into.
      if (output && bank) await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, identity: backend.identity,
        bank, ownedChildrenRemaining: children.size,
        inputWitness: 'NSEvent delivery to the owned fixture only; every delivered event timestamped; release events excluded from latency',
        scope: '10 long typeText actions; drag, pressKey and compound are not measured' }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    },
  };
  return backend;
}
