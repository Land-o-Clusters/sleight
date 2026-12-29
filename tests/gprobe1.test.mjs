import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { measure, describeRun, readSample, revealSample, completionSample, focusSample, ownsWindow, main,
  oneScreen, settleSample } from '../bench/release-ab/v200/driver-probe.mjs';

test('uses a monotonic clock around the whole call and preserves refusals', async () => {
  const ticks = [100.25, 127.5, 500, 550];
  const now = () => ticks.shift();
  assert.deepEqual(await measure(async () => ({ done: true }), now), { ms: 27.25, done: true });
  await assert.rejects(measure(async () => { throw Error('blocked'); }, now), /blocked/);
});

test('summarizes recorded Firefox cases and preserves incomplete samples', () => {
  const recorded = JSON.parse(readFileSync(new URL('../bench/release-ab/v200/fixtures/canary-banks-gsg1.json', import.meta.url)));
  const rows = recorded.banks.flatMap(bank => bank.rows);
  const runs = rows.filter(row => row?.id === 'firefox-haiku-mdn-G-r1').slice(0, 3);
  assert.equal(runs.length, 3);
  const [group] = describeRun([{ id: 'firefox-mdn', n: 4 }], {
    'firefox-mdn': [...runs.map(row => ({ ms: row.seconds * 1000, done: row.passed })), { ms: null, done: false }],
  });
  const sorted = runs.map(row => row.seconds * 1000).sort((a, b) => a - b);
  assert.equal(group.medianMs, sorted[1]);
  assert.equal(group.samples.length, 4);
  assert.equal(group.done, runs.filter(row => row.passed).length);
});

test('projects read and action evidence without inventing missing observations', () => {
  const trace = readFileSync(new URL('./fixtures/gid2-firefox-handoff-trace.jsonl', import.meta.url), 'utf8')
    .trim().split('\n').map(JSON.parse);
  const timings = trace.filter(row => row.direction === 'to-client').map(row => row.msg.result?.timing).filter(Boolean);
  const observed = settleSample(timings.find(timing => timing.actions?.some(row => row.method === 'click' && row.postReads?.length)));
  assert.deepEqual(observed, { settleMs: 4886.503167279556, busyCap: false });
  assert.deepEqual(settleSample({ actions: [{ method: 'click', settleMs: 5000,
    postReads: [{ nativeSettle: { reason: 'busy-cap' } }] }] }), { settleMs: 5000, busyCap: true });
  assert.deepEqual(settleSample(), { settleMs: null, busyCap: null });
  const [group] = describeRun([{ id: 'handoff', n: 2 }], { handoff: [{ ms: 5100, done: true, ...observed }] });
  assert.match(oneScreen({ sha: '0'.repeat(40), elapsedMs: 5200, status: 'complete', mechanisms: [group] }),
    /1\/2 done, 1 tried.*5100\.0 ms.*settle 4886\.5 ms/);
  // A fast refusal must not read as a fast mechanism: the done-only median stands beside the all-tried one.
  const [mixed] = describeRun([{ id: 'safari-write', n: 3 }], { 'safari-write': [
    { ms: 40, done: false }, { ms: 45, done: false }, { ms: 900, done: true }] });
  assert.equal(mixed.medianMs, 45);
  assert.equal(mixed.medianDoneMs, 900);
  assert.match(oneScreen({ sha: '0'.repeat(40), elapsedMs: 1000, status: 'complete', load: { start: 2.5, end: 3 },
    mechanisms: [mixed] }), /load 2\.5 to 3\.0[\s\S]*1\/3 done, 3 tried · 45\.0 ms \(done only 900\.0 ms\)/);

  const receipt = timings.flatMap(timing => timing.reads ?? []).find(read => Number.isSafeInteger(read.receipt?.axCalls))?.receipt;
  assert.ok(receipt?.axCalls > 0);
  assert.deepEqual(readSample({ truncated: false, elapsedMs: 78, receipt }),
    { done: true, ms: 78, axCalls: receipt.axCalls });
  assert.deepEqual(readSample({ truncated: true, elapsedMs: 20, receipt: { axCalls: 61 } }),
    { done: false, ms: 20, axCalls: 61 });
  assert.deepEqual(readSample({ reused: true, elapsedMs: 8 }), { done: false, ms: 8, axCalls: null });
  assert.deepEqual(revealSample([{ event: 'web-reveal', phase: 4, verdict: 1 }]),
    { firstHitExact: false, retryUsed: false });
  assert.deepEqual(revealSample([{ event: 'web-reveal', phase: 4, verdict: 1 }, { event: 'web-reveal-retry' }]),
    { firstHitExact: false, retryUsed: true });
  const reveal = JSON.parse(readFileSync(new URL('./fixtures/grev1-firefox-reveal.json', import.meta.url)));
  const survey = reveal.find(row => row.slot === 'survey-p10');
  assert.deepEqual(revealSample([{ event: 'web-reveal', phase: 4, verdict: survey.laterHit[2] }]),
    { firstHitExact: true, retryUsed: false });
  assert.deepEqual(revealSample([]), { firstHitExact: null, retryUsed: null });
  assert.equal(completionSample([{ modal: null, windows: 2 }]), null);
  assert.equal(completionSample([{ modal: null, windows: 2, safariCompletionList: true }]), true);
  assert.equal(completionSample([{ modal: null, windows: 1, safariCompletionList: false }]), false);
  assert.equal(focusSample([{ event: 'safari-value-focus', call: 4, phase: 2, original: 1 },
    { event: 'fill-readback', call: 4, verdict: 1 }]), true);
  assert.equal(focusSample([{ event: 'safari-value-focus', call: 4, phase: 2, original: 1 },
    { event: 'fill-readback', call: 5, verdict: 1 }]), null);
});

test('cleanup admits only the exact verified window and process', () => {
  const owned = { windowId: '71', pid: 42, processStart: '100.2', bundleId: 'com.apple.TextEdit' };
  assert.equal(ownsWindow(owned, { ...owned, identityVerified: true, title: 'renamed' }), true);
  for (const change of [{ windowId: '72' }, { pid: 43 }, { processStart: '100.3' },
    { bundleId: 'com.apple.Safari' }, { identityVerified: false }])
    assert.equal(ownsWindow(owned, { ...owned, identityVerified: true, ...change }), false);
});

test('dry run exits before loading any live dependencies', async () => {
  const output = [];
  await main(['--dry-run'], line => output.push(line), () => assert.fail('live import'));
  assert.match(output.join('\n'), /50 samples/);
  assert.match(output.join('\n'), /20 minutes/);
});

test('the live module can be loaded with no run arguments or side effects', async () => {
  const { runLive } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  assert.equal(typeof runLive, 'function');
});

