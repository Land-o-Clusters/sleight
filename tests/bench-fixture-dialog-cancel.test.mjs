import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from 'node:process';
import { openFixture, closeFixtures } from '../bench/real-fixture.mjs';
import { executeRealTask } from '../bench/real-run.mjs';
import { classify, slotFacts } from '../bench/release-ab/v200/slot.mjs';

function fixture({ launched = true, buttons = ['Delete', 'New...', 'Modify...', 'Organizer...', 'Apply', 'Cancel'],
  role = 'AXWindow', subrole = 'AXDialog', name = 'Style', sheet = false, mutation, bridgeMs = 0 } = {}) {
  // E5 2026-11-12, gpause1-native-e5 Word memo/brief: Style AXDialog and
  // these six button names. The OK-only alert text is from the same cleanup.
  const presses = [], events = [], applications = [];
  let open = true, started = 5, time = 0;
  const process = { processIdentifier: 42, bundleIdentifier: 'com.microsoft.Word',
    get launchDate() { return { isNil: () => false, timeIntervalSince1970: started }; } };
  const cost = value => { time += bridgeMs; return value; };
  const controls = buttons.map(label => ({ role: () => cost('AXButton'), name: () => cost(label),
    uiElements: () => cost([]), click() { presses.push(label); if (label === 'Cancel' || label === 'OK') open = false; } }));
  const dialog = { role: () => cost(sheet ? 'AXSheet' : role), subrole: () => cost(subrole), name: () => cost(name),
    uiElements: () => cost(controls), sheets: () => [] };
  dialog.buttons = { byName: label => {
    assert.equal(label, 'Cancel');
    return dialog.uiElements().find(control => control.name() === label);
  } };
  const document = { role: () => 'AXWindow', subrole: () => 'AXStandardWindow', name: () => 'Report-nonce',
    uiElements: () => open && sheet ? [dialog] : [], sheets: () => open && sheet ? [dialog] : [] };
  const seProcess = { unixId: () => 42, windows: () => [document, ...(open && !sheet ? [dialog] : [])] };
  const sandbox = { ObjC: { import() {}, unwrap: x => x }, Application(app) {
    applications.push(app);
    assert.equal(app, 'System Events', 'Office never receives Apple events');
    return { applicationProcesses: { whose(query) {
      assert.deepEqual(JSON.parse(JSON.stringify(query)), { unixId: 42 });
      return () => [seProcess];
    } } };
  } };
  let source = readFileSync(new URL('../bench/real-fixture.js', import.meta.url), 'utf8');
  if (env.GINT10_DIALOG_MUTANT === 'read-failure') {
    const guard = 'if (!error.dialogReadFailure || error.dialogCancelAttempted) throw error;';
    assert.ok(source.includes(guard), 'System Events read-failure mutation anchor');
    source = source.replace(guard, 'throw error;');
  }
  if (mutation === 'third-walk') {
    const anchor = 'var controls = selected.controls, button = controls.button;';
    assert.equal(source.split(anchor).length, 2);
    source = source.replace(anchor, 'var controls = inspect(dialog), button = controls.button;');
  }
  if (mutation === 'no-quit-ack') {
    const anchor = "var quitBlocked = request.bundle === 'com.microsoft.Word'";
    assert.equal(source.split(anchor).length, 2);
    source = source.replace(anchor, 'var quitBlocked = false');
  }
  runInNewContext(source, sandbox);
  const owned = { AXTitle: 'Report-nonce' };
  const api = { exists: () => true, matches: () => true, text: (w, key) => w[key] ?? '' };
  const clock = { check() {}, now: () => time, wait(ms) { time += ms; }, emit: e => events.push(JSON.parse(JSON.stringify(e))) };
  const request = { app: 'Microsoft Word', bundle: 'com.microsoft.Word', pid: 42, processStartedAtMs: 5000,
    running: !launched, launched };
  return { sandbox, presses, events, applications, request, owned, api, clock, dialog, seProcess, process,
    changeStart() { started = 6; }, isOpen: () => open,
    cancel() { return sandbox.cancelFixtureDialogs(request, () => process, [{ window: owned, request: {} }], api, clock); } };
}

