import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createMacDriverReader } from './mac-driver/reader.mjs';

const HEALTH_SUPERVISOR = fileURLToPath(new URL('./probe-supervisor.mjs', import.meta.url));

// Each lane dispatches one operation at a time. Its deadline starts at dispatch, so killing a
// timed-out helper cannot interrupt queued work. Probes never share a process with slow queries.
function helperLane(kind, timeoutMs, spawnHelper) {
  let child, active, retiring, nextId = 0, closed = false;
  const queue = [];
  function retire() {
    if (!child) return;
    const old = child; child = undefined;
    // An idle helper is unref'd. Collection must keep the caller alive even after the force
    // timer fires, until libuv has reaped the child and closed its pipes.
    old.ref?.(); old.stdin.ref?.(); old.stdout.ref?.();
    retiring = new Promise(resolve => {
      const force = setTimeout(() => old.kill('SIGKILL'), 2000);
      old.once('close', () => { clearTimeout(force); resolve(); });
    });
    retiring.then(() => { retiring = undefined; pump(); });
    old.stdin.end(); old.kill();
  }
  function finish(reply, replace = false) {
    if (!active) return;
    const request = active; active = undefined;
    clearTimeout(request.timer); request.resolve(reply ?? request.fallback);
    if (replace) retire();
    pump();
  }
  function start() {
    const current = child = spawnHelper(kind);
    current.once('error', () => { if (child === current) finish(undefined, true); });
    current.once('close', () => { if (child === current) { child = undefined; finish(); } });
    current.stdin.on('error', () => { if (child === current) finish(undefined, true); });
    current.unref?.(); current.stdin.unref?.(); current.stdout.unref?.();
    createInterface({ input: current.stdout }).on('line', line => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (child !== current || reply?.id !== active?.id) return;
      delete reply.id; finish(reply);
    });
  }
  function pump() {
    if (closed || active || retiring || !queue.length) return;
    active = queue.shift();
    try {
      if (!child) start();
      active.id = nextId++;
      active.timer = setTimeout(() => finish(active.fallback?.unknownReason
        ? { ...active.fallback, unknownReason: 'deadline' } : undefined, true), active.timeoutMs ?? timeoutMs);
      child.stdin.write(JSON.stringify({ id: active.id, ...active.payload }) + '\n');
    } catch { finish(undefined, true); }
  }
  function request(payload, fallback, requestTimeoutMs) {
    if (closed) return Promise.resolve(fallback);
    return new Promise(resolve => {
      queue.push({ payload, fallback, resolve, timeoutMs: requestTimeoutMs }); pump();
    });
  }
  return { request, close() {
    closed = true;
    for (const item of queue.splice(0)) item.resolve(item.fallback);
    finish(); retire();
    return retiring;
  } };
}

export function spawnAppHealthHelper(kind) {
  return spawn(process.execPath, [HEALTH_SUPERVISOR, kind === 'hand' ? '--hand-session' : '--session'], { stdio: ['pipe', 'pipe', 'ignore'] });
}