test('the live entry loads its module and reaches the owner-away check instead of deadlocking', () => {
  // The real CLI path: main() dynamically imports the live module, which imports the entry back.
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../bench/release-ab/v200/driver-probe.mjs', import.meta.url)),
    '--live', '--owner-away-file', '/nonexistent/owner-away'], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /CANARY_OWNER_AWAY_REQUIRED/);
  assert.doesNotMatch(result.stderr, /unsettled top-level await/);
});

test('the open proof cell parses the way the REPL evaluates cells', async () => {
  // The worker evaluates cells with node:repl, which reads a leading `{` as an object literal.
  const { default: repl } = await import('node:repl');
  const { PassThrough } = await import('node:stream');
  const vm = await import('node:vm');
  const { verbCode } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const out = [], server = repl.start({ input: new PassThrough(), output: new PassThrough(), terminal: false });
  const context = vm.createContext({ console: { log: (...items) => out.push(items.join(' ')) } });
  try {
    await new Promise((resolve, reject) => server.eval(verbCode('Promise.resolve({done: true, rungs: ["type"], url: "u"})') + '\n',
      context, 'cell', (error, value) => error ? reject(error) : Promise.resolve(value).then(resolve, reject)));
  } finally { server.close(); }
  assert.deepEqual(out, ['gprobe1-result {"done":true,"rungs":["type"],"url":"u"}']);
});

test('a reply that succeeded prints nothing; only an error reply is diagnosed', async t => {
  // faultCode's debug print ran on every checked() call because its argument was evaluated eagerly (2026-12-08).
  const { checked } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const printed = [];
  t.mock.method(console, 'error', line => printed.push(line));
  const debug = 'SLEIGHT_PROBE_DEBUG', previous = process.env[debug];
  process.env[debug] = '1';
  try {
    checked({ content: [{ type: 'text', text: 'Window: "Mozilla Firefox", App: Firefox.' }] });
    assert.deepEqual(printed, []);
    assert.throws(() => checked({ isError: true, content: [{ type: 'text', text: 'IDENTITY_CHANGED' }] }),
      { code: 'IDENTITY_CHANGED' });
    assert.equal(printed.length, 1);
  } finally {
    if (previous === undefined) delete process.env[debug]; else process.env[debug] = previous;
  }
});

const firefoxStart = () => {
  const window = { windowId: '9001', pid: 4242, processStart: '1765165135.12345', bundleId: 'org.mozilla.firefox' };
  return {
    app: 'org.mozilla.firefox', window, observed: { ...window, identityVerified: true },
    launch: { requestedAt: 1765165135000, answer: { app: { id: 'org.mozilla.firefox', pid: 4242,
      processStart: '1765165135.12345' }, windows: [{ ...window }] } },
    candidates: [{ ...window }],
    // The 03:38:55Z run's getApp reply: the window and its menus, before Firefox exposed its web content.
    tree: { title: 'Mozilla Firefox', rows: [{ role: 'standard window' }, { role: 'close button' }, { role: 'menu bar' }] },
  };
};

test('the start-window proof names each failing clause', async () => {
  const { startWindowFailures } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  assert.deepEqual(startWindowFailures(firefoxStart()), []);
  const cases = [
    [{ candidates: [] }, ['onlyWindow']],
    [{ tree: { title: 'Restore Session', rows: [] } }, ['startPage']],
    [{ observed: undefined }, ['windowIdentity']],
    [{ tree: { title: 'Mozilla Firefox', rows: [{ role: 'sheet' }] } }, ['noModal']],
  ];
  for (const [change, failed] of cases) assert.deepEqual(startWindowFailures({ ...firefoxStart(), ...change }), failed);
  const early = firefoxStart();
  early.launch.requestedAt = 1765165135013; // the process started 12.345 ms into that second, before this request
  assert.deepEqual(startWindowFailures(early), ['startedAfterRequest']);
  const replaced = firefoxStart();
  replaced.launch.answer.windows = [{ ...replaced.window, windowId: '9000' }];
  assert.deepEqual(startWindowFailures(replaced), ['inLaunchWindows']);
});

test('the start proof re-reads while the browser settles, but never past a launch clause or the bound', async () => {
  const { settleStart } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const run = async (reads, attempts = 20) => {
    let calls = 0;
    const failures = await settleStart(async () => reads[Math.min(calls++, reads.length - 1)], { attempts, wait: async () => {} });
    return { failures, calls };
  };
  // Web content not exposed yet, then shown: accepted on the read where everything holds.
  assert.deepEqual(await run([{ failures: [], contentShown: false }, { failures: [], contentShown: true }]), { failures: [], calls: 2 });
  // A second window or a lagging identity settles on a later read.
  assert.deepEqual(await run([{ failures: ['onlyWindow', 'windowIdentity'], contentShown: true },
    { failures: [], contentShown: true }]), { failures: [], calls: 2 });
  // A launch clause never waits.
  assert.deepEqual(await run([{ failures: ['inLaunchWindows', 'onlyWindow'], contentShown: true }]),
    { failures: ['inLaunchWindows', 'onlyWindow'], calls: 1 });
  // Restore Session stays: refused at the bound.
  assert.deepEqual(await run([{ failures: ['startPage'], contentShown: true }], 4), { failures: ['startPage'], calls: 4 });
  // No web area by the bound: the original proof (title and no URL) still decides.
  assert.deepEqual(await run([{ failures: [], contentShown: false }], 3), { failures: [], calls: 3 });
});