test('cancels the recorded Word Style dialog through System Events and records its name', () => {
  const f = fixture();
  f.cancel();
  assert.deepEqual(f.presses, ['Cancel']);
  assert.equal(f.isOpen(), false);
  assert.equal(f.events.find(event => event.dialogCancel).stage, 'fixture-dialog-cancel-pressed');
  assert.equal(f.events.find(event => event.cancelledDialog).cancelledDialog.window, 'Style');
  assert.equal(f.events.find(event => event.cancelledDialog).cancelledDialog.category, 'application-result');
  assert.deepEqual(f.events.find(event => event.cancelledDialog).cancelledDialog.buttons, ['Delete', 'New...', 'Modify...', 'Organizer...', 'Apply', 'Cancel']);
});

test('an app already running before the fixture gets no System Events calls', () => {
  const f = fixture({ launched: false });
  f.cancel();
  assert.deepEqual(f.applications, []);
  assert.deepEqual(f.presses, []);
});

test('gint20 g: the recorded Word quit blocker uses its exact OK control', () => {
  const options = { subrole: 'AXSystemDialog', name: 'You cannot close Microsoft Word because a dialog box is open', buttons: ['OK'] };
  const oracle = f => { assert.doesNotThrow(f.cancel, 'recorded quit blocker must be acknowledged'); assert.deepEqual(f.presses, ['OK']); assert.equal(f.isOpen(), false); };
  oracle(fixture(options));
  assert.throws(() => oracle(fixture({ ...options, mutation: 'no-quit-ack' })), /recorded quit blocker must be acknowledged/);
  for (const name of ['Another result', 'Grant access permission', 'Activate Microsoft Word', 'Welcome']) {
    const f = fixture({ ...options, name }); assert.throws(f.cancel); assert.deepEqual(f.presses, []);
  }
});

test('gint20 g: recorded Style controls fit the deadline without a redundant third walk', () => {
  // E5's six-button Style shape; 50 ms per bridge reply is an adversarial
  // timing control for the observed -2700 inspection-deadline failure.
  const oracle = f => { assert.doesNotThrow(f.cancel, 'two Style inspections must fit the cleanup deadline'); assert.deepEqual(f.presses, ['Cancel']); assert.ok(f.clock.now() <= 3000); };
  oracle(fixture({ bridgeMs: 50 }));
  assert.throws(() => oracle(fixture({ bridgeMs: 50, mutation: 'third-walk' })), /two Style inspections must fit the cleanup deadline/);
});

for (const role of ['AXDialog', 'AXSystemDialog']) test(`cancels ${role} window roles as well as subroles`, () => {
  const f = fixture({ role, subrole: '' });
  f.cancel();
  assert.deepEqual(f.presses, ['Cancel']);
});

test('cancels an AXSheet child of a validated owned window', () => {
  const f = fixture({ sheet: true });
  f.cancel();
  assert.deepEqual(f.presses, ['Cancel']);
});

test('leaves sheets on windows outside the fixture alone', () => {
  const f = fixture({ sheet: true });
  f.owned.AXTitle = 'Another document';
  f.cancel();
  assert.deepEqual(f.presses, []);
});

test('refuses a reused PID before sending System Events any request', () => {
  const f = fixture(); f.changeStart();
  assert.throws(f.cancel, /identity|start/);
  assert.deepEqual(f.applications, []);
});

test('revalidates the process after enumeration and before pressing Cancel', () => {
  const f = fixture();
  const original = f.dialog.uiElements;
  f.dialog.uiElements = () => { f.changeStart(); return original(); };
  assert.throws(f.cancel, /identity|start/);
  assert.deepEqual(f.presses, []);
});

for (const buttons of [['cancel'], ['Cancel...'], ['Cancel', 'Cancel']]) test(`refuses unavailable or ambiguous exact Cancel: ${buttons}`, () => {
  const f = fixture({ buttons });
  assert.throws(f.cancel, /Cancel/);
  assert.deepEqual(f.presses, []);
});