// Lazy independent lanes: 2 s probes and hand geometry, 30 s targets and taps. Hand work cannot delay admission.
export function createAppHealthHelper({ timeoutMs = 2000, operationTimeoutMs = 30000,
  spawnHelper = spawnAppHealthHelper, personDriver, personQuiet } = {}) {
  const probe = helperLane('probe', timeoutMs, spawnHelper);
  const target = helperLane('target', operationTimeoutMs, spawnHelper);
  const taps = helperLane('taps', operationTimeoutMs, spawnHelper);
  const hand = helperLane('hand', 2000, spawnHelper);
  // DriverPerson supplies scoped quiet and the listening coverage used by Escape.
  let quietDriver = personDriver, quietClosed = false;
  const ownQuietDriver = spawnHelper === spawnAppHealthHelper && !personDriver;
  const quiet = async observed => {
    if (personQuiet) return { state: { quietSeconds: await personQuiet(observed) } };
    if (!Number.isSafeInteger(observed?.windowNumber) || observed.windowNumber <= 0 || observed.pid <= 0) return undefined;
    if (quietClosed) return undefined;
    if (!quietDriver && ownQuietDriver) quietDriver = createMacDriverReader();
    const driver = quietDriver;
    if (!driver) return undefined;
    const { windows } = await driver.request('listWindows', {});
    const matches = windows.filter(row => row.windowId === String(observed.windowNumber) && row.pid === observed.pid);
    if (matches.length !== 1) return undefined;
    const row = matches[0];
    const state = await driver.request('personState', { windowId: row.windowId, processStart: row.processStart });
    const driverIdentity = row.identityVerified === true && row.bundleId === observed.appId &&
      typeof row.title === 'string' && row.title === observed.title &&
      typeof row.processStart === 'string' && row.processStart.length > 0
      ? { windowId: row.windowId, pid: row.pid, processStart: row.processStart, bundleId: row.bundleId,
        title: row.title, identityVerified: true } : undefined;
    return { state, driverIdentity };
  };
  const quietSeconds = seconds => Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  return {
    probe: (app, { deadlineSeconds = 0.5 } = {}) => probe.request({ app, deadlineSeconds }, { status: 'unknown' },
      deadlineSeconds > 0.5 ? Math.max(timeoutMs, deadlineSeconds * 1000 + 1500) : timeoutMs),
    frontRestore: request => probe.request({ ...request, op: 'front-restore' }, { status: 'unknown' }),
    handLocate: request => hand.request({ op: 'hand-locate', request }, { ok: false }),
    // Leave room for dispatch and IPC beyond the helper's 150 ms metadata deadline.
    windowIdentity: async window => {
      const observed = await target.request({ op: 'window-identity', window },
        { status: 'unknown', ...(window?.closeCount ? { unknownReason: 'helper-error' } : {}) }, window?.closeCount ? 400 : undefined);
      if (observed.status !== 'ok' || !quietDriver && !ownQuietDriver && !personQuiet) return observed;
      try {
        const quietResult = await quiet(observed);
        const state = quietResult?.state;
        return { ...observed, targetQuietSeconds: quietSeconds(state?.quietSeconds),
          escapeQuietSeconds: quietSeconds(state?.escapeQuietSeconds),
          ...quietResult?.driverIdentity ? { driverIdentity: quietResult.driverIdentity } : {} };
      } catch { return { ...observed, targetQuietSeconds: null, escapeQuietSeconds: null }; }
    },
    // On the probe lane with a short deadline: a result waits for it (offscreen-click.mjs).
    elementVisibility: request => probe.request({ ...request, op: 'element-visibility' }, { status: 'unknown' }, 1500),
    target: args => target.request({ op: 'lease-target', app: args.app }, { ok: false,
      error: `Lease-target resolution failed: its helper was unavailable or did not answer within ${operationTimeoutMs / 1000} s. Stop this local action; reading the app again won't help.` }),
    keyboardTaps: async () => { const r = await taps.request({ op: 'keyboard-taps' }, { ok: false }); return r.ok ? r.taps : []; },
    keyboardTapState: () => taps.request({ op: 'keyboard-taps' }, { ok: false, error: 'Keyboard tap scan unavailable' }),
    close: () => {
      quietClosed = true;
      return Promise.all([probe.close(), target.close(), taps.close(), hand.close(),
        Promise.resolve().then(() => quietDriver?.close())]);
    },
  };
}

export function probeAppHealth(app, { deadlineSeconds = 0.5 } = {}) {
  return new Promise(resolve => {
    execFile(process.execPath, [HEALTH_SUPERVISOR, '--once', JSON.stringify(app), JSON.stringify(deadlineSeconds)],
      { timeout: deadlineSeconds * 1000 + 1500, maxBuffer: 4096 }, (error, stdout) => {
        // A process deadline alone cannot attribute a hang to the target app.
        if (error) { resolve({ status: 'unknown' }); return; }
        try { resolve(JSON.parse(stdout)); } catch { resolve({ status: 'unknown' }); }
      });
  });
}

// The current Space is full screen or Split View, and the app has windows that aren't minimized,
// none of them on it (8 of 21 runs failed that way, 2026-10-08). A hidden app's windows are off
// screen too, which isn't this.
export function offSpace(health) {
  return health?.savePanelOnly !== true && health?.fullScreenSpace === true && health.hidden === false && health.onScreen === 0 &&
    health.allWindows - (health.minimized ?? 0) > 0;
}

