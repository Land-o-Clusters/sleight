// Two-phase attended probe. Only main's non-dry setup branch starts live resources.
import { chmodSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, connect } from 'node:net';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { spaceDeliveryPlan, measureSpaceDelivery, spaceReceiver, usableSpaceState, spaceDesktopChanges, engineSpaceClickCode } from './space-delivery.mjs';
import { jsonChild, startGuard, noHold, checkJSONOutput, publishJSON } from './sitting-process.mjs';

export { resolveSpaceClickIndex } from './space-delivery.mjs';

export const setupInstruction = 'Move the RT25 Probe Witness window to another Space (drag it to Desktop 2 in Mission Control), return here, then run phase 2 in a second Terminal tab.';
export function parseSpaceOptions(args) {
  const options = { runtime: 'engine' }, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (seen.has(key)) throw Error('DUPLICATE_OPTION'); seen.add(key);
    if (['--dry-run', '--setup', '--run'].includes(key)) options[key.slice(2)] = true;
    else if (['--session', '--tools', '--out', '--runtime'].includes(key) && args[i + 1] && !args[i + 1].startsWith('--')) options[key.slice(2)] = args[++i];
    else throw Error('INVALID_OPTION');
  }
  spaceDeliveryPlan(options.runtime);
  if (Boolean(options.setup) === Boolean(options.run)) throw Error('EXACTLY_ONE_PHASE_REQUIRED');
  if (!options.session || !options.tools || !options.out) throw Error('SESSION_TOOLS_OUTPUT_REQUIRED');
  for (const name of ['session', 'tools', 'out']) if (resolve(options[name]) !== options[name]) throw Error('ABSOLUTE_PATH_REQUIRED');
  return options;
}
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
function privateDirectory(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid() || realpathSync(path) !== path)
    throw Error('PRIVATE_SESSION_REQUIRED');
}
export function isSpaceRefusal(error) {
  return ['NO_WINDOWS_AVAILABLE', 'IDENTITY_UNVERIFIED'].includes(error?.code) && /another Space|off screen|current Space/i.test(error.message);
}
// Tests use the actual MCP/driver clients with inert stdio children, never input sinks.
export async function createSpaceRuntime({ runtime, guard, signal, witness, server, clientFactory } = {}) {
  const { ROOT } = await import('./runtime-arm.mjs');
  const { WITNESS, sessionApproval } = await import('./runtime-owner-away.mjs');
  if (runtime === 'engine') {
    const makeClient = clientFactory ?? (await import('./double-keys-client.mjs')).probeClient;
    const { benchmarkDecision } = await import('./approve.mjs');
    const client = await makeClient(server ?? { command: join(ROOT, 'plugins/sleight/bin/sleight-mcp'), args: [],
      env: { ...process.env, SLEIGHT_RUNTIME: 'engine', SLEIGHT_HAND: '0', SLEIGHT_CURSOR: '0',
        SLEIGHT_APPROVAL_PROMPT: 'client', SLEIGHT_REMOTE_APPROVALS: '0', BENCH_SUITE: 'real' } },
    { relay: false, signal, detached: true, record: () => {}, approve: params => {
      const answer = sessionApproval(params);
      const decision = benchmarkDecision({ mcp_server_name: 'plugin:sleight:computer', message: params.message,
        requested_schema: params.requestedSchema, mode: params.mode }, { BENCH_SUITE: 'real' });
      if (decision?.hookSpecificOutput?.action !== 'accept' || JSON.stringify(decision.hookSpecificOutput.content) !== JSON.stringify(answer.content)) throw Error('APPROVAL_REFUSED');
      return answer;
    } });
    const receipts = [];
    const evaluate = async (code, kind) => {
      const reply = await guard.engineWindow(() => client.call('js', { code, title: 'Owned off-Space witness', timeout_ms: 30000 }), 'gcs3-' + kind, kind);
      receipts.push(reply.engineReceipt ?? null);
      if (reply.isError) throw Error('ENGINE_CALL_FAILED');
      const text = (reply.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
      if (!text.split('\n').includes('GCS3JSON:{}')) throw Error('ENGINE_REPLY_UNAVAILABLE');
    };
    return { receipts, close: () => client.close(),
      acquire: () => evaluate(`var gcsApp = await cua.getApp(${JSON.stringify(WITNESS.bundle)}); console.log('GCS3JSON:{}');`, 'getApp'),
      action: (method, value) => evaluate(method === 'click'
        ? engineSpaceClickCode('gcsApp', value.id, 'GCS3JSON')
        : `await gcsApp["typeText"](${JSON.stringify(value)}); console.log('GCS3JSON:{}');`, method === 'click' ? 'click' : 'type') };
  }
  const { createMacDriverClient } = await import('../plugins/sleight/lib/mac-driver/client.mjs');
  const { driverProbeAdapter } = await import('./runtime-probe-live.mjs');
  const client = clientFactory ? await clientFactory() : createMacDriverClient();
  const driver = driverProbeAdapter(client, { inputAdmission: true });
  return { receipts: [], close: () => driver.close(),
    acquire: async () => { await driver.preflight(); const r = await driver.acquire({ windowId: String(witness.windowNumber) });
      if (r.window?.pid !== witness.pid) throw Error('IDENTITY_CHANGED'); },
    action: async (method, value) => {
      try { return await guard.engineWindow(async () => { await driver.read(); return driver.act(method, value); }, 'gcs3-glide', method === 'click' ? 'click' : 'type'); }
      catch (error) { if (isSpaceRefusal(error)) return { refused: error.code + ': ' + error.message, delivery: error.delivery, retry: error.retry }; throw error; }
    } };
}

// Phase 1 owns the witness, guard and engine, including their complete cleanup.
export async function runAttendedSession(options, dependencies = {}) {
  const { controller = new AbortController(), print = console.error } = dependencies;
  const hold = dependencies.noHold ?? noHold;
  const { WITNESS, verifyOwnerTerminal, confirmHandsOff } = await import('./runtime-owner-away.mjs');
  const { sourceIdentity } = await import('./runtime-arm.mjs');
  const { readEngine, engineSpan } = await import('./engine-version.mjs');
  const engineRead = dependencies.readEngine ?? (() => readEngine({ app: false }));
  const usableState = dependencies.usableState ?? usableSpaceState;
  await (dependencies.verifyTerminal ?? verifyOwnerTerminal)(join(options.tools, 'guard'), { signal: controller.signal });
  hold(); privateDirectory(options.session); checkJSONOutput(options.out);
  const identity = dependencies.identity ?? sourceIdentity;
  const source = identity(); if (source.sleightDirty !== false) throw Error('CLEAN_SOURCE_REQUIRED');
  const binary = join(options.tools, WITNESS.name + '.app/Contents/MacOS/witness');
  for (const path of [binary, join(options.tools, 'guard')]) {
    if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink() || realpathSync(path) !== path) throw Error('TOOL_UNSAFE');
  }
  const hashes = { witness: digest(binary), guard: digest(join(options.tools, 'guard')) };
  const report = { ...spaceDeliveryPlan(options.runtime), source, tools: hashes, startedAt: new Date().toISOString(), liveTrials: 0, cleanupConfirmed: false,
    measurement: await measureSpaceDelivery({ runtime: options.runtime, state: async () => ({}), check: async () => {} }) };
  let witness, guard, runtime, unlock, baseline, stopped, server, runTimer, setupTimer, activeTask, responseSocket;
  let finished = false, collecting = false, engineStart, extension; const sockets = new Set();
  const verdict = dependencies.reportExit ?? spaceReportExit;
  const stop = code => { stopped ??= code; controller.abort(Error(code)); };
  const interrupt = () => stop('OWNER_STOPPED');
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt); process.on('SIGHUP', interrupt);
  const check = async () => { hold(); controller.signal.throwIfAborted(); await guard.check(); controller.signal.throwIfAborted(); };
  try {
    await dependencies.preflight?.(options, report);
    if (dependencies.lockDuringSetup) {
      const { acquireLiveLock } = await import('./live-lock.mjs');
      unlock = await (dependencies.takeLock ?? acquireLiveLock)(undefined, { signal: controller.signal });
    }
    witness = (dependencies.makeWitness ?? jsonChild)(binary, ['--witness-events', '--max-seconds', dependencies.witnessSeconds ? String(dependencies.witnessSeconds) : dependencies.maximumSeconds ? String(dependencies.maximumSeconds + 660) : '900'], { name: 'witness', detached: true, onFault: error => {
      if (!collecting || error.helper?.code !== 0 || error.helper?.signal) {
        if (error.helper) (report.helperFaults ??= []).push(error.helper);
      }
      if (!collecting) { report.stoppedHelper ??= 'witness'; stop('WITNESS_EXIT'); }
    }, onRecord: row => {
      if (!dependencies.measure && baseline && row.record === 'deliverySnapshot' && (!usableSpaceState(row) || row.pid !== baseline.pid || row.windowNumber !== baseline.windowNumber ||
          spaceDesktopChanges([baseline, row]).length)) stop('DESKTOP_OR_MEMBERSHIP_CHANGED');
    } });
    await witness.wait(r => r.record === 'callback' && r.name === 'fixtureReady', 10000, 0);
    const receiver = spaceReceiver(witness, { wait: sleep });
    report.setupWitness = await receiver.state();
    extension = await dependencies.beforePlacement?.({ witness, receiver, report, options, signal: controller.signal, stop });
    const token = randomUUID(), socketPath = join(options.session, 'control.sock');
    const manifest = { plan: dependencies.plan?.schema ?? spaceDeliveryPlan(options.runtime).schema, token, socketPath, runtime: options.runtime, tools: options.tools, out: options.out, source, hashes };
    publishJSON(join(options.session, 'session.json'), manifest);
    const completed = new Promise((accept, reject) => {
      let used = false;
      server = createServer(socket => {
        sockets.add(socket);
        socket.on('close', () => { sockets.delete(socket); if (socket === responseSocket && !finished) stop('OWNER_STOPPED'); });
        socket.setTimeout(5000, () => socket.destroy()); let bytes = '';
        socket.on('error', () => {});
        socket.on('data', data => {
          bytes += data;
          if (bytes.length > 1024) { socket.destroy(); return; }
          if (!bytes.includes('\n')) return;
          if (socket === responseSocket) return;
          let request; try { request = JSON.parse(bytes); } catch { socket.destroy(); return; }
          if (!request || typeof request !== 'object' || Array.isArray(request) || used || Object.keys(request).sort().join() !== 'op,token' || request.op !== 'run' || request.token !== token) { socket.end('{"error":"SESSION_REFUSED"}\n'); return; }
          used = true; responseSocket = socket; socket.setTimeout(0); clearTimeout(setupTimer);
          activeTask = (async () => {
            if (await (dependencies.confirm ?? confirmHandsOff)({ signal: controller.signal }) !== true) throw Error('OWNER_PERSON_CONFIRMATION_REQUIRED');
            hold(); controller.signal.throwIfAborted();
            if (digest(binary) !== hashes.witness || digest(join(options.tools, 'guard')) !== hashes.guard ||
                JSON.stringify(identity()) !== JSON.stringify(source)) throw Error('SOURCE_OR_TOOLS_CHANGED');
            const initial = await receiver.state(); report.phase2Witness = initial;
            if (!usableState(initial)) {
              report.measurement = await measureSpaceDelivery({ ...receiver, check: async () => {}, state: async () => initial, runtime: options.runtime });
              return;
            }
            const { acquireLiveLock } = await import('./live-lock.mjs');
            unlock ??= await (dependencies.takeLock ?? acquireLiveLock)(undefined, { signal: controller.signal });
            guard = (dependencies.makeGuard ?? startGuard)(join(options.tools, 'guard'), { kind: 'runtime', ownerPresentHandsOff: true, ownerConfirmed: true,
              onStop: stop, childFactory: (...args) => {
                const child = jsonChild(...args);
                return { ...child, call: row => child.call(row.op === 'arm' ? { ...row, attendedWitness: {
                  pid: initial.pid, birth: initial.birth, path: binary, windowNumber: initial.windowNumber } } : row) };
              } });
            await guard.start(); await check(); baseline = await receiver.state();
            if (!usableState(baseline)) throw Error('OFF_SPACE_WITNESS_REQUIRED');
            runTimer = setTimeout(() => stop('TRIAL_DEADLINE'), dependencies.maximumSeconds ? dependencies.maximumSeconds * 1000 : 240000);
            if (options.runtime === 'engine') {
              engineStart = await engineRead();
              if (!engineStart?.version) throw Error('ENGINE_VERSION_UNAVAILABLE');
            }
            runtime = await (dependencies.makeRuntime ?? createSpaceRuntime)({ runtime: options.runtime, guard, signal: controller.signal, witness: initial });
            try { await runtime.acquire(); }
            catch (error) {
              if (options.runtime !== 'glide' || !isSpaceRefusal(error)) throw error;
              report.measurement = await measureSpaceDelivery({ state: async () => ({}), check: async () => {}, runtime: 'glide' });
              for (const t of report.measurement.trials) Object.assign(t, { status: 'refused', refused: error.code + ': ' + error.message });
              return;
            }
            report.measurement = {};
            if (dependencies.measure) await dependencies.measure({ witness, receiver, runtime, guard, extension, report, check, signal: controller.signal });
            else await measureSpaceDelivery({ ...receiver, action: runtime.action, check, runtime: options.runtime, evidence: report.measurement });
            report.runtimeReceipts = runtime.receipts;
          })().then(accept, error => { report.error = stopped ?? error.code ?? error.message; accept(); });
        });
      });
      server.on('error', reject);
      server.listen(socketPath, () => { chmodSync(socketPath, 0o600); print(setupInstruction); });
      setupTimer = setTimeout(() => { stop('SETUP_DEADLINE'); reject(Error('SETUP_DEADLINE')); }, 600000);
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
      if (controller.signal.aborted) reject(controller.signal.reason);
    });
    await completed;
  } catch (error) { report.error = stopped ?? error.code ?? error.message; }
  finally {
    clearTimeout(setupTimer); clearTimeout(runTimer);
    await activeTask;
    baseline = undefined; finished = true; collecting = true; server?.close();
    let clean = report.extensionCleanupUnconfirmed !== true;
    for (const child of [runtime, extension, witness, guard]) try { await child?.close(); } catch { clean = false; }
    report.cleanupConfirmed = clean;
    if (stopped) report.error ??= stopped;
    if (engineStart) {
      report.engine = engineSpan(engineStart, await engineRead());
      if (report.engine.changed) report.error ??= 'ENGINE_CHANGED';
    }
    report.finishedAt = new Date().toISOString();
    if (clean) await unlock?.();
    report.liveTrials = report.measurement?.trials?.filter(t => t.attempted).length ?? 0;
    report.runtimeReceipts = runtime?.receipts ?? [];
    report.guardRecords = guard?.records;
    report.witnessRecords = witness?.records;
    publishJSON(options.out, report);
    responseSocket?.end(JSON.stringify({ exitCode: verdict(report), cleanupConfirmed: report.cleanupConfirmed,
      ...(report.sitting && { decisions: report.sitting.decisions }),
      error: report.error ?? null, trials: report.measurement?.trials?.map(t => ({ id: t.id, outcome: t.outcome, status: t.status,
        desktopChanges: t.desktopChanges, desktopStable: t.desktopStable })) ?? [] }) + '\n');
    for (const socket of sockets) if (socket !== responseSocket) socket.destroy();
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); process.off('SIGHUP', interrupt);
  }
  return report;
}
export function spaceReportExit(report) {
  return !report.error && report.cleanupConfirmed === true && report.measurement?.deliveryMeasured === true &&
    report.measurement.trials.length === 6 && report.measurement.trials.every(t => t.outcome === 'delivered' && t.desktopStable === true) ? 0 : 1;
}
export async function main(args = process.argv.slice(2), dependencies = {}) {
  const options = parseSpaceOptions(args), plan = dependencies.plan ?? spaceDeliveryPlan(options.runtime);
  if (options['dry-run']) { console.log(JSON.stringify({ ...plan, dryRun: true, phase: options.setup ? 1 : 2,
    instruction: dependencies.instruction ?? setupInstruction, apps: 0, capture: 0, locks: 0, input: 0 }, null, 2)); return 0; }
  if (process.platform !== 'darwin' || !process.env.CLAUDE_CONFIG_DIR) throw Error('ISOLATED_MAC_HOST_REQUIRED');
  if (options.setup) {
    const report = await (dependencies.runSession ?? runAttendedSession)(options);
    return (dependencies.reportExit ?? spaceReportExit)(report);
  }
  privateDirectory(options.session);
  const path = join(options.session, 'session.json'), stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 65536) throw Error('SESSION_UNSAFE');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  if (manifest.plan !== plan.schema || manifest.runtime !== options.runtime || manifest.tools !== options.tools || manifest.out !== options.out ||
      manifest.socketPath !== join(options.session, 'control.sock')) throw Error('SESSION_MISMATCH');
  const { promptHandsOff } = await import('./runtime-owner-away.mjs');
  const controller = new AbortController(), interrupt = () => controller.abort(Error('OWNER_STOPPED'));
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  try {
    await promptHandsOff({ tools: options.tools, plannedSeconds: plan.maximumSeconds, signal: controller.signal });
    noHold(); controller.signal.throwIfAborted();
    const reply = await new Promise((accept, reject) => {
      const socket = connect(manifest.socketPath); let bytes = '';
      socket.setTimeout((plan.maximumSeconds + 60) * 1000, () => socket.destroy(Error('SESSION_TIMEOUT')));
      const abort = () => { socket.destroy(controller.signal.reason); };
      controller.signal.addEventListener('abort', abort, { once: true });
      socket.on('connect', () => socket.write(JSON.stringify({ op: 'run', token: manifest.token }) + '\n'));
      socket.on('data', data => { bytes += data; if (bytes.length > 4096) socket.destroy(Error('SESSION_REPLY_INVALID')); });
      socket.on('error', reject); socket.on('end', () => { try { accept(JSON.parse(bytes)); } catch (e) { reject(e); } });
      socket.on('close', () => controller.signal.removeEventListener('abort', abort));
    });
    console.log(JSON.stringify(reply)); return reply.exitCode === 0 ? 0 : 1;
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code; }).catch(error => { console.error(error.code ?? error.message); process.exitCode = 1; });