test('an unconfirmed cancellation remains an error with a bounded wait', () => {
  const f = fixture();
  f.dialog.uiElements = () => [{ role: () => 'AXButton', name: () => 'Cancel', uiElements: () => [], click() {} }];
  assert.throws(f.cancel, /unconfirmed/);
  assert.ok(f.clock.now() <= 3000);
  assert.equal(f.events.filter(event => event.dialogCancel).length, 1);
  assert.equal(f.events.find(event => event.dialogCancel).stage, 'fixture-dialog-cancel-pressed');
});

for (const readFailure of [false, true]) test(`real quit handles the System Events read-failure fallback (${readFailure})`, () => {
  const f = fixture();
  if (readFailure) f.seProcess.windows = () => { throw Object.assign(new Error('System Events denied'), { code: -1743 }); };
  let exited = false;
  Object.defineProperties(f.process, {
    isNil: { value: () => false },
    isFinishedLaunching: { value: true },
    isTerminated: { get: () => exited },
    terminate: { get() {
      assert.equal(f.isOpen(), readFailure, 'a failed bridge read never presses Cancel');
      exited = true; return true;
    } },
  });
  const modal = { AXRole: 'AXWindow', AXSubrole: 'AXDialog', AXTitle: 'Style' }, app = {};
  const native = value => typeof value === 'string' && value.startsWith('{') ? { dataUsingEncoding: () => value } : value;
  native.AXUIElementCreateApplication = () => app;
  native.AXUIElementSetMessagingTimeout = () => {};
  native.AXUIElementCopyAttributeValue = (element, key, output) => {
    const value = element === app && key === 'AXWindows' ? (f.isOpen() ? [modal] : []) : element[key] ?? null;
    output[0] = Array.isArray(value) ? { count: value.length, objectAtIndex: i => value[i] } : value;
    return 0;
  };
  native.NSRunningApplication = { runningApplicationWithProcessIdentifier: () => f.process };
  native.NSFileHandle = { fileHandleWithStandardOutput: { writeData: line => f.events.push(JSON.parse(line)) } };
  f.sandbox.ObjC.castRefToObject = x => x;
  f.sandbox.$ = native; f.sandbox.Ref = () => [];
  assert.equal(f.sandbox.run([JSON.stringify({ ...f.request, mode: 'quit' })]), true);
  assert.equal(exited, true);
  assert.deepEqual(f.presses, readFailure ? [] : ['Cancel']);
  if (readFailure) {
    assert.equal(f.events.find(event => event.dialogReadFailure).dialogReadFailure.code, -1743);
    assert.equal(f.events.some(event => event.dialogCancel || event.cancelledDialog), false);
  } else assert.equal(f.events.find(event => event.cancelledDialog).cancelledDialog.window, 'Style');
  assert.equal(f.events.at(-1).quitWait.reason, 'exited');
});

test('the real fixture client carries launch identity and cancellation receipts through close and quit', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fixture-dialog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = { dir, nonce: 'nonce' }, cancelledDialog = { app: 'Microsoft Word', window: 'Style' };
  let closeRequest;
  await openFixture(ctx, { app: 'Microsoft Word', bundle: 'com.microsoft.Word', mode: 'document', target: '/run/Report-nonce.docx', token: 'nonce' }, {
    launch: async begin => begin(true), exited: async () => true,
    run: async (_command, args, options) => {
      const request = JSON.parse(args.at(-1));
      if (request.mode === 'quit') {
        closeRequest = request;
        return { groupClean: true, exit: { code: 0 }, stdout: JSON.stringify({ cancelledDialog }) + '\n' };
      }
      options.onStdout('{"stage":"identified","running":false,"pid":42,"bundle":"com.microsoft.Word","processStartedAtMs":5000}\n');
      options.onStdout('{"stage":"armed"}\n');
      await new Promise(resolve => setImmediate(resolve));
      options.onStdout('{"stage":"ready","pid":42}\n');
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
      return { groupClean: true, exit: { code: 0 }, stdout: '{"stage":"closed"}\n' };
    },
  });
  await ctx.windowLeases[0].dispose();
  await closeFixtures(ctx);
  assert.equal(closeRequest.launched, true);
  assert.equal(closeRequest.running, false);
  assert.equal(closeRequest.pid, 42);
  assert.equal(closeRequest.processStartedAtMs, 5000);
  assert.deepEqual(ctx.fixtureDiagnostics[0].cancelledDialogs, [cancelledDialog]);
});

