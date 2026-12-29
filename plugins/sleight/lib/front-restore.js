// Standalone JXA helpers share this read (checked by presence-clocks). Quartz HID answers unless it is stuck: over 5 s
// older than both HIDIdleTime and the session. sleight's typing restarts HIDIdleTime but not the session, and other
// software's posts do the opposite (live, 2026-12-22), so a stuck Mac takes the older of the two.
function deviceIdleSeconds(type = 0xFFFFFFFF) {
  const age = (state, of = 0xFFFFFFFF) => $.CGEventSourceSecondsSinceLastEventType(state, of);
  const hid = age(1), session = age(0), own = type === 0xFFFFFFFF ? hid : age(1, type);
  const seen = type === 0xFFFFFFFF ? session : age(0, type);
  let device; // left unread, the answer is 0: input now
  try {
    ObjC.import('IOKit');
    const service = $.IOServiceGetMatchingService(0, $.IOServiceMatching('IOHIDSystem'));
    if (service) try { device = (ObjC.unwrap($.IORegistryEntryCreateCFProperty(service, $('HIDIdleTime'), null, 0)) ?? NaN) / 1e9; }
    finally { $.IOObjectRelease(service); }
  } catch (_) {}
  if (![hid, session, device, own, seen].every(n => Number.isFinite(n) && n >= 0)) return 0;
  return hid > session + 5 && hid > device + 5 ? Math.max(device, seen) : own;
}

// Only clicks choose the newly opened app.
function clickAge() { return Math.min(...[1, 3, 25].map(type => deviceIdleSeconds(type))); }
function frontRestoreController(io) {
  const calls = new Map();
  const identity = app => app && typeof app.bundleId === 'string' && app.bundleId &&
    Number.isInteger(app.pid) && app.pid > 0;
  const same = (a, b) => identity(a) && identity(b) && a.pid === b.pid && a.bundleId === b.bundleId;
  const quiet = (state, call) => Number.isFinite(state.time) && Number.isFinite(state.idleSeconds) &&
    state.time >= call.started && state.time - call.started < 600 && state.idleSeconds >= state.time - call.started;
  return request => {
    if (request.action === 'begin') {
      if (typeof request.selector !== 'string' || !request.selector) return {};
      const state = io.observe(request.selector);
      if (!identity(state.front) || state.targets?.length !== 0 || !Number.isFinite(state.time) ||
          !Number.isFinite(state.idleSeconds)) return {};
      // Bound abandoned calls, including calls interrupted before an engine reply.
      if (calls.size >= 128) calls.delete(calls.keys().next().value);
      const token = io.token();
      calls.set(token, { selector: request.selector, previous: { ...state.front }, started: state.time, armed: false });
      return { token };
    }
    const call = calls.get(request.token);
    if (!call) return { armed: false, restored: false };
    if (request.action === 'arm') {
      const state = io.observe(call.selector, call.previous);
      if (call.armed || !same(state.front, call.previous) || state.targets?.length !== 0 || !quiet(state, call)) {
        calls.delete(request.token); return { armed: false };
      }
      call.armed = true;
      return { armed: true };
    }
    // Consume before checking or activating, so even an activation failure cannot retry.
    calls.delete(request.token);
    if (request.action !== 'finish' || request.success !== true || !call.armed) return { restored: false };
    const state = io.observe(call.selector, call.previous), target = state.targets?.[0];
    if (state.targets?.length !== 1 || !same(state.front, target) || !same(state.previous, call.previous) ||
        !identity(target) || target.bundleId === call.previous.bundleId || target.pid === call.previous.pid ||
        !quiet(state, call)) return { restored: false };
    if (!io.activate(call.previous)) return { restored: false };
    return { restored: true, ...call.previous };
  };
}

let frontRestoreNative;
function run(request) {
  const info = app => !app || app.isNil() || app.terminated ? undefined : {
    bundleId: ObjC.unwrap(app.bundleIdentifier), pid: Number(app.processIdentifier), app: ObjC.unwrap(app.localizedName),
  };
  if (!frontRestoreNative) frontRestoreNative = frontRestoreController({
    token: () => ObjC.unwrap($.NSUUID.UUID.UUIDString),
    observe: (selector, previous) => {
      // Start the interval before reading focus, so input during that observation counts too.
      const time = Number($.NSProcessInfo.processInfo.systemUptime);
      return {
        time, front: info($.NSWorkspace.sharedWorkspace.frontmostApplication),
        targets: matchingApps($.NSWorkspace.sharedWorkspace.runningApplications, selector).map(info),
        previous: previous && info($.NSRunningApplication.runningApplicationWithProcessIdentifier(previous.pid)),
        // HID system state observes real input without an event tap or a new permission request.
        // Only clicks count: a click can choose the launched app, while typing during a launch is
        // what this restore protects (left, right and other mouse down).
        idleSeconds: clickAge(),
      };
    },
    activate: previous => {
      const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(previous.pid), current = info(app);
      if (current?.bundleId !== previous.bundleId || current.pid !== previous.pid || !app.activateWithOptions(0)) return false;
      // Activation can land a few run-loop turns later; confirm it for up to 100 ms.
      for (let waited = 0; waited < 100; waited += 10) {
        $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.01));
        const front = info($.NSWorkspace.sharedWorkspace.frontmostApplication);
        if (front?.bundleId === previous.bundleId && front.pid === previous.pid) return true;
      }
      return false;
    },
  });
  return frontRestoreNative(request);
}