export function savePanelNote(health) {
  const app = typeof health?.app === 'string' && health.app ? health.app : 'the probed app';
  const pid = Number.isInteger(health?.pid) && health.pid > 0 ? ` (pid ${health.pid})` : '';
  return `sleight: ${app}${pid} has no Accessibility document windows, but macOS still lists "Save Panel Accessory View", a possible orphan Save panel. Ask the user to close the panel with Cancel or Escape if it is visible. If it is hidden or won't close, save any other work, then quit and reopen ${app}. Read the app again afterwards. This observation alone does not identify a helper fault.`;
}

export function offSpaceNote(app) {
  return `sleight: the user is in a full-screen or Split View Space, and none of ${app}'s windows are on it. Clicks and typing still reach the app, but drags fail and reads can time out. Before you drag, or if a read times out, ask the user to show ${app}'s window on the current desktop (leave full screen or Split View), then read it again.`;
}

// The engine times out acquiring an accessory app (LSUIElement) that has no window open, for any
// client: Codex's own computer use got the same timeout on OpenUsage, 2 of 2 (2026-10-11).
export function menuBarOnlyNote(app, menuBarTool) {
  const route = menuBarTool
    ? `Use the menu_bar tool instead: { op: "open", app: "${app}" } clicks its menu bar icon and returns the menu or window it opens, with numbered elements for "choose" or "press".`
    : 'Tell the user the engine cannot drive it.';
  return `sleight: ${app} lives only in the menu bar and has no window open, so the engine can't open it. Don't retry getApp. ${route}`;
}

export function classifyReadFailure({ target, control, read }) {
  if (target?.savePanelOnly === true) return 'app-save-panel';
  if (offSpace(target)) return 'app-off-space';
  if (read?.status === 'responding') {
    if (target?.status === 'timeout') return 'app-hung';
    if (target?.status === 'responding') return target.windows === 0 ? 'app-windows' : 'app-read';
  }
  if (read?.status === 'timeout' && target?.status === 'responding' && target.windows > 0 &&
      control?.status === 'responding' && control.windows > 0) return 'helper-stuck';
  return 'unknown';
}

export async function diagnoseReadFailure(app, control, { probeApp = probeAppHealth, readControl } = {}) {
  const safe = async fn => { try { return await fn(); } catch { return { status: 'unknown' }; } };
  let target = await safe(() => probeApp(app));
  if (target?.status === 'timeout') target = await safe(() => probeApp(app, { deadlineSeconds: 3 }));
  if (target?.savePanelOnly === true) return { kind: 'app-save-panel', target };
  if (offSpace(target)) return { kind: 'app-off-space', target };
  if (!control || !readControl) return { kind: 'unknown', target };
  const other = await safe(() => probeApp(control));
  const read = await safe(() => readControl(control));
  return { kind: classifyReadFailure({ target, control: other, read }), target, other, read, control };
}

export function readFailureAdvice(app, diagnosis = { kind: 'unknown' }) {
  const recovery = 'Stop retrying. sleight will retry by itself with one standalone read every 20 s and resume this app after a successful read.';
  if (diagnosis.kind === 'app-save-panel') return savePanelNote(diagnosis.target);
  if (diagnosis.kind === 'app-off-space') return `${offSpaceNote(app)} ${recovery}`;
  if (diagnosis.kind === 'helper-stuck') return `The SkyComputerUseService read path appears stuck: ${app} and ${diagnosis.control} answer Accessibility, but the control app's engine read also timed out. ${recovery} Tell the user to restart ChatGPT to recover computer use. Restarting ends their Codex sessions; never restart or quit ChatGPT yourself.`;
  if (['app-hung', 'app-windows', 'app-read'].includes(diagnosis.kind)) {
    const reason = diagnosis.kind === 'app-hung' ? 'does not answer Accessibility' : diagnosis.kind === 'app-windows' ? 'has no Accessibility windows' : 'answers Accessibility but its engine reads fail';
    return `${app} ${reason}, while a fresh engine read of ${diagnosis.control} responds. ${recovery} Tell the user to save any unsaved work if possible, then quit and reopen ${app}. The helper answered the control read.`;
  }
  return `Reads of ${app} timed out twice. The app and helper cause was not determined; sleight could not distinguish them with its independent checks. ${recovery} Report the uncertainty to the user. A successful inventory alone does not prove app reads work.`;
}