for (const [name, category] of [['Activate Microsoft Word', 'activation'], ['Sign in', 'sign-in'],
  ['Grant access permission', 'permission'], ['Welcome', 'first-run']]) {
  test(`stop dialog ${category} is observed and never cancelled`, () => {
    const f = fixture({ name });
    assert.throws(f.cancel, error => error.appDialog?.category === category);
    assert.deepEqual(f.presses, []);
    assert.equal(f.events.find(event => event.appDialog).appDialog.stop, true);
  });
}

test('refuseDialogs preserves an application-result stop', () => {
  const f = fixture(); f.request.refuseDialogs = true;
  assert.throws(f.cancel, error => error.appDialog?.stop === true);
  assert.deepEqual(f.presses, []);
});

test('a process started before the run is never cancelled', () => {
  const f = fixture(); f.request.startedAtMs = 5001;
  assert.throws(f.cancel, /identity|start/);
  assert.deepEqual(f.applications, []);
});

test('the press binds to the fresh second enumeration', () => {
  const f = fixture(), fresh = { ...f.dialog, uiElements: () => [{ role: () => 'AXButton', name: () => 'Cancel',
    uiElements: () => [], click() { f.presses.push('fresh'); f.seProcess.windows = () => []; } }] };
  let reads = 0;
  f.seProcess.windows = () => [++reads === 1 ? f.dialog : fresh];
  f.dialog.uiElements = () => [{ role: () => 'AXButton', name: () => 'Cancel', uiElements: () => [],
    click() { assert.fail('stale first-enumeration button'); } }];
  f.cancel();
  assert.deepEqual(f.presses, ['fresh']);
});

test('empty sheet titles retain the owned parent in the receipt', () => {
  const f = fixture({ sheet: true, name: '' }); f.cancel();
  assert.equal(f.events.at(-1).cancelledDialog.parentWindow, 'Report-nonce');
});

// This is a bound stress case, not a claim that Word exposes 1024 style rows.
// The six control labels are E5's recorded Style labels; extra rows only exercise width.
for (const count of [1024, 4096]) test(`Style controls with ${count} stress rows respect the inspection bound`, () => {
  const f = fixture(), controls = f.dialog.uiElements();
  const row = { role: () => 'AXRow', uiElements: () => [] };
  f.dialog.uiElements = () => [...Array(count).fill(row), ...controls];
  if (count === 1024) { f.cancel(); assert.deepEqual(f.presses, ['Cancel']); }
  else { assert.throws(f.cancel, /inspection exceeded.*4096/); assert.deepEqual(f.presses, []); }
});

test('inspection checks its deadline inside the tree walk', () => {
  const f = fixture(), read = f.dialog.uiElements;
  f.dialog.uiElements = () => { f.clock.wait(3001); return read(); };
  assert.throws(f.cancel, /deadline/);
  assert.deepEqual(f.presses, []);
  assert.deepEqual(f.events.at(-1).wordDialogDeadline, { pid: 42, bundle: 'com.microsoft.Word', processStartedAtMs: 5000 });
});