test('cleanup quits only the browsers the run launched, by exact process identity, with terminate', async () => {
  const { quitLaunched, quitScript, launchedByRequest } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const target = { bundleId: 'org.mozilla.firefox', pid: 4242, processStart: '1765165135.12345' };
  const script = quitScript(target);
  assert.match(script, /let pid: Int32 = 4242, expected = "1765165135.12345", bundle = "org.mozilla.firefox"/);
  assert.match(script, /app\.bundleIdentifier == bundle/);
  assert.match(script, /app\.terminate\(\)/);
  assert.doesNotMatch(script, /forceTerminate|kill\(|SIGTERM|SIGKILL/);
  for (const bad of [{ pid: 1 }, { processStart: '1.2; x' }, { bundleId: 'com.apple.Terminal' }])
    assert.throws(() => quitScript({ ...target, ...bad }), { code: 'BROWSER_QUIT_NOT_ADMITTED' });
  const ran = [];
  const safari = { ...target, bundleId: 'com.apple.Safari', pid: 4343 };
  assert.deepEqual(await quitLaunched([target, safari], async code => { ran.push(code); return 'quit'; }),
    { quit: [target, safari], failed: null });
  assert.equal(ran.length, 2);
  assert.deepEqual(await quitLaunched([target, safari], async () => 'BROWSER_QUIT_TIMEOUT'),
    { quit: [], failed: 'BROWSER_QUIT_TIMEOUT' });
  assert.deepEqual(await quitLaunched([target], async () => 'gone'), { quit: [target], failed: null });
  // Only a launch this run's request caused is recorded for quitting.
  const launch = { requestedAt: 1765165135000, answer: { app: { id: target.bundleId, pid: 4242, processStart: target.processStart } } };
  assert.equal(launchedByRequest(launch, target.bundleId), true);
  assert.equal(launchedByRequest({ ...launch, requestedAt: 1765165136000 }, target.bundleId), false);
  assert.equal(launchedByRequest(undefined, target.bundleId), false);
});

test('the quit script compiles and leaves a process with another start time alone', { skip: process.platform !== 'darwin' }, async () => {
  const { quitLaunched } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const { spawn } = await import('node:child_process');
  const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  try {
    const result = await quitLaunched([{ bundleId: 'org.mozilla.firefox', pid: child.pid, processStart: '1.1' }]);
    assert.equal(result.failed, null);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
  } finally { child.kill(); }
});

test('a refused start proof describes the browser windows without titles', async () => {
  const { windowFacts } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const { window } = firefoxStart();
  const rows = [{ ...window, title: 'Private page title', onScreen: true, layer: 0, bounds: { x: 0, y: 25, width: 1200.4, height: 800 } },
    { ...window, windowId: '9002', title: 'Other', onScreen: false, layer: 0, bounds: { x: 0, y: 0, width: 1, height: 1 } }];
  const facts = windowFacts(rows, window);
  assert.deepEqual(facts, [{ bound: true, samePid: true, onScreen: true, layer: 0, size: '1200x800' },
    { bound: false, samePid: true, onScreen: false, layer: 0, size: '1x1' }]);
  assert.doesNotMatch(JSON.stringify(facts), /title|page|Other/i);
});

test('only window ignores Firefox off-screen strips but counts any other window', async () => {
  const { startCandidates } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const app = 'org.mozilla.firefox', { window } = firefoxStart();
  const strip = n => ({ ...window, windowId: String(9100 + n), onScreen: false, layer: 0, bounds: { x: 0, y: 0, width: 1512, height: 33 } });
  const bound = { ...window, onScreen: true, layer: 0, bounds: { x: 0, y: 33, width: 1381, height: 843 } };
  // The 03:48Z run's Firefox windows: four off-screen strips and the bound window.
  assert.deepEqual(startCandidates([strip(1), strip(2), strip(3), strip(4), bound], app), [bound]);
  const elsewhere = { ...bound, windowId: '9200', onScreen: false };
  const second = { ...bound, windowId: '9201' };
  const other = { ...bound, windowId: '9202', bundleId: 'com.apple.Safari' };
  assert.deepEqual(startCandidates([strip(1), bound, elsewhere, second, other], app), [bound, elsewhere, second]);
  assert.deepEqual(startCandidates([{ ...strip(5), bounds: undefined }], app).length, 1);
});

test("the probe's payment card has every method the runtime calls on it", async () => {
  const { probePaymentCard } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  let stopped = false;
  const card = probePaymentCard(() => { stopped = true; });
  const lib = new URL('../plugins/sleight/lib/', import.meta.url);
  const required = new Set();
  for (const file of ['runtime-select.mjs', 'relay.mjs'])
    for (const [, method] of readFileSync(new URL(file, lib), 'utf8').matchAll(/\bpaymentCard\.([a-zA-Z]+)\(/g)) required.add(method);
  assert.ok(required.has('close') && required.has('ask'));
  for (const method of required) assert.equal(typeof card[method], 'function', method);
  assert.equal(await card.ask(), 'cancel');
  assert.equal(stopped, true);
  stopped = false;
  assert.equal(await card.askApp(), 'cancel');
  assert.equal(stopped, true);
  stopped = false;
  assert.equal(await card.askNotifications(), 'cancel');
  assert.equal(stopped, true);
  await card.close();
});

test('a refused driver request is described by method, code and keys only', async () => {
  const { wireFault } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const line = wireFault('click', { windowId: '9001', processStart: '1.2', args: [{ text: 'secret field' }] },
    Object.assign(Error('The requested operation is absent'), { code: 'METHOD_NOT_FOUND' }));
  assert.equal(line, 'probe wire: click METHOD_NOT_FOUND keys args,processStart,windowId args 1');
  assert.doesNotMatch(line, /secret|9001|absent/);
});

test("the probe's observing driver carries the host's input capability", async () => {
  // Every open refused METHOD_NOT_FOUND on the 03:49Z and 03:50Z runs: the capability was bound to host.driver only.
  const { observedHost } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const { deferMacInputRegistrar, admitsMacInput, waitForMacInputRegistrar } =
    await import('../plugins/sleight/lib/mac-driver/input-registrar.mjs');
  const build = 'a'.repeat(64);
  const original = { ping: async () => ({ build }), request: async method => method === 'inputGateState' ? { enabled: true } : {} };
  const host = { driver: original, inputRegistrar: deferMacInputRegistrar(original, build), runtimeHost: {} };
  const wrapper = Object.create(original, { request: { value: (...args) => original.request(...args) } });
  assert.equal(admitsMacInput(host.inputRegistrar, 'click', wrapper), false);
  const observed = observedHost(host, wrapper);
  assert.equal(observed.driver, wrapper);
  assert.equal(observed.runtimeHost, host.runtimeHost);
  await waitForMacInputRegistrar(observed.inputRegistrar, wrapper);
  assert.equal(admitsMacInput(observed.inputRegistrar, 'click', wrapper), true);
  assert.equal(admitsMacInput(observed.inputRegistrar, 'click', original), false);
  // A host that never held the capability gives the wrapper none.
  assert.equal(observedHost({ driver: original, inputRegistrar: undefined }, wrapper).inputRegistrar, undefined);
});

test("a failed call's timeline lists trace events and driver requests by offset, without values", async () => {
  const { callTimeline } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const text = callTimeline({ began: 1000, trace: [{ event: 'input-admit', at: 1012.4 }],
    wire: [{ method: 'getAXState', params: { windowId: '9001' }, answer: { text: 'secret' }, at: 1001, ms: 9.6 },
      { method: 'click', params: { args: [7] }, error: { code: 'REPL_CELL_ENDED' }, at: 1020, ms: 29990 }] });
  assert.equal(text, ['probe timeline:', '  +1ms wire getAXState 10ms', '  +12ms trace input-admit',
    '  +20ms wire click 29990ms REPL_CELL_ENDED'].join('\n'));
  assert.doesNotMatch(text, /secret|9001/);
});

test('Firefox starts the way the canary bank starts it: a fresh profile, exact argv, never the owner profile', async () => {
  const { freshFirefoxLaunch, freshFirefoxProcess, startWindowFailures, FIREFOX_EXECUTABLE } =
    await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const root = '/private/var/folders/xy/T/sleight-driver-probe-abc/firefox-profile';
  const { userJs, args } = freshFirefoxLaunch(root);
  // The 03:55Z run: the owner's profile showed the default-browser prompt over the start page.
  assert.match(userJs, /user_pref\("browser.shell.checkDefaultBrowser", false\);/);
  assert.match(userJs, /user_pref\("browser.aboutwelcome.enabled", false\);/);
  assert.match(userJs, /user_pref\("browser.sessionstore.resume_from_crash", false\);/);
  assert.deepEqual(args.slice(-6), ['--args', '-profile', root, '-no-remote', '-new-instance', 'about:blank']);
  assert.deepEqual(args.slice(0, 4), ['-n', '-g', '-a', '/Applications/Firefox.app']);
  assert.throws(() => freshFirefoxLaunch('/tmp/with space/profile'), { code: 'FIREFOX_PROFILE_PATH_UNSAFE' });
  assert.throws(() => freshFirefoxLaunch('relative/profile'), { code: 'FIREFOX_PROFILE_PATH_UNSAFE' });

  const requestedAt = 1765165135400, ours = { pid: 4242, startedMs: 1765165135000, args: `${FIREFOX_EXECUTABLE} -profile ${root} -no-remote -new-instance about:blank` };
  const owner = { pid: 77, startedMs: 1765165136000, args: `${FIREFOX_EXECUTABLE}` };
  assert.equal(freshFirefoxProcess([owner, ours], root, requestedAt), ours);
  assert.equal(freshFirefoxProcess([owner], root, requestedAt), undefined);
  assert.equal(freshFirefoxProcess([{ ...ours, startedMs: 1765165134000 }], root, requestedAt), undefined);
  assert.equal(freshFirefoxProcess([ours, { ...ours, pid: 4243 }], root, requestedAt), null);
  assert.equal(freshFirefoxProcess([{ ...ours, args: `${FIREFOX_EXECUTABLE} -profile ${root}-other -no-remote` }], root, requestedAt), undefined);

  const window = { windowId: '9001', pid: 4242, processStart: '1765165135.512345', bundleId: 'org.mozilla.firefox' };
  const base = { app: 'org.mozilla.firefox', window, observed: { ...window, identityVerified: true }, candidates: [window],
    tree: { title: 'Mozilla Firefox', rows: [] },
    fresh: { requestedAt, app: { id: 'org.mozilla.firefox', pid: 4242, processStart: window.processStart }, launchOwned: true } };
  assert.deepEqual(startWindowFailures(base), []);
  assert.deepEqual(startWindowFailures({ ...base, fresh: { ...base.fresh, launchOwned: false } }), ['launchOwned']);
  assert.deepEqual(startWindowFailures({ ...base, fresh: { ...base.fresh, requestedAt: 1765165135600 } }), ['startedAfterRequest']);
  assert.deepEqual(startWindowFailures({ ...base, window: { ...window, pid: 77 }, observed: { ...window, pid: 77, identityVerified: true },
    candidates: [{ ...window, pid: 77 }] }), ['launchedPid']);
});

test('the probe brings only its own launched browser to the front, by exact identity', async () => {
  const { activateScript } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const target = { bundleId: 'org.mozilla.firefox', pid: 4242, processStart: '1765165135.12345' };
  const script = activateScript(target);
  assert.match(script, /let pid: Int32 = 4242, expected = "1765165135.12345", bundle = "org.mozilla.firefox"/);
  assert.match(script, /guard start\(pid\) == expected, let app = NSRunningApplication\(processIdentifier: pid\), app\.bundleIdentifier == bundle/);
  assert.match(script, /app\.activate\(\)/);
  assert.match(script, /return "\\\(s\.tv_sec\)\.\\\(s\.tv_usec\)"/);
  assert.doesNotMatch(script, /hide|terminate|kill|runningApplications/);
  assert.throws(() => activateScript({ ...target, bundleId: 'com.google.Chrome' }), { code: 'BROWSER_ACTIVATE_NOT_ADMITTED' });
});

test('the activate script compiles and refuses a process with another start time', { skip: process.platform !== 'darwin' }, async () => {
  const { activateScript } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const { execFileSync } = await import('node:child_process');
  const out = (() => { try { return execFileSync('/usr/bin/swift', ['-e', activateScript({ bundleId: 'org.mozilla.firefox', pid: process.pid, processStart: '1.1' })], {
    encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
  }); }
    catch (error) { return String(error.stdout); } })();
  assert.equal(out.trim(), 'BROWSER_IDENTITY_CHANGED');
});

test("a not-done open is sampled with the code from the verb's own line", async () => {
  const { notDoneCode, verbLines } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const reply = text => ({ content: [{ type: 'text', text }] });
  const stale = reply('sleight: action ledger\nopen -> not done: STALE_READ, no safe address field could be bound; nothing typed\n' +
    'gprobe1-result {"done":false,"rungs":[]}\n12 combo box Value: IDENTITY_CHANGED');
  assert.deepEqual(verbLines(stale), ['open -> not done: STALE_READ, no safe address field could be bound; nothing typed']);
  assert.equal(notDoneCode(stale), 'STALE_READ');
  assert.equal(notDoneCode(reply('open -> not done: a dialog or sheet is showing; nothing sent')), 'VERB_NOT_DONE');
  assert.equal(notDoneCode(reply('no verb line here IDENTITY_CHANGED')), 'VERB_NOT_DONE');
});

test('the Firefox setup fallback lands only a loaded fixture in one tab, in the one Firefox', async () => {
  const { fallbackLanded, firefoxMainProcesses, freshFirefoxLaunch, FIREFOX_EXECUTABLE } =
    await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const { parseTree } = await import('../plugins/sleight/lib/repl/intent-verbs.mjs');
  const same = (actual, expected) => actual === expected;
  const page = (url, extra = '') => parseTree(`Window: "Fixture", App: Firefox.\n0 standard window Fixture\n\t1 web area URL: ${url}\n${extra}`);
  assert.equal(fallbackLanded(page('http://127.0.0.1:5413/checkout'), 'http://127.0.0.1:5413/checkout', same), true);
  assert.equal(fallbackLanded(page('about:blank'), 'http://127.0.0.1:5413/checkout', same), false);
  assert.equal(fallbackLanded(page('http://127.0.0.1:5413/checkout', '\t2 button Stop'), 'http://127.0.0.1:5413/checkout', same), false);
  assert.equal(fallbackLanded(page('http://127.0.0.1:5413/checkout', '\t2 tab A\n\t3 tab B'), 'http://127.0.0.1:5413/checkout', same), false);
  const rows = [{ pid: 1, args: `${FIREFOX_EXECUTABLE} -profile /p -no-remote` },
    { pid: 2, args: '/Applications/Firefox.app/Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container -isForBrowser' },
    { pid: 3, args: FIREFOX_EXECUTABLE }];
  assert.deepEqual(firefoxMainProcesses(rows).map(row => row.pid), [1, 3]);
  assert.match(freshFirefoxLaunch(join(tmpdir(), 'p')).userJs, /user_pref\("browser.link.open_newwindow.override.external", 1\);/);
});

test('a setup read refused once is rebound and read again; a second refusal stops', async () => {
  const { readWithRebind } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const ok = { content: [{ type: 'text', text: 'tree' }] };
  const refused = { isError: true, content: [{ type: 'text', text: 'sleight: IDENTITY_UNVERIFIED: next=read-again' }] };
  let reads = 0, rebinds = 0;
  assert.equal(await readWithRebind(async () => ++reads === 1 ? refused : ok, async () => { rebinds++; }), ok);
  assert.deepEqual([reads, rebinds], [2, 1]);
  reads = 0; rebinds = 0;
  assert.equal(await readWithRebind(async () => { reads++; return ok; }, async () => { rebinds++; }), ok);
  assert.deepEqual([reads, rebinds], [1, 0]);
  await assert.rejects(readWithRebind(async () => refused, async () => {}), { code: 'IDENTITY_UNVERIFIED' });
});

test('a just-launched browser whose first bind refuses on identity is bound once more', async () => {
  const { startRebind } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const reply = (text, isError = true) => ({ isError, content: [{ type: 'text', text }] });
  assert.equal(startRebind(reply('sleight: IDENTITY_CHANGED step=surface'), true), true);
  assert.equal(startRebind(reply('sleight: IDENTITY_UNVERIFIED step=candidates'), true), true);
  assert.equal(startRebind(reply('sleight: IDENTITY_CHANGED step=surface'), false), false);
  assert.equal(startRebind(reply('sleight: APP_DECLINED'), true), false);
  assert.equal(startRebind(reply('Window: "Start Page", App: Safari.', false), true), false);
});

test("Safari's profile-named start page and its untitled off-screen window pass the start proof", async () => {
  const { startWindowFailures, startCandidates } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const window = { windowId: '7001', pid: 5151, processStart: '1765165135.12345', bundleId: 'com.apple.Safari' };
  const bound = { ...window, title: 'sleight benchmark — Start Page', onScreen: true, bounds: { x: 0, y: 33, width: 1280, height: 900 } };
  const helper = { ...window, windowId: '7002', title: '', onScreen: false, bounds: { x: 0, y: 0, width: 500, height: 500 } };
  const restored = { ...helper, windowId: '7003', title: 'Owner page' };
  assert.deepEqual(startCandidates([bound, helper], 'com.apple.Safari'), [bound]);
  assert.deepEqual(startCandidates([bound, helper, restored], 'com.apple.Safari'), [bound, restored]);
  const base = { app: 'com.apple.Safari', window, observed: { ...window, identityVerified: true }, candidates: [bound],
    launch: { requestedAt: 1765165135000, answer: { app: { id: 'com.apple.Safari', pid: 5151, processStart: window.processStart }, windows: [window] } } };
  assert.deepEqual(startWindowFailures({ ...base, tree: { title: 'sleight benchmark — Start Page', rows: [] } }), []);
  assert.deepEqual(startWindowFailures({ ...base, tree: { title: 'Start Page', rows: [] } }), []);
  assert.deepEqual(startWindowFailures({ ...base, tree: { title: 'sleight benchmark — Owner page', rows: [] } }), ['startPage']);
});

test('Safari is the probe\'s own launch: one process, started after the request, with an on-screen window', async () => {
  const { ownLaunchFacts } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const app = 'com.apple.Safari', requestedAt = 1765165135000;
  const row = { id: app, pid: 5151, processStart: '1765165135.412345' };
  const shown = { pid: 5151, onScreen: true };
  assert.deepEqual(ownLaunchFacts({ apps: [row], windows: [shown] }, app, requestedAt),
    { requestedAt, app: { id: app, pid: 5151, processStart: row.processStart }, launchOwned: true });
  assert.equal(ownLaunchFacts({ apps: [row], windows: [{ ...shown, onScreen: false }] }, app, requestedAt), undefined);
  assert.equal(ownLaunchFacts({ apps: [], windows: [] }, app, requestedAt), undefined);
  assert.equal(ownLaunchFacts({ apps: [{ ...row, processStart: '1765165134.9' }], windows: [shown] }, app, requestedAt).launchOwned, false);
  assert.throws(() => ownLaunchFacts({ apps: [row, { ...row, pid: 5152 }], windows: [shown] }, app, requestedAt),
    { code: 'BROWSER_PROCESS_NOT_UNIQUE' });
});

test('a failed window close is cleared only by its browser\'s confirmed quit', async () => {
  const { closeStillUnconfirmed } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  // The 04:22Z run kept the lock for a Safari close that threw, although the quit that followed closed the window.
  assert.equal(closeStillUnconfirmed(new Set(['7001']), new Map()), false);
  assert.equal(closeStillUnconfirmed(new Set(['7001']), new Map([['7001', {}]])), true);
  assert.equal(closeStillUnconfirmed(new Set(), new Map([['7001', {}]])), false);
});

test("Safari's setup fallback checks the bound window's current page, with any tab count", async () => {
  const { fallbackLanded } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const { parseTree } = await import('../plugins/sleight/lib/repl/intent-verbs.mjs');
  const same = (actual, expected) => actual === expected;
  const url = 'http://127.0.0.1:5420/t/shipping-link/shop/';
  const tree = parseTree(`Window: "Shop", App: Safari.\n0 standard window Shop\n\t1 tab Start Page\n\t2 tab Shop\n\t3 web area URL: ${url}`);
  assert.equal(fallbackLanded(tree, url, same), false);
  assert.equal(fallbackLanded(tree, url, same, { anyTabs: true }), true);
  assert.equal(fallbackLanded(tree, 'http://127.0.0.1:5413/checkout', same, { anyTabs: true }), false);
});

test('a browser phase ends with its confirmed quit, which clears its windows and launch record', async () => {
  const { phaseQuitConfirmed } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const window = { windowId: '7001', pid: 5151, processStart: '1765165135.12345', bundleId: 'com.apple.Safari' };
  const target = { bundleId: 'com.apple.Safari', pid: 5151, processStart: window.processStart };
  const other = { bundleId: 'org.mozilla.firefox', pid: 4242, processStart: '1765165000.1' };
  const owned = new Map([['7001', window], ['9001', { ...other, windowId: '9001' }]]);
  const setup = { launched: [other, target] };
  assert.equal(phaseQuitConfirmed({ quit: [target], failed: null }, owned, window, setup), true);
  assert.deepEqual([...owned.keys()], ['9001']);
  assert.deepEqual(setup.launched, [other]);
  const kept = new Map([['7001', window]]), keptSetup = { launched: [target] };
  assert.equal(phaseQuitConfirmed({ quit: [], failed: 'BROWSER_QUIT_TIMEOUT' }, kept, window, keptSetup), false);
  assert.deepEqual([...kept.keys()], ['7001']);
  assert.deepEqual(keptSetup.launched, [target]);
});

test('TextEdit fixture documents fall back to LaunchServices when Glide open_file refuses', () => {
  // Glide's open_file refused the first document with IDENTITY_UNVERIFIED and TextEdit never started (04:37Z run).
  // gffx2 samples open_file first (textedit-open-file) and keeps the LaunchServices route as the fallback.
  const source = readFileSync(new URL('../bench/release-ab/v200/driver-probe-live.mjs', import.meta.url), 'utf8');
  assert.match(source, /await openThroughGlide\(path, before, requestedAt\) \?\? await openOwnDocument\(path, before, requestedAt\)/);
  assert.match(source, /add\('textedit-open-file', sample\)/);
  assert.match(source, /launchServices\(\['-g', '-b', apps\.textedit, path\], 'TEXTEDIT_OPEN_FAILED'\)/);
  assert.doesNotMatch(source, /\/Applications\/TextEdit\.app/);
  assert.match(source, /ownLaunchFacts\(state, apps\.textedit, requestedAt\)/);
  assert.match(source, /'TEXTEDIT_DOCUMENT_WINDOW_UNPROVED'/);
});

test('a failed LaunchServices open refuses with a named code, never its exit status', async () => {
  const { launchServices } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const calls = [];
  await launchServices(['-b', 'com.apple.TextEdit', '/tmp/x.txt'], 'TEXTEDIT_OPEN_FAILED', (file, args, options, done) => { calls.push([file, args]); done(null); });
  assert.deepEqual(calls, [['/usr/bin/open', ['-b', 'com.apple.TextEdit', '/tmp/x.txt']]]);
  await assert.rejects(launchServices(['-b', 'com.apple.TextEdit'], 'TEXTEDIT_OPEN_FAILED',
    (file, args, options, done) => done(Object.assign(Error('exit 1'), { code: 1 }))), { code: 'TEXTEDIT_OPEN_FAILED' });
});

test('a closed window is looked for until it leaves the list, within a bound', async () => {
  const { windowGone } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  let reads = 0;
  // The 04:56Z close: still listed right after super+w, gone a moment later.
  assert.equal(await windowGone(async () => ++reads < 3 ? [{ windowId: '8001' }] : [], '8001', { wait: async () => {} }), true);
  assert.equal(reads, 3);
  reads = 0;
  assert.equal(await windowGone(async () => { reads++; return [{ windowId: '8001' }]; }, '8001', { attempts: 4, wait: async () => {} }), false);
  assert.equal(reads, 4);
});

test('a click sample that is not done carries the reply code or what was not seen', async () => {
  const { sampleCode } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  // 05:00Z: three survey clicks not done with no code in the report.
  assert.equal(sampleCode({ isError: true, content: [{ type: 'text', text: 'sleight: action 1 click: TARGET_CHANGED: x' }] }, 'RATING_NOT_SEEN'), 'TARGET_CHANGED');
  assert.equal(sampleCode({ content: [{ type: 'text', text: 'clicked' }] }, 'RATING_NOT_SEEN'), 'RATING_NOT_SEEN');
});

test('the dump switch records open, fill and open_file exchanges without person tokens', async () => {
  const { dumpRow, dumpWanted } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  assert.equal(dumpWanted('js', { code: 'await probeApp.open("http://x/")' }), true);
  assert.equal(dumpWanted('js', { code: 'await probeApp.fill(3, "v")' }), true);
  assert.equal(dumpWanted('js', { code: 'await probeApp.getAXState()' }), false);
  assert.equal(dumpWanted('open_file', { app: 'com.apple.TextEdit', path: '/tmp/a.txt' }), true);
  const error = Object.assign(Error('refused'), { code: 'STALE_READ', delivery: 'not-sent' });
  const row = dumpRow({ name: 'js', args: { code: 'x.open(1)' }, result: { isError: true, content: [{ type: 'text', text: 'no' }] },
    wire: [{ method: 'click', params: { windowId: '1', personToken: 'secret' }, error, at: 1.2, ms: 3.4 }] });
  assert.deepEqual(row.wire[0].params, { windowId: '1' });
  assert.equal(row.wire[0].error.code, 'STALE_READ');
  assert.equal(row.wire[0].error.message, 'refused');
  assert.deepEqual(row.reply, ['no']);
  assert.equal(row.isError, true);
});

test('the probe prompt names every fixture URL as the person would, under the mod attribution (D41)', async () => {
  // gffx2: with no prompt, every checkout open refused at Return and left its URL in the field (05:22Z run).
  const { PROBE_CLIENT, PROBE_MOD_META, probePrompt } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const { pages } = await import('../bench/release-ab/v200/driver-probe.mjs');
  const { modToolUseId } = await import('../plugins/sleight/lib/mod-attribution.mjs');
  const { hostWording } = await import('../plugins/sleight/lib/launch.mjs');
  assert.equal(hostWording({ name: PROBE_CLIENT }).claudeCode, true);
  assert.equal(modToolUseId(PROBE_MOD_META['claudecode/toolUseId']), true);
  const words = probePrompt();
  for (const url of Object.values(pages)) assert.ok(words.includes(' ' + url + ' '), url);
  const source = readFileSync(new URL('../bench/release-ab/v200/driver-probe-live.mjs', import.meta.url), 'utf8');
  assert.match(source, /await glide\.prompt\(probePrompt\(\)\);\n {4}await collect\(/);
});

test('each Firefox checkout open sample is followed by a sampled exit, with an untimed landing when it is refused (D44)', () => {
  const source = readFileSync(new URL('../bench/release-ab/v200/driver-probe-live.mjs', import.meta.url), 'utf8');
  assert.match(source, /add\('firefox-open-checkout', await open\(pages\.checkout\)\);\n(?: {4}\/\/[^\n]*\n)+ {4}if \(setup\.browserWindow\) await setupRead\(setup\.browserWindow\);\n {4}const exit = await open\(pages\.handoff\);\n {4}add\('firefox-checkout-exit', exit\);\n {4}if \(!exit\.done && !exit\.alreadyLoaded\) await land\(pages\.handoff\);/);
});

test('the probe captures the D43 census diagnostic it reports (gsaf2 run 2 dropped it)', () => {
  const source = readFileSync(new URL('../bench/release-ab/v200/driver-probe-live.mjs', import.meta.url), 'utf8');
  const kept = /\['web-reveal', [^\]]*\]\.includes\(record\.event\)/.exec(source)?.[0] ?? '';
  for (const event of ['safari-value-focus', 'safari-value-census', 'fill-readback']) assert.ok(kept.includes(`'${event}'`), event);
});

test('a withheld proof line falls back to open\'s own outcome line and the read\'s one web area URL (gsaf2 run 3)', async () => {
  const { openFromVerbLine } = await import('../bench/release-ab/v200/driver-probe-live.mjs');
  const url = 'http://127.0.0.1:5420/t/handoff/shop/';
  const result = lines => ({ content: [{ type: 'text', text: lines.join('\n') }] });
  const shown = ['sleight: SENSITIVE_RESULT_WITHHELD: Sensitive field values hidden in the automatic result.',
    'open -> "Tidewell Demo Shop" loaded (field-click, type, return)', 'Window: "Tidewell Demo Shop", App: Firefox.',
    `\t\t\t\t\t29 web area (focused) Description: Tidewell Demo Shop, URL: ${url}`];
  assert.deepEqual(openFromVerbLine(result(shown)), { done: true, rungs: ['field-click', 'type', 'return'], url, fromVerbLine: true });
  assert.deepEqual(openFromVerbLine(result(shown.slice(0, 3))), {});
  assert.deepEqual(openFromVerbLine(result([...shown, shown[3].replace('29', '30')])), {});
  assert.deepEqual(openFromVerbLine(result(shown.map(line => line.replace(' loaded', ' not done')))), {});
});

test('Firefox timing separates typing from landing reads and preserves a partial write', async () => {
  const { firefoxOpenSteps } = await import('../bench/release-ab/v200/firefox-open-live.mjs');
  const chord = { method: 'pressKey', params: { args: ['super+t'] }, ms: 30 };
  const write = { method: 'typeText', params: { openStep: { stage: 'write' }, args: ['private'] }, ms: 89.5 };
  const submit = { method: 'pressKey', params: { openStep: { stage: 'submit' } }, ms: 6 };
  const read = { method: 'getAXState', params: { read: 'full' }, answer: { text: 'private' }, ms: 3 };
  const publish = { method: 'appModals', params: { openEnvelope: { phase: 'publish' } }, ms: 2 };
  const wire = [read, chord, write, submit, read, { ...read, params: {} }, read, publish, read];
  assert.deepEqual(firefoxOpenSteps(wire, 190), { chord: 1, between: 0, landingReads: 3, settleReads: 2,
    timing: { elapsedMs: 190, chordMs: 30, writeMs: 89.5, submitMs: 6, landingReadMs: 9 } });
  assert.deepEqual(firefoxOpenSteps([chord, { ...write, error: { code: 'TARGET_CHANGED' } }, publish], 126),
    { chord: 0, between: null, landingReads: null, settleReads: null,
      timing: { elapsedMs: 126, chordMs: 30, writeMs: 89.5, submitMs: null, landingReadMs: null } });
  assert.deepEqual(firefoxOpenSteps([write, write, { ...submit, ms: -1 }, { ...read, ms: NaN }, publish], Infinity),
    { chord: -1, between: null, landingReads: 1, settleReads: 1,
      timing: { elapsedMs: null, chordMs: null, writeMs: null, submitMs: null, landingReadMs: null } });
  assert.equal(firefoxOpenSteps([chord, read, write, submit, read, publish]).between, 1);
  assert.equal(firefoxOpenSteps([chord, write, submit, publish, read]).settleReads, 0);
  assert.equal(firefoxOpenSteps([chord, write, submit, read, publish, publish]).settleReads, null);
});

test('Firefox ends the five-open probe on a parent Stop even without a native request', async () => {
  const { firefoxOpenOutcome } = await import('../bench/release-ab/v200/firefox-open-live.mjs');
  const reply = (text, isError = false) => ({ isError, content: [{ type: 'text', text }] });
  for (const code of ['USER_STOPPED', 'PERSON_PAUSED', 'PERSON_TOOK_OVER']) {
    assert.equal(firefoxOpenOutcome(reply(code, true), []).personStopped, true, code);
    assert.equal(firefoxOpenOutcome(reply('open -> not done: ' + code), []).personStopped, true, code);
    assert.equal(firefoxOpenOutcome(reply('TARGET_CHANGED', true), [{ error: { code } }]).personStopped, true);
  }
  for (const key of ['personPaused', 'personTookOver']) {
    for (const where of ['answer', 'error'])
      assert.equal(firefoxOpenOutcome(reply('TARGET_CHANGED', true), [{ [where]: { [key]: true } }]).personStopped, true);
  }
  assert.equal(firefoxOpenOutcome(reply('TARGET_CHANGED', true), []).personStopped, false);
  assert.equal(firefoxOpenOutcome(reply('open -> "PERSON_PAUSED" loaded (new-tab, type, return)\n\t29 web area (focused) URL: about:blank'), []).personStopped, false);
  assert.equal(firefoxOpenOutcome(reply('open -> not done: TARGET_CHANGED\n\t7 text USER_STOPPED'), []).personStopped, false);
});

test('Firefox grades the last bound full read before publish, even if the later display lost its page', async () => {
  const { firefoxOpenOutcome } = await import('../bench/release-ab/v200/firefox-open-live.mjs');
  const binding = { windowId: '61', processStart: '3.1' };
  const submit = { method: 'pressKey', params: { ...binding, openStep: { stage: 'submit' } } };
  const page = '\t29 web area URL: about:blank';
  const read = { method: 'getAXState', params: { ...binding, read: 'full' },
    answer: { window: { ...binding, bundleId: 'org.mozilla.firefox' }, truncated: false, text: page } };
  const gap = { ...read, answer: { ...read.answer, text: '\t29 container' } };
  const publish = { method: 'appModals', params: { openEnvelope: { phase: 'publish' } } };
  const loaded = 'open -> "Mozilla Firefox" loaded (firefox-tab-command, type, return)';
  const result = text => ({ content: [{ type: 'text', text }] });
  const wire = [submit, gap, read, publish, gap];
  assert.equal(firefoxOpenOutcome(result(loaded), wire).landing.url, 'about:blank');
  for (const text of ['open -> not done: TARGET_CHANGED', loaded + '\n' + loaded])
    assert.ok(firefoxOpenOutcome(result(text), wire).code);
  const display = result(loaded + '\n' + page);
  const changed = change => ({ ...read, answer: { ...read.answer, ...change } });
  const moved = change => changed({ window: { ...read.answer.window, ...change } });
  for (const bad of [gap, { ...read, params: {} }, { ...read, error: { code: 'STALE_ELEMENT' } },
    changed({ truncated: true }), changed({ text: page + '\n' + page }), changed({ text: page + '#wrong' }),
    moved({ windowId: '62' }), moved({ processStart: '3.2' }), moved({ bundleId: 'com.apple.Safari' })])
    assert.ok(firefoxOpenOutcome(display, [submit, read, bad, publish, read]).code);
  for (const invalid of [[submit, publish, read], [read, publish], [submit, read], [submit, read, publish, publish]])
    assert.ok(firefoxOpenOutcome(display, invalid).code);
});

test('Firefox open counts the requested page after Return, even when key delivery was unverified', async () => {
  const { firefoxOpenOutcome, firefoxOpenLanded, firefoxOpenPassed } = await import('../bench/release-ab/v200/firefox-open-live.mjs');
  const result = (...lines) => ({ content: [{ type: 'text', text: lines.join('\n') }] });
  const loaded = 'open -> "New Tab" loaded (new-tab, type, return)';
  const page = '\t29 web area (focused) Description: New Tab, URL: about:blank';
  const good = result(loaded, page);
  const row = { before: { occlusion: 'uncovered' }, after: { occlusion: 'uncovered' }, tab: 'ready',
    sent: 3, between: 0, landingReads: 1, settleReads: 1, deliveries: ['sent-verified', 'sent-unverified', 'sent-unverified'],
    personStopped: false, ...firefoxOpenOutcome(good) };
  assert.equal(row.code, null);
  assert.equal(firefoxOpenLanded(row), true);
  assert.equal(firefoxOpenPassed(row), true);
  for (const flags of ['', ' (focused)']) {
    const firstField = '\t29 web area' + flags + ' URL: about:blank';
    assert.equal(firefoxOpenPassed({ ...row, ...firefoxOpenOutcome(result(loaded, firstField)) }), true);
    for (const other of ['Description: URL: about:blank', 'URL: about:newtab', 'URL: about:blank#other']) {
      const observed = firefoxOpenOutcome(result(loaded, firstField.replace('URL: about:blank', other)));
      assert.equal(firefoxOpenLanded({ ...row, ...observed }), false);
    }
  }
  assert.equal(firefoxOpenLanded({ ...row, landingReads: 2, settleReads: 2 }), true);
  assert.equal(firefoxOpenPassed({ ...row, landingReads: 2, settleReads: 1 }), false, 'the second read had no settle budget');
  assert.equal(firefoxOpenPassed({ ...row, landingReads: 2, settleReads: 2 }), false);
  assert.equal(firefoxOpenPassed({ ...row, landingReads: undefined }), false);
  assert.equal(firefoxOpenLanded({ ...row, landingReads: 1, settleReads: 2 }), false);
  for (const settleReads of [null, 0, -1, '1', 1.5, Number.MAX_SAFE_INTEGER + 1])
    assert.equal(firefoxOpenLanded({ ...row, settleReads }), false);
  for (const bad of [result(loaded), result(page), result(loaded, page, page), result(loaded, loaded, page),
    result(loaded, page, '\t30 web area (busy)'), result(loaded, 'open -> not done: TARGET_CHANGED', page),
    result(loaded, page.replace('about:blank', 'about:newtab')), result(loaded, page.replace('about:blank', 'about:blank#x')),
    result('open -> not done: TARGET_CHANGED', page), { ...good, isError: true }]) {
    const observed = firefoxOpenOutcome(bad);
    assert.ok(observed.code);
    assert.equal(firefoxOpenLanded({ ...row, ...observed, settleReads: 2 }), false);
    assert.equal(firefoxOpenPassed({ ...row, ...observed }), false);
  }
  for (const change of [{ landing: {} }, { landing: { done: true, url: 'about:newtab' } }, { code: 'TARGET_CHANGED' },
    { personStopped: true }, { tab: 'unproved' }, { sent: 2 }, { between: 1 }, { settleReads: 0 }, { settleReads: 2, landingReads: 2 },
    { deliveries: ['sent-verified', 'sent-unverified', 'not-sent'] }, { deliveries: row.deliveries.slice(1) },
    { before: { occlusion: 'covered' } }, { after: { occlusion: 'covered' } }]) {
    assert.equal(firefoxOpenPassed({ ...row, ...change }), false, JSON.stringify(change));
    assert.equal(firefoxOpenLanded({ ...row, ...change }), change.settleReads === 2, JSON.stringify(change));
  }
});

test('Firefox observer starts once on a submit and closes on an early stop or loss of the owner-away marker', async () => {
  const { startObserver } = await import('../bench/release-ab/v200/firefox-open-live.mjs');
  for (const mode of ['normal', 'no-submit', 'owner-back']) {
    let commands = '';
    const fake = async (_, args, { input }) => {
      assert.deepEqual(args, ['33', '1.2', '44']);
      for await (const data of input) commands += data;
      return { groupClean: true, exit: { code: 0 }, stdout: '{"frontmost":false}\n' };
    };
    const observer = startObserver('unused', { pid: 33, processStart: '1.2', windowId: '44' }, () => {
      if (mode === 'owner-back') throw Error('CANARY_OWNER_AWAY_REQUIRED');
    }, fake);
    if (mode !== 'no-submit') { observer.submit(); observer.submit(); }
    if (mode === 'owner-back') await assert.rejects(observer.finish(false), /CANARY_OWNER_AWAY_REQUIRED/);
    else assert.deepEqual((await observer.finish(true)).rows, [{ frontmost: false }]);
    assert.equal(commands, mode === 'no-submit' ? '' : 'return\n');
  }
});

test('the TextEdit fallback opens its document in the background (gsaf2 runs 5 and 6)', () => {
  const source = readFileSync(new URL('../bench/release-ab/v200/driver-probe-live.mjs', import.meta.url), 'utf8');
  assert.match(source, /launchServices\(\['-g', '-b', apps\.textedit, path\]/);
  assert.doesNotMatch(source, /launchServices\(\['-b', apps\.textedit/);
});