function runLifecycle({ setupFailure = false, stop = false } = {}) {
  const f = fixture(), sandbox = f.sandbox, order = [];
  let ready = false;
  const target = f.process;
  target.isFinishedLaunching = true;
  const native = value => ({ dataUsingEncoding: () => value });
  native.AXIsProcessTrusted = () => true;
  native.NSRunningApplication = { runningApplicationsWithBundleIdentifier: () => ({ count: 1, objectAtIndex: () => target }) };
  native.AXUIElementCreateApplication = () => ({});
  native.AXUIElementSetMessagingTimeout = () => {};
  native.NSData = { dataWithContentsOfFile: () => ({ isNil: () => false }) };
  native.NSString = { alloc: { initWithDataEncoding: () => JSON.stringify({ command: ready ? 'close' : 'opened', launched: true }) } };
  native.NSFileHandle = { fileHandleWithStandardOutput: { writeData: line => {
    const event = JSON.parse(line); f.events.push(event); if (event.stage === 'ready') ready = true;
  } } };
  sandbox.$ = native;
  sandbox.nativeAX = () => ({ focused: () => f.owned, matches: () => true, exists: () => true,
    readiness: () => { if (setupFailure) throw new Error('setup failed'); return {}; },
    dialog: () => {
      order.push('check');
      return ready && stop ? [{ app: 'Microsoft Word', category: 'activation', stop: true }] : [];
    },
    cancelDialogs() { order.push('cancel'); if (setupFailure) throw new Error('cancel failed'); },
  });
  sandbox.recoverSetup = () => { order.push('recover'); return 'closed retained fixture'; };
  sandbox.closeOwnedWindow = () => order.push('close');
  return { ...f, order, run: () => sandbox.run([JSON.stringify({ ...f.request, mode: 'document', control: 'fake', target: '/run/Report-nonce.docx' })]) };
}

test('the real cleanup entry observes stop dialogs before any cancel', () => {
  const f = runLifecycle({ stop: true });
  assert.throws(f.run, error => error.appDialog?.category === 'activation');
  assert.equal(f.order.includes('cancel'), false);
  assert.equal(f.events.at(-1).appDialog.category, 'activation');
});

test('setup recovery still runs after cancellation fails', () => {
  const f = runLifecycle({ setupFailure: true });
  assert.throws(f.run, /setup failed/);
  assert.ok(f.order.indexOf('recover') > f.order.indexOf('cancel'));
  assert.match(f.events.at(-1).cleanupError, /cancel failed/);
  assert.equal(f.events.at(-1).cleanup, 'closed retained fixture');
});

for (const code of [-25204, -25205, 'malformed']) test(`real quit continues after dialog inventory read failure ${code}`, () => {
  const f = fixture(); let exited = false;
  Object.defineProperties(f.process, { isNil: { value: () => false }, isTerminated: { get: () => exited },
    terminate: { get() { exited = true; return true; } } });
  const native = value => ({ dataUsingEncoding: () => value });
  native.NSRunningApplication = { runningApplicationWithProcessIdentifier: () => f.process };
  native.NSFileHandle = { fileHandleWithStandardOutput: { writeData: line => f.events.push(JSON.parse(line)) } };
  f.sandbox.$ = native;
  const original = f.sandbox.nativeAX;
  f.sandbox.nativeAX = (state, clock) => {
    const api = original(state, clock);
    api.app = () => ({}); api.windows = () => { throw Object.assign(new Error('AXWindows unreadable'), { code }); };
    return api;
  };
  assert.equal(f.sandbox.run([JSON.stringify({ ...f.request, mode: 'quit' })]), true);
  assert.equal(exited, true);
  assert.equal(f.events[0].dialogReadFailure.code, code);
  assert.deepEqual(f.applications, []);
});

for (const confirm of [false, true]) test(`real client streams cancel evidence across missing final stdout (confirmed=${confirm})`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fixture-dialog-stream-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = { dir, nonce: 'nonce' }, dialog = { app: 'Microsoft Word', window: 'Style', category: 'application-result', buttons: ['Cancel'] };
  await openFixture(ctx, { app: 'Microsoft Word', bundle: 'com.microsoft.Word', mode: 'document', target: '/run/Report-nonce.docx', token: 'nonce' }, {
    launch: async begin => begin(true), exited: async () => true,
    run: async (_command, args, options) => {
      const request = JSON.parse(args.at(-1));
      if (request.mode === 'quit') {
        options.onStdout?.(JSON.stringify({ stage: 'fixture-dialog-inspection', dialogInspection: dialog }) + '\n');
        const line = JSON.stringify({ stage: 'fixture-dialog-cancel-pressed', dialogCancel: dialog }) + '\n';
        options.onStdout?.(line.slice(0, 12)); options.onStdout?.(line.slice(12));
        if (confirm) options.onStdout?.(JSON.stringify({ stage: 'fixture-dialog-cancelled', cancelledDialog: dialog }) + '\n');
        return { groupClean: true, exit: { code: confirm ? 0 : 1 } };
      }
      options.onStdout('{"stage":"identified","running":false,"pid":42,"bundle":"com.microsoft.Word","processStartedAtMs":5000}\n');
      options.onStdout('{"stage":"armed"}\n');
      await new Promise(resolve => setImmediate(resolve));
      options.onStdout('{"stage":"ready","pid":42}\n');
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
      return { groupClean: true, exit: { code: 0 }, stdout: '{"stage":"closed"}\n' };
    },
  });
  await ctx.windowLeases[0].dispose();
  if (confirm) await closeFixtures(ctx);
  else await assert.rejects(closeFixtures(ctx), /quit unconfirmed/);
  assert.equal(ctx.fixtureDiagnostics[0].lastDialogInspection.window, 'Style');
  assert.equal(ctx.fixtureDiagnostics[0].dialogCancelAttempts[0].confirmed, confirm);
  assert.equal(ctx.fixtureDiagnostics[0].cancelledDialogs?.length ?? 0, confirm ? 1 : 0);
});

test('the observe-only dialog classifier fits the cancellation inspection limit', () => {
  const f = fixture(), row = { AXRole: 'AXRow', AXChildren: [] };
  const root = { AXChildren: [...Array(1024).fill(row), { AXRole: 'AXButton', AXTitle: 'Cancel', AXChildren: [] }] };
  const content = f.sandbox.dialogContents(root, { children: e => e.AXChildren, text: (e, key) => e[key] ?? '' });
  assert.deepEqual(Array.from(content.buttons), ['Cancel']);
});

test('an activation dialog elsewhere in the inventory stops before cancelling Style', () => {
  const f = fixture(), activation = { ...f.dialog, name: () => 'Activate Microsoft Word' };
  f.seProcess.windows = () => [activation, f.dialog];
  assert.throws(f.cancel, error => error.appDialog?.category === 'activation');
  assert.deepEqual(f.presses, []);
});

test('an earlier exact cold-launch receipt keeps sibling fixture cleanup eligible', () => {
  const f = fixture();
  f.request.startedAtMs = 6000;
  f.request.launchedProcesses = [{ pid: 42, bundle: 'com.microsoft.Word', processStartedAtMs: 5000 }];
  f.cancel();
  assert.deepEqual(f.presses, ['Cancel']);
});

test('permission wording in a dialog static value stops before Cancel', () => {
  const f = fixture(), controls = f.dialog.uiElements();
  f.dialog.uiElements = () => [...controls, { role: () => 'AXStaticText', name: () => '',
    value: () => 'Microsoft Word would like to access your files', uiElements: () => [] }];
  assert.throws(f.cancel, error => error.appDialog?.category === 'permission');
  assert.deepEqual(f.presses, []);
});

test('a new stop dialog in the second enumeration prevents the fresh press', () => {
  const f = fixture(), activation = { ...f.dialog, name: () => 'Activate Microsoft Word' };
  let reads = 0;
  f.seProcess.windows = () => ++reads === 1 ? [f.dialog] : [activation, f.dialog];
  assert.throws(f.cancel, error => error.appDialog?.category === 'activation');
  assert.deepEqual(f.presses, []);
});

async function wordDeadline(t, { mismatch = false, ownerAway = true, check = async () => true, open = openFixture, close = closeFixtures } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fixture-dialog-deadline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ctx = { dir, nonce: 'nonce', ownerAway, releaseInput: async () => {} };
  const process = { pid: 42, bundle: 'com.microsoft.Word', processStartedAtMs: Date.now() + 1000 };
  const proof = { ...process, ...(mismatch && { processStartedAtMs: process.processStartedAtMs + 1 }) };
  const events = [];
  let forced = false;
  const task = {
    async setup() {
      await open(ctx, { app: 'Microsoft Word', bundle: process.bundle, mode: 'document', target: '/run/Report-nonce.docx' }, {
        launch: async begin => begin(true),
        exited: async (pid, start) => forced && pid === process.pid && start === process.processStartedAtMs,
        async run(command, args, options) {
          if (command === '/usr/bin/swift') {
            assert.equal(args.at(-1), '--request');
            assert.equal(typeof options.input.pipe, 'function');
            let input = '';
            for await (const chunk of options.input) input += chunk;
            assert.deepEqual(JSON.parse(input), { ...process, operation: 'force' });
            events.push('force'); forced = true;
            return { groupClean: true, exit: { code: 0 }, stdout: '{"alive":true,"requested":true,"wordForceQuitNoticeClosed":true}' };
          }
          const request = JSON.parse(args.at(-1));
          if (['quit', 'recover'].includes(request.mode)) return { groupClean: true, exit: { code: 1 }, stderr: 'dialog inspection deadline' };
          options.onStdout(JSON.stringify({ stage: 'identified', running: false, setupCase: 'cold-launch', ...process }) + '\n');
          options.onStdout('{"stage":"armed"}\n');
          await new Promise(resolve => setImmediate(resolve));
          options.onStdout('{"stage":"ready"}\n');
          await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
          options.onStdout(JSON.stringify({ stage: 'word-dialog-deadline', wordDialogDeadline: proof }) + '\n');
          return { groupClean: true, exit: { code: 1 }, stderr: 'inspection deadline exceeded' };
        },
      });
    },
    prompt: () => 'offline',
    check,
    async cleanup() {
      await ctx.windowLeases[0].dispose();
      await close(ctx);
    },
  };
  const result = await executeRealTask(task, ctx, { retainFixture: true,
    drive: async () => ({ code: 0, groupClean: true }), lock: async () => async () => events.push('unlock') });
  return { result, events };
}

test('a Word dialog deadline quits only the recorded cold process before releasing the lock', async t => {
  const oracle = ({ result, events }) => {
    assert.deepEqual(events, ['force', 'unlock']);
    assert.equal(result.taskPassed, true);
    assert.equal(result.cleanupError, undefined);
    assert.equal(result.liveLockKept, undefined);
    assert.equal(result.fixtureCleanupSkip, 'Word dialog inspection deadline');
    assert.equal(result.fixtureDiagnostics[0].wordForceQuitNoticeClosed, true);
    assert.equal(classify(slotFacts({}, { result, graded: { passed: true } }, undefined, true)).class, 'pass');
  };
  oracle(await wordDeadline(t));
  const failure = await wordDeadline(t, { check: async () => 'document check failed' });
  assert.deepEqual(failure.events, ['force', 'unlock']);
  assert.equal(failure.result.taskPassed, false);
  assert.equal(failure.result.fixtureCleanupSkip, 'Word dialog inspection deadline');
  const facts = slotFacts({}, { result: failure.result, graded: { passed: false } }, undefined, true);
  assert.equal(classify(facts).class, 'glide-fail');
  for (const options of [{ mismatch: true }, { ownerAway: false }]) {
    const refused = await wordDeadline(t, options);
    assert.deepEqual(refused.events, []);
    assert.equal(refused.result.fixtureCleanupSkip, undefined);
    assert.ok(refused.result.liveLockKept);
  }
  const url = new URL('../bench/real-fixture.mjs', import.meta.url);
  const source = readFileSync(url, 'utf8');
  const anchor = 'if (!proof || ctx.ownerAway !== true';
  assert.equal(source.split(anchor).length, 2);
  const mutant = await import('data:text/javascript;base64,' + Buffer.from(source.replace(anchor, 'if (true || !proof || ctx.ownerAway !== true')
    .replaceAll(/from '(\.\.?\/[^']+)'/g, (_, path) => 'from ' + JSON.stringify(new URL(path, url).href))
    .replaceAll('import.meta.url', JSON.stringify(url.href))).toString('base64'));
  const broken = await wordDeadline(t, { open: mutant.openFixture, close: mutant.closeFixtures });
  assert.throws(() => oracle(broken), assert.AssertionError);
  t.diagnostic('mutant=ignore-close-deadline originalOracle=FAIL');
});
